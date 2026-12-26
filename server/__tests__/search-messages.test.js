/** 历史搜索接口（Ctrl+F）与「展示后台审批弹窗」设置。 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-search-msg-'));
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
const get = async (p) => {
  const resp = await fetch(base + p);
  return { status: resp.status, body: await resp.json() };
};

describe('GET /ai/search/messages', () => {
  it('跨会话搜索用户和 AI 正文，返回高亮片段、会话标题、角色与时间；排除子智能体', async () => {
    const c1 = Number(db.prepare("INSERT INTO ai_chats (user_id, title) VALUES (1, '代理配置会话')").run().lastInsertRowid);
    const c2 = Number(db.prepare("INSERT INTO ai_chats (user_id, title) VALUES (1, '皮肤制作会话')").run().lastInsertRowid);
    const add = db.prepare('INSERT INTO ai_chat_messages (chat_id, role, content, speaker, created_at) VALUES (?,?,?,?,?)');
    const m1 = Number(add.run(c1, 'user', '如何配置代理服务器？', '', '2026-12-20 10:00:00').lastInsertRowid);
    add.run(c1, 'assistant', '请到 设置 → 网络 配置全局代理服务器。', '', '2026-12-20 10:00:05');
    const m2 = Number(add.run(c2, 'assistant', '先执行命令，再检查 ' + '很长的前缀'.repeat(30) + '代理服务器相关日志' + '很长的后缀'.repeat(30), '', '2026-12-21 11:00:00').lastInsertRowid);
    add.run(c2, 'user', '代理服务器 但这是子智能体', 'subagent', '2026-12-22 11:00:00');
    const c3 = Number(db.prepare("INSERT INTO ai_chats (user_id, title) VALUES (2, '其他用户')").run().lastInsertRowid);
    add.run(c3, 'user', '代理服务器 其他用户不可见', '', '2026-12-22 12:00:00');

    const r = await get(`/api/ai/search/messages?q=${encodeURIComponent('代理服务器')}`);
    expect(r.status).toBe(200);
    expect(r.body.data.query).toBe('代理服务器');
    const items = r.body.data.items;
    expect(items.map((x) => x.message_id)).toEqual([m2, 2, m1]);
    expect(items[0]).toMatchObject({ chat_id: c2, role: 'assistant', chat_title: '皮肤制作会话', project_id: null });
    expect(items[0].snippet).toContain('代理服务器相关日志');
    expect(items[0].snippet.startsWith('…')).toBe(true);
    expect(items[0].snippet.endsWith('…')).toBe(true);
    expect(items[1]).toMatchObject({ chat_id: c1, role: 'assistant', chat_title: '代理配置会话' });
    expect(items[1].snippet).toContain('配置全局代理服务器');
    expect(items[2]).toMatchObject({ chat_id: c1, role: 'user', chat_title: '代理配置会话' });
    expect(items[2].snippet).toContain('如何配置代理服务器');
    expect(items[2].created_at).toBe('2026-12-20 10:00:00');
  });

  it('空查询返回空数组；超长查询 400；limit 生效；百分号按普通字符搜索', async () => {
    expect((await get('/api/ai/search/messages?q=')).body.data.items).toEqual([]);
    expect((await get('/api/ai/search/messages?q=%20%20')).body.data.items).toEqual([]);
    expect((await get(`/api/ai/search/messages?q=${'字'.repeat(201)}`)).status).toBe(400);
    const c = Number(db.prepare("INSERT INTO ai_chats (user_id, title) VALUES (1, '特殊字符')").run().lastInsertRowid);
    db.prepare("INSERT INTO ai_chat_messages (chat_id, role, content) VALUES (?, 'user', '折扣 100% 完成')").run(c);
    const pct = await get(`/api/ai/search/messages?q=${encodeURIComponent('100%')}`);
    expect(pct.body.data.items).toHaveLength(1);
    const limited = await get(`/api/ai/search/messages?q=${encodeURIComponent('代理服务器')}&limit=1`);
    expect(limited.body.data.items).toHaveLength(1);
  });
});

describe('设置：展示后台审批弹窗', () => {
  it('默认开启，可关闭/开启，非法值拒绝', async () => {
    let r = await get('/api/settings');
    expect(r.body.data.show_background_approval).toBe('1');
    expect((await call('/api/settings', 'PUT', { show_background_approval: '0' })).status).toBe(200);
    r = await get('/api/settings');
    expect(r.body.data.show_background_approval).toBe('0');
    expect((await call('/api/settings', 'PUT', { show_background_approval: '1' })).status).toBe(200);
    expect((await call('/api/settings', 'PUT', { show_background_approval: 'maybe' })).status).toBe(400);
  });
});
