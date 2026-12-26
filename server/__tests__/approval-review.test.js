import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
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
const updateSetting = (key, value) => db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)').run(key, value);
const setAutoLevel = (level) => updateSetting('approval_auto_level', level);

beforeAll(async () => {
  const fake = express();
  fake.use(express.json());
  fake.post('/v1/chat/completions', (req, res) => {
    if (req.body.model === 'reviewer') {
      reviewCalls.push(req.body);
      return res.json({ choices: [{ finish_reason: 'stop', message: { content: reviewText } }] });
    }
    if (toolSent) return sse(res, { content: '完成审核测试' });
    toolSent = true;
    sse(res, { tool_calls: [{ index: 0, id: 'call_test', type: 'function', function: { name: tool.name, arguments: JSON.stringify(tool.args) } }] });
  });
  upstream = await listen(fake);
  const provider = db.prepare('INSERT INTO ai_providers(name,base_url,api_key) VALUES(?,?,?)')
    .run('本地模拟', `http://127.0.0.1:${upstream.address().port}/v1`, 'fixture-secret-key');
  const model = db.prepare('INSERT INTO ai_models(provider_id,model_id,display_name,tool_style) VALUES(?,?,?,?)');
  chatModelId = Number(model.run(provider.lastInsertRowid, 'main', '主模型', 'native').lastInsertRowid);
  reviewerId = Number(model.run(provider.lastInsertRowid, 'reviewer', '审批模型', 'native').lastInsertRowid);
  updateSetting('approval_mode', 'auto');
  updateSetting('approval_auto_level', 'default');
  const app = express();
  app.use(express.json());
  app.use('/settings', settings);
  app.use(ai);
  local = await listen(app);
  host = `http://127.0.0.1:${local.address().port}`;
});

beforeEach(() => {
  updateSetting('approval_mode', 'auto');
  updateSetting('approval_auto_level', 'default');
  updateSetting('approval_model_row_id', String(reviewerId));
  updateSetting('approval_review_prompt', '');
});

afterAll(async () => {
  for (const s of [local, upstream]) if (s) {
    s.closeAllConnections();
    await new Promise(resolve => s.close(resolve));
  }
  db.close();
  fs.rmSync(home, { recursive: true, force: true });
});

const json = (url, body, method = 'POST') => fetch(host + url, {
  method,
  headers: { 'Content-Type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
  signal: AbortSignal.timeout(10000),
});

async function run(name, args, review, model = String(reviewerId), opts = {}) {
  tool = { name, args };
  toolSent = false;
  reviewText = review;
  reviewCalls = [];
  if (opts.level) setAutoLevel(opts.level);
  if (opts.reviewer !== undefined) updateSetting('approval_model_row_id', opts.reviewer);
  else updateSetting('approval_model_row_id', model);
  const response = await json('/chat', {
    content: opts.content ?? `执行操作 ${args.path || args.command || args.table || args.action || args.handle || 'test'}；测试密钥 fixture-secret-key`,
    agent: true,
    cwd,
    model_row_id: chatModelId,
    approval_mode: 'auto',
    bypass: true,
  });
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
        const reply = await json('/chat/approve', { id: event.id, allow: !!opts.allowHuman, chat_id: event.chat_id });
        expect(reply.status).toBe(200);
      }
    }
  }
  return events;
}

const reviewInput = (call) => JSON.parse(call.messages[1].content);

it('仅接受严格结构化裁决和工作区下单个新目录', () => {
  expect(parseReview('{"decision":"approve"}')).toBe('approve');
  expect(parseReview('{"decision":"approve","scope":"always"}')).toBe('human');
  expect(parseReview('```json\n{"decision":"approve"}\n```')).toBe('human');
  for (const leaf of ['..', '../outside', 'parent\\child', 'parent/child', '.git', 'CON', 'a:b', cwd]) {
    expect(reviewableDirectory('create_dir', { path: leaf }, cwd)).toBeNull();
  }
  expect(reviewableDirectory('create_dir', { path: 'empty-目录' }, cwd)).toEqual({ name: 'empty-目录', base: cwd });
});

