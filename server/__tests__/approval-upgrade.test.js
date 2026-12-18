import { expect, it } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const Database = require('../node_modules/better-sqlite3');
const { retireApprovalLab } = require('../utils/approval-upgrade');

it.each([undefined, '0', '1'])('retires the old gate (%s) without silently promoting dormant approvals', (gate) => {
  const db = new Database(':memory:');
  try {
    db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT); CREATE TABLE ai_chats(approval_mode TEXT); INSERT INTO settings VALUES ('approval_mode','fullsend'); INSERT INTO ai_chats VALUES ('fullsend'),('exempt'),('');");
    if (gate !== undefined) db.prepare("INSERT INTO settings VALUES ('fullsend_enabled', ?)").run(gate);
    retireApprovalLab(db);
    const expected = gate === '1' ? 'fullsend' : 'default';
    expect(db.prepare("SELECT value FROM settings WHERE key='approval_mode'").pluck().get()).toBe(expected);
    expect(db.prepare('SELECT approval_mode FROM ai_chats').pluck().all()).toEqual([expected, 'exempt', '']);
    expect(db.prepare("SELECT value FROM settings WHERE key='fullsend_enabled'").get()).toBeUndefined();
    db.exec("UPDATE settings SET value='fullsend' WHERE key='approval_mode';");
    retireApprovalLab(db);
    expect(db.prepare("SELECT value FROM settings WHERE key='approval_mode'").pluck().get()).toBe('fullsend');
  } finally { db.close(); }
});
