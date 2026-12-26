import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-lanbridge-pair-'));
process.env.KH_DATA_DIR = TMP_DIR;
process.env.KH_LANBRIDGE_NO_BROADCAST = '1';

const lanbridge = require('../utils/lanbridge');
const { db, initDatabase } = require('../database');
initDatabase();

const setSetting = (k, v) => db.prepare(
  'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
).run(k, v);
const getSetting = (k) => db.prepare('SELECT value FROM settings WHERE key = ?').get(k)?.value;

const freePort = () => new Promise((resolve) => {
  const s = net.createServer();
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 3000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (fn()) return true;
    await sleep(20);
  }
  return false;
};
const writeFrame = (sock, obj) => {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  const head = Buffer.alloc(4);
  head.writeUInt32BE(body.length, 0);
  sock.write(Buffer.concat([head, body]));
};
function connectPhone(hello) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(PORT, '127.0.0.1');
    const frames = [];
    let buf = Buffer.alloc(0);
    sock.on('connect', () => writeFrame(sock, hello));
    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      for (;;) {
        if (buf.length < 4) break;
        const len = buf.readUInt32BE(0);
        if (buf.length < 4 + len) break;
        const body = buf.slice(4, 4 + len).toString('utf8');
        buf = buf.slice(4 + len);
        try { frames.push(JSON.parse(body)); } catch (e) { /* 坏帧 */ }
      }
    });
    sock.on('error', reject);
    sock.on('connect', () => resolve({ sock, frames }));
    setTimeout(() => resolve({ sock, frames }), 2000);
  });
}

let PORT = 0;

afterAll(() => {
  try { setSetting('lanbridge_enabled', '0'); lanbridge.sync(); } catch (e) { /* 忽略 */ }
  db.close();
  try { fs.rmSync(TMP_DIR, { recursive: true, force: true }); } catch (e) { /* 忽略 */ }
});

describe('手机审批桥首次配对', () => {
  it('新设备要等桌面确认，日志不带 token，确认后才绑定', async () => {
    PORT = await freePort();
    setSetting('lanbridge_port', String(PORT));
    setSetting('lanbridge_sid', 'pair-sid-0001');
    setSetting('lanbridge_paired_cid', '');
    setSetting('lanbridge_token', '');
    setSetting('lanbridge_enabled', '1');
    lanbridge.sync();
    await sleep(150);

    const logs = [];
    const origLog = console.log;
    console.log = (...args) => { logs.push(args.map(String).join(' ')); };
    const phone = await connectPhone({ type: 'hello', sid: 'pair-sid-0001', cid: 'new-cid-12345678', token: 'new-token-secret' });
    try {
      expect(await waitFor(() => !!lanbridge.status().pairing_pending)).toBe(true);
      const pending = lanbridge.status().pairing_pending;
      expect(pending.cid).toBe('new-cid-');
      expect(pending.remote).toBe('127.0.0.1');
      expect(phone.frames.some((f) => f.type === 'hello_ack')).toBe(false);
      expect(getSetting('lanbridge_paired_cid')).toBe('');
      expect(logs.join('\n')).not.toContain('new-token-secret');
      expect(logs.join('\n')).not.toContain('new-cid-12345678');

      const accepted = lanbridge.decidePairing(pending.id, true);
      expect(accepted).toMatchObject({ ok: true, accepted: true });
      expect(await waitFor(() => phone.frames.some((f) => f.type === 'hello_ack' && f.ok === true))).toBe(true);
      expect(getSetting('lanbridge_paired_cid')).toBe('new-cid-12345678');
      expect(getSetting('lanbridge_token')).toBe('new-token-secret');
      expect(lanbridge.status().pairing_pending).toBeNull();
    } finally {
      console.log = origLog;
      try { phone.sock.destroy(); } catch (e) { /* 忽略 */ }
    }

    lanbridge.resetPairing();
    const phone2 = await connectPhone({ type: 'hello', sid: 'pair-sid-0001', cid: 'second-cid-9999', token: 'second-secret' });
    expect(await waitFor(() => !!lanbridge.status().pairing_pending)).toBe(true);
    const pending2 = lanbridge.status().pairing_pending;
    const rejected = lanbridge.decidePairing(pending2.id, false);
    expect(rejected).toMatchObject({ ok: true, accepted: false });
    expect(await waitFor(() => phone2.frames.some((f) => f.type === 'hello_ack' && f.ok === false && f.error === 'pairing_denied'))).toBe(true);
    expect(getSetting('lanbridge_paired_cid')).toBe('');
    expect(getSetting('lanbridge_token')).toBe('');
    try { phone2.sock.destroy(); } catch (e) { /* 忽略 */ }
  });
});
