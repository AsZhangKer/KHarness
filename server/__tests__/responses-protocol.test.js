import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const protocols = require('../utils/protocols');
const provider = { api_style: 'responses', base_url: 'https://example.invalid/team/api/v1' };
const output = [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '测试通过', annotations: [] }] }];
const usage = { input_tokens: 30, output_tokens: 12, input_tokens_details: { cached_tokens: 10 }, output_tokens_details: { reasoning_tokens: 4 } };
const complete = { type: 'response.completed', response: { status: 'completed', output, usage } };
const call = { type: 'function_call', id: 'fc_item', call_id: 'call_1', name: 'plan_list', arguments: '{}' };

describe('Responses 协议适配', () => {
  it('只有 Base URL 时拼接一次，完整地址保持路径和查询；模型列表是同级端点', () => {
    const p = { ...provider, base_url: 'https://example.invalid/team/api/v1/responses?api-version=preview', full_url: 1 };
    expect(protocols.buildChatRequest(provider, { messages: [] }).url).toBe('https://example.invalid/team/api/v1/responses');
    expect(protocols.buildChatRequest(p, { messages: [] }).url).toBe(p.base_url);
    expect(protocols.listRequest(p).url).toBe('https://example.invalid/team/api/v1/models?api-version=preview');
    expect(protocols.listRequest({ ...p, base_url: 'https://example.invalid/gateway/run' })).toBeNull();
    for (const [style, suffix] of [['openai', '/chat/completions'], ['anthropic', '/messages']]) {
      const old = { ...provider, api_style: style };
      expect(protocols.buildChatRequest(old, { messages: [] }).url).toBe(old.base_url + suffix);
      const full = { ...old, full_url: 1, base_url: 'https://example.invalid/gateway' };
      expect(protocols.buildChatRequest(full, { messages: [] }).url).toBe(full.base_url);
    }
  });

  it('Responses 请求携带 Codex CLI 身份头，会话 ID 稳定且不污染其它协议', () => {
    const first = protocols.buildChatRequest(provider, { messages: [] }, { sessionId: 'kh-chat-42' }).headers;
    const again = protocols.buildChatRequest(provider, { messages: [] }, { sessionId: 'kh-chat-42' }).headers;
    const other = protocols.buildChatRequest(provider, { messages: [] }, { sessionId: 'kh-chat-43' }).headers;
    expect(first['User-Agent']).toMatch(/^codex_cli_rs\/0\.180\.0 \(.+; (x86_64|aarch64)\) xterm-256color \(codex_cli_rs; 0\.180\.0\)$/);
    expect(first.originator).toBe('codex_cli_rs');
    expect(first.version).toBe('0.180.0');
    expect(first['session-id']).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(first['thread-id']).toBe(first['session-id']);
    expect(first['x-client-request-id']).toBe(first['session-id']);
    expect(again['session-id']).toBe(first['session-id']);
    expect(other['session-id']).not.toBe(first['session-id']);
    expect(protocols.listRequest({ ...provider, full_url: 0 }).headers.originator).toBe('codex_cli_rs');
    const openai = protocols.buildChatRequest({ ...provider, api_style: 'openai' }, { messages: [] }, { sessionId: 'kh-chat-42' }).headers;
    expect(openai.originator).toBeUndefined();
    expect(openai['User-Agent']).toBeUndefined();
  });

  it('映射历史、图片、函数定义和结果，不发送 Chat Completions 专属字段', () => {
    const image = 'data:image/png;base64,ABCDEFGHIJKLMNOP';
    const body = protocols.buildChatRequest(provider, {
      model: 'fixture', stream: true, store: true, max_tokens: 200, temperature: 0.7, stream_options: { include_usage: true },
      messages: [
        { role: 'system', content: 'System fixture' }, { role: 'user', content: [{ type: 'text', text: '看图' }, { type: 'image_url', image_url: { url: image } }] },
        { role: 'assistant', content: '检查', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'plan_list', arguments: '{}' } }] },
        { role: 'tool', content: 'none', tool_call_id: 'call_1' },
      ],
      tools: [{ type: 'function', function: { name: 'plan_list', parameters: { type: 'object' } } }], tool_choice: { type: 'function', function: { name: 'plan_list' } }, reasoning_effort: 'high',
    }).body;
    expect(body).toMatchObject({ model: 'fixture', stream: true, store: false, max_output_tokens: 200, reasoning: { effort: 'high' }, tool_choice: { type: 'function', name: 'plan_list' } });
    expect(body.input).toEqual([
      { role: 'system', content: [{ type: 'input_text', text: 'System fixture' }] },
      { role: 'user', content: [{ type: 'input_text', text: '看图' }, { type: 'input_image', image_url: image, detail: 'auto' }] },
      { role: 'assistant', content: [{ type: 'input_text', text: '检查' }] },
      { type: 'function_call', call_id: 'call_1', name: 'plan_list', arguments: '{}' },
      { type: 'function_call_output', call_id: 'call_1', output: 'none' },
    ]);
    expect(body.tools[0]).toMatchObject({ type: 'function', name: 'plan_list', strict: false });
    for (const key of ['messages', 'stream_options', 'temperature', 'max_tokens']) expect(body).not.toHaveProperty(key);
  });

  it('SSE 不重复正文，调用用 call_id 而不是输出 item 的 id，并跳过中断的调用', () => {
    const norm = protocols.createChunkNormalizer(provider);
    expect(norm({ type: 'response.output_text.delta', output_index: 0, delta: '测试通过' }).choices[0].delta.content).toBe('测试通过');
    expect(norm({ type: 'response.reasoning_summary_text.delta', output_index: 2, delta: '推理' }).choices[0].delta.reasoning_content).toBe('推理');
    expect(norm({ type: 'response.output_item.added', output_index: 1, item: { ...call, arguments: '' } })).toBeNull();
    expect(norm({ type: 'response.function_call_arguments.delta', output_index: 1, delta: '{' })).toBeNull();
    expect(norm({ type: 'response.function_call_arguments.delta', output_index: 1, delta: '}' })).toBeNull();
    const end = norm({ ...complete, response: { ...complete.response, output: [...output, call] } });
    expect(end.choices[0]).toMatchObject({ finish_reason: 'tool_calls', delta: { tool_calls: [{ index: 0, id: 'call_1', function: { arguments: '{}' } }] } });
    expect(end.choices[0].delta).not.toHaveProperty('content');
    expect(end.usage).toMatchObject({ prompt_tokens: 30, completion_tokens: 12, prompt_tokens_details: { cached_tokens: 10 }, completion_tokens_details: { reasoning_tokens: 4 } });
    const partial = protocols.createChunkNormalizer(provider);
    partial({ type: 'response.output_item.added', item: call });
    expect(partial({ type: 'response.incomplete', response: { output: [call] } }).choices[0]).toMatchObject({ finish_reason: 'length', delta: {} });
    expect(protocols.createChunkNormalizer(provider)({ type: 'response.failed', response: { error: { message: 'fixture failure' } } })).toEqual({ error: { message: 'fixture failure' } });
    expect(protocols.normalizeReply(provider, complete.response)).toMatchObject({ choices: [{ message: { content: '测试通过' }, finish_reason: 'stop' }], usage: end.usage });
  });
});

