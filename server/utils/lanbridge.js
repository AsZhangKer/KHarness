/**
 * lanbridge —— 局域网手机审批/回答桥（把 KHarness 的审批、ask_user 提问、中断「继续」
 * 推给同一局域网内的手机端，手机回执后裁决）。
 *
 * 协议完全复刻参考项目 JsonBridge.Sender（C#）/ JsonBridge_Receiver（Android）：
 *   · 发现：每秒从每张真实 IPv4 网卡发一次**组播**到 239.255.42.99:37020
 *     （手机端 DiscoveryListener joinGroup 同一个组播组；用 239.255.42.99 而非
 *     255.255.255.255，因为 Android 默认丢弃全局广播），载荷 {magic:"JSONBRIDGE/1",
 *     role:"win-controller", sid, name, tcp_port}
 *   · 传输：TCP 0.0.0.0:<tcp_port>，4 字节大端长度前缀 + UTF-8 JSON 帧（≤8MB）
 *   · 配对：手机首连自动绑定 cid+token；此后 sid/cid/token 三者校验，不符拒绝
 *   · 请求-响应：发 {type:"event", seq, payload} → 手机回 {type:"reply", seq, payload}，
 *     按 seq 配对
 *
 * 开关：settings.lanbridge_enabled（bool，默认关）。判定点与前端顶栏那颗「手机」开关共用。
 * 端口：settings.lanbridge_port（默认 45678，可改避开冲突）。
 */
const net = require('net');
const dgram = require('dgram');
const http = require('http');
const os = require('os');
const crypto = require('crypto');
const { db } = require('../database');

const MAGIC = 'JSONBRIDGE/1';
const MULTICAST_GROUP = '239.255.42.99';
const DISCOVERY_PORT = 37020;
const DEFAULT_TCP_PORT = 45678;
const MAX_FRAME = 8 * 1024 * 1024;
const HELLO_TIMEOUT_MS = 10 * 1000;
const PAIR_CONFIRM_TIMEOUT_MS = 2 * 60 * 1000;

function safeEqual(a, b) {
  const left = Buffer.from(String(a ?? ''), 'utf8');
  const right = Buffer.from(String(b ?? ''), 'utf8');
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

// ---------- 配对身份（存 settings 表，重启不丢） ----------
function readPair() {
  try {
    const sid = db.prepare("SELECT value FROM settings WHERE key = 'lanbridge_sid'").get()?.value;
    const pairedCid = db.prepare("SELECT value FROM settings WHERE key = 'lanbridge_paired_cid'").get()?.value;
    const token = db.prepare("SELECT value FROM settings WHERE key = 'lanbridge_token'").get()?.value;
    return { sid: sid || '', pairedCid: pairedCid || '', token: token || '' };
  } catch (e) { return { sid: '', pairedCid: '', token: '' }; }
}
function savePair(p) {
  const stmt = db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP");
  db.transaction(() => {
    stmt.run('lanbridge_sid', p.sid);
    stmt.run('lanbridge_paired_cid', p.pairedCid);
    stmt.run('lanbridge_token', p.token);
  })();
}
function ensureSid() {
  const p = readPair();
  if (!p.sid) { p.sid = crypto.randomBytes(16).toString('hex'); savePair(p); }
  return p;
}
function resetPairing() {
  clearPendingPair('pairing_reset');
  const p = { sid: ensureSid().sid, pairedCid: '', token: '' };
  savePair(p);
  return p;
}

// ---------- 开关 / 端口 ----------
function enabled() {
  try { return db.prepare("SELECT value FROM settings WHERE key = 'lanbridge_enabled'").get()?.value === '1'; } catch (e) { return false; }
}
function tcpPort() {
  // 环境变量优先：方便 dev 实例与安装版并存（同一个 45678 只能有一个在听，
  // 而手机是靠组播里广播的 tcpPort 连过来的，改了端口它自己会跟）
  const env = parseInt(process.env.KH_LANBRIDGE_PORT);
  if (Number.isInteger(env) && env >= 1024 && env <= 65535) return env;
  try {
    const n = parseInt(db.prepare("SELECT value FROM settings WHERE key = 'lanbridge_port'").get()?.value);
    return Number.isInteger(n) && n >= 1024 && n <= 65535 ? n : DEFAULT_TCP_PORT;
  } catch (e) { return DEFAULT_TCP_PORT; }
}

// ---------- 广播（组播，Android 能收到） ----------
// 手机端 DiscoveryListener 是 joinGroup(239.255.42.99) 收**组播**，后端必须发到同一个组播组。
// 这里只枚举各真实网卡的本地 IPv4（作为组播出口接口），不再算子网广播地址。
function broadcastTargets() {
  const out = [];
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const a of ifaces[name] || []) {
      if (a.family !== 'IPv4') continue;
      if (a.internal) continue;
      if (!a.netmask) continue;
      out.push({ local: a.address });
    }
  }
  return out;
}

