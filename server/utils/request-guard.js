const net = require('net');
const os = require('os');
const { URL } = require('url');

const LOOPBACK_NAMES = new Set(['localhost', '::1', '0:0:0:0:0:0:0:1']);

function stripBrackets(host) {
  return String(host || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
}

function isLoopbackHostName(host) {
  const h = stripBrackets(host).replace(/\.$/, '');
  if (!h) return false;
  if (LOOPBACK_NAMES.has(h)) return true;
  if (net.isIP(h) === 4) return h.startsWith('127.');
  if (net.isIP(h) === 6) return h === '::1' || h === '0:0:0:0:0:0:0:1';
  return false;
}

function parseHostHeader(raw) {
  const value = String(raw || '').trim().toLowerCase();
  if (!value) return { host: '', port: '' };
  if (value.startsWith('[')) {
    const end = value.indexOf(']');
    if (end < 0) return { host: value, port: '' };
    const host = value.slice(1, end);
    const rest = value.slice(end + 1);
    return { host, port: rest.startsWith(':') ? rest.slice(1) : '' };
  }
  const first = value.indexOf(':');
  const last = value.lastIndexOf(':');
  if (first >= 0 && first === last) return { host: value.slice(0, first), port: value.slice(first + 1) };
  return { host: value, port: '' };
}

function bindingAllowsHost(host, listenHost) {
  const h = stripBrackets(host).replace(/\.$/, '');
  if (!h) return false;
  if (isLoopbackHostName(h)) return true;
  const bind = stripBrackets(listenHost || '127.0.0.1');
  if (bind === '0.0.0.0' || bind === '::' || bind === '') {
    if (net.isIP(h)) return true;
    const machine = String(os.hostname() || '').trim().toLowerCase();
    return !!machine && (h === machine || h === `${machine}.local`);
  }
  if (!isLoopbackHostName(bind)) {
    return h === bind || h === String(os.hostname() || '').trim().toLowerCase();
  }
  return false;
}

function hostAllowed(hostHeader, { listenHost = '127.0.0.1' } = {}) {
  const { host } = parseHostHeader(hostHeader);
  return bindingAllowsHost(host, listenHost);
}

function originAllowed(origin, hostHeader, { listenHost = '127.0.0.1', isProduction = false, localPort = null } = {}) {
  if (origin === 'null' || origin == null || origin === '') return false;
  let parsed;
  try { parsed = new URL(origin); } catch (e) { return false; }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  if (!bindingAllowsHost(parsed.hostname, listenHost)) return false;
  if (isProduction) {
    const req = parseHostHeader(hostHeader);
    const expected = req.port || (localPort ? String(localPort) : '');
    const actual = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
    if (expected && actual !== String(expected)) return false;
  }
  return true;
}

/**
 * 校验一个本地 API 请求。
 * Host 挡住 DNS rebinding；Origin / Referer / Sec-Fetch-Site 挡住跨站表单与跨站 fetch。
 * 不来自浏览器的客户端（桌面主进程、调度器、curl、脚本）没有这些头，仍然放行。
 */
function guardRequest(req, opts = {}) {
  const headers = req.headers || {};
  const method = String(req.method || 'GET').toUpperCase();
  if (!hostAllowed(headers.host, opts)) return { status: 403, message: 'Host 校验失败，请通过本机地址访问。' };

  const site = String(headers['sec-fetch-site'] || '').toLowerCase();
  if (site === 'cross-site') return { status: 403, message: '拒绝跨站请求。' };

  const mutating = !['GET', 'HEAD', 'OPTIONS'].includes(method);
  if (!mutating) return null;

  const ctype = String(headers['content-type'] || '').toLowerCase();
  if (ctype.includes('application/x-www-form-urlencoded')) {
    return { status: 415, message: '写操作只接受 JSON 或表单文件上传。' };
  }

  const requestOpts = { ...opts, localPort: opts.localPort || req.socket?.localPort || null };
  if (headers.origin !== undefined) {
    if (!originAllowed(headers.origin, headers.host, requestOpts)) return { status: 403, message: 'Origin 校验失败。' };
    return null;
  }
  if (headers.referer) {
    let origin = '';
    try { origin = new URL(String(headers.referer)).origin; } catch (e) { origin = ''; }
    if (!originAllowed(origin, headers.host, requestOpts)) return { status: 403, message: 'Referer 校验失败。' };
    return null;
  }
  if (site && site !== 'same-origin' && site !== 'none') return { status: 403, message: '拒绝跨站请求。' };
  return null;
}

function createApiGuard(opts = {}) {
  return (req, res, next) => {
    const bad = guardRequest(req, opts);
    if (!bad) return next();
    res.status(bad.status).json({ code: bad.status, message: bad.message });
  };
}

module.exports = {
  guardRequest,
  createApiGuard,
  parseHostHeader,
  isLoopbackHostName,
  hostAllowed,
  originAllowed,
};
