const { randomUUID } = require('node:crypto');

const ENTITIES = ['projects', 'ai_chats', 'ai_remote_hosts'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const generatedUuid = `lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' || substr('89ab', 1 + (random() & 3), 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))`;

function migrateEntityUuids(db) {
  db.transaction(() => {
    for (const table of ENTITIES) {
      if (!db.pragma(`table_info(${table})`).some(({ name }) => name === 'uuid')) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN uuid TEXT`);
      }
    }
    const seen = new Set();
    for (const table of ENTITIES) {
      const set = db.prepare(`UPDATE ${table} SET uuid = ? WHERE id = ?`);
      for (const row of db.prepare(`SELECT id, uuid FROM ${table} ORDER BY id`).all()) {
        let uuid = row.uuid;
        if (!UUID.test(uuid || '') || seen.has(uuid)) {
          do { uuid = randomUUID(); } while (seen.has(uuid));
          set.run(uuid, row.id);
        }
        seen.add(uuid);
      }
    }
    for (const table of ENTITIES) {
      const duplicate = ENTITIES.filter((other) => other !== table)
        .map((other) => `EXISTS (SELECT 1 FROM ${other} WHERE uuid = NEW.uuid)`).join(' OR ');
      db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ${table}_uuid ON ${table}(uuid);
        CREATE TRIGGER IF NOT EXISTS ${table}_uuid_generate AFTER INSERT ON ${table}
        WHEN NEW.uuid IS NULL BEGIN
          UPDATE ${table} SET uuid = ${generatedUuid} WHERE id = NEW.id;
        END;
        CREATE TRIGGER IF NOT EXISTS ${table}_uuid_immutable BEFORE UPDATE OF uuid ON ${table}
        WHEN OLD.uuid IS NOT NULL AND NEW.uuid IS NOT OLD.uuid BEGIN
          SELECT RAISE(ABORT, 'UUID is immutable');
        END;
        CREATE TRIGGER IF NOT EXISTS ${table}_uuid_validate_insert BEFORE INSERT ON ${table}
        WHEN NEW.uuid IS NOT NULL AND (
          length(NEW.uuid) <> 36 OR substr(NEW.uuid, 9, 1) <> '-' OR substr(NEW.uuid, 14, 2) <> '-4'
          OR substr(NEW.uuid, 19, 1) <> '-' OR substr(NEW.uuid, 20, 1) NOT GLOB '[89ab]'
          OR substr(NEW.uuid, 24, 1) <> '-' OR length(replace(NEW.uuid, '-', '')) <> 32
          OR replace(NEW.uuid, '-', '') GLOB '*[^0-9a-f]*' OR ${duplicate}
        ) BEGIN
          SELECT RAISE(ABORT, 'Invalid or duplicate UUID');
        END;
        CREATE TRIGGER IF NOT EXISTS ${table}_uuid_global_unique BEFORE UPDATE OF uuid ON ${table}
        WHEN OLD.uuid IS NULL AND (${duplicate}) BEGIN
          SELECT RAISE(ABORT, 'Duplicate UUID');
        END;`);
    }
    if (!db.pragma('table_info(ai_chats)').some(({ name }) => name === 'title_named')) {
      db.exec(`ALTER TABLE ai_chats ADD COLUMN title_named INTEGER NOT NULL DEFAULT 0;
        UPDATE ai_chats SET title_named = 1 WHERE trim(COALESCE(title, '')) NOT IN ('', '新会话', '新对话', '未命名会话');`);
    }
    if (!db.pragma('table_info(scheduled_tasks)').some(({ name }) => name === 'creator_chat_uuid')) {
      db.exec('ALTER TABLE scheduled_tasks ADD COLUMN creator_chat_uuid TEXT');
    }
    db.exec(`CREATE TRIGGER IF NOT EXISTS scheduled_creator_immutable BEFORE UPDATE OF creator_chat_uuid ON scheduled_tasks
      WHEN NEW.creator_chat_uuid IS NOT OLD.creator_chat_uuid BEGIN
        SELECT RAISE(ABORT, 'Scheduled task creator is immutable');
      END;`);
  })();
}

function entityId(db, table, value) {
  if (!ENTITIES.includes(table)) throw new TypeError('Unknown UUID entity');
  const key = String(value ?? '').trim().toLowerCase();
  if (UUID.test(key)) return db.prepare(`SELECT id FROM ${table} WHERE uuid = ?`).get(key)?.id || null;
  const id = /^\d+$/.test(key) ? Number(key) : 0;
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

module.exports = { migrateEntityUuids, entityId };