// ---------- TCP 帧协议 ----------
function frameWrite(sock, obj) {
  const bytes = Buffer.from(JSON.stringify(obj), 'utf8');
  if (bytes.length < 1 || bytes.length > MAX_FRAME) return false;
  const header = Buffer.alloc(4);
  header.writeUInt32BE(bytes.length, 0);
  sock.write(Buffer.concat([header, bytes]));
  return true;
}
function frameReadAll(sock, onFrame) {
  let buf = Buffer.alloc(0);
  sock.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      if (buf.length < 4) return;
      const len = buf.readUInt32BE(0);
      if (len < 1 || len > MAX_FRAME) { sock.destroy(); return; }
      if (buf.length < 4 + len) return;
      const body = buf.slice(4, 4 + len).toString('utf8');
      buf = buf.slice(4 + len);
      try { onFrame(JSON.parse(body)); }
      catch (e) { /* 坏帧丢弃 */ }
    }
  });
}

// ---------- 会话 ----------
let server = null;
let broadcaster = null;
let session = null;      // 当前已配对的手机连接
let pendingPair = null;  // 等待桌面端确认的新手机配对请求
let seqCounter = 0;

function clearPendingPair(reason = '') {
  const pending = pendingPair;
  if (!pending) return null;
  pendingPair = null;
  clearTimeout(pending.timer);
  if (pending.sock && !pending.sock.destroyed) {
    if (reason) {
      try { frameWrite(pending.sock, { type: 'hello_ack', ok: false, error: reason }); } catch (e) { /* 已断开 */ }
    }
    try { pending.sock.destroy(); } catch (e) { /* 已断开 */ }
  }
  return pending;
}

/** 桌面端确认或拒绝一台新手机的配对请求。 */
function decidePairing(id, accept) {
  const pending = pendingPair;
  if (!pending) return { ok: false, accepted: false, error: '当前没有等待确认的新设备' };
  if (id && String(pending.id) !== String(id)) return { ok: false, accepted: false, error: '这条配对请求已失效' };
  return accept ? pending.approve() : pending.reject();
}
const pendingReplies = new Map();   // seq -> { resolve, timer, kind }
// seq -> 调用方上下文（如 { kind:'question', id }）。
// 手机端 reply 的载荷只有 { answered, answer } / { ok } 这类业务字段，
// 不带 kind/id，所以「这条回复是回给谁的」只能靠 push 时登记的 seq 来认领。
const seqContexts = new Map();

/** 登记 seq 上下文；问句/审批可能挂很久，加个上限防止只增不减 */
function rememberSeq(seq, ctx) {
  seqContexts.set(seq, ctx);
  if (seqContexts.size > 500) {
    const oldest = seqContexts.keys().next().value;
    seqContexts.delete(oldest);
  }
}
const listeners = new Set();        // 状态变化订阅（前端顶栏显示）
const replyListeners = new Set();   // 手机主动 reply（不在等待列表里）分发

function emitState() {
  const st = { running: !!server, connected: !!session, sid: ensureSid().sid };
  for (const fn of listeners) { try { fn(st); } catch (e) { /* 忽略 */ } }
}

