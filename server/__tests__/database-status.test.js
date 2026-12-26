import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-db-status-'));
let db, sqlitefile, dbio, dbPath;

beforeAll(() => {
  vi.stubEnv('KH_DATA_DIR', dir);
  const database = require('../database');
  database.initDatabase();
  db = database.db;
  dbPath = require('../config').DB_PATH;
  sqlitefile = require('../utils/sqlitefile');
  dbio = require('../utils/dbio');
});

afterAll(() => {
  db?.close();
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('数据库状态与导入体检分离', () => {
  it('状态查询使用当前连接，显示最新计数，不调用完整性体检', () => {
    const prepare = vi.spyOn(require('better-sqlite3').prototype, 'prepare');
    try {
      const before = dbio.status();
      expect(before.path).toBe(dbPath);
      expect(before.bytes).toBeGreaterThan(0);
      db.prepare("INSERT INTO ai_chats (user_id, title) VALUES (1, 'status-test')").run();
      const after = dbio.status();
      expect(after.counts.会话).toBe(before.counts.会话 + 1);
      expect(prepare.mock.calls.some(([sql]) => /integrity_check/i.test(sql))).toBe(false);
    } finally {
      prepare.mockRestore();
    }
  });

  it('设置首屏不查统计；后台统计与原有计数一致', async () => {
    const prepare = vi.spyOn(require('better-sqlite3').prototype, 'prepare');
    try {
      expect(dbio.status({ counts: false })).toMatchObject({ path: dbPath, counts: null });
      expect(prepare).not.toHaveBeenCalled();
    } finally { prepare.mockRestore(); }
    const { readInBackground } = require('../utils/read-worker-client');
    expect(await readInBackground(dbPath, 'counts')).toEqual(dbio.status().counts);
  });

  it('只读体检仍检查库格式、表结构与原有计数口径', () => {
    expect(sqlitefile.inspect(dbPath)).toMatchObject({ ok: true, counts: dbio.status().counts });
    const invalid = path.join(dir, 'invalid.db');
    fs.writeFileSync(invalid, 'not a sqlite database');
    expect(sqlitefile.inspect(invalid)).toMatchObject({ ok: false });
  });
});