it('审批模式列表保持原样，自动审批权限等级单独存放在设置里', async () => {
  const modes = await (await json('/approval-mode', undefined, 'GET')).json();
  expect(modes.data.modes).toEqual(['default', 'strict', 'auto', 'exempt', 'fullsend']);
  for (const level of ['strict', 'default', 'exempt', 'fullsend']) {
    const r = await json('/settings', { approval_auto_level: level }, 'PUT');
    expect(r.status).toBe(200);
    expect(db.prepare("SELECT value FROM settings WHERE key='approval_auto_level'").pluck().get()).toBe(level);
  }
  expect((await json('/settings', { approval_auto_level: 'everything' }, 'PUT')).status).toBe(400);
  expect((await json('/settings', { approval_auto_level: '' }, 'PUT')).status).toBe(400);
});

it('保存、读取和恢复审批提示词；编辑只进入裁决系统消息', async () => {
  const guidance = '涉及工作区以外的内容，请由用户确认。';
  expect((await json('/settings', { approval_review_prompt: `  ${guidance}\n` }, 'PUT')).status).toBe(200);
  expect((await (await json('/settings', undefined, 'GET')).json()).data.approval_review_prompt).toBe(guidance);
  expect((await json('/settings', { approval_review_prompt: 'x'.repeat(4001) }, 'PUT')).status).toBe(400);
  expect((await json('/settings', { approval_review_prompt: {} }, 'PUT')).status).toBe(400);
  const events = await run('create_dir', { path: 'prompt-test' }, '{"decision":"unknown"}', String(reviewerId), { level: 'strict' });
  expect(events.some(e => e.t === 'approval')).toBe(true);
  expect(reviewCalls[0].messages[0].content).toContain(guidance);
  expect(reviewCalls[0].messages[0].content).toContain('Do not use tools');
  expect(reviewCalls[0].messages[1].content).not.toContain(guidance);
  await run('write_file', { path: 'prompt-file.txt', content: 'x' }, '{"decision":"reject"}', String(reviewerId), { level: 'strict' });
  expect(reviewCalls[0].messages[0].content).toContain(guidance);
  expect((await json('/settings', { approval_review_prompt: '' }, 'PUT')).status).toBe(200);
  expect((await (await json('/settings', undefined, 'GET')).json()).data.approval_review_prompt).toBe('');
});

it('自动审批权限等级按对应模式决定审批范围', () => {
  const outside = path.join(home, 'outside-policy.txt');
  const matrix = [
    ['strict', { writeIn: true, readOutside: true, high: true, scheduled: true, dbReview: false }],
    ['default', { writeIn: false, readOutside: true, high: true, scheduled: false, dbReview: false }],
    ['exempt', { writeIn: false, readOutside: true, high: true, scheduled: false, dbReview: false }],
    ['fullsend', { writeIn: false, readOutside: false, high: false, scheduled: false, dbReview: true }],
  ];
  for (const [level, expected] of matrix) {
    setAutoLevel(level);
    const writeIn = decideApproval2(null, 'write_file', { path: path.join(cwd, 'matrix.txt'), content: 'x' }, cwd, null, true);
    expect(writeIn.need, `${level} writeIn`).toBe(expected.writeIn);
    const readOutside = decideApproval2(null, 'read_file', { path: outside }, cwd, null, true);
    expect(readOutside.need, `${level} readOutside`).toBe(expected.readOutside);
    const high = decideApproval2(null, 'screen_capture', {}, cwd, null, true);
    expect(high.need, `${level} high`).toBe(expected.high);
    const scheduled = decideApproval2(null, 'scheduled_task', { action: 'update' }, cwd, null, true);
    expect(decideApproval2(null, 'scheduled_task', { action: 'list' }, cwd, null, true).need).toBe(false);
    expect(scheduled.need, `${level} scheduled`).toBe(expected.scheduled);
    const db = decideApproval2(null, 'kh_db_read', { table: 'settings' }, cwd, null, true);
    expect(db).toMatchObject({ need: true, level: 'red', isHigh: true, onceOnly: true, autoReview: expected.dbReview });
  }
});

