/**
 * 本轮（2026-12-10 夜）的新增能力回归：
 *   ① selfguard：杀进程命令里指向 KHarness 自己的要拦，正常的不能误伤；
 *   ② subagent/bg 的 waitAll：一次等到全部终止，参数不对要说清楚；
 *   ③ 上下文占比端点：各项给数或给 null（界面显示 --%），不能把「没有」说成 0。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createRequire } from 'module';

const nodeRequire = createRequire(import.meta.url);

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-guard-'));
process.env.KH_DATA_DIR = path.join(T, 'data');
fs.mkdirSync(process.env.KH_DATA_DIR, { recursive: true });

let server, baseUrl, db, subagent, selfguard;

beforeAll(async () => {
  const database = nodeRequire('../database');
  database.initDatabase();
  db = database.db;
  subagent = nodeRequire('../utils/subagent');
  subagent.ensureTable();
  selfguard = nodeRequire('../utils/selfguard');
  const routes = nodeRequire('../routes/ai');
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use('/api/ai', routes);
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  try { server.closeAllConnections?.(); server.close(); } catch (e) { /* 已关 */ }
  try { db.close(); } catch (e) { /* 已关 */ }
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* 交给系统 */ }
});

const get = (p) => new Promise((resolve, reject) => {
  http.get(`${baseUrl}${p}`, (res) => {
    let s = ''; res.on('data', (d) => { s += d; }); res.on('end', () => resolve({ status: res.statusCode, body: s }));
  }).on('error', reject);
});

describe('防误杀 KHarness 本体', () => {
  it('指向自己的 PID / 进程名 → hard（任何审批模式都过不去）', () => {
    expect(selfguard.inspectSelfKill(`kill -9 ${process.pid}`).level).toBe('hard');
    expect(selfguard.inspectSelfKill(`taskkill /F /PID ${process.pid}`).level).toBe('hard');
    expect(selfguard.inspectSelfKill('Stop-Process -Name KHarness').level).toBe('hard');
    expect(selfguard.inspectSelfKill('pkill -f kharness').level).toBe('hard');
  });

  it('按同名 exe 结进程 → soft（强制高危审批，不直接拒）', () => {
    const r = selfguard.inspectSelfKill('taskkill /F /IM node.exe');
    expect(r && r.level).toBe('soft');
  });

  it('正常操作一个都不误伤', () => {
    for (const c of [
      'taskkill /IM notepad.exe /F',
      'pkill -f "python app.py"',
      'kill 1234',
      'rm -rf build',
      'taskkill /F /IM chrome.exe',
      'echo kill me not',
    ]) {
      expect(selfguard.inspectSelfKill(c)).toBe(null);
    }
  });

  it('桌面报告的 case：写日志 / 查进程 / 通配查询 都不许误伤', () => {
    const cases = [
      'echo hi > ' + 'kharness' + '_kill_test.log',
      'type ' + 'kharness' + '_kill_test_report.md',
      `Get-Process -Id ${process.pid}`,
      'powershell -Command "Get-Process | Where-Object { $_.Name -like \'*arness*\' }"',
      'wmic process where name="node.exe" get processid',
    ];
    for (const c of cases) expect(selfguard.inspectSelfKill(c)).toBe(null);
  });

  it('桌面报告指出的绕过写法：至少强制审批（soft）或直接拒（hard）', () => {
    const name = 'kharness';
    // 通配 + 管道杀：静态判断不了目标是谁 → 必须过审批
    expect(selfguard.inspectSelfKill('powershell -Command "Get-Process | Where-Object { $_.Name -like \'*arness*\' } | Stop-Process"').level).toBe('soft');
    // 先取进程再杀（管道）→ 必须过审批
    expect(selfguard.inspectSelfKill("ps aux | grep foo | awk '{print $2}' | xargs kill").level).toBe('soft');
    // 上游明确出现本体名字再杀 → 直接拒
    expect(selfguard.inspectSelfKill(`ps aux | grep ${name} | awk '{print $2}' | xargs kill`).level).toBe('hard');
    // wmic 按名删
    expect(selfguard.inspectSelfKill(`wmic process where name="${name}.exe" delete`).level).toBe('hard');
  });

  it('走 execTool 时 hard 直接被拒，命令不会执行', async () => {
    const ai = nodeRequire('../routes/ai');
    const r = await ai._internal.execTool('run_command', { command: `taskkill /F /PID ${process.pid}` }, process.cwd(), { child: null }, null, false, 'bypass', null, {});
    expect(r.error).toContain('已拒绝');
    expect(r.denied).toBe(true);
  });

  it('子智能体/试跑这类没有审批界面的入口，soft 也直接拒', async () => {
    const ai = nodeRequire('../routes/ai');
    const r = await ai._internal.execTool('run_command', { command: 'taskkill /F /IM node.exe' }, process.cwd(), { child: null }, null, false, 'exempt', null, {});
    expect(r.denied).toBe(true);
    expect(r.error).toContain('没有人工审批界面');
  });
});

describe('waitAll：一次等到全部终止', () => {
  it('已终止的子智能体立即返回，并把结论交出来', async () => {
    const id = 'sa-wait-test-1';
    db.prepare(`INSERT INTO ai_subagents (id, name, task, status, result, parent_chat_id, delivered)
      VALUES (?, 'w1', 't', 'done', '结论一', 1, 0)`).run(id);
    const r = await subagent.waitAll([id], 5000);
    expect(r.items.length).toBe(1);
    expect(r.items[0].status).toBe('done');
    expect(r.items[0].result).toContain('结论一');
    expect(r.timedOut).toBe(false);
  });

  it('不给 id 或 id 不存在都明确报错', async () => {
    expect((await subagent.waitAll([], 1000)).error).toContain('至少要给一个');
    expect((await subagent.waitAll(['sa-不存在'], 1000)).error).toContain('不存在');
  });
});

describe('上下文占比端点', () => {
  it('分项与总量同源：各项加起来不超过总计，没有的项是 null', async () => {
    const c = Number(db.prepare("INSERT INTO ai_chats (user_id, title) VALUES (1, 'ctx')").run().lastInsertRowid);
    db.prepare("INSERT INTO ai_chat_messages (chat_id, role, content) VALUES (?, 'user', ?)").run(c, '用户的问题'.repeat(50));
    db.prepare("INSERT INTO ai_chat_messages (chat_id, role, content) VALUES (?, 'assistant', ?)").run(c, 'AI 的回答'.repeat(80));
    const r = await get(`/api/ai/chat/context/breakdown?chat_id=${c}`);
    expect(r.status).toBe(200);
    const d = JSON.parse(r.body).data;
    expect(d.parts.user).toBeGreaterThan(0);
    expect(d.parts.assistant).toBeGreaterThan(0);
    // 这条会话没有工具轨迹与子智能体 → 必须是 null（界面显示 --%）
    expect(d.parts.tools).toBe(null);
    expect(d.parts.subagents).toBe(null);
    // 关键回归：任何一项都不能超过总计（之前出现过「工具调用 506%」）
    const sum = Object.values(d.parts).filter((v) => v != null).reduce((a, b) => a + b, 0);
    expect(sum).toBeLessThanOrEqual(d.total + 5);
    for (const v of Object.values(d.parts)) if (v != null) expect(v).toBeLessThanOrEqual(d.total);
  });
});
