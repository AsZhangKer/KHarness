import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'module';

const nodeRequire = createRequire(import.meta.url);
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-sched-chat-'));
process.env.KH_DATA_DIR = path.join(T, 'data');
fs.mkdirSync(process.env.KH_DATA_DIR, { recursive: true });

let db; let mock; let scheduler; let payloads = []; let chatId;
const sse = (res, obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`);

beforeAll(async () => {
  const database = nodeRequire('../database');
  database.initDatabase();
  db = database.db;
  const p = db.prepare("INSERT INTO ai_providers (name, base_url, api_key) VALUES ('M', 'http://127.0.0.1/v1', 'k')").run();
  const mA = db.prepare("INSERT INTO ai_models (provider_id, model_id, display_name) VALUES (?, 'task-model', 'TaskModel')").run(p.lastInsertRowid).lastInsertRowid;
  const mB = db.prepare("INSERT INTO ai_models (provider_id, model_id, display_name) VALUES (?, 'chat-model', 'ChatModel')").run(p.lastInsertRowid).lastInsertRowid;
  chatId = Number(db.prepare("INSERT INTO ai_chats (user_id, model_row_id, title, thinking_level) VALUES (1, ?, '已有项目会话', 'high')").run(mB).lastInsertRowid);
  const pid = Number(db.prepare("INSERT INTO projects (name, root_path) VALUES ('P', ?)").run(T).lastInsertRowid);
  db.prepare('UPDATE ai_chats SET project_id = ? WHERE id = ?').run(pid, chatId);
  mock = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      payloads.push(JSON.parse(body || '{}'));
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      sse(res, { t: 'chat', chat_id: chatId, title: '已有项目会话' });
      sse(res, { t: 'delta', text: '执行器会话完成' });
      sse(res, { t: 'done' });
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  scheduler = nodeRequire('../utils/scheduler');
  scheduler.start({ port: mock.address().port, host: '127.0.0.1' });
});

afterAll(() => {
  try { scheduler?.stop(); } catch { /* ignore */ }
  try { mock?.close(); } catch { /* ignore */ }
  try { db?.close(); } catch { /* ignore */ }
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 2, retryDelay: 50 }); } catch { /* ignore */ }
});

describe('定时任务指定执行器会话', () => {
  it('关闭新聊天时，使用选定会话的模型、强度与会话 ID，而不是任务里的模型字段', async () => {
    const models = db.prepare('SELECT id, model_id FROM ai_models ORDER BY id').all();
    const d = nodeRequire('../database');
    const taskModel = models.find((m) => m.model_id === 'task-model').id;
    const tid = db.prepare(`INSERT INTO scheduled_tasks
      (name, prompt, schedule_type, time_of_day, weekday, exec_mode, target_chat_id, model_id, thinking_level, new_chat, notify, enabled, next_run_at)
      VALUES ('用会话跑', '用会话跑', 'daily', '09:00', 1, 'existing', ?, ?, 'low', 0, 'none', 1, ?)`)
      .run(chatId, taskModel, Date.now() - 1000).lastInsertRowid;
    const r = await scheduler.runTask(tid, { source: 'manual' });
    expect(r.ok).toBe(true);
    expect(r.chat_id).toBe(chatId);
    expect(payloads.length).toBe(1);
    const p = payloads[0];
    expect(Number(p.chat_id)).toBe(chatId);
    expect(p.model_row_id).toBe(models.find((m) => m.model_id === 'chat-model').id);
    expect(p.thinking_level).toBe('high');
    expect(p).not.toHaveProperty('approval_mode');
    const row = db.prepare('SELECT * FROM scheduled_tasks WHERE id = ?').get(Number(tid));
    expect(row.last_status).toBe('ok');
    expect(Number(row.last_chat_id)).toBe(chatId);
  });

  it('新建会话并复用：首次新建会话并带上工作区，后续复用上次会话', async () => {
    const pid = db.prepare("SELECT id FROM projects WHERE name = 'P'").get().id;
    const modelId = db.prepare("SELECT id FROM ai_models WHERE model_id = 'task-model'").get().id;
    const tid = db.prepare(`INSERT INTO scheduled_tasks
      (name, prompt, schedule_type, time_of_day, weekday, exec_mode, project_id, model_id, thinking_level, new_chat, notify, enabled, next_run_at)
      VALUES ('复用会话', '复用会话内容', 'daily', '09:00', 1, 'new_reuse', ?, ?, 'medium', 1, 'none', 1, ?)`)
      .run(pid, modelId, Date.now() - 1000).lastInsertRowid;
    const n0 = payloads.length;
    expect((await scheduler.runTask(tid, { source: 'manual' })).ok).toBe(true);
    expect((await scheduler.runTask(tid, { source: 'manual' })).ok).toBe(true);
    const p1 = payloads[n0];
    const p2 = payloads[n0 + 1];
    expect(Number(p1.project_id)).toBe(pid);
    expect(p1.chat_id).toBeUndefined();
    expect(Number(p2.chat_id)).toBe(chatId);
    expect(p2.project_id).toBeUndefined();
  });

  it('远程项目：新聊天任务把远程 project_id 传给聊天接口', async () => {
    const hostId = Number(db.prepare("INSERT INTO ai_remote_hosts (name, host, port, username, auth, secret) VALUES ('远端', '203.0.113.9', 22, 'dev', 'password', 'x')").run().lastInsertRowid);
    const rpid = Number(db.prepare("INSERT INTO projects (name, root_path, remote_id) VALUES ('远程项目', '/srv/remote', ?)").run(hostId).lastInsertRowid);
    const modelId = db.prepare("SELECT id FROM ai_models WHERE model_id = 'task-model'").get().id;
    const tid = db.prepare(`INSERT INTO scheduled_tasks
      (name, prompt, schedule_type, time_of_day, weekday, exec_mode, project_id, model_id, thinking_level, new_chat, notify, enabled, next_run_at)
      VALUES ('远程工作区', '在远端干活', 'daily', '09:00', 1, 'new_each', ?, ?, 'medium', 1, 'none', 1, ?)`)
      .run(rpid, modelId, Date.now() - 1000).lastInsertRowid;
    const n0 = payloads.length;
    expect((await scheduler.runTask(tid, { source: 'manual' })).ok).toBe(true);
    const p = payloads[n0];
    expect(Number(p.project_id)).toBe(rpid);
    expect(p.chat_id).toBeUndefined();
  });

  it('关闭新聊天但未指定执行器会话时明确报错', async () => {
    const d = nodeRequire('../database');
    const modelId = db.prepare("SELECT id FROM ai_models WHERE model_id = 'task-model'").get().id;
    const tid = db.prepare(`INSERT INTO scheduled_tasks
      (name, prompt, schedule_type, time_of_day, weekday, exec_mode, model_id, thinking_level, new_chat, notify, enabled, next_run_at)
      VALUES ('没选会话', '没选会话', 'daily', '09:00', 1, 'existing', ?, 'low', 0, 'none', 1, ?)`)
      .run(modelId, Date.now() - 1000).lastInsertRowid;
    const r = await scheduler.runTask(tid, { source: 'manual' });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('未指定执行器会话');
  });
});
