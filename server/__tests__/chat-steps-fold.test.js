/**
 * 打开会话时的「历史轨迹按需加载」。
 *
 * 口径（2026-12-10 用户拍板）：**历史记录一个字节都不许裁**。
 * 之前为了打开快，把 steps_json 截断过 —— 那是拿记录质量换速度，被否了。
 * 现在只做「分批」：最近 60 条随会话下发，更早的只回一个标记，
 * 界面点「加载轨迹」时按需取 **完整原文**。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createRequire } from 'module';

const nodeRequire = createRequire(import.meta.url);

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-fold-'));
process.env.KH_DATA_DIR = path.join(T, 'data');
fs.mkdirSync(process.env.KH_DATA_DIR, { recursive: true });

let server, baseUrl, db;

beforeAll(async () => {
  const database = nodeRequire('../database');
  database.initDatabase();
  db = database.db;
  const routes = nodeRequire('../routes/ai');
  const app = express();
  app.use(express.json({ limit: '4mb' }));
  app.use('/api/ai', routes);
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  try { server.close(); } catch (e) { /* 已关 */ }
  try { db.close(); } catch (e) { /* 已关 */ }
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* 交给系统 */ }
});

const get = (p) => new Promise((resolve, reject) => {
  http.get(`${baseUrl}${p}`, { agent: false }, (res) => {
    res.setEncoding('utf8');
    let s = ''; res.on('data', (d) => { s += d; }); res.on('end', () => resolve({ status: res.statusCode, body: s }));
  }).on('error', reject);
});

