/** 快速定位条全量轮次索引接口（真实 HTTP）：配对口径、短片段、排除子智能体、404/400。 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-chat-turns-'));
const DATA = path.join(T, 'data');
fs.mkdirSync(DATA, { recursive: true });
process.env.KH_DATA_DIR = DATA;

let server;
let base;
let db;

beforeAll(async () => {
  const database = require('../database');
  database.initDatabase();
  db = database.db;
  const routes = require('../routes/ai');
  const app = express();
  app.use(express.json());
  app.use('/api/ai', routes);
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});
afterAll(async () => {
  try { server.close(); } catch (e) { /* 已关 */ }
  try { db.close(); } catch (e) { /* 已关 */ }
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* 留给系统清 */ }
});

const get = async (p) => {
  const resp = await fetch(base + p);
  let body = null;
  try { body = await resp.json(); } catch (e) { /* ignore */ }
  return { status: resp.status, body };
};

describe('GET /ai/chats/:id/turns', () => {
  it('按 user + 紧随 assistant 配对，长片段裁剪；连续提问前一条给省略号；排除子智能体', async () => {
    const chatId = Number(db.prepare("INSERT INTO ai_chats (user_id, title) VALUES (1, '长会话')").run().lastInsertRowid);
    const add = db.prepare('INSERT INTO ai_chat_messages (chat_id, role, content, speaker) VALUES (?,?,?,?)');
    const u1 = Number(add.run(chatId, 'user', '  问题一\n带换行  ', '').lastInsertRowid);
    add.run(chatId, 'assistant', '回答一', '');
    const u2 = Number(add.run(chatId, 'user', '很长的'.repeat(20), '').lastInsertRowid);
    add.run(chatId, 'assistant', '很长的回答'.repeat(20), '');
    const u3 = Number(add.run(chatId, 'user', '连续提问一', '').lastInsertRowid);
    const u4 = Number(add.run(chatId, 'user', '连续提问二', '').lastInsertRowid);
    add.run(chatId, 'assistant', '回答二', '');
    // 子智能体旧消息（role=user, speaker=subagent）不应出现在定位条里
    add.run(chatId, 'user', '子智能体结论', 'subagent');
    add.run(chatId, 'assistant', '子智能体回答', 'subagent');
    const u5 = Number(add.run(chatId, 'user', '最终问题', '').lastInsertRowid);
    add.run(chatId, 'assistant', '最终回答', '');

    const r = await get(`/api/ai/chats/${chatId}/turns`);
    expect(r.status).toBe(200);
    const turns = r.body.data.turns;
    expect(turns.map((t) => t.id)).toEqual([u1, u2, u3, u4, u5]);
    expect(turns[0]).toEqual({ id: u1, q: '问题一 带换行', a: '回答一' });
    expect(turns[1].q.length).toBeLessThanOrEqual(49);
    expect(turns[1].q.endsWith('…')).toBe(true);
    expect(turns[1].a.length).toBeLessThanOrEqual(65);
    expect(turns[1].a.endsWith('…')).toBe(true);
    expect(turns[2]).toEqual({ id: u3, q: '连续提问一', a: '…' });
    expect(turns[3]).toEqual({ id: u4, q: '连续提问二', a: '回答二' });
    expect(turns[4]).toEqual({ id: u5, q: '最终问题', a: '最终回答' });
  });

  it('不存在的会话 404、非法 id 400', async () => {
    expect((await get('/api/ai/chats/999999/turns')).status).toBe(404);
    expect((await get('/api/ai/chats/abc/turns')).status).toBe(400);
  });
});