// 广播载荷
function discoveryPayload() {
  const p = ensureSid();
  return JSON.stringify({
    magic: MAGIC,
    role: 'win-controller',
    sid: p.sid,
    name: 'KHarness',
    tcp_port: tcpPort(),
  });
}

function startBroadcaster() {
  if (broadcaster) return;
  if (process.env.KH_LANBRIDGE_NO_BROADCAST === '1') return;
  const send = () => {
    const bytes = Buffer.from(discoveryPayload(), 'utf8');
    // 手机端 DiscoveryListener 是 joinGroup(239.255.42.99) 收**组播**，
    // 后端必须发到同一个组播组，否则手机发现不到（旧实现发的是子网广播地址，两端对不上）。
    const targets = broadcastTargets();
    if (!targets.length) return;
    for (const t of targets) {
      try {
        const s = dgram.createSocket('udp4');
        s.on('error', () => { try { s.close(); } catch (e) {} });
        s.bind(() => {
          s.setMulticastInterface(t.local);   // 指定出口网卡（组播默认可能走错网卡）
          s.setMulticastTTL(1);               // 组播 TTL 显式设 1，保证跨网段一跳可达
          s.send(bytes, DISCOVERY_PORT, MULTICAST_GROUP, () => { try { s.close(); } catch (e) {} });
        });
      } catch (e) { /* 单卡失败不影响其他 */ }
    }
  };
  send();
  broadcaster = setInterval(send, 1000);
  if (broadcaster.unref) broadcaster.unref();
}

function stopBroadcaster() {
  if (broadcaster) { clearInterval(broadcaster); broadcaster = null; }
}

/* ════════════════════════════════════════════════════════════════════════
   HTTP 隧道：手机 → 本机 API
   ════════════════════════════════════════════════════════════════════════
   KH 的 HTTP 只绑 127.0.0.1（config.js 的 HOST 默认值），手机在局域网里根本连不上
   23261；而 lanbridge 是 0.0.0.0:45678，已经有一条「配对过的」TCP。

   所以手机要的一切 REST / SSE 都从这条连接上过：
     · 不额外开端口，不把 23261 暴露到局域网（暴露面就这一个已鉴权的 socket）
     · 鉴权沿用 hello 那套 sid/cid/token，不再造第二套
     · 手机端因此可以**直接复用电脑端那套 /api/ai/* 接口**，两边不会各走一套逻辑

   帧：
     手机 → 电脑  { type:'http_req', id, method, path, headers?, body? }
                  { type:'http_cancel', id }
     电脑 → 手机  { type:'http_res', id, status, headers }            ← 收到响应头
                  { type:'http_chunk', id, data }                    ← 流式分块（SSE 走这条）
                  { type:'http_end', id }                            ← 流结束
                  { type:'http_res', id, status, body }              ← 非流式一次给全
                  { type:'http_res', id, status:502, error }         ← 本机 API 挂了
   ════════════════════════════════════════════════════════════════════════ */

/** 只放行 /api/ai/ 下的接口：手机不该借这条隧道读别的本地服务（也不该能导出数据库） */
const TUNNEL_PREFIXES = ['/api/ai/'];
const TUNNEL_METHODS = new Set(['GET', 'POST', 'PATCH', 'DELETE']);
/** 正在跑的隧道请求：手机取消 / 连接断开时要能掐掉上游 */
const tunnels = new Map();

function tunnelAllowed(path) {
  const p = String(path || '');
  if (!p.startsWith('/') || p.startsWith('//')) return false;
  // 不许穿越：/api/ai/../../api/settings 能通过前缀判断，归一化之后才是 /api/settings
  if (p.includes('..')) return false;
  const bare = p.split('?')[0].split('#')[0];
  return TUNNEL_PREFIXES.some((pre) => bare.startsWith(pre));
}

