/** 会话分支（从此分支）：真实 HTTP 路由与数据独立性。 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';

const require = createRequire(import.meta.url);
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-chat-branch-'));
process.env.KH_DATA_DIR = path.join(T, 'data');
fs.mkdirSync(process.env.KH_DATA_DIR, { recursive: true });
let server, base, db;
let projectDir;
let projectId;
let modelId;

beforeAll(async () => {
  const database = require('../database');
  database.initDatabase();
  db = database.db;
  const app = express();
  app.use(express.json({ limit: '4mb' }));
  app.use('/api/ai', require('../routes/ai'));
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;

  projectDir = path.join(T, 'project-files');
  fs.mkdirSync(projectDir, { recursive: true });
  fs.writeFileSync(path.join(projectDir, 'keep.txt'), '不要把项目文件复制一份', 'utf8');
  projectId = Number(db.prepare('INSERT INTO projects (name, root_path) VALUES (?, ?)').run('分支项目', projectDir).lastInsertRowid);
  const providerId = Number(db.prepare("INSERT INTO ai_providers (name, base_url, api_key) VALUES ('p', 'http://127.0.0.1', 'k')").run().lastInsertRowid);
  modelId = Number(db.prepare("INSERT INTO ai_models (provider_id, model_id, display_name) VALUES (?, 'm1', '模型一')").run(providerId).lastInsertRowid);
});
afterAll(async () => {
  try { server.close(); } catch (e) { /* 已关 */ }
  try { db.close(); } catch (e) { /* 已关 */ }
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* 留给系统清 */ }
});

