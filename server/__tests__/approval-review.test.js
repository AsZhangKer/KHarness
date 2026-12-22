import { afterAll, beforeAll, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

const require = createRequire(import.meta.url);
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-auto-review-'));
const cwd = fs.realpathSync(fs.mkdtempSync(path.join(home, 'work-')));
process.env.KH_DATA_DIR = path.join(home, 'data');
fs.mkdirSync(process.env.KH_DATA_DIR);
const { db, initDatabase } = require('../database');
initDatabase();
const ai = require('../routes/ai');
const settings = require('../routes/settings');
const { parseReview, reviewableDirectory } = require('../utils/approval-review');
const { decideApproval2 } = ai._internal;
let local, upstream, host, reviewerId, chatModelId, reviewText, tool, toolSent, reviewCalls;
const listen = app => new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
const sse = (res, delta) => res.type('text/event-stream').end(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`);
const updateSetting = (key, value) => db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)').run(key,value);

beforeAll(async () => {
  const fake = express();
  fake.use(express.json());
  fake.post('/v1/chat/completions', (req, res) => {
    if (req.body.model === 'reviewer') {
      reviewCalls.push(req.body);
      return res.json({ choices: [{ finish_reason:'stop', message: { content: reviewText } }] });
    }
    if (toolSent) return sse(res, { content:'完成审核测试' });
    toolSent = true;
    sse(res, { tool_calls:[{ index:0, id:'call_test', type:'function', function:{ name:tool.name, arguments:JSON.stringify(tool.args) } }] });
  });
  upstream = await listen(fake);
  const provider = db.prepare('INSERT INTO ai_providers(name,base_url,api_key) VALUES(?,?,?)')
    .run('本地模拟', `http://127.0.0.1:${upstream.address().port}/v1`, 'fixture-secret-key');
  const model = db.prepare('INSERT INTO ai_models(provider_id,model_id,display_name,tool_style) VALUES(?,?,?,?)');
  chatModelId = Number(model.run(provider.lastInsertRowid, 'main', '主模型', 'native').lastInsertRowid);
  reviewerId = Number(model.run(provider.lastInsertRowid, 'reviewer', '审批模型', 'native').lastInsertRowid);
  updateSetting('approval_mode', 'auto');
  const app = express();
  app.use(express.json());
  app.use('/settings', settings);
  app.use(ai);
  local = await listen(app);
  host = `http://127.0.0.1:${local.address().port}`;
});
afterAll(async () => {
  for (const s of [local, upstream]) if (s) {
    s.closeAllConnections();
    await new Promise(resolve => s.close(resolve));
  }
  db.close();
  fs.rmSync(home, { recursive:true, force:true });
});

const json = (url, body, method = 'POST') => fetch(host + url, { method, headers:{'Content-Type':'application/json'}, body:JSON.stringify(body), signal:AbortSignal.timeout(10000) });
async function run(name, args, review, model = String(reviewerId)) {
  tool = { name, args };
  toolSent = false;
  reviewText = review;
  reviewCalls = [];
  updateSetting('approval_model_row_id', model);
  const response = await json('/chat', { content:`创建空目录 ${args.path || 'example'}；测试密钥 fixture-secret-key`, agent:true, cwd,
    model_row_id:chatModelId, approval_mode:'auto', bypass:true });
  expect(response.status).toBe(200);
  const events = [];
  let buffer = '';
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      if (!line.startsWith('data: ') || line === 'data: [DONE]') continue;
      const event = JSON.parse(line.slice(6));
      events.push(event);
      if (event.t === 'approval') {
        const reply = await json('/chat/approve', { id:event.id, allow:false, chat_id:event.chat_id });
        expect(reply.status).toBe(200);
      }
    }
  }
  return events;
}

it('仅接受严格结构化裁决和工作区下单个新目录', () => {
  expect(parseReview('{"decision":"approve"}')).toBe('approve');
  expect(parseReview('{"decision":"approve","scope":"always"}')).toBe('human');
  expect(parseReview('```json\n{"decision":"approve"}\n```')).toBe('human');
  for (const leaf of ['..', '../outside', 'parent\\child', 'parent/child', '.git', 'CON', 'a:b', cwd]) {
    expect(reviewableDirectory('create_dir', {path:leaf}, cwd)).toBeNull();
  }
  expect(reviewableDirectory('create_dir', {path:'empty-目录'}, cwd)).toEqual({name:'empty-目录',base:cwd});
});

it('用已配置模型审核，使用脱敏请求、无工具、仅本次批准', async () => {
  expect((await json('/settings', {approval_model_row_id:reviewerId}, 'PUT')).status).toBe(200);
  const events = await run('create_dir', {path:'model-approved'}, '{"decision":"approve"}');
  expect(events.some(e => e.t === 'approval')).toBe(false);
  expect(events.find(e => e.t === 'tool_result')?.output).toContain('已创建目录');
  expect(fs.statSync(path.join(cwd,'model-approved')).isDirectory()).toBe(true);
  expect(reviewCalls).toHaveLength(1);
  expect(reviewCalls[0].tools).toBeUndefined();
  expect(reviewCalls[0].stream).toBe(false);
  const input = JSON.parse(reviewCalls[0].messages[1].content);
  expect(input.directory).toBe('model-approved');
  expect(input.request).toContain('***REDACTED***');
  expect(input.request).not.toContain('fixture-secret-key');
});

