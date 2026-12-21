import { afterEach, expect, it } from 'vitest';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { normalizeProxy } = require('../utils/system-proxy');
const netclient = require('../utils/netclient');
const { fetch } = require('undici');
const servers = [], sockets = new Set();
async function listen(server) {
  servers.push(server);
  server.on('connection', socket => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return server.address().port;
}
afterEach(async () => {
  netclient.setSystemProxy('');
  for (const socket of sockets) socket.destroy();
  await Promise.all(servers.splice(0).map(server => new Promise(resolve => server.close(resolve))));
});
it('只接受明确的 HTTP(S)、IP 和端口，不接受凭证或子路径', () => {
  expect(normalizeProxy(' HTTP://127.0.0.1:07890 ')).toBe('http://127.0.0.1:7890');
  expect(normalizeProxy('https://[::1]:443')).toBe('https://[::1]:443');
  expect(normalizeProxy('')).toBe('');
  for (const invalid of ['http://localhost:80', 'http://a@127.0.0.1:80', 'http://127.0.0.1:80/', 'http://127.1:80', 'http://127.0.0.1:65536', 'socks5://127.0.0.1:3000']) {
    expect(normalizeProxy(invalid)).toBeNull();
  }
});
it('全局 HTTP 请求走代理，回环保留直连；关闭后不再代理', async () => {
  const directPort = await listen(createServer((_req, res) => res.end('local')));
  const received = [];
  const proxy = createServer();
  proxy.on('connect', (req, socket) => {
    received.push(req.url);
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    socket.once('data', () => socket.end('HTTP/1.1 200 OK\r\nContent-Length: 7\r\nConnection: close\r\n\r\nproxied'));
  });
  const port = await listen(proxy);
  netclient.install();
  netclient.setSystemProxy(`http://127.0.0.1:${port}`);
  const opts = () => ({ signal: AbortSignal.timeout(3000) });
  expect(await (await fetch(`http://127.0.0.1:${directPort}`, opts())).text()).toBe('local');
  expect(await (await fetch('http://example.invalid/demo', opts())).text()).toBe('proxied');
  expect(await (await globalThis.fetch('http://example.invalid/native', opts())).text()).toBe('proxied');
  expect(received).toEqual(['example.invalid:80', 'example.invalid:80']);
  netclient.setSystemProxy('');
  expect(await (await fetch(`http://127.0.0.1:${directPort}`, opts())).text()).toBe('local');
});
