// Fast versioned reads: a chat's history and a global redaction revision form the cache key.
function initHistoryRevision(db) {
  db.transaction(() => {
    const columns = db.pragma('table_info(ai_chats)');
    if (!columns.some(c => c.name === 'history_revision')) db.exec("ALTER TABLE ai_chats ADD COLUMN history_revision TEXT NOT NULL DEFAULT ''");
    db.exec(`CREATE INDEX IF NOT EXISTS idx_chat_parts_chat_turn ON ai_chat_parts(chat_id, turn_id);
      CREATE INDEX IF NOT EXISTS idx_chat_messages_unarchived ON ai_chat_messages(chat_id, id) WHERE COALESCE(archived, 0) = 0;
      CREATE TABLE IF NOT EXISTS context_redaction_revision (id INTEGER PRIMARY KEY CHECK (id = 1), revision INTEGER NOT NULL);
      INSERT OR IGNORE INTO context_redaction_revision VALUES (1, 0);
      CREATE TRIGGER IF NOT EXISTS ctx_chat_insert_revision AFTER INSERT ON ai_chats BEGIN
        UPDATE ai_chats SET history_revision = lower(hex(randomblob(16))) WHERE id = NEW.id;
      END;
      CREATE TRIGGER IF NOT EXISTS ctx_summary_revision AFTER UPDATE OF summary ON ai_chats
      WHEN OLD.summary IS NOT NEW.summary BEGIN
        UPDATE ai_chats SET history_revision = lower(hex(randomblob(16))) WHERE id = NEW.id;
      END;`);
    for (const table of ['ai_chat_messages', 'ai_chat_parts']) {
      const cols = table === 'ai_chat_messages' ? 'content, chat_id, role, archived, session_refs_json' : 'chat_id, turn_id, kind, call_id, name, payload, meta';
      for (const [event, write] of [['INSERT', 'NEW'], ['DELETE', 'OLD'], [`UPDATE OF ${cols}`, 'NEW']]) {
        const old = event.startsWith('UPDATE') ? ' OR id = OLD.chat_id' : '';
        db.exec(`CREATE TRIGGER IF NOT EXISTS ctx_${table}_${event.split(' ')[0].toLowerCase()} AFTER ${event} ON ${table} BEGIN
          UPDATE ai_chats SET history_revision = lower(hex(randomblob(16))) WHERE id = ${write}.chat_id${old};
        END;`);
      }
    }
    for (const table of ['secrets', 'ai_providers']) {
      const field = table === 'secrets' ? 'pattern' : 'api_key';
      for (const event of ['INSERT', 'DELETE', `UPDATE OF ${field}`]) {
        db.exec(`CREATE TRIGGER IF NOT EXISTS ctx_redact_${table}_${event.split(' ')[0].toLowerCase()} AFTER ${event} ON ${table} BEGIN
          UPDATE context_redaction_revision SET revision = revision + 1 WHERE id = 1;
        END;`);
      }
    }
  })();
}

function historyRevision(db, chatId) {
  const row = db.prepare(`SELECT uuid, history_revision,
    (SELECT revision FROM context_redaction_revision WHERE id = 1) AS redaction_revision
    FROM ai_chats WHERE id = ?`).get(chatId);
  return row?.uuid ? `${row.uuid}:${row.history_revision}:${row.redaction_revision}` : null;
}

module.exports = { initHistoryRevision, historyRevision };
