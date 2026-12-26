// 基于 KHarness 的 OpenAI 兼容 API 中转。
// 所有中转共用一个监听端口 / 一个 API Key / 一张映射表；配置存数据库，收到请求时实时查表。
const http = require('node:http');
const crypto = require('node:crypto');
const { db } = require('../database');
const protocols = require('./protocols');
const thinking = require('./thinking');
const proxy = require('./proxy');

let server = null;
let listeningPort = 0;
let lastError = '';
let starting = null;

function getSetting(key, def = '') {
  try {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    return row && row.value != null ? String(row.value) : def;
  } catch (e) { return def; }
}

function setSetting(key, value) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, String(value));
}

function isEnabled() { return getSetting('relay_enabled', '0') === '1'; }
function configuredPort() { const n = parseInt(getSetting('relay_port', '0'), 10); return Number.isInteger(n) && n >= 0 && n <= 65535 ? n : 0; }
function apiKey() { return getSetting('relay_api_key', ''); }
function ensureApiKey() {
  let k = apiKey();
  if (!k) {
    k = `kh_${crypto.randomBytes(24).toString('hex')}`;
    setSetting('relay_api_key', k);
  }
  return k;
}
function setApiKey(raw) {
  const key = String(raw ?? '').trim();
  if (!key) throw Object.assign(new Error('API Key 不能为空'), { status: 400 });
  if (key.length > 300) throw Object.assign(new Error('API Key 最长 300 个字符'), { status: 400 });
  setSetting('relay_api_key', key);
  return key;
}
function generateApiKey() {
  const key = `kh_${crypto.randomBytes(24).toString('hex')}`;
  setSetting('relay_api_key', key);
  return key;
}

function localUrls(port) {
  const out = [`http://localhost:${port}/v1`];
  try {
    const nets = require('node:os').networkInterfaces();
    for (const list of Object.values(nets)) {
      for (const n of list || []) {
        if (n && n.family === 'IPv4' && !n.internal && n.address) out.push(`http://${n.address}:${port}/v1`);
      }
    }
  } catch (e) { /* 取网卡失败只给 localhost */ }
  return out;
}

function status() {
  const enabled = isEnabled();
  const port = listeningPort || configuredPort();
  return {
    enabled,
    listening: !!server,
    port,
    configured_port: configuredPort(),
    error: enabled ? lastError : '',
    api_key: apiKey(),
    urls: server ? localUrls(listeningPort) : [],
  };
}

/* ---------------- 配置读取 ---------------- */

function readRelay(id) {
  const row = db.prepare(`SELECT r.*, p.name AS provider_name, p.base_url AS provider_base_url
    FROM relays r LEFT JOIN ai_providers p ON p.id = r.provider_id WHERE r.id = ?`).get(Number(id));
  if (!row) return null;
  row.models = db.prepare('SELECT id, upstream_model_id, public_model_id FROM relay_models WHERE relay_id = ? ORDER BY id ASC').all(row.id);
  return row;
}

function listRelays() {
  const rows = db.prepare(`SELECT r.*, p.name AS provider_name, p.base_url AS provider_base_url
    FROM relays r LEFT JOIN ai_providers p ON p.id = r.provider_id ORDER BY r.id DESC`).all();
  const modelStmt = db.prepare('SELECT id, upstream_model_id, public_model_id FROM relay_models WHERE relay_id = ? ORDER BY id ASC');
  return rows.map((r) => ({ ...r, models: modelStmt.all(r.id) }));
}

function lookupModel(publicModel) {
  return db.prepare(`SELECT rm.public_model_id, rm.upstream_model_id, r.id AS relay_id, r.name AS relay_name,
      r.provider_id, r.passthrough, r.rpm, r.rph, r.rpd, r.max_thinking_level,
      p.name AS provider_name, p.base_url, p.api_key, p.proxy_enabled, p.proxy_host, p.proxy_port,
      p.api_style, p.full_url, p.max_tokens, p.custom
    FROM relay_models rm JOIN relays r ON r.id = rm.relay_id
    JOIN ai_providers p ON p.id = r.provider_id
    WHERE rm.public_model_id = ? COLLATE NOCASE LIMIT 1`).get(String(publicModel || ''));
}

