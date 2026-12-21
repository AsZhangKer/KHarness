/**
 * 上游请求的连接层（#271）：一套自己的 undici Agent，外加按代理地址缓存的 ProxyAgent。
 *
 * 要治的是「半死连接」这一类断流：kh 与上游之间是一条 keep-alive 长连接，工具循环里两次请求之间
 * 常常空闲几秒到几十秒（跑工具、等审批），而**上游或它前面的 CDN/负载均衡先把它掐了又不通知**。
 * 下一次请求从池子里捞出这条已经死了的 socket → ECONNRESET / socket hang up，落在流式上就是断流。
 * 第六十一轮的「零输出整发重发」只是把症状兜住，这里才是根因层：**让我们比上游先放手**。
 *
 * 为什么光靠 undici 的默认值不够：默认 keepAliveTimeout 是 4 秒，但只要上游回一个
 * `Keep-Alive: timeout=N`，undici 就改用 `min(N - 2s, keepAliveMaxTimeout)`，而 keepAliveMaxTimeout
 * 默认 **600 秒** —— 也就是说 CDN 说"这条连接我给你留 300 秒"，我们就真抱 298 秒，
 * 而 CDN 自己往往 60~90 秒就回收了。所以关键不是把默认值调小，是把**上限**钉住。
 *
 * 顺带修一处泄漏：以前 proxyFor() 每次调用都 `new ProxyAgent(...)` 且从不关闭 ——
 * 每个提供商的每一条请求都攒一整套连接池。现在按 `代理地址` 缓存复用。
 *
 * 覆盖范围：`setGlobalDispatcher` 管的是**用户态 undici**（routes/ai.js、utils/apitools.js、
 * utils/mcp.js、utils/proxy.js 都是 require('undici') 的那一份），也就是所有打到模型上游的路径。
 * 剩下三处用 Node 内置 fetch 的是 kh→kh 自己的 localhost 转发（sidebar / subagent / supervisor），
 * 没有跨网半死连接问题，故不去动全局 fetch。
 */
const { Agent, ProxyAgent, Dispatcher, setGlobalDispatcher } = require('undici');

/** 空闲连接最多抱 3 秒；上游说多久都不算数，超过 5 秒一律按 5 秒收 */
const KEEP_ALIVE_TIMEOUT_MS = 3000;
const KEEP_ALIVE_MAX_MS = 5000;

/**
 * 「等上游开始响应」的上限。
 *
 * undici 默认 headersTimeout 是 **300 秒**，超了直接 abort，报
 *   TypeError: fetch failed ｜ UND_ERR_HEADERS_TIMEOUT Headers Timeout Error
 * 而思考类模型（deepseek-v4.1-flash 这种）经代理排队时，5 分钟拿到响应头完全可能是正常的：
 * 2026-11-30 那次线上中断就是这个 —— 请求发出去 5 分钟整被我们自己的连接层掐掉，
 * 上游其实还在算。
 *
 * 所以把两条线放长到 10 分钟（可用环境变量覆盖）：
 *   · headersTimeout —— 从发出请求到收到响应头；
 *   · bodyTimeout   —— 收到响应头之后，两段数据之间允许的静默。
 * 这两个是**虚假中止**的来源；至于「上游真的挂了」，由用户点停止、以及 SSE 那边
 * 自己的判活来兜，不需要连接层 5 分钟就替用户下结论。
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
 * 改「等上游响应」的上限并立刻生效（设置页保存后调）。
 *
 * undici 的 headersTimeout/bodyTimeout 是**建 Agent 时**定的，改不了实例上的值，
 * 所以这里重建直连 Agent 和所有代理 Agent —— 旧的那批 close() 掉，正在跑的请求照旧用完
 * 自己那条连接，不会被腰斩。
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
