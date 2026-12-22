const { isIP } = require('node:net');

// 校验全局系统代理地址。只接受 http(s)、IP 和端口，不接受凭据、路径或域名。
function normalizeProxy(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text) return '';
  const m = /^(https?):\/\/(\[[0-9a-f:.]+\]|[\d.]+):(\d{1,5})$/i.exec(text);
  if (!m || !isIP(m[2].replace(/^\[|\]$/g, '')) || Number(m[3]) < 1 || Number(m[3]) > 65535) return null;
  return `${m[1].toLowerCase()}://${m[2]}:${Number(m[3])}`;
}

function applyStoredProxy() {
  const { db } = require('../database');
  const url = normalizeProxy(db.prepare("SELECT value FROM settings WHERE key = 'system_proxy_url'").get()?.value || '') || '';
  require('./netclient').setSystemProxy(url);
  // 桌面进程管理 Chromium 会话，后端管理 HTTP 请求分发。
  if (process.connected && typeof process.send === 'function') {
    process.send({ type: 'kh:system-proxy', url }, () => {});
  }
}

module.exports = { normalizeProxy, applyStoredProxy };