function tunnelHttp(sock, msg, cid) {
  // 调试：确认手机的隧道请求真的到了电脑这一端
  console.log('[lanbridge] 隧道请求:', msg.method, msg.path, 'id=' + msg.id);
  const id = String(msg.id || '');
  const method = String(msg.method || 'GET').toUpperCase();
  const path = String(msg.path || '');
  if (!id || !TUNNEL_METHODS.has(method) || !tunnelAllowed(path)) {
    frameWrite(sock, { type: 'http_res', id, status: 400, error: 'bad_request' });
    return;
  }
  const { PORT } = require('../config');
  const raw = msg.body;
  const body = raw == null ? null : Buffer.from(typeof raw === 'string' ? raw : JSON.stringify(raw), 'utf8');
  const headers = Object.assign({}, msg.headers && typeof msg.headers === 'object' ? msg.headers : {});
  if (body) {
    if (!headers['content-type'] && !headers['Content-Type']) headers['content-type'] = 'application/json';
    headers['content-length'] = String(body.length);
  }
  // 隧道请求一律按本机回环身份发：手机那边不该能伪造 Host / X-Forwarded-*
  delete headers.host; delete headers.Host;

  const req = http.request({ host: '127.0.0.1', port: PORT, method, path, headers }, (res) => {
    const ctype = String(res.headers['content-type'] || '');
    const isStream = /\btext\/event-stream\b/i.test(ctype);
    // 流式才先发头帧（因为后面要持续推 chunk，头必须先到）；非流式攒齐了一次性发一整帧，
    // 免得手机端收到「只有头、没有 body」的那一帧就当成结束了。
    if (isStream) frameWrite(sock, { type: 'http_res', id, status: res.statusCode, headers: res.headers, stream: true });
    const { StringDecoder } = require('string_decoder');
    const dec = new StringDecoder('utf8');
    if (isStream) {
      res.on('data', (chunk) => { const s = dec.write(chunk); if (s) frameWrite(sock, { type: 'http_chunk', id, data: s }); });
      res.on('end', () => {
        const tail = dec.end();
        if (tail) frameWrite(sock, { type: 'http_chunk', id, data: tail });
        frameWrite(sock, { type: 'http_end', id });
        tunnels.delete(id);
      });
    } else {
      const parts = [];
      res.on('data', (c) => parts.push(c));
      res.on('end', () => {
        const text = Buffer.concat(parts);
        frameWrite(sock, { type: 'http_res', id, status: res.statusCode, headers: res.headers, body: text.toString('utf8') });
        tunnels.delete(id);
      });
    }
    res.on('error', () => { frameWrite(sock, { type: 'http_end', id }); tunnels.delete(id); });
  });
  req.on('error', (e) => {
    frameWrite(sock, { type: 'http_res', id, status: 502, error: String((e && e.message) || e).slice(0, 200) });
    tunnels.delete(id);
  });
  tunnels.set(id, req);
  if (body) req.write(body);
  req.end();
}

