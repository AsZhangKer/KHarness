/**
 * API 中转到上游时必须原样携带提供商的「完整 URL」标记。
 * 漏掉 full_url 会把 .../v1/chat/completions 再拼一次 /chat/completions，
 * 上游实际收到的就是 /v1/chat/completions/chat/completions（404 Invalid URL）。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-relay-full-url-'));
process.env.KH_DATA_DIR = path.join(T, 'data');
fs.mkdirSync(process.env.KH_DATA_DIR, { recursive: true });

let db;
let relay;
let upstream;
let upstreamBase;
let relaySrv;
let relayBase;
const hits = [];

const listen = (srv) => new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${srv.address().port}`)));

beforeAll(async () => {
  const database = require('../database');
  database.initDatabase();
  db = database.db;
  relay = require('../utils/relay');

  upstream = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      hits.push({ method: req.method, url: req.url, body });
      if (req.method === 'POST' && req.url === '/v1/chat/completions') {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({
          id: 'chatcmpl-up', object: 'chat.completion', model: 'up-model',
          choices: [{ index: 0, message: { role: 'assistant', content: 'openai-full-ok' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 1, completion_tokens: 2 },
        }));
      }
      if (req.method === 'POST' && req.url === '/v1/responses') {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({
          id: 'resp_up', object: 'response', status: 'completed', model: 'up-model',
          output: [{ type: 'message', id: 'msg_up', role: 'assistant', content: [{ type: 'output_text', text: 'responses-full-ok', annotations: [] }] }],
          usage: { input_tokens: 1, output_tokens: 2 },
        }));
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: `Invalid URL (POST ${req.url})`, type: 'invalid_request_error', param: '', code: '' } }));
    });
  });
  upstreamBase = await listen(upstream);

  relay.setApiKey('relay-full-url-test-key');
  relaySrv = http.createServer((req, res) => relay._internal.handleRequest(req, res));
  relayBase = await listen(relaySrv);
});

afterAll(async () => {
  await new Promise((r) => relaySrv ? relaySrv.close(r) : r());
  await new Promise((r) => upstream ? upstream.close(r) : r());
  try { relay?.shutdown(); } catch { /* ignore */ }
  try { db?.close(); } catch { /* ignore */ }
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 2, retryDelay: 50 }); } catch { /* ignore */ }
});

function addRoute({ name, base_url, full_url, api_style, public_model }) {
  const pid = Number(db.prepare('INSERT INTO ai_providers (name, base_url, api_key, full_url, api_style) VALUES (?, ?, ?, ?, ?)')
    .run(name, base_url, 'upstream-fixture-key', full_url ? 1 : 0, api_style).lastInsertRowid);
  const rid = Number(db.prepare('INSERT INTO relays (name, provider_id, passthrough) VALUES (?, ?, 0)')
    .run(name, pid).lastInsertRowid);
  db.prepare('INSERT INTO relay_models (relay_id, upstream_model_id, public_model_id) VALUES (?, ?, ?)')
    .run(rid, 'up-model', public_model);
  return { pid, rid };
}

async function callRelay(publicModel) {
  const res = await fetch(`${relayBase}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer relay-full-url-test-key' },
    body: JSON.stringify({ model: publicModel, messages: [{ role: 'user', content: '你好' }] }),
  });
  return { status: res.status, json: await res.json() };
}

describe('API 中转保留提供商的完整 URL 设置', () => {
  it('完整 OpenAI 地址不再重复追加 /chat/completions；普通前缀仍按老规则拼接', async () => {
    addRoute({ name: 'full-openai', base_url: `${upstreamBase}/v1/chat/completions`, full_url: 1, api_style: 'openai', public_model: 'pub-openai-full' });
    addRoute({ name: 'prefix-openai', base_url: `${upstreamBase}/v1`, full_url: 0, api_style: 'openai', public_model: 'pub-openai-prefix' });

    const full = await callRelay('pub-openai-full');
    expect(full.status, JSON.stringify(full.json)).toBe(200);
    expect(full.json.choices[0].message.content).toBe('openai-full-ok');
    const fullHit = hits.at(-1);
    expect(fullHit.url).toBe('/v1/chat/completions');
    expect(fullHit.url).not.toContain('/chat/completions/chat/completions');

    const prefixed = await callRelay('pub-openai-prefix');
    expect(prefixed.status, JSON.stringify(prefixed.json)).toBe(200);
    expect(prefixed.json.choices[0].message.content).toBe('openai-full-ok');
    expect(hits.at(-1).url).toBe('/v1/chat/completions');
  });

  it('完整 Responses 地址不再重复追加 /responses，中转入口仍保持 OpenAI 兼容', async () => {
    addRoute({ name: 'full-responses', base_url: `${upstreamBase}/v1/responses`, full_url: 1, api_style: 'responses', public_model: 'pub-responses-full' });
    const result = await callRelay('pub-responses-full');
    expect(result.status, JSON.stringify(result.json)).toBe(200);
    expect(result.json.choices[0].message.content).toBe('responses-full-ok');
    expect(hits.at(-1).url).toBe('/v1/responses');
    expect(hits.at(-1).url).not.toContain('/responses/responses');
  });

  it('中转查询确实带回 full_url，且修复后的 provider 会把它交给协议层', () => {
    const route = relay.lookupModel('pub-openai-full');
    expect(route.full_url).toBe(1);
    const src = fs.readFileSync(path.resolve(__dirname, '../utils/relay.js'), 'utf8');
    expect(src).toMatch(/api_style:\s*route\.api_style,\s*\n\s*full_url:\s*route\.full_url,/);
  });
});
