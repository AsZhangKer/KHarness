const dns = require('dns').promises;
const net = require('net');
const { URL } = require('url');
const { fetch: undiciFetch } = require('undici');

function parseIPv4(ip) {
  const parts = String(ip || '').split('.').map((x) => Number(x));
  return parts.length === 4 && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) ? parts : null;
}

function isPrivateIPv4(ip) {
  const p = parseIPv4(ip);
  if (!p) return true;
  const [a, b] = p;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51) return true;
  if (a === 203 && b === 0) return true;
  if (a >= 224) return true;
  return false;
}

function mappedIPv4(ip) {
  const s = String(ip || '').toLowerCase().replace(/%.*$/, '');
  if (s.startsWith('::ffff:')) {
    const rest = s.slice(7);
    if (net.isIP(rest) === 4) return rest;
    const parts = rest.split(':');
    if (parts.length === 2) {
      const hi = parseInt(parts[0], 16);
      const lo = parseInt(parts[1], 16);
      if (Number.isInteger(hi) && Number.isInteger(lo)) {
        return `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
      }
    }
  }
  return '';
}

function isPrivateIPv6(ip) {
  const s = String(ip || '').toLowerCase().replace(/%.*$/, '');
  if (!s) return true;
  if (s === '::' || s === '::1') return true;
  const v4 = mappedIPv4(s);
  if (v4) return isPrivateIPv4(v4);
  if (s.startsWith('::')) {
    const tail = s.slice(2);
    if (net.isIP(tail) === 4 && isPrivateIPv4(tail)) return true;
  }
  const first = parseInt(s.split(':')[0] || '0', 16);
  if (!Number.isFinite(first)) return true;
  if ((first & 0xfe00) === 0xfc00) return true;   // fc00::/7
  if ((first & 0xffc0) === 0xfe80) return true;   // fe80::/10
  if ((first & 0xff00) === 0xff00) return true;   // multicast
  if (first === 0x2001 && (s.startsWith('2001:db8:') || s === '2001:db8::')) return true; // documentation
  if (s.startsWith('64:ff9b:')) return true;      // NAT64
  return false;
}

function isPrivateAddress(ip) {
  const clean = String(ip || '').replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const family = net.isIP(clean);
  if (family === 4) return isPrivateIPv4(clean);
  if (family === 6) return isPrivateIPv6(clean);
  return true;
}

function blockedHostname(host) {
  const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost')) return true;
  if (h.endsWith('.local') || h.endsWith('.internal')) return true;
  return false;
}

async function resolvePublicTarget(rawUrl) {
  let parsed;
  try { parsed = new URL(String(rawUrl || '').trim()); } catch (e) { throw new Error('地址格式不正确'); }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('仅支持 http/https 地址');
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  if (blockedHostname(host)) throw new Error('不允许访问本机或内网地址');
  let addresses = [];
  if (net.isIP(host)) {
    addresses = [host];
  } else {
    try {
      const rows = await dns.lookup(host, { all: true, verbatim: true });
      addresses = [...new Set((rows || []).map((x) => x.address).filter(Boolean))];
    } catch (e) {
      throw new Error(`域名解析失败：${host}`);
    }
    if (!addresses.length) throw new Error(`域名解析不到地址：${host}`);
  }
  if (addresses.some(isPrivateAddress)) throw new Error('不允许访问本机或内网地址');
  return { url: parsed, addresses };
}

function createPinnedDispatcher(address) {
  try {
    const { Agent } = require('undici');
    const family = net.isIP(address) || undefined;
    return new Agent({
      connect: {
        lookup: (_hostname, options, callback) => {
          if (options && options.all) return callback(null, [{ address, family }]);
          return callback(null, address, family);
        },
      },
    });
  } catch (e) {
    return null;
  }
}

async function closeDispatcher(dispatcher) {
  if (!dispatcher || typeof dispatcher.close !== 'function') return;
  try { await dispatcher.close(); } catch (e) { /* 连接关闭失败不影响已读到的正文 */ }
}

/**
 * 受控抓取：每一跳都重新做 DNS 解析与地址校验，拒绝回环/私网/保留地址；
 * 把连接钉在已校验的 IP 上，并手动跟随最多 5 次重定向。
 */
async function fetchPublicText(rawUrl, { signal, headers = {}, maxRedirects = 5 } = {}) {
  let current = String(rawUrl || '').trim();
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const target = await resolvePublicTarget(current);
    const dispatcher = createPinnedDispatcher(target.addresses[0]);
    let resp;
    try {
      resp = await undiciFetch(target.url.href, {
        signal,
        headers,
        redirect: 'manual',
        ...(dispatcher ? { dispatcher } : {}),
      });
    } catch (e) {
      await closeDispatcher(dispatcher);
      throw e;
    }
    if ([301, 302, 303, 307, 308].includes(resp.status)) {
      const location = resp.headers.get('location');
      try { await resp.body?.cancel?.(); } catch (e) { /* 丢弃重定向响应体 */ }
      await closeDispatcher(dispatcher);
      if (!location) throw new Error(`上游返回重定向但没有跳转地址（HTTP ${resp.status}）`);
      if (hop === maxRedirects) throw new Error('重定向次数过多');
      current = new URL(location, target.url).href;
      continue;
    }
    try {
      const text = await resp.text();
      return { ok: resp.ok, status: resp.status, headers: resp.headers, text, url: target.url.href };
    } finally {
      await closeDispatcher(dispatcher);
    }
  }
  throw new Error('重定向次数过多');
}

module.exports = { fetchPublicText, resolvePublicTarget, isPrivateAddress, blockedHostname };