function handleClient(sock) {
  const remote = sock.remoteAddress || '';
  let cid = '';
  let handshook = false;
  let helloTimer = setTimeout(() => { if (!handshook) sock.destroy(); }, HELLO_TIMEOUT_MS);
  // 连接一断，把它名下还在跑的隧道请求全部掐掉（否则上游 SSE 会一直挂着写完）
  sock.on('close', () => {
    if (pendingPair && pendingPair.sock === sock) {
      clearTimeout(pendingPair.timer);
      pendingPair = null;
    }
    for (const [id, req] of [...tunnels.entries()]) {
      try { req.destroy(); } catch (e) { /* 已经结束 */ }
      tunnels.delete(id);
    }
  });

  frameReadAll(sock, (msg) => {
    const type = msg.type;
    if (type === 'hello') {
      clearTimeout(helloTimer);
      const p = ensureSid();
      console.log('[lanbridge] 收到手机 hello' + (p.pairedCid ? '（已配对设备）' : '（新设备，等待桌面确认）'));
      if (!safeEqual(msg.sid, p.sid)) {
        frameWrite(sock, { type: 'hello_ack', ok: false, error: 'sid_mismatch' });
        sock.destroy(); return;
      }
      cid = String(msg.cid || '');
      const token = String(msg.token || '');
      if (!cid) {
        frameWrite(sock, { type: 'hello_ack', ok: false, error: 'missing_cid' });
        sock.destroy(); return;
      }
      // 配对校验：首次连接不再静默认下，等桌面端确认后才绑定 cid + token。
      if (!p.pairedCid) {
        if (pendingPair) {
          frameWrite(sock, { type: 'hello_ack', ok: false, error: 'pairing_busy' });
          sock.destroy(); return;
        }
        const pairId = crypto.randomBytes(6).toString('hex');
        const finish = (accept) => {
          if (!pendingPair || pendingPair.id !== pairId) {
            return { ok: false, accepted: false, error: '这条配对请求已失效' };
          }
          const pending = pendingPair;
          pendingPair = null;
          clearTimeout(pending.timer);
          if (!accept) {
            try { frameWrite(sock, { type: 'hello_ack', ok: false, error: 'pairing_denied' }); } catch (e) { /* 已断开 */ }
            try { sock.destroy(); } catch (e) { /* 已断开 */ }
            emitState();
            return { ok: true, accepted: false };
          }
          const latest = ensureSid();
          latest.pairedCid = cid;
          latest.token = token;
          savePair(latest);
          handshook = true;
          frameWrite(sock, { type: 'hello_ack', ok: true, session: crypto.randomBytes(8).toString('hex') });
          if (session && session !== sock) { try { session.destroy(); } catch (e) {} }
          session = sock;
          emitState();
          flushOffline();
          return { ok: true, accepted: true };
        };
        const timer = setTimeout(() => {
          if (!pendingPair || pendingPair.id !== pairId) return;
          pendingPair = null;
          try { frameWrite(sock, { type: 'hello_ack', ok: false, error: 'pairing_timeout' }); } catch (e) { /* 已断开 */ }
          try { sock.destroy(); } catch (e) { /* 已断开 */ }
          emitState();
        }, PAIR_CONFIRM_TIMEOUT_MS);
        if (timer.unref) timer.unref();
        pendingPair = {
          id: pairId, cid, remote, sock, timer, createdAt: Date.now(),
          approve: () => finish(true),
          reject: () => finish(false),
        };
        emitState();
        return;
      }
      if (!safeEqual(p.pairedCid, cid)) {
        frameWrite(sock, { type: 'hello_ack', ok: false, error: 'cid_mismatch' });
        sock.destroy(); return;
      }
      if (!safeEqual(p.token, token)) {
        frameWrite(sock, { type: 'hello_ack', ok: false, error: 'bad_token' });
        sock.destroy(); return;
      }
      handshook = true;
      frameWrite(sock, { type: 'hello_ack', ok: true, session: crypto.randomBytes(8).toString('hex') });
      // 单连接锁：踢掉旧会话
      if (session && session !== sock) { try { session.destroy(); } catch (e) {} }
      session = sock;
      emitState();
      flushOffline();     // 手机刚连上：把积压的事件补投出去（App 没开着时收到的提醒不再丢）
      return;
    }
    if (!handshook) { sock.destroy(); return; }
    if (type === 'reply') {
      const seq = Number(msg.seq);
      const pend = pendingReplies.get(seq);
      // 先按 seq 认领上下文：手机回复不带 kind/id，只有 seq 能对上号
      const ctx = seqContexts.get(seq) || null;
      if (ctx) seqContexts.delete(seq);
      console.log('[lanbridge] 收到手机 reply seq=' + seq);
      if (pend) {
        pendingReplies.delete(seq);
        if (pend.timer) clearTimeout(pend.timer);
        pend.resolve(msg.payload || {});
      } else {
        // 不在等待列表里的 reply（如 question 的随时回复）：分发给全局回调（ai.js 注册）
        const payload = msg.payload || {};
        for (const fn of replyListeners) { try { fn(payload, seq, ctx); } catch (e) { /* 忽略 */ } }
      }
      return;
    }
    if (type === 'ping') {
      frameWrite(sock, { type: 'pong', ts: Math.floor(Date.now() / 1000) });
      return;
    }
    if (type === 'http_req') {
      tunnelHttp(sock, msg, cid);
      return;
    }
    if (type === 'http_cancel') {
      const t = tunnels.get(String(msg.id));
      if (t) { try { t.destroy(); } catch (e) { /* 已经结束 */ } }
      return;
    }
  });

  sock.on('close', () => {
    if (session === sock) { session = null; emitState(); }
  });
  sock.on('error', () => { try { sock.destroy(); } catch (e) {} });
}

