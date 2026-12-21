// 上游请求的代理层（提供商上的「代理」标记 → 真正建 ProxyAgent）
//
// 原来这个判断在 9 个地方各抄了一遍（聊天、压缩、跑分、拉模型列表、ping、侧栏、子智能体、监工、托管），
// 要加「全局禁用代理」这个开关就得改 9 处，很容易漏 —— 漏掉的那条路会偷偷继续走代理。
// 现在统一收在这里，并且多一个能力：**模型代理连不上时退回全局网络策略**（见 isProxyConnectError）。
const { db } = require('../database');
const netclient = require('./netclient');

// 这个模块是所有上游请求的必经之路（聊天、压缩、跑分、拉列表、ping、侧栏、子智能体、监工、托管都过它），
// 所以在它被 require 的时候就把连接策略装上 —— 装在这里比装在 index.js 更保险：
// 任何一条能打到上游的路径，必然先加载过这里。
// 先读设置里的「上游响应超时」（默认 600 秒），再装：undici 的超时是建 Agent 时定的，
// 装完再改就得重建 Agent（setUpstreamTimeoutMs 负责这件事）。
try {
  const v = parseInt((db.prepare("SELECT value FROM settings WHERE key = 'upstream_timeout_sec'").get() || {}).value, 10);
  if (Number.isInteger(v) && v > 0) netclient.setUpstreamTimeoutMs(v * 1000);
} catch (e) { /* 旧库没有这条设置就用默认值 */ }
netclient.install();

let cachedDisabled = null;
let cachedAt = 0;

/**
 * 「禁用模型代理」开关（设置 → 网络）。读一次缓存 5 秒：
 * 每条消息都要判一次，而这是同一张表里的同一个值，没必要每条请求都查。
 */
function proxyGloballyDisabled() {
  if (cachedDisabled !== null && Date.now() - cachedAt < 5000) return cachedDisabled;
  let v = '0';
  try { v = (db.prepare("SELECT value FROM settings WHERE key = 'proxy_disabled'").get() || {}).value || '0'; } catch (e) { v = '0'; }
  cachedDisabled = String(v).trim() === '1';
  cachedAt = Date.now();
  return cachedDisabled;
}

function cacheBust() { cachedAt = 0; cachedDisabled = null; }

/** 该提供商这次请求该用哪个 dispatcher；返回 undefined = 使用 netclient 全局网络策略（可能走全局系统代理） */
function proxyFor(row) {
  if (!row || !row.proxy_enabled || !row.proxy_host) return undefined;
  if (proxyGloballyDisabled()) return undefined;
  try {
    const port = row.proxy_port || 7890;
    // 以前这里每次调用都 new 一个 ProxyAgent 且从不关闭：每个提供商每条请求攒一整套连接池。
    // 现在按代理地址复用（空闲策略见 netclient）。
    return netclient.proxyAgentFor(`http://${row.proxy_host}:${port}`);
  } catch (e) {
    return undefined;
  }
}

/**
 * 「像是代理连不上」的连接级错误：代理没开 / 端口不对 / 代理挂了。
 * 只认这几类，别的（HTTP 4xx、超时、DNS 解析不到目标站）不在此列 —— 那些退直连也救不了，
 * 白重发一次反而把 20 秒超时又拖一遍。
 */
function isProxyConnectError(e) {
  const s = String((e && (e.message || e.code)) || '') + ' ' + String(e && e.cause && (e.cause.code || e.cause.message) || '');
  return /ECONNREFUSED|ECONNRESET|UND_ERR_CONNECT|UND_ERR_SOCKET|EHOSTUNREACH|ENETUNREACH|connect proxy|proxy connection|Socks5|socks/i.test(s);
}

/**
 * 一次性的「走模型代理，失败后退回全局网络策略」请求：拉模型列表 / ping 这类单发请求用它。
 * 聊天主循环不走这里 —— 它有自己的重试循环，且直连决定要一直保持（见 routes/ai.js fetchUpstream 的 directOnly）。
 * onFallback 在真的退回直连时回调一次，调用方拿去给 UI 发提示。
 *
 * 这一趟成功与否都往日志总线记一行：聊天那条已经在 fetchUpstream 里各记一次，
 * 剩下的上游请求（拉列表、ping、测速、压缩）全从这一个出口走，一处就覆盖完了。
 */
async function fetchViaProxy(row, url, opts = {}, onFallback = null) {
  const { fetch } = require('undici');
  const logbus = require('./logbus');
  const model = String((row && (row.display_name || row.model_id)) || '');
  const started = Date.now();
  const done = (extra) => logbus.upstream({ provider: (row && row.provider_name) || '', model, url, ms: Date.now() - started, ...extra });
  const dispatcher = proxyFor(row);
  if (!dispatcher) {
    try {
      const resp = await fetch(url, opts);
      done({ status: resp.status });
      return { resp, fellBack: false };
    } catch (e) {
      done({ error: String(e && (e.message || e) || '') });
      throw e;
    }
  }
  try {
    const resp = await fetch(url, { ...opts, dispatcher });
    done({ status: resp.status });
    return { resp, fellBack: false };
  } catch (e) {
    if (!isProxyConnectError(e)) { done({ error: String(e && (e.message || e) || '') }); throw e; }
    if (onFallback) onFallback();
    const rest = { ...opts };
    delete rest.dispatcher;
    try {
      const resp = await fetch(url, rest);
      done({ status: resp.status });
      return { resp, fellBack: true };
    } catch (e2) {
      done({ error: String(e2 && (e2.message || e2) || '') });
      throw e2;
    }
  }
}

module.exports = { proxyFor, proxyGloballyDisabled, isProxyConnectError, fetchViaProxy, cacheBust };
