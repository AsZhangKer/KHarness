/**
 * MCP：粘贴 JSON 导入 + mcp_manage 内置工具。
 *
 * 用户要求（2026-12-10）：除了表单一条条填，还要能直接粘贴
 *   {"mcpServers": {"argus": {"command": "C:\\Program Files\\Argus\\argus.exe", "args": ["--mcp"]}}}
 * 一次导入；同时给 Agent 一个内置工具，能增删改查这些 MCP 配置。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createRequire } from 'module';

const nodeRequire = createRequire(import.meta.url);

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-mcp-'));
process.env.KH_DATA_DIR = path.join(T, 'data');
fs.mkdirSync(process.env.KH_DATA_DIR, { recursive: true });

let server, baseUrl, mcp, TOOLS;

beforeAll(async () => {
  const database = nodeRequire('../database');
  database.initDatabase();
  mcp = nodeRequire('../utils/mcp');
  mcp.ensureTable();
  TOOLS = nodeRequire('../utils/extools').TOOLS;
  const routes = nodeRequire('../routes/ai');
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use('/api/ai', routes);
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  try { server.closeAllConnections?.(); server.close(); } catch (e) { /* 已关 */ }
  try { mcp.shutdownAll(); } catch (e) { /* 没连过 */ }
  // Windows 上库文件被进程占着就删不掉，rmSync 会一直重试到 hook 超时 —— 先关库
  try { nodeRequire('../database').db.close(); } catch (e) { /* 已关 */ }
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* 交给系统 */ }
});