it('严格自动审批：目录仍用脱敏指令+目录名裁决，拒绝/异常/缺模型转人工', async () => {
  setAutoLevel('strict');
  const approve = await run('create_dir', { path: 'model-approved' }, '{"decision":"approve"}', String(reviewerId), { level: 'strict' });
  expect(approve.some(e => e.t === 'approval')).toBe(false);
  expect(approve.find(e => e.t === 'tool_result')?.output).toContain('已创建目录');
  expect(fs.statSync(path.join(cwd, 'model-approved')).isDirectory()).toBe(true);
  expect(reviewCalls).toHaveLength(1);
  expect(reviewCalls[0].tools).toBeUndefined();
  expect(reviewCalls[0].stream).toBe(false);
  const input = reviewInput(reviewCalls[0]);
  expect(input.directory).toBe('model-approved');
  expect(input.request).toContain('***REDACTED***');
  expect(input.request).not.toContain('fixture-secret-key');
  expect(input).toMatchObject({ tool: 'create_dir', args: { path: 'model-approved' } });
  expect(input.called_at).toMatch(/^\d{4}-\d\d-\d\dT/);
  expect(typeof input.called_at_local).toBe('string');
  expect(reviewCalls[0].messages[0].content).toContain('called_at');

  const denied = await run('create_dir', { path: 'model-rejected' }, '{"decision":"reject"}', String(reviewerId), { level: 'strict' });
  expect(denied.find(e => e.t === 'tool_result')?.error).toContain('审批模型拒绝');
  expect(fs.existsSync(path.join(cwd, 'model-rejected'))).toBe(false);

  const bad = await run('create_dir', { path: 'invalid-reply' }, 'yes', String(reviewerId), { level: 'strict' });
  expect(bad.find(e => e.t === 'approval')).toMatchObject({ mode: 'auto', target: null });
  expect(fs.existsSync(path.join(cwd, 'invalid-reply'))).toBe(false);

  const missing = await run('create_dir', { path: 'missing-reviewer' }, '', String(reviewerId), { level: 'strict', reviewer: '' });
  expect(missing.find(e => e.t === 'approval')).toMatchObject({ target: null });
  expect(reviewCalls).toEqual([]);
});

it('严格自动审批：普通命令由模型批准或拒绝，不明确/缺模型转人工', async () => {
  const ok = await run('run_command', { command: 'echo AUTO_APPROVED_OK' }, '{"decision":"approve"}', String(reviewerId), { level: 'strict' });
  expect(ok.some(e => e.t === 'approval')).toBe(false);
  expect(ok.find(e => e.t === 'tool_result')?.output).toContain('AUTO_APPROVED_OK');
  expect(reviewCalls).toHaveLength(1);
  const payload = reviewInput(reviewCalls[0]);
  expect(payload).toMatchObject({ autoLevel: 'strict', tool: 'run_command' });
  expect(payload.args.command).toContain('AUTO_APPROVED_OK');
  expect(payload.request).toContain('***REDACTED***');
  expect(payload.called_at).toMatch(/^\d{4}-\d\d-\d\dT/);
  expect(typeof payload.called_at_local).toBe('string');
  expect(reviewCalls[0].messages[0].content).toContain('tool is the exact tool name awaiting approval');
  expect(reviewCalls[0].messages[0].content).toContain('called_at');
  expect(JSON.stringify(payload)).not.toContain('fixture-secret-key');

  const denied = await run('run_command', { command: 'echo SHOULD_NOT_RUN' }, '{"decision":"reject"}', String(reviewerId), { level: 'strict' });
  expect(denied.find(e => e.t === 'tool_result')?.error).toContain('审批模型拒绝');
  expect(denied.some(e => e.t === 'cmd_running')).toBe(false);
  expect(denied.some(e => e.t === 'tool_result' && String(e.output || '').includes('SHOULD_NOT_RUN'))).toBe(false);

  const unclear = await run('run_command', { command: 'echo HUMAN_DECIDES' }, '{"decision":"human"}', String(reviewerId), { level: 'strict' });
  expect(unclear.find(e => e.t === 'approval')).toMatchObject({ target: null, mode: 'auto' });
  expect(unclear.find(e => e.t === 'approval')?.reason).toContain('未给出明确结论');

  const missing = await run('run_command', { command: 'echo NO_REVIEWER' }, '', String(reviewerId), { level: 'strict', reviewer: '' });
  expect(missing.find(e => e.t === 'approval')).toMatchObject({ target: null, mode: 'auto' });
  expect(reviewCalls).toEqual([]);
});

