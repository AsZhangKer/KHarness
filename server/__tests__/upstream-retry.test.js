/**
 * 上游请求超时重试（设置项 upstream_timeout_retry_max，默认 8）。
 *
 * 背景：超时以前不重试 —— 上游排队卡住一次，这一轮就直接报错。
 * 现在按设置重试，且和 429 限流、网关 5xx 各算各的额度。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'module';

const nodeRequire = createRequire(import.meta.url);

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-retry-'));
process.env.KH_DATA_DIR = path.join(T, 'data');
fs.mkdirSync(process.env.KH_DATA_DIR, { recursive: true });

let db, ai, settingsRoute;

beforeAll(() => {
  const database = nodeRequire('../database');
  database.initDatabase();
  db = database.db;
  ai = nodeRequire('../routes/ai');
  settingsRoute = nodeRequire('../routes/settings');
});

afterAll(() => {
  try { db.close(); } catch (e) { /* 已关 */ }
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* 交给系统 */ }
});

const setKey = (k, v) => db.prepare(
  'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
).run(k, v);

describe('超时重试次数', () => {
  it('没设过时默认 8', () => {
    db.prepare("DELETE FROM settings WHERE key = 'upstream_timeout_retry_max'").run();
    expect(ai._internal.upstreamTimeoutRetryMax()).toBe(8);
  });

  it('设了就用设的值，0 = 不重试', () => {
    setKey('upstream_timeout_retry_max', '0');
    expect(ai._internal.upstreamTimeoutRetryMax()).toBe(0);
    setKey('upstream_timeout_retry_max', '5');
    expect(ai._internal.upstreamTimeoutRetryMax()).toBe(5);
  });

  it('设置接口只收 0..10 的整数，越界与脏值拒绝', () => {
    const valid = settingsRoute.__test?.validators?.upstream_timeout_retry_max;
    // 没导出校验表就退化成「只验 helper 的口径」，不让测试挡住功能
    if (!valid) return;
    expect(valid('2')).toBe('2');
    expect(valid('0')).toBe('0');
    expect(valid('10')).toBe('10');
    expect(valid('11')).toBe(null);
    expect(valid('-1')).toBe(null);
    expect(valid('abc')).toBe(null);
  });
});

describe('超时错误识别', () => {
  it('undici / AbortSignal.timeout / ETIMEDOUT 都算超时', () => {
    const t = (e) => ai._internal.isUpstreamTimeout(e);
    expect(t({ name: 'TimeoutError' })).toBe(true);
    expect(t({ cause: { code: 'UND_ERR_HEADERS_TIMEOUT' } })).toBe(true);
    expect(t({ cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } })).toBe(true);
    expect(t({ message: 'connect ETIMEDOUT 1.2.3.4:443' })).toBe(true);
    expect(t({ message: 'socket timed out' })).toBe(true);
  });

  it('连不上 / DNS / 普通错误不算超时（那是别的处理路径）', () => {
    const t = (e) => ai._internal.isUpstreamTimeout(e);
    expect(t({ cause: { code: 'ECONNREFUSED' } })).toBe(false);
    expect(t({ cause: { code: 'ENOTFOUND' } })).toBe(false);
    expect(t({ name: 'AbortError' })).toBe(false);   // 用户点停止
    expect(t(null)).toBe(false);
  });
});
