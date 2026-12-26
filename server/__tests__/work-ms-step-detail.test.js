/** 工作步骤详细程度设置 + 工作耗时 work_ms 后端记录（供完全折叠完成后显示用时）。 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-step-detail-'));
const DATA = path.join(T, 'data');
fs.mkdirSync(DATA, { recursive: true });
process.env.KH_DATA_DIR = DATA;
let server, base, db;

beforeAll(async () => {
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
  let data = null;
  try { data = await resp.json(); } catch (e) { /* ignore */ }
  return { status: resp.status, body: data };
};

describe('工作步骤详细程度 step_detail_level', () => {
  it('默认 full，可保存 compact/minimal；非法值 400', async () => {
    let r = await call('/api/settings');
    expect(r.body.data.step_detail_level).toBe('full');
    for (const v of ['compact', 'minimal', 'full']) {
      expect((await call('/api/settings', 'PUT', { step_detail_level: v })).status).toBe(200);
      r = await call('/api/settings');
      expect(r.body.data.step_detail_level).toBe(v);
    }
    expect((await call('/api/settings', 'PUT', { step_detail_level: 'hidden' })).status).toBe(400);
    expect((await call('/api/settings', 'PUT', { step_detail_level: '' })).status).toBe(400);
  });
});

describe('work_ms：工作耗时随 assistant 消息入库并读回', () => {
  it('老库增量列存在；GET /chats/:id 的消息带回 work_ms', async () => {
    expect(db.prepare('PRAGMA table_info(ai_chat_messages)').all().map((c) => c.name)).toContain('work_ms');
    const chatId = Number(db.prepare("INSERT INTO ai_chats (user_id, title) VALUES (1, '耗时测试')").run().lastInsertRowid);
    db.prepare("INSERT INTO ai_chat_messages (chat_id, role, content) VALUES (?, 'user', '问')").run(chatId);
    db.prepare("INSERT INTO ai_chat_messages (chat_id, role, content, steps_json, work_ms) VALUES (?, 'assistant', '答', ?, ?)")
      .run(chatId, JSON.stringify([{ type: 'reason', text: '想' }, { type: 'tool', name: 'grep', args: { query: 'x' } }]), 83000);
    const r = await call(`/api/ai/chats/${chatId}`);
    expect(r.status).toBe(200);
    const reply = r.body.data.messages.find((m) => m.role === 'assistant');
    expect(reply.work_ms).toBe(83000);
    expect(reply.steps).toHaveLength(2);
    expect(reply.steps[1]).toMatchObject({ type: 'tool', name: 'grep', args: { query: 'x' } });
  });

  it('旧消息没有 work_ms 时读回 0（界面显示「该段已完成」而非假时间）', async () => {
    const chatId = Number(db.prepare("INSERT INTO ai_chats (user_id, title) VALUES (1, '旧消息')").run().lastInsertRowid);
    db.prepare("INSERT INTO ai_chat_messages (chat_id, role, content) VALUES (?, 'assistant', '旧答')").run(chatId);
    const r = await call(`/api/ai/chats/${chatId}`);
    expect(r.body.data.messages[0].work_ms).toBe(0);
  });

  it('正常收尾 / 异常收尾 / 拦截三处落库都带 work_ms，且完整 steps 原样保存', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../routes/ai.js'), 'utf8');
    expect(src).toContain('turn_context_json, work_ms) VALUES');
    const runs = src.split('\n').filter((line) => line.includes('insertAssistantMsg.run('));
    expect(runs.length).toBe(3);
    for (const line of runs) expect(line).toContain('Math.max(0, Date.now() - started)');
    expect(src).toContain('allSteps.length ? JSON.stringify(allSteps) : null');
    expect(src).toContain('catchSteps.length ? JSON.stringify(catchSteps) : null');
  });
});