describe('历史轨迹按需加载', () => {
  it('最近 60 条带完整轨迹，更早的只给标记；补取回来的是原文一字不差', async () => {
    const c = Number(db.prepare("INSERT INTO ai_chats (user_id, title) VALUES (1, 'fold')").run().lastInsertRowid);
    const bigOut = 'x'.repeat(120000);      // 故意放一段 120KB 的完整输出，验证「不裁」
    const ids = [];
    for (let i = 0; i < 70; i++) {
      const steps = JSON.stringify([
        { type: 'tool', name: 'run_command', args: { command: 'echo ' + i } },
        { type: 'result', name: 'run_command', output: i === 0 ? bigOut : ('ok' + i) },
      ]);
      ids.push(Number(db.prepare("INSERT INTO ai_chat_messages (chat_id, role, content, steps_json) VALUES (?, 'assistant', ?, ?)")
        .run(c, '答' + i, steps).lastInsertRowid));
    }

    const r = await get(`/api/ai/chats/${c}`);
    const msgs = JSON.parse(r.body).data.messages;
    expect(msgs.length).toBe(70);
    expect(msgs.filter((m) => m.steps_folded).length).toBe(10);
    expect(msgs.filter((m) => Array.isArray(m.steps) && m.steps.length).length).toBe(60);

    // 补取：完整原文，不做任何截断
    const one = await get(`/api/ai/chats/${c}/messages/${ids[0]}/steps`);
    expect(one.status).toBe(200);
    const steps = JSON.parse(one.body).data.steps;
    expect(steps.length).toBe(2);
    expect(steps[1].output.length).toBe(120000);
    expect(steps[1].output).toBe(bigOut);

    // 库里的原文也没被动过
    const raw = db.prepare('SELECT steps_json FROM ai_chat_messages WHERE id = ?').get(ids[0]).steps_json;
    expect(JSON.parse(raw)[1].output.length).toBe(120000);
  });

  it('体积预算：总量超出 8 MiB 的多条轨迹只按需取，内容不裁', async () => {
    const c = Number(db.prepare("INSERT INTO ai_chats (user_id, title) VALUES (1, 'fat')").run().lastInsertRowid);
    const big = JSON.stringify([{ type: 'result', output: 'q'.repeat(2000000) }]);
    const add = db.prepare("INSERT INTO ai_chat_messages (chat_id, role, content, steps_json) VALUES (?, 'assistant', ?, ?)");
    db.transaction(() => {
      for (let i = 0; i < 6; i++) add.run(c, 'a' + i, big);
    })();
    const r = await get(`/api/ai/chats/${c}`);
    // 6 × 2 MB 超过预算但少于条数上限，能单独验证体积限制。
    expect(r.body.length).toBeLessThan(9 * 1024 * 1024);
    const msgs = JSON.parse(r.body).data.messages;
    expect(msgs.some((m) => m.steps_folded)).toBe(true);
    // 带轨迹的那几条必须是**完整原文**，不能是截断过的
    const withSteps = msgs.filter((m) => Array.isArray(m.steps) && m.steps.length);
    expect(withSteps.length).toBeGreaterThan(0);
    expect(withSteps.every((m) => m.steps[0].output.length === 2000000)).toBe(true);
  });

  it('旧页只返回历史，按游标去重；默认接口仍保留会话、任务与用量', async () => {
    const c = Number(db.prepare("INSERT INTO ai_chats (user_id, title) VALUES (1, 'paging')").run().lastInsertRowid);
    const other = Number(db.prepare("INSERT INTO ai_chats (user_id, title) VALUES (1, 'other')").run().lastInsertRowid);
    const add = db.prepare("INSERT INTO ai_chat_messages (chat_id, role, content, steps_json) VALUES (?, 'user', ?, ?)");
    const ids = [1, 2, 3, 4].map((n) => {
      add.run(other, 'other', null);
      return Number(add.run(c, String(n), n === 1 ? '' : '[{"type":"result","output":"原文😀"}]').lastInsertRowid);
    });
    const fetchData = async (query) => JSON.parse((await get(`/api/ai/chats/${c}${query}`)).body).data;
    const recent = await fetchData('?limit=2');
    expect(recent.messages.map((m) => m.id)).toEqual(ids.slice(2));
    expect(recent.has_more).toBe(true);
    expect(recent.usage).toBeDefined();
    expect(recent.tasks).toBeDefined();
    add.run(c, '新消息', null);
    const older = await fetchData(`?limit=2&before=${ids[2]}&history_only=1`);
    expect(Object.keys(older).sort()).toEqual(['has_more', 'messages']);
    expect(older.messages.map((m) => m.id)).toEqual(ids.slice(0, 2));
    expect(older.messages[0]).not.toHaveProperty('steps');
    expect(older.messages[1].steps[0].output).toBe('原文😀');
    expect(older.has_more).toBe(false);
    expect(await fetchData(`?limit=2&before=${ids[0]}&history_only=1`)).toEqual({ messages: [], has_more: false });
  });

  it('轻量首屏不计算全量用量；后台补取与同步口径一致且识别同长度编辑', async () => {
    const c = Number(db.prepare("INSERT INTO ai_chats (user_id, title) VALUES (1, 'lightweight')").run().lastInsertRowid);
    const add = db.prepare("INSERT INTO ai_chat_messages (chat_id, role, content, steps_json) VALUES (?, ?, ?, ?)");
    const mid = add.run(c, 'user', 'a'.repeat(100), '').lastInsertRowid;
    const trace = '中'.repeat(60000);
    const reply = add.run(c, 'assistant', '已完成', JSON.stringify([{ type: 'result', output: trace }])).lastInsertRowid;
    const data = async endpoint => JSON.parse((await get(`/api/ai/chats/${c}${endpoint}`)).body).data;
    const initial = await data('?limit=2&defer_usage=1&defer_steps=1');
    expect(initial.usage).toBeNull();
    expect(initial.messages[1]).toMatchObject({ content: '已完成', steps_folded: true });
    expect((await data(`/messages/${reply}/steps`)).steps[0].output).toBe(trace);
    const measured = (await data('/context-usage')).usage;
    expect(measured.history_count).toBe(2);
    expect((await data('?limit=2')).usage).toEqual(measured);
    db.prepare('UPDATE ai_chat_messages SET content = ? WHERE id = ?').run('中'.repeat(100), mid);
    expect((await data('?limit=2&defer_usage=1')).usage).toBeNull();
    const afterEdit = (await data('/context-usage')).usage;
    expect(afterEdit.history_tok).toBeGreaterThan(measured.history_tok);
    db.prepare('UPDATE ai_chat_messages SET archived = 1 WHERE chat_id = ?').run(c);
    expect((await data('/context-usage')).usage.history_count).toBe(0);
  });

  it('补取不存在的消息是 404，不是 500', async () => {
    const c = Number(db.prepare("INSERT INTO ai_chats (user_id, title) VALUES (1, 'x')").run().lastInsertRowid);
    const r = await get(`/api/ai/chats/${c}/messages/999999/steps`);
    expect(r.status).toBe(404);
  });
});