function startServer() {
  if (server) return;
  const port = tcpPort();
  server = net.createServer((sock) => {
    sock.setNoDelay(true);
    handleClient(sock);
  });
  server.on('error', (e) => { console.error('[lanbridge] TCP 监听失败:', e.message); server = null; });
  server.listen(port, '0.0.0.0', () => {
    console.log(`[lanbridge] 手机审批桥已开启：TCP 0.0.0.0:${port}，广播 ${MULTICAST_GROUP}:${DISCOVERY_PORT}`);
    emitState();
  });
}

function stopServer() {
  if (server) {
    try { server.close(); } catch (e) {}
    server = null;
  }
  if (session) { try { session.destroy(); } catch (e) {} session = null; }
  clearPendingPair('bridge_closed');
  for (const [, pend] of pendingReplies) {
    if (pend.timer) clearTimeout(pend.timer);
    pend.resolve({ error: 'bridge_closed' });
  }
  pendingReplies.clear();
  seqContexts.clear();
  for (const item of [...offlineQueue]) finishQueued(item, null);   // 桥停了：积压项一并作废
  emitState();
}

/** 按当前开关状态启停（供 index.js 启动时与设置变更时调用） */
function sync() {
  if (enabled()) { startBroadcaster(); startServer(); }
  else { stopBroadcaster(); stopServer(); }
}

// ---------- 离线补投队列 ----------
// 手机不在线（App 没开 / 刚断开 / 正在退避重连）时，事件不再直接丢弃：
//   · 提醒类（提问、已裁决回执）：入队，手机一连上立刻补投；最多留 5 分钟、最多 50 条
//   · 等待类（审批）：同样入队，且**总超时从入队那一刻起算**，不会因为补投把等待时间悄悄拉长
// 这解决了「App 没开着就收不到任何提醒」的根因（旧实现是 `if (!session) return null` 静默丢弃）。
const offlineQueue = [];
const OFFLINE_MAX = 50;
const OFFLINE_TTL_MS = 5 * 60 * 1000;

/** 结束一个队列项：移出队列、清定时器、清 seq 登记、resolve */
function finishQueued(item, result) {
  if (!item || item.done) return;
  item.done = true;
  const i = offlineQueue.indexOf(item);
  if (i >= 0) offlineQueue.splice(i, 1);
  if (item.timer) { clearTimeout(item.timer); item.timer = null; }
  if (item.seq) { pendingReplies.delete(item.seq); seqContexts.delete(item.seq); }
  try { item.resolve(result); } catch (e) { /* 忽略 */ }
}

function enqueueOffline(payload, timeoutMs, ctx) {
  const wait = timeoutMs > 0;
  let resolveFn = null;
  const promise = new Promise((resolve) => { resolveFn = resolve; });
  const item = {
    payload, ctx, wait, timeoutMs,
    enqueuedAt: Date.now(),
    expireAt: wait ? 0 : Date.now() + OFFLINE_TTL_MS,
    seq: 0, done: false, resolve: resolveFn, timer: null,
  };
  if (wait) {
    item.timer = setTimeout(() => finishQueued(item, null), timeoutMs);
    if (item.timer.unref) item.timer.unref();
  }
  offlineQueue.push(item);
  while (offlineQueue.length > OFFLINE_MAX) finishQueued(offlineQueue[0], null);
  if (!wait) resolveFn(null);      // 提醒类本来就不等回复
  return promise;
}

