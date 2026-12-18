import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-context-export-'));
const key = 'fixture-api-key+123456';
let db, server, url, id;

beforeAll(async () => {
  vi.stubEnv('KH_DATA_DIR', dir);
  const database = require('../database');
  database.initDatabase();
  db = database.db;
  const provider = db.prepare("INSERT INTO ai_providers (name, base_url, api_key) VALUES ('Test', 'http://127.0.0.1:1', 'old-fixture-key')").run().lastInsertRowid;
  const model = db.prepare("INSERT INTO ai_models (provider_id, model_id, display_name) VALUES (?, 'fixture-model', ?)").run(provider, key).lastInsertRowid;
  id = Number(db.prepare('INSERT INTO ai_chats (user_id, model_row_id, title, cwd, summary) VALUES (1, ?, ?, ?, ?)').run(model, key, `C:/private/${key}`, key).lastInsertRowid);
  const trace = [{ type: 'result', path: key, output: 'fixture output', diff: [{ text: key }], args: { nested: [{ [key]: key, password: 'unknown-fixture-password' }] }, undo_id: 'fixture-snapshot', image_token: 'a1b2' }];
  db.prepare("INSERT INTO ai_chat_messages (chat_id, role, content, reasoning, steps_json) VALUES (?, 'assistant', ?, 'private-reasoning', ?)")
    .run(id, `visible ${key} [[img:a1b2]]\n[工具调用记录]\nlegacy-trace`, JSON.stringify(trace));
  const app = express();
  app.use(express.json());
  app.use('/api/ai', require('../routes/ai'));
  await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
  url = `http://127.0.0.1:${server.address().port}/api/ai/chats`;
  // 先读取一次再更换凭据，验证导出不会使用旧规则。
  const old = await fetch(`${url}/${id}/context`);
  await old.text();
  db.prepare('UPDATE ai_providers SET api_key = ? WHERE id = ?').run(key, provider);
});

afterAll(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  db?.close();
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

async function load(scope = '') {
  const r = await fetch(`${url}/${id}/context${scope}`);
  expect(r.status).toBe(200);
  expect(r.headers.get('cache-control')).toBe('no-store');
  return (await r.json()).data;
}

describe('会话交换与隐私边界', () => {
  it('默认脱敏覆盖元数据、嵌套轨迹及已知凭据；不修改持久化记录', async () => {
    const ctx = await load();
    const out = JSON.stringify(ctx);
    expect(ctx.kind).toBe('kharness.context');
    expect(ctx.redacted).toBe(true);
    expect(out).not.toContain(key);
    expect(out).not.toContain('unknown-fixture-password');
    expect(ctx.messages[0].steps[0].diff[0].text).toBe('***REDACTED***');
    expect(db.prepare('SELECT title FROM ai_chats WHERE id = ?').get(id).title).toBe(key);
  });

  it('分享副本仅含脱敏标题、角色和正文，不附带工具或图片引用', async () => {
    const ctx = await load('?scope=share&raw=1');
    expect(ctx.redacted).toBe(true);
    expect(ctx.chat).toEqual({ title: '***REDACTED***' });
    expect(ctx.messages).toEqual([{ role: 'assistant', content: 'visible ***REDACTED*** [图片]' }]);
  });

  it('原样导出仍可用；导入不会继承审批模式或还原本机引用', async () => {
    const ctx = await load('?raw=1');
    expect(ctx.redacted).toBe(false);
    expect(ctx.chat.title).toBe(key);
    expect(ctx.messages[0].steps[0].args.nested[0][key]).toBe(key);
    ctx.chat.approval_mode = 'fullsend';
    ctx.messages[0].created_at = '2026-01-02 03:04:05';
    const r = await fetch(`${url}/import`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(ctx) });
    expect(r.status).toBe(200);
    const imported = (await r.json()).data.chat_id;
    expect(db.prepare('SELECT approval_mode FROM ai_chats WHERE id = ?').get(imported).approval_mode).toBe('strict');
    const message = db.prepare('SELECT steps_json, content, created_at FROM ai_chat_messages WHERE chat_id = ?').get(imported);
    expect(message.content).toContain('[图片]');
    expect(message.content).not.toContain('[[img:');
    expect(message.created_at).toBe('2026-01-02 03:04:05');
    const saved = JSON.parse(message.steps_json);
    expect(saved[0]).not.toHaveProperty('undo_id');
    expect(saved[0]).not.toHaveProperty('image_token');
  });
});
