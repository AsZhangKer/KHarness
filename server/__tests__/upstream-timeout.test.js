// 「等上游响应」的超时：默认 600 秒，可在设置里改，改完必须真的生效。
//
// 2026-11-30 线上：思考类模型经代理排队，5 分钟整被 undici 默认 headersTimeout 掐断，
// 报 TypeError: fetch failed｜UND_ERR_HEADERS_TIMEOUT，而上游其实还在算。
// 这里钉两件事：① 默认值比 undici 的 300 秒宽；② setUpstreamTimeoutMs() 之后新建的连接
// 确实带上新值（undici 的超时是建 Agent 时定的，不重建就等于没改）。

import { describe, expect, it } from 'vitest';
import http from 'node:http';
import netclient from '../utils/netclient.js';

async function probeTimeout(ms) {
  const server = http.createServer(() => { /* 故意不响应 */ });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const { Agent, fetch } = await import('undici');
  const agent = new Agent(netclient.clientOptions({ headersTimeout: ms, bodyTimeout: ms }));
  const t0 = Date.now();
  let err = null;
  try {
    await fetch(`http://127.0.0.1:${port}/never`, { dispatcher: agent });
  } catch (e) { err = e; }
  const elapsed = Date.now() - t0;
  await agent.close().catch(() => {});
  await new Promise((r) => server.close(r));
  return { err, elapsed };
}

describe('上游响应超时（设置项 upstream_timeout_sec 的底层）', () => {
  it('默认值比 undici 的 300 秒宽（600 秒）', () => {
    expect(netclient.UPSTREAM_TIMEOUT_DEFAULT_MS).toBe(600 * 1000);
    expect(netclient.clientOptions().headersTimeout).toBe(netclient.upstreamTimeout());
  });

  it('setUpstreamTimeoutMs 之后，新建连接用的就是新值', () => {
    netclient.setUpstreamTimeoutMs(120 * 1000);
    expect(netclient.upstreamTimeout()).toBe(120 * 1000);
    expect(netclient.clientOptions().headersTimeout).toBe(120 * 1000);
    expect(netclient.clientOptions().bodyTimeout).toBe(120 * 1000);
    netclient.setUpstreamTimeoutMs(600 * 1000);
  });

  it('这个策略真的会被 undici 执行（400ms 内中止，不是等默认 300 秒）', async () => {
    const { err, elapsed } = await probeTimeout(400);
    expect(err, '应该被超时中止').toBeTruthy();
    expect(String(err.cause?.code || err.code || err.message)).toMatch(/UND_ERR_(HEADERS|BODY)_TIMEOUT/);
    expect(elapsed).toBeLessThan(5000);
  }, 15000);

  it('越界值被夹到 60 秒 ~ 3600 秒之间；还原默认', () => {
    expect(netclient.setUpstreamTimeoutMs(1)).toBe(60 * 1000);
    expect(netclient.setUpstreamTimeoutMs(999999999)).toBe(60 * 60 * 1000);
    expect(netclient.setUpstreamTimeoutMs(600 * 1000)).toBe(600 * 1000);
  });
});