/** 手机连上后把积压的事件按序补投（等回复的重新挂进 pendingReplies，超时仍按入队时刻算） */
function flushOffline() {
  if (!session || !offlineQueue.length) return;
  const items = offlineQueue.splice(0);
  const now = Date.now();
  for (const item of items) {
    if (item.done) continue;
    if (!item.wait && item.expireAt && now > item.expireAt) { finishQueued(item, null); continue; }
    const seq = ++seqCounter;
    item.seq = seq;
    if (item.ctx) rememberSeq(seq, item.ctx);
    if (item.wait) {
      // timer 已经在跑（总超时从入队时刻算），这里只把它接到 pendingReplies 上
      pendingReplies.set(seq, { resolve: (reply) => finishQueued(item, reply), timer: null });
    }
    try {
      frameWrite(session, { v: 1, type: 'event', seq, ts: Math.floor(Date.now() / 1000), payload: item.payload });
    } catch (e) { finishQueued(item, null); }
  }
}

/** 电脑端已裁决：把队列里同一目标还没发出去的项撤掉（免得手机连上后收到一张已经没用的卡） */
function dropQueued(pred) {
  if (typeof pred !== 'function') return 0;
  let n = 0;
  for (const item of [...offlineQueue]) {
    let hit = false;
    try { hit = !!pred(item.payload); } catch (e) { hit = false; }
    if (hit) { finishQueued(item, null); n++; }
  }
  return n;
}

/** 当前积压条数（状态展示 / 排查用） */
function queuedCount() { return offlineQueue.length; }

/**
 * 推一条事件给手机并等回复（带超时）。
 * payload：要发给手机的对象；timeoutMs：等待秒数（0 = 不等回复，只推送）。
 * 返回 Promise<replyPayload | null>。没开 / 超时返回 null；**没连接时入队，连上补投**。
 */
function pushAndWait(payload, timeoutMs = 0, ctx = null) {
  if (!enabled()) return Promise.resolve(null);      // 桥被用户关了：不排队，也不假装发送
  if (!session) return enqueueOffline(payload, timeoutMs, ctx);   // 手机不在线：入队，连上补投
  if (!timeoutMs || timeoutMs <= 0) {
    // 只推送不等待：仍然登记 seq 上下文，手机回复时靠它认领（见 seqContexts 的说明）
    const seq = ++seqCounter;
    if (ctx) rememberSeq(seq, ctx);
    try { frameWrite(session, { v: 1, type: 'event', seq, ts: Math.floor(Date.now() / 1000), payload }); }
    catch (e) { seqContexts.delete(seq); return Promise.resolve(null); }
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const seq = ++seqCounter;
    if (ctx) rememberSeq(seq, ctx);
    const timer = setTimeout(() => {
      pendingReplies.delete(seq);
      seqContexts.delete(seq);
      resolve(null);
    }, timeoutMs);
    pendingReplies.set(seq, { resolve, timer });
    try {
      frameWrite(session, { v: 1, type: 'event', seq, ts: Math.floor(Date.now() / 1000), payload });
    } catch (e) {
      clearTimeout(timer);
      pendingReplies.delete(seq);
      seqContexts.delete(seq);
      resolve(null);
    }
  });
}

/** 只推送、不等回复（审批/提问的「提醒」用）；ctx 用于手机回复时按 seq 认领 */
function push(payload, ctx = null) {
  return pushAndWait(payload, 0, ctx);
}

// ---------- 订阅状态（前端顶栏显示） ----------
function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
/** 手机主动 reply（不在等待列表里，如 question 随时回复）的分发注册 */
function onReply(fn) {
  replyListeners.add(fn);
  return () => replyListeners.delete(fn);
}
function status() {
  return {
    running: !!server,
    connected: !!session,
    enabled: enabled(),
    sid: ensureSid().sid,
    pairing_pending: pendingPair ? {
      id: pendingPair.id,
      cid: String(pendingPair.cid || '').slice(0, 8),
      remote: pendingPair.remote || '',
      expires_in_ms: Math.max(0, PAIR_CONFIRM_TIMEOUT_MS - (Date.now() - pendingPair.createdAt)),
    } : null,
  };
}

module.exports = {
  sync, push, pushAndWait, status, subscribe, onReply, resetPairing, decidePairing,
  enabled, tcpPort, DEFAULT_TCP_PORT, dropQueued, queuedCount,
  // 给自测用：隧道白名单与帧常量（不给运行时用）
  _internal: { tunnelAllowed, TUNNEL_METHODS, TUNNEL_PREFIXES },
};