describe('只开放 Responses 的上游', () => {
  let server, db, dir, base, id, model;
  const hits = [];
  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-responses-'));
    process.env.KH_DATA_DIR = dir;
    const database = require('../database');
    database.initDatabase();
    db = database.db;
    const express = require('express');
    const app = express();
    app.use(express.json());
    app.post('/gateway/v1/chat/completions', (_req, res) => res.status(400).json({ error: { code: 'chat_completions_disabled' } }));
    app.get('/gateway/v1/models', (_req, res) => res.json({ data: [{ id: 'fixture' }] }));
    app.post('/gateway/v1/responses', (req, res) => {
      const ua = String(req.headers['user-agent'] || '');
      if (req.headers.originator !== 'codex_cli_rs' || !/^codex_cli_rs\/0\.180\.0 /.test(ua) || !req.headers['session-id']) {
        return res.status(403).json({ error: { code: 'client_not_allowed', message: '本站 OpenAI 模型仅支持最新官方交互式编程客户端使用，请升级客户端至最新版本后重试', type: 'permission_error' } });
      }
      hits.push({ url: req.originalUrl, auth: req.headers.authorization, body: req.body, ua, originator: req.headers.originator, sid: req.headers['session-id'] });
      if (!req.body.input || 'messages' in req.body) return res.status(400).json({ error: { message: 'expected Responses input' } });
      if (!req.body.stream) return res.json(complete.response);
      const toolRound = req.body.tools?.some(t => t.name === 'plan_list') && !req.body.input.some(t => t.type === 'function_call_output');
      const events = toolRound ? [
        { type: 'response.output_item.added', output_index: 0, item: { ...call, arguments: '' } },
        { type: 'response.function_call_arguments.delta', output_index: 0, delta: '{}' },
        { type: 'response.completed', response: { ...complete.response, output: [call] } },
      ] : [{ type: 'response.output_text.delta', output_index: 0, delta: '测试通过' }, complete];
      res.type('text/event-stream').end(events.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''));
    });
    app.use('/api/ai', require('../routes/ai'));
    await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
    base = `http://127.0.0.1:${server.address().port}`;
  });

  afterAll(async () => {
    await new Promise(resolve => server ? server.close(resolve) : resolve());
    db?.close();
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  function req(endpoint, body, method = body ? 'POST' : 'GET') {
    return fetch(`${base}/api/ai${endpoint}`, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(10000) });
  }
  async function data(endpoint, body, method) {
    const res = await req(endpoint, body, method);
    const json = await res.json();
    expect(res.ok, json.message).toBe(true);
    return json.data;
  }

  it('完整 URL 保存、复制、回读；旧提供商默认关闭；拒绝仅填前缀', async () => {
    const config = { name: 'OpenAI Responses fixture', base_url: `${base}/gateway/v1/responses?api-version=preview`, full_url: 1, api_key: 'test-credential' };
    expect((await req('/providers', { ...config, base_url: `${base}/gateway/v1` })).status).toBe(400);
    expect((await req('/providers', { ...config, base_url: `${base}/gateway/v1/responses#fragment` })).status).toBe(400);
    id = (await data('/providers', config)).id;
    const copy = (await data(`/providers/${id}/duplicate`, {})).id;
    const old = Number(db.prepare('INSERT INTO ai_providers(name,base_url,api_key) VALUES (?,?,?)').run('old style', `${base}/gateway/v1`, 'old-fixture-key').lastInsertRowid);
    await data(`/providers/${id}`, { home_url: base }, 'PUT');
    const providers = await data('/providers');
    for (const key of [id, copy]) expect(providers.find(p => p.id === key)).toMatchObject({ full_url: 1, api_style: 'responses', base_url: config.base_url });
    expect(providers.find(p => p.id === old).full_url).toBe(0);
    expect((await data(`/providers/${id}/remote-models`)).list).toEqual([{ model_id: 'fixture', existed: false }]);
    model = (await data('/models', { provider_id: id, model_id: 'fixture', display_name: 'Fixture', supports_thinking: 0 })).id;
  });

  it('真路由中的模型测速、Agent 对话与函数回喂都只发向完整 Responses URL', async () => {
    expect((await data('/test', { model_id: model })).results[0]).toMatchObject({ status: 'ok' });
    expect(db.prepare('SELECT reply FROM ai_model_results WHERE model_row_id = ?').get(model)?.reply).toBe('测试通过');
    const chat = await data('/chats', { model_row_id: model, plan_mode: true });
    const beforeChat = hits.length;
    const res = await req('/chat', { chat_id: chat.id, content: '检查计划列表后回复。', model_row_id: model, agent: true, plan_mode: true });
    expect(res.ok).toBe(true);
    const frames = (await res.text()).split('\n').filter(l => l.startsWith('data: ')).map(l => JSON.parse(l.slice(6)));
    expect(frames.filter(e => e.t === 'delta').map(e => e.text).join('')).toContain('测试通过');
    expect(frames.some(e => e.t === 'error')).toBe(false);
    expect(hits.every(h => h.url === '/gateway/v1/responses?api-version=preview' && h.auth === 'Bearer test-credential')).toBe(true);
    expect(hits.every(h => h.originator === 'codex_cli_rs' && /^codex_cli_rs\/0\.180\.0 /.test(h.ua) && h.sid)).toBe(true);
    expect(new Set(hits.slice(beforeChat).map(h => h.sid)).size).toBe(1);
    expect(hits.some(h => h.body.input.some(t => t.type === 'function_call_output' && t.call_id === 'call_1'))).toBe(true);
  });
});
