import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

const require = createRequire(import.meta.url);
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-hardening-'));
process.env.KH_DATA_DIR = path.join(home, 'data');
fs.mkdirSync(process.env.KH_DATA_DIR);

const { db, initDatabase } = require('../database');
initDatabase();
const guard = require('../utils/request-guard');
const webFetchGuard = require('../utils/web-fetch-guard');

let server;
const listen = (app) => new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
let host = '';

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/ai', require('../routes/ai'));
  app.use('/api/settings', require('../routes/settings'));
  app.use('/api/voice', require('../routes/voice'));
  server = await listen(app);
  host = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  if (server) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  db.close();
  fs.rmSync(home, { recursive: true, force: true });
});

const get = async (url) => {
  const r = await fetch(host + url);
  return { status: r.status, body: await r.json() };
};
const send = async (url, body, method = 'PUT') => {
  const r = await fetch(host + url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  return { status: r.status, body: await r.json() };
};

describe('本地 API 防御', () => {
  const prod = { listenHost: '127.0.0.1', isProduction: true };
  const dev = { listenHost: '127.0.0.1', isProduction: false };

  it('校验 Host、Origin、Referer 与跨站元数据', () => {
    expect(guard.guardRequest({ method: 'GET', headers: { host: '127.0.0.1:8317' } }, prod)).toBeNull();
    expect(guard.guardRequest({ method: 'GET', headers: { host: 'localhost:8317' } }, prod)).toBeNull();
    expect(guard.guardRequest({ method: 'GET', headers: { host: 'evil.example:8317' } }, prod)?.status).toBe(403);
    expect(guard.guardRequest({ method: 'POST', headers: { host: '127.0.0.1:8317', origin: 'http://127.0.0.1:8317' } }, prod)).toBeNull();
    expect(guard.guardRequest({ method: 'POST', headers: { host: '127.0.0.1:8317', origin: 'http://evil.example' } }, prod)?.status).toBe(403);
    expect(guard.guardRequest({ method: 'POST', headers: { host: '127.0.0.1:8317', origin: 'http://127.0.0.1:9999' } }, prod)?.status).toBe(403);
    expect(guard.guardRequest({ method: 'POST', headers: { host: '127.0.0.1:8317', referer: 'http://evil.example/x' } }, prod)?.status).toBe(403);
    expect(guard.guardRequest({ method: 'POST', headers: { host: '127.0.0.1:8317', origin: 'http://localhost:5173' } }, dev)).toBeNull();
    expect(guard.guardRequest({ method: 'POST', headers: { host: '127.0.0.1:8317', origin: 'null' } }, prod)?.status).toBe(403);
    expect(guard.guardRequest({ method: 'GET', headers: { host: '127.0.0.1:8317', 'sec-fetch-site': 'cross-site' } }, prod)?.status).toBe(403);
    expect(guard.guardRequest({ method: 'POST', headers: { host: '127.0.0.1:8317', 'content-type': 'application/x-www-form-urlencoded' } }, prod)).toMatchObject({ status: 415 });
    expect(guard.guardRequest({ method: 'POST', headers: { host: '127.0.0.1:8317' } }, prod)).toBeNull();
    expect(guard.hostAllowed('203.0.113.10:8317', { listenHost: '0.0.0.0' })).toBe(true);
    expect(guard.hostAllowed('203.0.113.10:8317', { listenHost: '127.0.0.1' })).toBe(false);
  });

  it('provider / model / status 不回传密钥，留空编辑保留原密钥', async () => {
    const pid = Number(db.prepare('INSERT INTO ai_providers(name,base_url,api_key,api_style) VALUES(?,?,?,?)')
      .run('Fixture', 'https://example.invalid/v1', 'provider-secret', 'openai').lastInsertRowid);
    const mid = Number(db.prepare('INSERT INTO ai_models(provider_id,model_id,display_name) VALUES(?,?,?)')
      .run(pid, 'fixture-model', 'Fixture Model').lastInsertRowid);
    expect(mid).toBeGreaterThan(0);

    const providers = await get('/api/ai/providers');
    expect(JSON.stringify(providers.body)).not.toContain('provider-secret');
    expect(providers.body.data[0]).toMatchObject({ id: pid, has_key: true });
    expect(providers.body.data[0]).not.toHaveProperty('api_key');

    const models = await get('/api/ai/models');
    expect(JSON.stringify(models.body)).not.toContain('provider-secret');
    expect(models.body.data[0]).toMatchObject({ provider_id: pid, has_key: true });

    const status = await get('/api/ai/status');
    expect(JSON.stringify(status.body)).not.toContain('provider-secret');
    expect(status.body.data.list[0]).toMatchObject({ provider_id: pid, has_key: true });

    expect((await send(`/api/ai/providers/${pid}`, { name: 'Renamed' })).status).toBe(200);
    expect(db.prepare('SELECT name, api_key FROM ai_providers WHERE id = ?').get(pid))
      .toEqual({ name: 'Renamed', api_key: 'provider-secret' });
    expect((await send(`/api/ai/providers/${pid}`, { api_key: '' })).status).toBe(200);
    expect(db.prepare('SELECT api_key FROM ai_providers WHERE id = ?').get(pid).api_key).toBe('provider-secret');
  });

  it('语音模型与设置接口同样脱敏，留空编辑保留密钥', async () => {
    const created = await send('/api/voice/models', {
      name: 'Voice', base_url: 'https://example.invalid/v1', api_key: 'voice-secret', model_id: 'whisper-fixture',
    }, 'POST');
    expect(created.status).toBe(200);
    const id = created.body.data.id;
    const list = await get('/api/voice/models');
    expect(JSON.stringify(list.body)).not.toContain('voice-secret');
    expect(list.body.data.list.find((x) => x.id === id)).toMatchObject({ has_key: true });

    expect((await send(`/api/voice/models/${id}`, { name: 'Voice renamed' })).status).toBe(200);
    expect(db.prepare('SELECT name, api_key FROM ai_voice_models WHERE id = ?').get(id))
      .toEqual({ name: 'Voice renamed', api_key: 'voice-secret' });

    db.prepare("INSERT INTO settings(key,value) VALUES('lanbridge_token','lanbridge-secret') ON CONFLICT(key) DO UPDATE SET value=excluded.value").run();
    db.prepare("INSERT INTO settings(key,value) VALUES('sound_enabled','1') ON CONFLICT(key) DO UPDATE SET value=excluded.value").run();
    const settings = await get('/api/settings');
    expect(JSON.stringify(settings.body)).not.toContain('lanbridge-secret');
    expect(settings.body.data.sound_enabled).toBe('1');
  });

  it('web_fetch 拒绝回环、私网、链路本地与保留地址', async () => {
    for (const url of [
      'http://127.0.0.1/', 'http://localhost/', 'http://169.254.169.254/latest/meta-data',
      'http://203.0.113.1/', 'http://172.20.0.1/', 'http://203.0.113.10/', 'http://100.64.0.1/',
      'http://[::1]/', 'http://[fe80::1]/', 'http://printer.local/', 'file:///etc/passwd',
      'http://2130706433/',
    ]) {
      await expect(webFetchGuard.resolvePublicTarget(url)).rejects.toThrow();
    }
    await expect(webFetchGuard.resolvePublicTarget('file:///etc/passwd')).rejects.toThrow('仅支持');
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '203.0.113.10', '169.254.1.1', '::1', 'fc00::1', 'fe80::1', '::ffff:127.0.0.1']) {
      expect(webFetchGuard.isPrivateAddress(ip)).toBe(true);
    }
    for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '::ffff:8.8.8.8']) {
      expect(webFetchGuard.isPrivateAddress(ip)).toBe(false);
    }
    await expect(webFetchGuard.fetchPublicText('http://127.0.0.1:9/')).rejects.toThrow('不允许访问本机或内网地址');
  });

  it('cu_launch 不再把参数拼进 cmd /c start，元字符只作为普通 argv 传递', () => {
    const cuse = require('../utils/cuse');
    const parsed = cuse.splitLaunchArgs('"C:\\Program Files\\a b\\app.exe" --flag "x & calc"');
    expect(parsed).toEqual({ args: ['C:\\Program Files\\a b\\app.exe', '--flag', 'x & calc'] });
    expect(cuse.splitLaunchArgs('"未闭合')).toMatchObject({ error: expect.stringContaining('引号') });
    const src = fs.readFileSync(path.join(__dirname, '../utils/cuse.js'), 'utf8');
    expect(src).not.toContain("'start', '', cmd");
    expect(src).toContain("spawn(cmd, parsed.args, { detached: true, stdio: 'ignore'");
  });
});