const post = (p, body) => new Promise((resolve, reject) => {
  const data = JSON.stringify(body || {});
  const req = http.request(`${baseUrl}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } }, (res) => {
    let s = ''; res.on('data', (d) => { s += d; }); res.on('end', () => resolve({ status: res.statusCode, body: s }));
  });
  req.on('error', reject); req.write(data); req.end();
});

describe('MCP 连接换代', () => {
  function fakeChild() {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => { child.killed = true; };
    child.stdin = new Writable({ write(chunk, encoding, next) {
      const req = JSON.parse(String(chunk));
      if (req.id) {
        const result = req.method === 'tools/list' ? { tools: [] } : { serverInfo: { name: 'fixture' } };
        child.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result }) + '\n');
      }
      next();
    } });
    return child;
  }

  it('旧进程的 exit / error 事件不能删掉新连接或把它标成死掉', async () => {
    const created = mcp.create({ name: 'lifecycle-fixture', command: 'node', enabled: false });
    const id = created.id;
    const row = mcp.rowOf(id);
    expect(row).toBeTruthy();
    const first = fakeChild();
    const second = fakeChild();
    try {
      await mcp.connect(row, { spawnProcess: () => first });
      const reconnecting = mcp.connect(row, { spawnProcess: () => second });
      const ui = () => mcp.listForUi().find(s => s.id === id);
      expect(ui()).toMatchObject({ status: 'connecting', connected: false, last_error: '' });
      await reconnecting;
      expect(ui()).toMatchObject({ status: 'live', connected: true });
      first.emit('exit', 1, null);
      first.emit('error', new Error('旧进程的延迟错误'));
      expect(mcp.live.get(id)?.child).toBe(second);
      expect(mcp.rowOf(id).status).toBe('live');
      second.emit('exit', 1, null);
      expect(mcp.live.has(id)).toBe(false);
      expect(mcp.rowOf(id).status).toBe('dead');
    } finally {
      mcp.remove(id);
    }
  });
});

describe('粘贴 JSON 解析', () => {
  it('认 {"mcpServers": {...}}，并把 Windows 路径原样保留', () => {
    const r = mcp.parseImportJson(JSON.stringify({
      mcpServers: { argus: { command: 'C:\\Program Files\\Argus\\argus.exe', args: ['--mcp'] } },
    }));
    expect(r.error).toBeUndefined();
    expect(r.servers.length).toBe(1);
    expect(r.servers[0].name).toBe('argus');
    expect(r.servers[0].body.transport).toBe('stdio');
    expect(r.servers[0].body.command).toBe('C:\\Program Files\\Argus\\argus.exe');
    expect(JSON.parse(r.servers[0].body.args)).toEqual(['--mcp']);
  });

  it('也认裸映射与带 name 的数组；url 条目自动判成 http', () => {
    const bare = mcp.parseImportJson(JSON.stringify({ a: { command: 'node', args: ['x.js'] } }));
    expect(bare.servers[0].name).toBe('a');
    const arr = mcp.parseImportJson(JSON.stringify([{ name: 'b', url: 'http://127.0.0.1:9/mcp' }]));
    expect(arr.servers[0].body.transport).toBe('http');
  });

  it('空内容 / 坏 JSON / 没有条目都明确报错，不静默通过', () => {
    expect(mcp.parseImportJson('').error).toContain('内容为空');
    expect(mcp.parseImportJson('{oops').error).toContain('解析失败');
    expect(mcp.parseImportJson('{"mcpServers": {}}').error).toContain('没有找到');
  });
});

describe('导入接口', () => {
  it('一次导入多个，同名再导是更新而不是重建', async () => {
    const r1 = await post('/api/ai/mcp/servers/import', {
      json: JSON.stringify({ mcpServers: {
        imp1: { command: 'node', args: ['a.js'], enabled: false },
        imp2: { command: 'node', args: ['b.js'], enabled: false },
      } }),
    });
    expect(r1.status).toBe(200);
    const d1 = JSON.parse(r1.body).data.results;
    expect(d1.length).toBe(2);
    expect(d1.every((x) => x.ok)).toBe(true);
    const id1 = d1.find((x) => x.name === 'imp1').id;

    const r2 = await post('/api/ai/mcp/servers/import', {
      json: JSON.stringify({ mcpServers: { imp1: { command: 'node', args: ['c.js'], enabled: false } } }),
    });
    const d2 = JSON.parse(r2.body).data.results;
    expect(d2[0].updated).toBe(true);
    expect(d2[0].id).toBe(id1);
    // 库里只有一条 imp1，且参数换成了新的
    const rows = mcp.rows().filter((x) => x.name === 'imp1');
    expect(rows.length).toBe(1);
    expect(JSON.parse(rows[0].args)).toEqual(['c.js']);
  });

  it('坏 JSON 是 400 且带原因', async () => {
    const r = await post('/api/ai/mcp/servers/import', { json: '{oops' });
    expect(r.status).toBe(400);
    expect(r.body).toContain('解析失败');
  });
});

describe('mcp_manage 内置工具', () => {
  const run = (args) => TOOLS.mcp_manage.run(args, {});

  it('list / add / update / remove 走一遍', async () => {
    const add = await run({ action: 'add', name: 'tool1', command: 'node', args: '["x.js"]', enabled: 'false' });
    expect(add.output).toContain('已新增');

    const dup = await run({ action: 'add', name: 'tool1', command: 'node' });
    expect(dup.error).toContain('已存在');

    const upd = await run({ action: 'update', name: 'tool1', command: 'node', args: '["y.js"]', enabled: 'false' });
    expect(upd.output).toContain('已更新');
    const row = mcp.rows().find((r) => r.name === 'tool1');
    expect(row.enabled).toBe(0);
    expect(JSON.parse(row.args)).toEqual(['y.js']);

    const list = await run({ action: 'list' });
    expect(list.output).toContain('tool1');

    const del = await run({ action: 'remove', name: 'tool1' });
    expect(del.output).toContain('已删除');
    expect(mcp.rows().some((r) => r.name === 'tool1')).toBe(false);
  });

  it('import 走工具也能批量进库', async () => {
    const r = await run({ action: 'import', json: JSON.stringify({ mcpServers: { t2: { command: 'node', args: ['z.js'], enabled: false } } }) });
    expect(r.output).toContain('t2');
    expect(mcp.rows().some((x) => x.name === 't2')).toBe(true);
  });

  it('不认识的 action 与缺 name 都给出明确错误', async () => {
    expect((await run({ action: 'boom' })).error).toContain('不认识的 action');
    expect((await run({ action: 'add' })).error).toContain('需要 name');
  });
});