function listPublicModels() {
  return db.prepare(`SELECT rm.public_model_id, rm.upstream_model_id, r.id AS relay_id, r.name AS relay_name, r.provider_id
    FROM relay_models rm JOIN relays r ON r.id = rm.relay_id
    JOIN ai_providers p ON p.id = r.provider_id
    ORDER BY rm.public_model_id COLLATE NOCASE ASC`).all();
}

/* ---------------- 限流（每中转独立滑动窗口） ---------------- */
const rateBuckets = new Map(); // relayId -> [timestamp...]
function rateLimitError(route) {
  const id = Number(route.relay_id);
  const now = Date.now();
  const arr = rateBuckets.get(id) || [];
  const dayAgo = now - 86400000;
  while (arr.length && arr[0] <= dayAgo) arr.shift();
  const c60 = arr.filter((t) => t > now - 60000).length;
  const c3600 = arr.filter((t) => t > now - 3600000).length;
  const rpm = Number(route.rpm) || 0, rph = Number(route.rph) || 0, rpd = Number(route.rpd) || 0;
  if (rpm > 0 && c60 >= rpm) return { limit: 'RPM', max: rpm, used: c60, retryAfter: 60 };
  if (rph > 0 && c3600 >= rph) return { limit: 'RPH', max: rph, used: c3600, retryAfter: 3600 };
  if (rpd > 0 && arr.length >= rpd) return { limit: 'RPD', max: rpd, used: arr.length, retryAfter: 86400 };
  arr.push(now);
  rateBuckets.set(id, arr);
  return null;
}

/* ---------------- 思考等级上限 ---------------- */
const EFFORT_RANK = { none: 0, off: 0, minimal: 1, low: 2, medium: 3, high: 4, xhigh: 5, max: 5, ultra: 5 };
const CANON_EFFORT = { 1: 'minimal', 2: 'low', 3: 'medium', 4: 'high', 5: 'xhigh' };
function clampEffortValue(value, maxLevel) {
  const maxRank = EFFORT_RANK[String(maxLevel || '').toLowerCase()];
  if (!maxRank) return value;
  const rank = EFFORT_RANK[String(value || '').toLowerCase()];
  if (rank == null || rank <= maxRank) return value;
  return CANON_EFFORT[maxRank] || value;
}
function applyThinkingLimit(payload, maxLevel) {
  const max = String(maxLevel || '').trim().toLowerCase();
  if (!max) return;
  if (typeof payload.reasoning_effort === 'string') {
    payload.reasoning_effort = clampEffortValue(payload.reasoning_effort, max);
  }
  if (payload.reasoning && typeof payload.reasoning === 'object' && typeof payload.reasoning.effort === 'string') {
    payload.reasoning = { ...payload.reasoning, effort: clampEffortValue(payload.reasoning.effort, max) };
  }
  if (payload.thinking && typeof payload.thinking === 'object' && payload.thinking.budget_tokens != null) {
    const maxBudget = thinking.effortBudget(max);
    const current = Number(payload.thinking.budget_tokens);
    if (Number.isFinite(current) && current > maxBudget) payload.thinking = { ...payload.thinking, budget_tokens: maxBudget };
  }
  if (payload.thinking && typeof payload.thinking === 'object' && payload.thinking.budget != null) {
    const maxBudget = thinking.effortBudget(max);
    const current = Number(payload.thinking.budget);
    if (Number.isFinite(current) && current > maxBudget) payload.thinking = { ...payload.thinking, budget: maxBudget };
  }
}

