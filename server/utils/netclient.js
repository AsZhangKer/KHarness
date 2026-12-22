/**
 * 上游请求连接层：管理 undici Agent、全局代理策略和按地址复用的 ProxyAgent。
 *
 * 工具调用之间可能长时间没有请求。上游或 CDN 会先回收空闲连接，而客户端若继续复用旧 socket，
 * 下一次请求会以 ECONNRESET 或 socket hang up 结束。undici 会参考服务端 Keep-Alive 的 timeout，
 * 默认 keepAliveMaxTimeout 为 600 秒；这里把空闲时间和上限分别限制为 3 秒和 5 秒。
 *
 * setGlobalDispatcher 作用于服务端使用 undici 的请求，包括模型、MCP、外部工具和代理路径。
 * 回环地址始终直连，避免全局代理切断主界面与本地后端的连接。
 * ProxyAgent 按代理 URL 缓存，并由系统代理切换和超时更新负责关闭旧实例。
 */
const { Agent, ProxyAgent, Dispatcher, setGlobalDispatcher } = require('undici');

/** 空闲连接最多保留 3 秒，Keep-Alive 上限固定为 5 秒。 */
const KEEP_ALIVE_TIMEOUT_MS = 3000;
const KEEP_ALIVE_MAX_MS = 5000;

/**
 * 等待上游响应的时间上限，默认 10 分钟，可由设置或 KH_HEADERS_TIMEOUT_MS 调整。
 *
 * headersTimeout 限制从发出请求到收到响应头的时间，bodyTimeout 限制响应体两段数据之间的静默时间。
 * undici 默认 300 秒，思考模型经代理排队时可能超过该值。用户停止生成、SSE 心跳和
 * 上游超时重试分别处理其他失败场景。
 */
const UPSTREAM_TIMEOUT_DEFAULT_MS = 10 * 60 * 1000;
const UPSTREAM_TIMEOUT_MIN_MS = 60 * 1000;
const UPSTREAM_TIMEOUT_MAX_MS = 60 * 60 * 1000;

/** 当前生效的「等上游响应」上限（秒）。设置页可改，默认 600 秒 */
let upstreamTimeoutMs = (() => {
  const n = parseInt(process.env.KH_HEADERS_TIMEOUT_MS, 10);
  return Number.isInteger(n) && n >= 0 ? n : UPSTREAM_TIMEOUT_DEFAULT_MS;
})();

/** 给任何 dispatcher 的构造参数：连接层策略只有这一份定义（调用方可按需覆盖，extra 优先） */
function clientOptions(extra = {}) {
  return {
    keepAliveTimeout: KEEP_ALIVE_TIMEOUT_MS,
    keepAliveMaxTimeout: KEEP_ALIVE_MAX_MS,
    headersTimeout: upstreamTimeoutMs,
    bodyTimeout: upstreamTimeoutMs,
    ...extra,
  };
}

let directAgent = new Agent(clientOptions());
let installed = false;
let systemProxyUrl = '';
const local = hostname => hostname === 'localhost' || hostname.endsWith('.localhost') || hostname === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(hostname) || /^\[::ffff:7f[0-9a-f]{2}:/i.test(hostname);
const systemDispatcher = new class extends Dispatcher {
  dispatch(opts, handler) {
    const hostname = new URL(opts.origin).hostname;
    const target = systemProxyUrl && !local(hostname) ? proxyAgentFor(systemProxyUrl) : directAgent;
    return target.dispatch(opts, handler);
  }
}();
function refreshDispatcher() {
  if (installed) setGlobalDispatcher(systemProxyUrl ? systemDispatcher : directAgent);
}
function setSystemProxy(url) {
  const previous = systemProxyUrl;
  systemProxyUrl = url;
  if (previous && previous !== url) {
    const agent = proxyAgents.get(previous);
    proxyAgents.delete(previous);
    agent?.close().catch(() => {});
  }
  refreshDispatcher();
}

/** 在 server 启动时调一次（幂等）：没显式传 dispatcher 的请求也走这套空闲策略 */
function install() {
  if (installed) return directAgent;
  installed = true;
  refreshDispatcher();
  return directAgent;
}

/**
 * 更新等待上游响应的上限，供设置页保存后调用。
 * undici 在创建 Agent 时固定 headersTimeout 和 bodyTimeout，因此这里重建直连与代理 Agent。
 * 旧实例关闭后，进行中的请求仍可完成，新请求使用新超时。
 */
function setUpstreamTimeoutMs(ms) {
  const n = Math.max(UPSTREAM_TIMEOUT_MIN_MS, Math.min(UPSTREAM_TIMEOUT_MAX_MS, Math.round(Number(ms) || 0)));
  if (n === upstreamTimeoutMs) return upstreamTimeoutMs;
  upstreamTimeoutMs = n;
  const oldDirect = directAgent;
  directAgent = new Agent(clientOptions());
  refreshDispatcher();
  try { oldDirect.close().catch(() => {}); } catch (e) { /* 忽略 */ }
  for (const a of proxyAgents.values()) { try { a.close().catch(() => {}); } catch (e) { /* 忽略 */ } }
  proxyAgents.clear();   // 下次按同一地址建新的，带上新超时
  return upstreamTimeoutMs;
}

function upstreamTimeout() { return upstreamTimeoutMs; }

// ProxyAgent 自带一套池子，建一次就要一直用；键是代理地址（同地址不同提供商也共用，省 socket）
const proxyAgents = new Map();

/** @param {string} proxyUrl 形如 http://127.0.0.1:7890 */
function proxyAgentFor(proxyUrl) {
  let a = proxyAgents.get(proxyUrl);
  if (!a) {
    a = new ProxyAgent({ uri: proxyUrl, ...clientOptions() });
    proxyAgents.set(proxyUrl, a);
  }
  return a;
}

module.exports = {
  install,
  setSystemProxy,
  get directAgent() { return directAgent; },
  proxyAgentFor,
  clientOptions,
  setUpstreamTimeoutMs,
  upstreamTimeout,
  KEEP_ALIVE_TIMEOUT_MS,
  KEEP_ALIVE_MAX_MS,
  UPSTREAM_TIMEOUT_DEFAULT_MS,
  UPSTREAM_TIMEOUT_MIN_MS,
  UPSTREAM_TIMEOUT_MAX_MS,
};
