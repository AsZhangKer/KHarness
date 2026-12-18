import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'module';

const nodeRequire = createRequire(import.meta.url);
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-sched-'));
process.env.KH_DATA_DIR = path.join(T, 'data');
fs.mkdirSync(process.env.KH_DATA_DIR, { recursive: true });

let db; let mock; let scheduler; let taskId;

function sse(res, obj) { res.write(`data: ${JSON.stringify(obj)}\n\n`); }

beforeAll(async () => {
  const database = nodeRequire('../database');
  database.initDatabase();
  db = database.db;
  const p = db.prepare("INSERT INTO ai_providers (name, base_url, api_key) VALUES ('M', 'http://127.0.0.1/v1', 'k')").run();
  const m = db.prepare("INSERT INTO ai_models (provider_id, model_id, display_name) VALUES (?, 'mock', 'Mock')").run(p.lastInsertRowid);
  taskId = Number(db.prepare(`INSERT INTO scheduled_tasks
    (prompt, schedule_type, time_of_day, weekday, model_id, thinking_level, new_chat, notify, enabled, next_run_at)
    VALUES ('到点任务', 'daily', '09:00', 1, ?, 'medium', 1, 'none', 1, ?)`)
    .run(m.lastInsertRowid, Date.now() - 1000).lastInsertRowid);
  mock = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      sse(res, { t: 'chat', chat_id: 5, title: '到点任务' });
      sse(res, { t: 'delta', text: '到点完成' });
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
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* ignore */ }
});

describe('定时任务调度器', () => {
  it('启动后的首轮检查会运行已到期任务，并更新状态、会话与下一次时间', async () => {
    const deadline = Date.now() + 5000;
    let row = null;
    while (Date.now() < deadline) {
      row = db.prepare('SELECT * FROM scheduled_tasks WHERE id = ?').get(taskId);
      if (row.last_status === 'ok') break;
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(row.last_status).toBe('ok');
    expect(row.last_chat_id).toBe(5);
    expect(row.last_error).toBe('');
    expect(Number(row.next_run_at)).toBeGreaterThan(Date.now());
  }, 8000);
});