it('拒绝不执行，异常回包及缺失模型转单次人工审批', async () => {
  const denied = await run('create_dir', {path:'model-rejected'}, '{"decision":"reject"}');
  expect(denied.find(e => e.t === 'tool_result')?.error).toContain('审批模型拒绝');
  expect(fs.existsSync(path.join(cwd,'model-rejected'))).toBe(false);
  const bad = await run('create_dir', {path:'invalid-reply'}, 'yes');
  expect(bad.find(e => e.t === 'approval')).toMatchObject({ mode:'auto', target:null });
  expect(fs.existsSync(path.join(cwd,'invalid-reply'))).toBe(false);
  const missing = await run('create_dir', {path:'missing-reviewer'}, '', '');
  expect(missing.find(e => e.t === 'approval')).toMatchObject({ target:null });
  expect(reviewCalls).toEqual([]);
});

it('命令审核只给核对建议，不会执行或发出命令原文，敏感系统操作不交模型裁决', async () => {
  for (const [name, args] of [['run_command',{command:'echo test'}], ['run_background',{command:'echo test'}],
    ['delete_file',{path:'test.txt'}], ['screen_capture',{}], ['kh_db_read',{}], ['scheduled_task',{action:'delete',id:1}]]) {
    expect(decideApproval2(null, name, args, cwd, null, true)).toMatchObject({need:true});
    expect(decideApproval2(null, name, args, cwd, null, true).directory).toBeFalsy();
  }
  const events = await run('run_command', {command:'echo NEVER-SEND-COMMAND'}, '{"check":"side_effects"}');
  expect(events.find(e => e.t === 'approval')).toMatchObject({ target:null, reason:expect.stringContaining('审核参考：核对将发生的更改') });
  expect(events.find(e => e.t === 'tool_result')?.error).toContain('用户拒绝');
  expect(reviewCalls).toHaveLength(1);
  expect(JSON.parse(reviewCalls[0].messages[1].content)).toEqual({operation:'command',level:'normal',remote:false,pathProvided:false});
  expect(JSON.stringify(reviewCalls)).not.toContain('NEVER-SEND-COMMAND');
  const malformed = await run('run_command', {command:'echo still-manual'}, '{"decision":"approve"}');
  expect(malformed.find(e => e.t === 'approval').reason).not.toContain('审核参考');
  const forbidden = await run('scheduled_task', {action:'delete',id:9}, '{"check":"side_effects"}');
  expect(forbidden.find(e => e.t === 'approval')).toMatchObject({ target:null });
  expect(reviewCalls).toEqual([]);
  expect(decideApproval2(null,'read_file',{path:path.join(home,'data','kh.db')},cwd,null,true)).toHaveProperty('denied');
});

it('模型只能否决终止命令；approve、无效结果和未配置模型仍走人工审批', async () => {
  const args = { command: 'taskkill.exe /IM kh-test-fixture-do-not-run.exe' };
  const denied = await run('run_command', args, '{"decision":"reject"}');
  expect(denied.find(e => e.t === 'tool_result')?.error).toContain('审批模型判定');
  expect(denied.some(e => e.t === 'approval' || e.t === 'cmd_running')).toBe(false);
  expect(reviewCalls).toHaveLength(1);
  expect(reviewCalls[0].tools).toBeUndefined();
  expect(JSON.parse(reviewCalls[0].messages[1].content)).toEqual({ command: args.command });
  for (const verdict of ['{"decision":"approve"}', '{"decision":"human"}', '无效']) {
    const events = await run('run_command', args, verdict);
    expect(events.find(e => e.t === 'approval')).toMatchObject({ target:null, level:'red' });
    expect(events.find(e => e.t === 'tool_result')?.error).toContain('用户拒绝');
    expect(events.some(e => e.t === 'cmd_running')).toBe(false);
  }
  const missing = await run('run_command', args, '', '');
  expect(missing.find(e => e.t === 'approval')).toMatchObject({ target:null, level:'red' });
  expect(reviewCalls).toEqual([]);
});

it('明确终止 KHarness 的请求由规则拒绝；数据库查询不送审且单次确认', async () => {
  const kill = await run('run_command', { command:'taskkill.exe /IM KHarness.exe' }, '{"decision":"approve"}');
  expect(kill.find(e => e.t === 'tool_result')?.error).toContain('已拒绝');
  expect(kill.some(e => e.t === 'approval' || e.t === 'cmd_running')).toBe(false);
  expect(reviewCalls).toEqual([]);
  const events = await run('kh_db_read', { table:'settings' }, '{"decision":"approve"}');
  expect(events.find(e => e.t === 'approval')).toMatchObject({ target:null, level:'red' });
  expect(events.find(e => e.t === 'tool_result')).toMatchObject({ output:null, error:expect.stringContaining('用户拒绝') });
  expect(reviewCalls).toEqual([]);
});

it('工作目录外访问和普通工具调用送摘要审核，仍由用户确认', async () => {
  const outside = path.join(home, 'outside-review-fixture.txt');
  const events = await run('read_file', { path:outside }, '{"check":"path"}');
  expect(events.find(e => e.t === 'approval')?.reason).toContain('审核参考：核对目标路径');
  expect(JSON.parse(reviewCalls[0].messages[1].content)).toMatchObject({ operation:'read_files', outsideCwd:true });
  expect(JSON.stringify(reviewCalls)).not.toContain('outside-review-fixture');
  expect(decideApproval2(null, 'read_file', {path:outside}, cwd, home, true)).toMatchObject({ need:true, outsideCwd:true });
  const tool = await run('memory_write', { name:'fixture', content:'DO-NOT-SEND-FIXTURE' }, '{"check":"side_effects"}');
  expect(tool.find(e => e.t === 'approval')?.reason).toContain('审核参考');
  expect(JSON.parse(reviewCalls[0].messages[1].content).operation).toBe('other_tool');
  expect(JSON.stringify(reviewCalls)).not.toContain('DO-NOT-SEND-FIXTURE');
});
