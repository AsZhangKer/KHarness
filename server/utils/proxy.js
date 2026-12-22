// 模型请求的代理选择：提供商启用代理且「禁用模型代理」关闭时使用对应 ProxyAgent，
// 否则使用 netclient 的全局网络策略。模型代理连接失败时，单次请求回退到该全局策略。
const { db } = require('../database');
const netclient = require('./netclient');

// 各条模型请求路径都会加载本模块。加载时读取上游超时设置，并初始化连接层。
// undici 的超时在创建 Agent 时确定，后续修改由 setUpstreamTimeoutMs 重建 Agent。
try {
  const v = parseInt((db.prepare("SELECT value FROM settings WHERE key = 'upstream_timeout_sec'").get() || {}).value, 10);
  if (Number.isInteger(v) && v > 0) netclient.setUpstreamTimeoutMs(v * 1000);
} catch (e) { /* 旧库没有这条设置就用默认值 */ }
netclient.install();

let cachedDisabled = null;
let cachedAt = 0;

/**
 * 读取「禁用模型代理」开关，缓存 5 秒。该设置位于「设置 → 网络」，只影响提供商单独配置的代理。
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
    return netclient.proxyAgentFor(`http://${row.proxy_host}:${port}`);
  } catch (e) {
    return undefined;
  }
}

/**
 * 判断错误是否来自代理连接失败，例如代理未启动、端口错误或连接被重置。
 * HTTP 状态错误、超时和目标 DNS 失败不在此列，不应重试直连。
 */
function isProxyConnectError(e) {
  const s = String((e && (e.message || e.code)) || '') + ' ' + String(e && e.cause && (e.cause.code || e.cause.message) || '');
  return /ECONNREFUSED|ECONNRESET|UND_ERR_CONNECT|UND_ERR_SOCKET|EHOSTUNREACH|ENETUNREACH|connect proxy|proxy connection|Socks5|socks/i.test(s);
}

/**
 * 发送一次模型请求。提供商配置了代理时优先使用该代理，连接失败后改用全局网络策略重试一次。
 * 聊天主循环使用 routes/ai.js 的 fetchUpstream，并在本轮回退后保持直接策略。
 * onFallback 在退回全局网络策略时调用。成功和失败都会写入 upstream 日志。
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
