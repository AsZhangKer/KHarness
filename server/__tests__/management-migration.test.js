import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const req = createRequire(import.meta.url);
const { migrateEntityUuids } = req('../utils/entity-uuid');
const { makeSkillStore } = req('../utils/skill-store');
const { describeTurnContext } = req('../utils/turn-context');

describe('会话标识和 Agent 管理数据', () => {
  it('旧库迁移稳定，跨实体不重复，恢复快照可保留原标识', () => {
    const db = new (req('better-sqlite3'))(':memory:');
    try {
      db.exec(`CREATE TABLE projects(id INTEGER PRIMARY KEY);
        CREATE TABLE ai_chats(id INTEGER PRIMARY KEY, title TEXT, project_id INTEGER REFERENCES projects(id));
        CREATE TABLE ai_remote_hosts(id INTEGER PRIMARY KEY);
        CREATE TABLE scheduled_tasks(id INTEGER PRIMARY KEY);
        INSERT INTO projects VALUES (1); INSERT INTO ai_chats VALUES (2,'新会话',1);
        INSERT INTO ai_remote_hosts VALUES (3); INSERT INTO scheduled_tasks VALUES (4);`);
      migrateEntityUuids(db);
      const chats = () => db.prepare('SELECT * FROM ai_chats WHERE id = 2').get();
      const before = chats();
      expect(before).toMatchObject({ project_id: 1, title_named: 0 });
      const ids = db.prepare('SELECT uuid FROM projects UNION ALL SELECT uuid FROM ai_chats UNION ALL SELECT uuid FROM ai_remote_hosts').all().map(r => r.uuid);
      expect(new Set(ids).size).toBe(3);
      ids.forEach(uuid => expect(uuid).toMatch(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/));
      expect(() => db.prepare('INSERT INTO projects(id, uuid) VALUES (8, ?)').run(before.uuid)).toThrow();
      expect(() => db.prepare('UPDATE ai_chats SET uuid = NULL WHERE id = 2').run()).toThrow();
      db.prepare('INSERT INTO scheduled_tasks(id, creator_chat_uuid) VALUES (5, ?)').run(before.uuid);
      expect(() => db.exec('UPDATE scheduled_tasks SET creator_chat_uuid = NULL WHERE id = 5')).toThrow();
      migrateEntityUuids(db);
      expect(chats()).toEqual(before);
      db.exec('DELETE FROM ai_chats WHERE id = 2; INSERT INTO ai_chats (id, title, project_id) VALUES (2,\'other\',1)');
      expect(chats().uuid).not.toBe(before.uuid);
      db.prepare('INSERT INTO ai_chats (id, title, project_id, uuid) VALUES (6, ?, 1, ?)').run(before.title, before.uuid);
      expect(db.prepare('SELECT uuid FROM ai_chats WHERE id = 6').get().uuid).toBe(before.uuid);
    } finally { db.close(); }
  });

  it('支持两种技能格式、拒绝过期写入，回滚保留资源', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-skill-store-'));
    try {
      const skills = path.join(root, 'skills');
      const store = makeSkillStore(skills, path.join(root, '.kh-undo', 'skills'));
      const use = (action, args) => store.execute({ action, key: 'review-notes', ...args });
      expect(use('create', { format: 'single', content: 'legacy notes', description: 'test' }).format).toBe('single');
      const oldFlat = use('delete');
      expect(store.recycleList()[0].revision_id).toBe(oldFlat.revision_id);
      expect(use('rollback', { revision_id: oldFlat.revision_id }).restored).toBe(true);
      expect(use('get').content).toContain('legacy notes');
      use('delete');
      const original = use('create', { content: 'one', description: 'test' });
      fs.writeFileSync(path.join(skills, 'review-notes', 'reference.txt'), 'keep');
      expect(use('update', { content: 'two', description: 'test', version: 'stale' }).status).toBe(409);
      const changed = use('update', { content: 'two', description: 'test', version: original.version });
      expect(use('get').content).toContain('two');
      expect(use('rollback', { revision_id: changed.revision_id }).restored).toBe(true);
      expect(use('get').version).toBe(original.version);
      const deleted = use('delete');
      expect(fs.existsSync(path.join(skills, 'review-notes'))).toBe(false);
      expect(use('rollback', { revision_id: deleted.revision_id }).restored).toBe(true);
      expect(fs.readFileSync(path.join(skills, 'review-notes', 'reference.txt'), 'utf8')).toBe('keep');
      expect(store.execute({ action: 'delete', key: '../outside' }).status).toBe(400);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  it('上下文卡区分实际加载内容与引用，正文按脱敏器处理', () => {
    const rows = describeTurnContext({ agent: true, instructions: [{ scope: '项目', content: 'secret' }],
      instructionText: 'secret instructions', turnSkills: [{ name: 'review', body: 'secret skill' }],
      text: '@$review @./docs/ @tool:read_file @"file name.md"', redactor: s => s.replaceAll('secret', '[已隐藏]') });
    expect(rows.map(r => r.kind)).toEqual(['system', 'instructions', 'skill', 'reference', 'tool', 'reference']);
    expect(rows[2].content).toBe('[已隐藏] skill');
    expect(JSON.stringify(rows)).not.toContain('secret');
    expect(describeTurnContext({ bypass: true, agent: true, text: 'plain' })).toBeNull();
  });
});