const call = async (p, method = 'GET', body) => {
  const resp = await fetch(base + p, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = null;
  try { data = await resp.json(); } catch (e) { /* ignore */ }
  return { status: resp.status, body: data };
};

function seedSourceChat(title = '讨论方案') {
  const cid = Number(db.prepare(`
    INSERT INTO ai_chats
      (user_id, model_row_id, title, project_id, cwd, plan_mode, context_limit, summary,
       temperature, frequency_penalty, presence_penalty, search_enabled, search_strategy,
       thinking_level, censored_words, pinned, approval_mode, insert_buffer, loaded_skills,
       remote_id, ctx_anchor_tokens, ctx_anchor_body, ctx_anchor_msg_id, ctx_high_water_tokens,
       ctx_overhead_tokens, ctx_overhead_real, ctx_overhead_est, ctx_est_calib, ctx_ceiling_tokens,
       ctx_peak_prompt, agent_mode, readonly, title_named, uuid)
    VALUES (1, ?, ?, ?, ?, 1, 200000, '早先的压缩摘要', 0.3, 0.1, 0.2, 1, 'turbo',
       'high', '保密词', 1, 'strict', '["待注入原会话"]', '["skill-a"]',
       NULL, 1234, 567, 999, 8888,
       4000, 4000, 4100, 0.9, 190000,
       195000, 1, 0, 1, ?)
  `).run(modelId, title, projectId, projectDir, randomUUID()).lastInsertRowid);

  const msg = db.prepare(`
    INSERT INTO ai_chat_messages
      (chat_id, role, content, reasoning, steps_json, archived, unfinished, model_row_id, speaker,
       prompt_bypass, work_ms, usage_json, turn_context_json, session_refs_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  // 一轮已归档的历史：压缩摘要依赖它，分支要原样带上。
  const oldUser = Number(msg.run(cid, 'user', '更早的问题', null, null, 1, 0, modelId, '', 0, 0, null, null, null, '2026-12-20 09:00:00').lastInsertRowid);
  msg.run(cid, 'assistant', '更早的回答', null, null, 1, 0, modelId, '', 0, 0, null, null, null, '2026-12-20 09:00:05');

  // 最近一轮已完成：带思考、工具轨迹、用量与耗时，steps 里的 undo_id 不能带进分支。
  const u1 = Number(msg.run(cid, 'user', '检查一下项目目录', null, null, 0, 0, null, '', 0, 0, null, null, null, '2026-12-20 10:00:00').lastInsertRowid);
  const steps = JSON.stringify([
    { name: 'write_file', type: 'tool', args: { path: 'keep.txt' }, undo_id: 'op-old-1' },
    { name: 'write_file', type: 'result', path: 'keep.txt', diff: [{ kind: 'add', line: 1, text: 'x' }], undo_id: 'op-old-1' },
  ]);
  const a1 = Number(msg.run(cid, 'assistant', '检查完了', '先看看文件', steps, 0, 0, modelId, '', 1, 1234,
    JSON.stringify({ prompt_tokens: 100, completion_tokens: 20 }), JSON.stringify({ kind: 'direct' }),
    JSON.stringify([{ role: 'user', content: '检查一下项目目录' }]), '2026-12-20 10:00:08').lastInsertRowid);

  const part = db.prepare('INSERT INTO ai_chat_parts (chat_id, turn_id, kind, call_id, name, payload, meta, created_at) VALUES (?,?,?,?,?,?,?,?)');
  part.run(cid, u1, 'text', '', '', '我先看看', JSON.stringify({ reasoning: '先看看' }), '2026-12-20 10:00:02');
  part.run(cid, u1, 'tool_call', 'call_1', 'list_dir', '{"path":"."}', '{}', '2026-12-20 10:00:03');
  part.run(cid, u1, 'tool_result', 'call_1', 'list_dir', 'keep.txt', '{}', '2026-12-20 10:00:04');

  // 正在进行的下一轮：只有用户消息和部件、没有最终回复，不应进入分支。
  const u2 = Number(msg.run(cid, 'user', '这条还没跑完', null, null, 0, 0, null, '', 0, 0, null, null, null, '2026-12-20 10:05:00').lastInsertRowid);
  part.run(cid, u2, 'tool_call', 'call_2', 'read_file', '{"path":"keep.txt"}', '{}', '2026-12-20 10:05:01');
  part.run(cid, u2, 'tool_result', 'call_2', 'read_file', '不要进入分支', '{}', '2026-12-20 10:05:02');

  db.prepare("INSERT INTO tasks (chat_id, content, status, error_summary, seq) VALUES (?, '第一步', 'done', '', 1)").run(cid);
  db.prepare("INSERT INTO tasks (chat_id, content, status, error_summary, seq) VALUES (?, '第二步', 'doing', '', 2)").run(cid);
  db.prepare('INSERT INTO usage_log (chat_id, project_id, model_row_id, prompt_tokens, completion_tokens) VALUES (?, ?, ?, 100, 20)').run(cid, projectId, modelId);

  return { cid, oldUser, u1, a1, u2 };
}

describe('POST /ai/chats/:id/branch', () => {
  it('复制已完成历史、工具部件、任务与配置；同一项目/工作目录，不复制文件，不共享后续改动', async () => {
    const { cid, u1, a1, u2 } = seedSourceChat('讨论方案');
    const sourceUuid = db.prepare('SELECT uuid FROM ai_chats WHERE id = ?').get(cid).uuid;
    const beforeFiles = fs.readdirSync(projectDir).sort();
    const beforeStat = fs.statSync(path.join(projectDir, 'keep.txt')).mtimeMs;

    const r = await call(`/api/ai/chats/${cid}/branch`, 'POST');
    expect(r.status).toBe(200);
    const data = r.body.data;
    expect(data).toMatchObject({
      title: '讨论方案_副本',
      project_id: projectId,
      cwd: projectDir,
      model_row_id: modelId,
      source_chat_id: cid,
      pinned: 0,
      message_count: 4,
      parts_count: 3,
      task_count: 2,
    });
    expect(data.id).not.toBe(cid);
    expect(data.uuid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(data.uuid).not.toBe(sourceUuid);

    const newId = data.id;
    const branch = db.prepare('SELECT * FROM ai_chats WHERE id = ?').get(newId);
    const src = db.prepare('SELECT * FROM ai_chats WHERE id = ?').get(cid);
    expect(branch).toMatchObject({
      title: '讨论方案_副本',
      title_named: 1,
      project_id: projectId,
      cwd: projectDir,
      model_row_id: modelId,
      plan_mode: 1,
      context_limit: 200000,
      summary: '早先的压缩摘要',
      temperature: 0.3,
      frequency_penalty: 0.1,
      presence_penalty: 0.2,
      search_enabled: 1,
      search_strategy: 'turbo',
      thinking_level: 'high',
      censored_words: '保密词',
      approval_mode: 'strict',
      loaded_skills: '["skill-a"]',
      agent_mode: 1,
      readonly: 0,
      pinned: 0,
      insert_buffer: '[]',
      ctx_anchor_tokens: 0,
      ctx_anchor_body: 0,
      ctx_anchor_msg_id: 0,
      ctx_high_water_tokens: 0,
      ctx_overhead_tokens: 0,
      ctx_overhead_real: 0,
    });
    // 非锚点的上下文估算可继承；原会话本身不能被分支改动。
    expect(branch.ctx_overhead_est).toBe(4100);
    expect(src.title).toBe('讨论方案');
    expect(src.insert_buffer).toBe('["待注入原会话"]');
    expect(src.ctx_anchor_tokens).toBe(1234);

    const msgs = db.prepare('SELECT * FROM ai_chat_messages WHERE chat_id = ? ORDER BY id ASC').all(newId);
    expect(msgs.map((m) => [m.role, m.content])).toEqual([
      ['user', '更早的问题'],
      ['assistant', '更早的回答'],
      ['user', '检查一下项目目录'],
      ['assistant', '检查完了'],
    ]);
    expect(msgs.every((m) => m.id !== u1 && m.id !== a1 && m.id !== u2)).toBe(true);
    expect(msgs[0].archived).toBe(1);
    expect(msgs[2].created_at).toBe('2026-12-20 10:00:00');
    expect(msgs[3]).toMatchObject({
      reasoning: '先看看文件',
      unfinished: 0,
      model_row_id: modelId,
      prompt_bypass: 1,
      work_ms: 1234,
      turn_context_json: JSON.stringify({ kind: 'direct' }),
    });
    expect(JSON.parse(msgs[3].steps_json)[0]).not.toHaveProperty('undo_id');
    expect(JSON.parse(msgs[3].steps_json)[1]).toMatchObject({ name: 'write_file', path: 'keep.txt' });
    // steps 除 undo_id 外保持展示内容，并且解析后的对象不共享引用/字符串独立
    expect(JSON.parse(msgs[3].usage_json)).toEqual({ prompt_tokens: 100, completion_tokens: 20 });

    const parts = db.prepare('SELECT * FROM ai_chat_parts WHERE chat_id = ? ORDER BY id ASC').all(newId);
    expect(parts.map((p) => [p.kind, p.call_id, p.name, p.payload])).toEqual([
      ['text', '', '', '我先看看'],
      ['tool_call', 'call_1', 'list_dir', '{"path":"."}'],
      ['tool_result', 'call_1', 'list_dir', 'keep.txt'],
    ]);
    expect(parts.every((p) => p.turn_id === msgs[2].id)).toBe(true);
    expect(parts.some((p) => p.call_id === 'call_2')).toBe(false);

    const tasks = db.prepare('SELECT content, status, seq FROM tasks WHERE chat_id = ? ORDER BY seq').all(newId);
    expect(tasks).toEqual([
      { content: '第一步', status: 'done', seq: 1 },
      { content: '第二步', status: 'doing', seq: 2 },
    ]);

    // 不复制项目文件，也不把原会话的用量流水算到分支头上。
    expect(fs.readdirSync(projectDir).sort()).toEqual(beforeFiles);
    expect(fs.statSync(path.join(projectDir, 'keep.txt')).mtimeMs).toBe(beforeStat);
    expect(fs.readFileSync(path.join(projectDir, 'keep.txt'), 'utf8')).toBe('不要把项目文件复制一份');
    expect(db.prepare('SELECT COUNT(*) AS n FROM usage_log WHERE chat_id = ?').get(newId).n).toBe(0);

    // 分支打开后能完整读回消息与任务（GET /chats/:id）
    const detail = await call(`/api/ai/chats/${newId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.data.messages.map((m) => m.content)).toEqual(['更早的问题', '更早的回答', '检查一下项目目录', '检查完了']);
    expect(detail.body.data.tasks).toHaveLength(2);
    expect(detail.body.data.chat.title).toBe('讨论方案_副本');

    // 双向独立：改分支标题、给分支加消息，都不改原会话；删原会话后分支仍完整。
    await call(`/api/ai/chats/${newId}/settings`, 'PATCH', { title: '分支改名' });
    db.prepare("INSERT INTO ai_chat_messages (chat_id, role, content) VALUES (?, 'user', '分支里继续问')").run(newId);
    expect(db.prepare('SELECT title FROM ai_chats WHERE id = ?').get(cid).title).toBe('讨论方案');
    expect(db.prepare('SELECT content FROM ai_chat_messages WHERE chat_id = ? ORDER BY id DESC LIMIT 1').get(cid).content).toBe('这条还没跑完');

    const del = await call(`/api/ai/chats/${cid}`, 'DELETE');
    expect(del.status).toBe(200);
    expect(db.prepare('SELECT 1 FROM ai_chats WHERE id = ?').get(cid)).toBeUndefined();
    expect(db.prepare('SELECT COUNT(*) AS n FROM ai_chat_messages WHERE chat_id = ?').get(newId).n).toBe(5);
    expect(db.prepare('SELECT COUNT(*) AS n FROM ai_chat_parts WHERE chat_id = ?').get(newId).n).toBe(3);
    expect((await call(`/api/ai/chats/${newId}`)).status).toBe(200);
  });

  it('同名分支自动递增；没有已完成轮次时 409；不存在的会话 404', async () => {
    const { cid } = seedSourceChat('重复分支');
    const one = await call(`/api/ai/chats/${cid}/branch`, 'POST');
    const two = await call(`/api/ai/chats/${cid}/branch`, 'POST');
    expect(one.status).toBe(200);
    expect(two.status).toBe(200);
    expect(one.body.data.title).toBe('重复分支_副本');
    expect(two.body.data.title).toBe('重复分支_副本2');

    // 从分支再分支：以分支自身标题追加后缀。
    const nested = await call(`/api/ai/chats/${one.body.data.id}/branch`, 'POST');
    expect(nested.status).toBe(200);
    expect(nested.body.data.title).toBe('重复分支_副本_副本');
    expect(nested.body.data.message_count).toBe(4);

    const emptyId = Number(db.prepare("INSERT INTO ai_chats (user_id, title) VALUES (1, '空会话')").run().lastInsertRowid);
    const uOnly = Number(db.prepare("INSERT INTO ai_chat_messages (chat_id, role, content) VALUES (? , 'user', '只发了一句')").run(emptyId).lastInsertRowid);
    db.prepare("INSERT INTO ai_chat_parts (chat_id, turn_id, kind, payload) VALUES (?, ?, 'text', '中间')").run(emptyId, uOnly);
    const beforeCount = db.prepare('SELECT COUNT(*) AS n FROM ai_chats').get().n;
    const fail = await call(`/api/ai/chats/${emptyId}/branch`, 'POST');
    expect(fail.status).toBe(409);
    expect(fail.body.message).toContain('还没有完成的一轮');
    expect(db.prepare('SELECT COUNT(*) AS n FROM ai_chats').get().n).toBe(beforeCount);

    expect((await call('/api/ai/chats/999999/branch', 'POST')).status).toBe(404);
    expect((await call('/api/ai/chats/abc/branch', 'POST')).status).toBe(400);
  });

  it('也支持用会话 UUID 发起分支', async () => {
    const { cid } = seedSourceChat('UUID 分支');
    const uuid = db.prepare('SELECT uuid FROM ai_chats WHERE id = ?').get(cid).uuid;
    const r = await call(`/api/ai/chats/${uuid}/branch`, 'POST');
    expect(r.status).toBe(200);
    expect(r.body.data.title).toBe('UUID 分支_副本');
    expect(r.body.data.source_chat_id).toBe(cid);
  });
});
