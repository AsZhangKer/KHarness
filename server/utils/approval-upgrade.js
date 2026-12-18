// Keep the stored mode IDs. Retire the old lab gate without activating modes
// that were previously dormant, including when loading an older backup.
function retireApprovalLab(db) {
  db.transaction(() => {
    const get = db.prepare('SELECT value FROM settings WHERE key = ?');
    const oldGate = get.get('fullsend_enabled');
    if (get.get('approval_modes_v2') && !oldGate) return;
    if (oldGate?.value !== '1') {
      db.prepare("UPDATE settings SET value = 'default' WHERE key = 'approval_mode' AND value = 'fullsend'").run();
      db.prepare("UPDATE ai_chats SET approval_mode = 'default' WHERE approval_mode = 'fullsend'").run();
    }
    db.prepare("DELETE FROM settings WHERE key = 'fullsend_enabled'").run();
    db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('approval_modes_v2', '1')").run();
  })();
}

module.exports = { retireApprovalLab };
