const { parentPort, workerData } = require('node:worker_threads');
const Database = require('better-sqlite3');
const { createHistoryReader } = require('./history-package');
const { historyRevision } = require('./history-revision');
const { readSecretPatterns, redactSecrets } = require('./redact-context');
const { tableCounts } = require('./sqlitefile');
const shellprobe = require('./shellprobe');


function read(task, input) {
  if (task === 'shells') return shellprobe.agentShellCandidates();
  const db = new Database(workerData.dbPath, { readonly: true, fileMustExist: true, timeout: 2500 });
  try {
    if (task === 'counts') return tableCounts(db);
    if (task !== 'history') throw new Error('Unknown background read');
    return db.transaction(() => {
      const key = historyRevision(db, input.chatId);
      const patterns = readSecretPatterns(db);
      const images = new Set(input.images);
      const activeDocs = new Set(input.docs);
      const { assembleHistoryBase } = createHistoryReader(db, {
        getImage: id => images.has(id) ? { dataUrl: '' } : null,
        pasteDocs: { describe: (id, index) => require('./paste-documents').describePaste(id, index, activeDocs.has(id)) },
        redactSecrets: text => redactSecrets(text, patterns),
      });
      const { tok, count, parts, by } = assembleHistoryBase(input.chatId, { measureOnly: true });
      return { key, tok, count, parts, by };
    })();
  } finally { db.close(); }
}

parentPort.on('message', ({ id, task, input }) => {
  try { parentPort.postMessage({ id, data: read(task, input) }); }
  catch (e) { parentPort.postMessage({ id, error: String(e.message || e) }); }
});