it('普通自动审批：工作目录内普通操作不再打扰审批，越界操作交模型裁决', async () => {
  const outside = path.join(home, 'outside-review-fixture.txt');
  fs.writeFileSync(outside, 'OUTSIDE-REVIEW-CONTENT', 'utf8');
  setAutoLevel('default');
  // 普通自动审批下，默认模式本就不需要审批的操作不再调用审批模型。
  const local = await run('run_command', { command: 'echo LOCAL_NO_REVIEW' }, '{"decision":"reject"}', String(reviewerId), { level: 'default' });
  expect(local.some(e => e.t === 'approval')).toBe(false);
  expect(local.find(e => e.t === 'tool_result')?.output).toContain('LOCAL_NO_REVIEW');
  expect(reviewCalls).toEqual([]);

  const approved = await run('read_file', { path: outside }, '{"decision":"approve"}', String(reviewerId), { level: 'default' });
  expect(approved.some(e => e.t === 'approval')).toBe(false);
  expect(approved.find(e => e.t === 'tool_result')?.output).toContain('OUTSIDE-REVIEW-CONTENT');
  expect(reviewCalls).toHaveLength(1);
  const payload = reviewInput(reviewCalls[0]);
  expect(payload).toMatchObject({ autoLevel: 'default', tool: 'read_file' });
  expect(payload.args.path).toContain('outside-review-fixture');
  expect(payload.request).toContain('***REDACTED***');
  expect(JSON.stringify(payload)).not.toContain('fixture-secret-key');

  const rejected = await run('read_file', { path: outside }, '{"decision":"reject"}', String(reviewerId), { level: 'default' });
  expect(rejected.some(e => e.t === 'approval')).toBe(false);
  expect(rejected.find(e => e.t === 'tool_result')?.error).toContain('审批模型拒绝');

  const unclear = await run('read_file', { path: outside }, '{"decision":"human"}', String(reviewerId), { level: 'default' });
  expect(unclear.find(e => e.t === 'approval')).toMatchObject({ target: null, level: 'orange', mode: 'auto' });
  expect(unclear.find(e => e.t === 'tool_result')?.error).toContain('用户拒绝');
});

it('宽松自动审批：工作目录内修改和定时任务读操作均不询问', async () => {
  setAutoLevel('exempt');
  const write = await run('write_file', { path: 'loose-free.txt', content: 'ok' }, '{"decision":"reject"}', String(reviewerId), { level: 'exempt' });
  expect(write.some(e => e.t === 'approval')).toBe(false);
  expect(write.find(e => e.t === 'tool_result')?.output).toContain('loose-free.txt');
  expect(reviewCalls).toEqual([]);

  const scheduled = await run('scheduled_task', { action: 'list' }, '{"decision":"approve"}', String(reviewerId), { level: 'exempt' });
  expect(scheduled.some(e => e.t === 'approval')).toBe(false);
  expect(reviewCalls).toHaveLength(0);
  expect(scheduled.find(e => e.t === 'tool_result')?.output).toContain('tasks');
});

