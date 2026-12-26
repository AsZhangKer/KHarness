import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

const require = createRequire(import.meta.url);
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-interface-r82-'));
process.env.KH_DATA_DIR = path.join(home, 'data');
fs.mkdirSync(process.env.KH_DATA_DIR);
const { db, initDatabase } = require('../database');
initDatabase();
const settingsRouter = require('../routes/settings');

let local, host;
const listen = (app) => new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/settings', settingsRouter);
  local = await listen(app);
  host = `http://127.0.0.1:${local.address().port}`;
});
afterAll(async () => {
  if (local) {
    local.closeAllConnections();
    await new Promise((resolve) => local.close(resolve));
  }
  db.close();
  fs.rmSync(home, { recursive: true, force: true });
});
async function call(body, method = 'PUT') {
  const resp = await fetch(host + '/api/settings', {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  return { status: resp.status, body: await resp.json() };
}

describe('界面偏好新设置', () => {
  it('种子默认值：定位条 100%、自动延长开、最高 150%', async () => {
    const r = await call(undefined, 'GET');
    expect(r.status).toBe(200);
    expect(r.body.data.locator_length).toBe('100');
    expect(r.body.data.composer_auto_grow).toBe('1');
    expect(r.body.data.composer_grow_max).toBe('150');
  });

  it('合法边界值可保存并读回', async () => {
    expect((await call({ locator_length: '60', composer_auto_grow: '0', composer_grow_max: '450' })).status).toBe(200);
    let r = await call(undefined, 'GET');
    expect(r.body.data.locator_length).toBe('60');
    expect(r.body.data.composer_auto_grow).toBe('0');
    expect(r.body.data.composer_grow_max).toBe('450');
    expect((await call({ locator_length: '200', composer_auto_grow: '1', composer_grow_max: '100' })).status).toBe(200);
    r = await call(undefined, 'GET');
    expect(r.body.data.locator_length).toBe('200');
    expect(r.body.data.composer_auto_grow).toBe('1');
    expect(r.body.data.composer_grow_max).toBe('100');
  });

  it('越界或非法值拒绝保存', async () => {
    for (const body of [
      { locator_length: '59' }, { locator_length: '201' }, { locator_length: 'abc' },
      { composer_grow_max: '99' }, { composer_grow_max: '451' }, { composer_grow_max: 'x' },
      { composer_auto_grow: 'maybe' },
    ]) {
      const r = await call(body);
      expect(r.status, JSON.stringify(body)).toBe(400);
    }
  });
});