/* ---------------- 中转 HTTP 服务 ---------------- */
function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, x-api-key, api-key',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  };
}
function sendJson(res, status, obj, extra = {}) {
  if (res.writableEnded || res.destroyed) return;
  const data = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': data.length,
    ...corsHeaders(),
    ...extra,
  });
  res.end(data);
}
function oaiError(res, status, message, type = 'invalid_request_error', code = null, extra = {}) {
  sendJson(res, status, { error: { message: String(message || 'error'), type, param: null, code } }, extra);
}
function readRequestBody(req, limit = 50 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(Object.assign(new Error('请求体过大'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
function authorized(req) {
  const key = apiKey();
  if (!key) return true;
  const auth = String(req.headers.authorization || '');
  const bearer = auth.replace(/^Bearer\s+/i, '').trim();
  const alt = String(req.headers['x-api-key'] || req.headers['api-key'] || '').trim();
  return bearer === key || alt === key;
}
function extractErrorText(raw, parsed) {
  if (parsed && typeof parsed === 'object') {
    if (parsed.error) return typeof parsed.error === 'string' ? parsed.error : (parsed.error.message || JSON.stringify(parsed.error));
    if (parsed.message) return String(parsed.message);
  }
  return String(raw || '').slice(0, 500) || '上游返回错误';
}
function newCompletionId() { return `chatcmpl-khrelay-${crypto.randomBytes(12).toString('hex')}`; }

function standardCompletion(provider, data, alias, id, created) {
  const norm = protocols.normalizeReply(provider, data) || {};
  const choices = (Array.isArray(norm.choices) ? norm.choices : []).map((c, i) => {
    const m = c && c.message ? c.message : {};
    const message = { role: m.role || 'assistant', content: m.content == null ? '' : m.content };
    const reasoning = m.reasoning_content != null ? m.reasoning_content : m.reasoning;
    if (reasoning != null && reasoning !== '') message.reasoning_content = reasoning;
    if (Array.isArray(m.tool_calls) && m.tool_calls.length) message.tool_calls = m.tool_calls;
    if (m.function_call) message.function_call = m.function_call;
    return { index: Number.isInteger(c.index) ? c.index : i, message, finish_reason: c.finish_reason || 'stop' };
  });
  if (!choices.length) choices.push({ index: 0, message: { role: 'assistant', content: '' }, finish_reason: 'stop' });
  const out = { id, object: 'chat.completion', created, model: alias, choices };
  if (norm.usage && typeof norm.usage === 'object') out.usage = norm.usage;
  else if (data && data.usage) out.usage = data.usage;
  return out;
}
function standardChunk(norm, alias, id, created) {
  const choices = (Array.isArray(norm.choices) ? norm.choices : []).map((c, i) => {
    const delta = c && c.delta && typeof c.delta === 'object' ? c.delta : {};
    return {
      index: Number.isInteger(c && c.index) ? c.index : i,
      delta,
      finish_reason: c && c.finish_reason != null ? c.finish_reason : null,
    };
  });
  const out = { id, object: 'chat.completion.chunk', created, model: alias, choices };
  if (norm.usage && typeof norm.usage === 'object') out.usage = norm.usage;
  return out;
}
function writeSse(res, obj) {
  if (res.writableEnded || res.destroyed) return;
  try {
    res.write(`data: ${JSON.stringify(obj)}\n\n`);
    if (typeof res.flush === 'function') res.flush();
  } catch (e) { /* 客户端已断开 */ }
}

async function handleModels(req, res) {
  if (!authorized(req)) return oaiError(res, 401, 'Invalid API key', 'invalid_request_error', 'invalid_api_key');
  const list = listPublicModels().map((m) => ({
    id: m.public_model_id,
    object: 'model',
    created: 1700000000,
    owned_by: 'kharness-relay',
  }));
  return sendJson(res, 200, { object: 'list', data: list });
}

async function handleChat(req, res) {
  if (!authorized(req)) return oaiError(res, 401, 'Invalid API key', 'invalid_request_error', 'invalid_api_key');
  let body;
  try {
    const text = await readRequestBody(req);
    body = JSON.parse(text || '{}');
  } catch (e) {
    return oaiError(res, e.status || 400, e.status === 413 ? e.message : '请求体不是合法 JSON');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return oaiError(res, 400, '请求体需为 JSON 对象');
  const alias = String(body.model || '').trim();
  if (!alias) return oaiError(res, 400, '缺少 model 字段', 'invalid_request_error', 'missing_model');
  const route = lookupModel(alias);
  if (!route) return oaiError(res, 404, `模型「${alias}」不存在于中转配置中`, 'invalid_request_error', 'model_not_found');
  const limited = rateLimitError(route);
  if (limited) {
    return oaiError(res, 429, `中转 ${limited.limit} 限流：${limited.used}/${limited.max}`, 'rate_limit_error', 'rate_limit_exceeded', { 'Retry-After': String(limited.retryAfter) });
  }

  const payload = { ...body, model: route.upstream_model_id };
  applyThinkingLimit(payload, route.max_thinking_level);
  const clientStream = !!body.stream;
  const provider = {
    id: route.provider_id,
    name: route.provider_name,
    base_url: route.base_url,
    api_key: route.api_key,
    proxy_enabled: route.proxy_enabled,
    proxy_host: route.proxy_host,
    proxy_port: route.proxy_port,
    api_style: route.api_style,
    full_url: route.full_url,
    max_tokens: route.max_tokens,
    custom: route.custom,
  };
  let upReq;
  try {
    upReq = protocols.buildChatRequest(provider, payload, { sessionId: `relay-${route.relay_id}-${Date.now().toString(36)}` });
  } catch (e) {
    return oaiError(res, 502, `构造上游请求失败：${String(e.message || e)}`, 'upstream_error');
  }
  const controller = new AbortController();
  res.on('close', () => { if (!res.writableEnded) { try { controller.abort(); } catch (e) { /* 已结束 */ } } });
  let upstream;
  try {
    upstream = await fetch(upReq.url, {
      method: upReq.method || 'POST',
      headers: upReq.headers || {},
      body: typeof upReq.body === 'string' ? upReq.body : JSON.stringify(upReq.body || {}),
      signal: controller.signal,
      dispatcher: proxy.proxyFor(provider),
    });
  } catch (e) {
    if (controller.signal.aborted) return;
    return oaiError(res, 502, `连接上游失败：${String(e.message || e)}`, 'upstream_error');
  }
  const passthrough = Number(route.passthrough) === 1;
  const upType = String(upstream.headers.get('content-type') || '');
  if (passthrough) {
    const headers = { ...corsHeaders() };
    if (upType) headers['Content-Type'] = upType;
    const cache = upstream.headers.get('cache-control');
    if (cache) headers['Cache-Control'] = cache;
    res.writeHead(upstream.status, headers);
    try {
      if (upstream.body) {
        for await (const chunk of upstream.body) {
          if (res.writableEnded || res.destroyed) break;
          res.write(Buffer.from(chunk));
          if (typeof res.flush === 'function') res.flush();
        }
      }
    } catch (e) { /* 客户端断开或上游结束 */ }
    res.end();
    return;
  }

  if (!upstream.ok) {
    let raw = '';
    try { raw = await upstream.text(); } catch (e) { /* ignore */ }
    let parsed = null;
    try { parsed = JSON.parse(raw); } catch (e) { /* ignore */ }
    return oaiError(res, upstream.status || 502, extractErrorText(raw, parsed), 'upstream_error', String(upstream.status || 502));
  }

  const createdAt = Math.floor(Date.now() / 1000);
  const id = newCompletionId();
  const isSse = /text\/event-stream/i.test(upType);
  if (!isSse) {
    let data = null;
    try { data = await upstream.json(); } catch (e) {
      return oaiError(res, 502, '上游返回不是合法 JSON', 'upstream_error');
    }
    const out = standardCompletion(provider, data, alias, id, createdAt);
    return sendJson(res, 200, out);
  }

  // 非透传 + 流式：把上游（OpenAI / Anthropic / custom）统一翻成标准 OpenAI SSE 分片
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
    ...corsHeaders(),
  });
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
  const normalizer = protocols.createChunkNormalizer(provider);
  const decoder = new TextDecoder();
  let buf = '';
  let sawFinish = false;
  const processFrame = (frame) => {
    const dataLines = frame.split(/\r?\n/).filter((l) => l.startsWith('data:'));
    if (!dataLines.length) return;
    const raw = dataLines.map((l) => l.slice(5).trim()).join('\n').trim();
    if (!raw || raw === '[DONE]') return;
    let obj = null;
    try { obj = JSON.parse(raw); } catch (e) { return; }
    let norm = null;
    try { norm = normalizer ? normalizer(obj, raw) : obj; } catch (e) { norm = obj; }
    if (!norm) return;
    if (norm.error) {
      writeSse(res, { error: { message: extractErrorText('', norm), type: 'upstream_error' } });
      return;
    }
    const chunk = standardChunk(norm, alias, id, createdAt);
    if (chunk.choices.some((c) => c.finish_reason)) sawFinish = true;
    // 只有 usage 没有 choices 的归一化帧（Anthropic message_start）也可以发空 choices 的标准 usage 块
    if (!chunk.choices.length && !chunk.usage) return;
    writeSse(res, chunk);
  };
  try {
    if (upstream.body) {
      for await (const part of upstream.body) {
        if (res.writableEnded || res.destroyed) break;
        buf += decoder.decode(part, { stream: true });
        const frames = buf.split(/\r?\n\r?\n/);
        buf = frames.pop() || '';
        for (const frame of frames) processFrame(frame);
      }
      buf += decoder.decode();
      if (buf.trim()) processFrame(buf);
    }
  } catch (e) { /* 客户端断开或上游流中断 */ }
  if (!sawFinish && !res.writableEnded && !res.destroyed) {
    writeSse(res, { id, object: 'chat.completion.chunk', created: createdAt, model: alias, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
  }
  if (!res.writableEnded && !res.destroyed) res.write('data: [DONE]\n\n');
  if (!res.writableEnded) res.end();
}
async function handleRequest(req, res) {
  try {
    const url = new URL(req.url || '/', 'http://localhost');
    const pathname = url.pathname.replace(/\/+$/, '') || '/';
    if (req.method === 'OPTIONS') {
      res.writeHead(204, corsHeaders());
      res.end();
      return;
    }
    if (pathname === '/v1/models' && req.method === 'GET') return await handleModels(req, res);
    if (pathname.startsWith('/v1/models/') && req.method === 'GET') {
      if (!authorized(req)) return oaiError(res, 401, 'Invalid API key', 'invalid_request_error', 'invalid_api_key');
      const id = decodeURIComponent(pathname.slice('/v1/models/'.length));
      const found = lookupModel(id);
      if (!found) return oaiError(res, 404, `模型「${id}」不存在于中转配置中`, 'invalid_request_error', 'model_not_found');
      return sendJson(res, 200, { id: found.public_model_id, object: 'model', created: 1700000000, owned_by: 'kharness-relay' });
    }
    if (pathname === '/v1/chat/completions' && req.method === 'POST') return await handleChat(req, res);
    if (pathname === '/health' && req.method === 'GET') return sendJson(res, 200, { ok: true, service: 'kharness-relay' });
    return oaiError(res, 404, '接口不存在', 'invalid_request_error', 'not_found');
  } catch (e) {
    if (!res.headersSent) oaiError(res, 500, String(e.message || e), 'server_error');
    else { try { res.end(); } catch (e2) { /* ignore */ } }
  }
}

/* ---------------- 服务生命周期 ---------------- */
function listenOn(port) {
  return new Promise((resolve, reject) => {
    const srv = http.createServer(handleRequest);
    srv.once('error', (e) => { try { srv.close(); } catch (e2) { /* ignore */ } reject(e); });
    srv.listen(port, () => resolve({ srv, port: srv.address().port }));
  });
}
function closeServer(srv) {
  if (!srv) return Promise.resolve();
  return new Promise((resolve) => {
    try {
      if (typeof srv.closeAllConnections === 'function') srv.closeAllConnections();
      srv.close(() => resolve());
      setTimeout(resolve, 500).unref?.();
    } catch (e) { resolve(); }
  });
}
function portError(e, port) {
  const code = String(e && e.code || '');
  if (code === 'EADDRINUSE') return Object.assign(new Error(`端口 ${port} 已被占用`), { status: 409, code: 'EADDRINUSE' });
  if (code === 'EACCES') return Object.assign(new Error(`没有权限监听端口 ${port}`), { status: 409, code: 'EACCES' });
  return Object.assign(new Error(`启动中转服务失败：${String(e && e.message || e)}`), { status: 500 });
}

async function startSaved() {
  if (starting) return starting;
  starting = (async () => {
    const saved = configuredPort();
    try {
      const { srv, port } = await listenOn(saved); // port=0 => 系统分配空闲端口
      server = srv;
      listeningPort = port;
      lastError = '';
      setSetting('relay_port', String(port));
      server.on('close', () => { if (server === srv) { server = null; listeningPort = 0; } });
    } catch (e) {
      server = null;
      listeningPort = 0;
      lastError = portError(e, saved).message;
    } finally {
      starting = null;
    }
  })();
  return starting;
}

async function enable() {
  ensureApiKey();
  setSetting('relay_enabled', '1');
  if (!server) await startSaved();
  return status();
}

async function disable() {
  setSetting('relay_enabled', '0');
  const old = server;
  server = null;
  listeningPort = 0;
  lastError = '';
  await closeServer(old);
  return status();
}

async function setPort(rawPort) {
  const port = parseInt(rawPort, 10);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw Object.assign(new Error('端口号需为 0-65535 的整数（0 = 随机分配空闲端口）'), { status: 400 });
  }
  if (!server) {
    if (isEnabled()) {
      // 已启用但因端口占用没起来：设的新端口可用就直接拉起服务
      try {
        const { srv, port: actual } = await listenOn(port);
        server = srv;
        listeningPort = actual;
        lastError = '';
        setSetting('relay_port', String(actual));
        srv.on('close', () => { if (server === srv) { server = null; listeningPort = 0; } });
        return status();
      } catch (e) {
        throw portError(e, port);
      }
    }
    // 未运行时：0 直接挑一个空闲端口记下来；指定端口先试绑再释放，占用则报错
    try {
      const { srv, port: actual } = await listenOn(port);
      await closeServer(srv);
      setSetting('relay_port', String(actual));
      lastError = '';
      return status();
    } catch (e) {
      throw portError(e, port);
    }
  }
  if (port === listeningPort) {
    setSetting('relay_port', String(port));
    lastError = '';
    return status();
  }
  try {
    const { srv, port: actual } = await listenOn(port);
    const old = server;
    server = srv;
    listeningPort = actual;
    lastError = '';
    setSetting('relay_port', String(actual));
    srv.on('close', () => { if (server === srv) { server = null; listeningPort = 0; } });
    closeServer(old).catch(() => {});
    return status();
  } catch (e) {
    throw portError(e, port);
  }
}

async function autoStart() {
  if (!isEnabled() || server) return;
  try { await startSaved(); } catch (e) { lastError = String(e && e.message || e); }
}

function shutdown() {
  const old = server;
  server = null;
  listeningPort = 0;
  try { if (old) { old.close(); old.closeAllConnections?.(); } } catch (e) { /* ignore */ }
}

module.exports = {
  status, enable, disable, setPort, autoStart, shutdown, isEnabled,
  setApiKey, generateApiKey, apiKey, configuredPort,
  listRelays, readRelay, lookupModel, listPublicModels,
  applyThinkingLimit, rateLimitError,
  _internal: { handleRequest, listenOn, closeServer, standardCompletion, standardChunk, clampEffortValue, rateBuckets },
};