it('自动免除审批：数据库只读查询和终止进程交给模型裁决；其他等级仍由人工确认', async () => {
  setAutoLevel('fullsend');
  const dbApproved = await run('kh_db_read', { table: 'settings', columns: 'key,value', limit: 5 }, '{"decision":"approve"}', String(reviewerId), { level: 'fullsend' });
  expect(dbApproved.some(e => e.t === 'approval')).toBe(false);
  expect(dbApproved.find(e => e.t === 'tool_result')?.output).toContain('approval_mode');
  expect(reviewCalls).toHaveLength(1);
  expect(reviewInput(reviewCalls[0])).toMatchObject({ autoLevel: 'fullsend', tool: 'kh_db_read' });
  expect(reviewInput(reviewCalls[0]).args.table).toBe('settings');

  const dbDenied = await run('kh_db_read', { table: 'settings' }, '{"decision":"reject"}', String(reviewerId), { level: 'fullsend' });
  expect(dbDenied.find(e => e.t === 'tool_result')?.error).toContain('审批模型拒绝本次数据库查询');
  expect(dbDenied.some(e => e.t === 'tool_result' && e.output)).toBe(false);

  const dbHuman = await run('kh_db_read', { table: 'settings' }, '{"decision":"human"}', String(reviewerId), { level: 'fullsend' });
  expect(dbHuman.find(e => e.t === 'approval')).toMatchObject({ target: null, level: 'red', mode: 'auto' });

  const lower = await run('kh_db_read', { table: 'settings' }, '{"decision":"approve"}', String(reviewerId), { level: 'default' });
  expect(lower.find(e => e.t === 'approval')).toMatchObject({ target: null, level: 'red', mode: 'auto' });
  expect(reviewCalls).toEqual([]);

  for (const level of ['default', 'fullsend']) {
    const bg = await run('background_kill', { handle: 'bg-fixture-missing' }, '{"decision":"approve"}', String(reviewerId), { level });
    expect(bg.some(e => e.t === 'approval')).toBe(false);
    expect(bg.some(e => e.t === 'cmd_running')).toBe(false);
    expect(reviewCalls).toEqual([]);
    expect(bg.find(e => e.t === 'tool_result')?.error).toContain('background_kill');
  }

  const kill = await run('run_command', { command: 'taskkill.exe /F /IM kh-nonexistent-fixture-12345.exe' }, '{"decision":"approve"}', String(reviewerId), { level: 'fullsend' });
  expect(kill.some(e => e.t === 'approval')).toBe(false);
  expect(reviewCalls).toHaveLength(1);
  expect(reviewInput(reviewCalls[0]).args.command).toContain('kh-nonexistent-fixture-12345.exe');

  const killDenied = await run('run_command', { command: 'taskkill.exe /F /IM kh-nonexistent-fixture-12345.exe' }, '{"decision":"reject"}', String(reviewerId), { level: 'fullsend' });
  expect(killDenied.find(e => e.t === 'tool_result')?.error).toContain('审批模型拒绝');
  expect(killDenied.some(e => e.t === 'cmd_running')).toBe(false);

  // 普通自动审批下进程终止仍由人工确认，且审批模型不能放行。
  const lowerKill = await run('run_command', { command: 'taskkill.exe /F /IM kh-nonexistent-fixture-12345.exe' }, '{"decision":"approve"}', String(reviewerId), { level: 'default' });
  expect(lowerKill.find(e => e.t === 'approval')).toMatchObject({ target: null, level: 'red', mode: 'auto' });

  // 明确终止 KHarness 自身的命令仍由静态规则直接拒绝。
  const selfKill = await run('run_command', { command: 'taskkill.exe /F /IM KHarness.exe' }, '{"decision":"approve"}', String(reviewerId), { level: 'fullsend' });
  expect(selfKill.find(e => e.t === 'tool_result')?.error).toContain('已拒绝');
  expect(selfKill.some(e => e.t === 'approval' || e.t === 'cmd_running')).toBe(false);
  expect(reviewCalls).toEqual([]);
});

it('background_kill 与 agent_kill 不因名称含 kill 被当成 taskkill 要求审批', async () => {
  for (const mode of ['strict', 'default', 'auto', 'exempt', 'fullsend']) {
    updateSetting('approval_mode', mode);
    for (const level of ['strict', 'default', 'exempt', 'fullsend']) {
      setAutoLevel(level);
      expect(decideApproval2(null, 'background_kill', { handle: 'bg-x' }, cwd, null, false)).toMatchObject({ need: false });
      expect(decideApproval2(null, 'agent_kill', { agent_id: 'sa-x' }, cwd, null, false)).toMatchObject({ need: false });
    }
  }
});
