/** 会话/项目置顶持久化与繁忙时快捷键设置（真实 HTTP）。 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-pin-busy-'));
process.env.KH_DATA_DIR = path.join(T, 'data');
fs.mkdirSync(process.env.KH_DATA_DIR, { recursive: true });
let server, base, db;

beforeAll(async () => {
  const database = require('../database');
  database.initDatabase();
  db = database.db;
  const app = express();
  app.use(express.json());
  app.use('/api/ai', require('../routes/ai'));
  app.use('/api/settings', require('../routes/settings'));
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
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

describe('项目与会话置顶持久化', () => {
  it('会话置顶写入 ai_chats.pinned，列表与详情都带回；可取消', async () => {
    const chatId = Number(db.prepare("INSERT INTO ai_chats (user_id, title, uuid) VALUES (1, '置顶会话', '11111111-1111-4111-8111-111111111111')").run().lastInsertRowid);
    const projectId = Number(db.prepare("INSERT INTO projects (name, root_path) VALUES ('置顶项目', ?)").run(T).lastInsertRowid);
    db.prepare('UPDATE ai_chats SET project_id = ? WHERE id = ?').run(projectId, chatId);
    const pin = await call(`/api/ai/chats/${chatId}/settings`, 'PATCH', { pinned: 1 });
    expect(pin.status).toBe(200);
    expect(db.prepare('SELECT pinned FROM ai_chats WHERE id = ?').get(chatId).pinned).toBe(1);
    let list = await call('/api/ai/chats?lean=1');
    expect(list.body.data.find((c) => c.id === chatId)).toMatchObject({ pinned: 1, uuid: '11111111-1111-4111-8111-111111111111' });
    let detail = await call(`/api/ai/chats/${chatId}`);
    expect(detail.body.data.chat.pinned).toBe(1);
    await call(`/api/ai/chats/${chatId}/settings`, 'PATCH', { pinned: 0 });
    list = await call('/api/ai/chats?lean=1');
    expect(list.body.data.find((c) => c.id === chatId).pinned).toBe(0);
  });

  it('项目置顶写入 projects.pinned 并回读，可取消；不存在 404', async () => {
    const projectId = Number(db.prepare("INSERT INTO projects (name, root_path) VALUES ('项目A', ?)").run(T).lastInsertRowid);
    const r = await call(`/api/ai/projects/${projectId}/pin`, 'POST', { pinned: 1 });
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ id: projectId, pinned: 1 });
    let list = await call('/api/ai/projects');
    expect(list.body.data.find((p) => p.id === projectId).pinned).toBe(1);
    await call(`/api/ai/projects/${projectId}/pin`, 'POST', { pinned: 0 });
    list = await call('/api/ai/projects');
    expect(list.body.data.find((p) => p.id === projectId).pinned).toBe(0);
    expect((await call('/api/ai/projects/999999/pin', 'POST', { pinned: 1 })).status).toBe(404);
  });
});

describe('繁忙时发送行为快捷键设置', () => {
  it('默认 enter（加入队列），可为 ctrl-enter，非法值拒绝', async () => {
    let r = await call('/api/settings');
    expect(r.body.data.busy_queue_shortcut).toBe('enter');
    expect((await call('/api/settings', 'PUT', { busy_queue_shortcut: 'ctrl-enter' })).status).toBe(200);
    r = await call('/api/settings');
    expect(r.body.data.busy_queue_shortcut).toBe('ctrl-enter');
    expect((await call('/api/settings', 'PUT', { busy_queue_shortcut: 'enter' })).status).toBe(200);
    expect((await call('/api/settings', 'PUT', { busy_queue_shortcut: 'meta-enter' })).status).toBe(400);
    expect((await call('/api/settings', 'PUT', { busy_queue_shortcut: '' })).status).toBe(400);
  });
});
