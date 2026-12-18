/**
 * 撤回 / 上下文修复这两条路由的**真实 HTTP 冒烟**。
 *
 * 起因（2026-12-02 线上）：撤回事务改造把 `const del` 的声明删了，后面 3 处 `del.changes`
 * 还在 —— 撤回必 500（ReferenceError），而且是在**删除已执行之后**才炸，响应红的、
 * 消息没了、手机端广播也没发出去。这类「删了声明留了引用」的错，语法检查抓不到、
 * 单测没覆盖到路由就抓不到 —— 所以这里直接把路由挂上 express 打真请求。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createRequire } from 'module';

const nodeRequire = createRequire(import.meta.url);

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-retract-'));
const DATA = path.join(T, 'data');
fs.mkdirSync(DATA, { recursive: true });
process.env.KH_DATA_DIR = DATA;

let app;
let server;
let baseUrl;
let db;

const post = (p, body) => new Promise((resolve, reject) => {
  const data = JSON.stringify(body || {});
  const req = http.request(`${baseUrl}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } }, (res) => {
    let s = '';
    res.on('data', (d) => { s += d; });
    res.on('end', () => resolve({ status: res.statusCode, body: s }));
  });
  req.on('error', reject);
  req.write(data);
  req.end();
});
const get = (p) => new Promise((resolve, reject) => {
  http.get(`${baseUrl}${p}`, (res) => {
    let s = '';
    res.on('data', (d) => { s += d; });
    res.on('end', () => resolve({ status: res.statusCode, body: s }));
  }).on('error', reject);
});

beforeAll(async () => {
  const database = nodeRequire('../database');
  database.initDatabase();
  db = database.db;
  const routes = nodeRequire('../routes/ai');
  app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use('/api/ai', routes);
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  try { server.close(); } catch (e) { /* 已关 */ }
  try { db.close(); } catch (e) { /* 已关 */ }
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* 留给系统清 */ }
});

describe('撤回路由（真请求）', () => {
  it('撤回返回 200 且带删除条数，消息真的没了', async () => {
    const c = Number(db.prepare("INSERT INTO ai_chats (user_id, title) VALUES (1, 't')").run().lastInsertRowid);
    const m1 = Number(db.prepare("INSERT INTO ai_chat_messages (chat_id, role, content) VALUES (?, 'user', '问')").run(c).lastInsertRowid);
    db.prepare("INSERT INTO ai_chat_messages (chat_id, role, content) VALUES (?, 'assistant', '答')").run(c);
    db.prepare("INSERT INTO ai_chat_parts (chat_id, turn_id, kind, payload) VALUES (?, ?, 'text', '中间正文')").run(c, m1);

    const r = await post('/api/ai/chat/retract', { chat_id: c, message_id: m1 });
    expect(r.status).toBe(200);
    const j = JSON.parse(r.body);
    expect(j.data.deleted).toBeGreaterThanOrEqual(2);
    const left = db.prepare('SELECT COUNT(*) AS n FROM ai_chat_messages WHERE chat_id = ?').get(c).n;
    expect(left).toBe(0);
    const partsLeft = db.prepare('SELECT COUNT(*) AS n FROM ai_chat_parts WHERE chat_id = ?').get(c).n;
    expect(partsLeft).toBe(0);
  });

  it('撤回不存在的消息返回 404，而不是 500（防 ReferenceError 回归）', async () => {
    const c = Number(db.prepare("INSERT INTO ai_chats (user_id, title) VALUES (1, 't2')").run().lastInsertRowid);
    const r = await post('/api/ai/chat/retract', { chat_id: c, message_id: 99999 });
    expect(r.status).toBe(404);
  });
});

describe('上下文体检 / 修复路由（真请求）', () => {
  it('体检返回计数与发现，修复 restore 清摘要并取消归档', async () => {
    const c = Number(db.prepare("INSERT INTO ai_chats (user_id, title, summary) VALUES (1, 't3', '半截摘要')").run().lastInsertRowid);
    db.prepare("INSERT INTO ai_chat_messages (chat_id, role, content, archived) VALUES (?, 'user', '旧', 1)").run(c);
    db.prepare("INSERT INTO ai_chat_messages (chat_id, role, content) VALUES (?, 'user', '新')").run(c);

    const h = await get(`/api/ai/chat/context/health?chat_id=${c}`);
    expect(h.status).toBe(200);
    const hd = JSON.parse(h.body).data;
    expect(hd.archived).toBe(1);
    expect(hd.findings.some((f) => f.type === 'summary-overlap')).toBe(true);

    const r = await post('/api/ai/chat/context/repair', { chat_id: c, mode: 'restore' });
    expect(r.status).toBe(200);
    const after = db.prepare('SELECT COALESCE(archived,0) a FROM ai_chat_messages WHERE chat_id = ?').all(c);
    expect(after.every((x) => x.a === 0)).toBe(true);
    expect(db.prepare('SELECT summary FROM ai_chats WHERE id = ?').get(c).summary).toBe('');
  });
});
