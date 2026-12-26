/** 每日一言设置（默认/清洗/清空/上限）与待插入插话列表（编辑、排序、新增、删除共用的整体保存接口）。 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-daily-insert-'));
const DATA = path.join(T, 'data');
fs.mkdirSync(DATA, { recursive: true });
process.env.KH_DATA_DIR = DATA;
let server, base, db, THINKING_LINES;

beforeAll(async () => {
  THINKING_LINES = require('../data/thinking-lines').THINKING_LINES;
  const database = require('../database');
  database.initDatabase();
  db = database.db;
  const app = express();
  app.use(express.json());
  app.use('/api/settings', require('../routes/settings'));
  app.use('/api/ai', require('../routes/ai'));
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
  let json = null;
  try { json = await resp.json(); } catch (e) { /* ignore */ }
  return { status: resp.status, body: json };
};

describe('每日一言设置 thinking_lines', () => {
  it('默认沿用原有的随机句子（一行一条）', async () => {
    const r = await call('/api/settings');
    expect(r.status).toBe(200);
    expect(r.body.data.thinking_lines).toBe(THINKING_LINES.join('\n'));
    expect(THINKING_LINES.length).toBeGreaterThan(50);
  });

  it('保存时整理为一行一条，允许增删与清空', async () => {
    let r = await call('/api/settings', 'PUT', { thinking_lines: '  第一句  \r\n\r\n第二句\n   \n第三句' });
    expect(r.status).toBe(200);
    r = await call('/api/settings');
    expect(r.body.data.thinking_lines).toBe('第一句\n第二句\n第三句');
    r = await call('/api/settings', 'PUT', { thinking_lines: '' });
    expect(r.status).toBe(200);
    r = await call('/api/settings');
    expect(r.body.data.thinking_lines).toBe('');
  });

  it('超过 500 行或 2 万字拒绝保存', async () => {
    expect((await call('/api/settings', 'PUT', { thinking_lines: Array.from({ length: 501 }, (_, i) => `第${i}条`).join('\n') })).status).toBe(400);
    expect((await call('/api/settings', 'PUT', { thinking_lines: '字'.repeat(20001) })).status).toBe(400);
  });
});

describe('待插入插话整体保存 PUT /ai/chats/:id/insert', () => {
  it('可新增、修改内容、调整顺序、单条删除并读回', async () => {
    const chatId = Number(db.prepare("INSERT INTO ai_chats (user_id, title) VALUES (1, '插话会话')").run().lastInsertRowid);
    let r = await call(`/api/ai/chats/${chatId}/insert`, 'PUT', { items: ['第一条', '第二条', '第三条'] });
    expect(r.status).toBe(200);
    expect(r.body.data.items).toEqual(['第一条', '第二条', '第三条']);

    r = await call(`/api/ai/chats/${chatId}/insert`, 'PUT', { items: ['改后的第一条', '第三条', '第二条'] });
    expect(r.status).toBe(200);
    r = await call(`/api/ai/chats/${chatId}/insert`);
    expect(r.body.data.items).toEqual(['改后的第一条', '第三条', '第二条']);

    r = await call(`/api/ai/chats/${chatId}/insert/1`, 'DELETE');
    expect(r.status).toBe(200);
    expect(r.body.data.items).toEqual(['改后的第一条', '第二条']);

    r = await call(`/api/ai/chats/${chatId}/insert`, 'PUT', { items: [] });
    expect(r.status).toBe(200);
    expect(r.body.data.items).toEqual([]);
  });

  it('拒绝空内容、超过 20 条、超过 2 万字与非法 id', async () => {
    const chatId = Number(db.prepare("INSERT INTO ai_chats (user_id, title) VALUES (1, '插话会话2')").run().lastInsertRowid);
    expect((await call(`/api/ai/chats/${chatId}/insert`, 'PUT', { items: ['正常', '   '] })).status).toBe(400);
    expect((await call(`/api/ai/chats/${chatId}/insert`, 'PUT', { items: Array.from({ length: 21 }, (_, i) => `第${i}条`) })).status).toBe(400);
    expect((await call(`/api/ai/chats/${chatId}/insert`, 'PUT', { items: ['字'.repeat(20001)] })).status).toBe(400);
    expect((await call('/api/ai/chats/abc/insert', 'PUT', { items: [] })).status).toBe(400);
  });

  it('没有进行中回合时 interject 返回 active:false 并带回当前插话列表，不残留刚加的那条', async () => {
    const chatId = Number(db.prepare("INSERT INTO ai_chats (user_id, title) VALUES (1, '插话会话3')").run().lastInsertRowid);
    await call(`/api/ai/chats/${chatId}/insert`, 'PUT', { items: ['原有'] });
    const r = await call(`/api/ai/chats/${chatId}/interject`, 'POST', { text: '刚加但没回合' });
    expect(r.status).toBe(200);
    expect(r.body.data).toEqual({ active: false, items: ['原有'] });
  });
});
