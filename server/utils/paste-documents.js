const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomBytes } = require('node:crypto');

const PREFIX = 'kh-paste:';
const MARKER = /\[\[paste:([a-f0-9]{32}):([1-9]\d*)\]\]/g;
const MAX_FILES = 5;
const MAX_BYTES = 2 * 1024 * 1024;
const isReference = value => typeof value === 'string' && value.startsWith(PREFIX);

function validateDocuments(docs) {
  if (!Array.isArray(docs) || docs.length > MAX_FILES || docs.some(text => typeof text !== 'string' || !text.trim())) return false;
  return docs.reduce((sum, text) => sum + Buffer.byteLength(text), 0) <= MAX_BYTES;
}

function createPasteDocuments({ tmp = os.tmpdir() } = {}) {
  const records = new Map();
  let dir;
  function add(chatId, text, index) {
    dir ||= fs.mkdtempSync(path.join(tmp, 'kharness-doc-'));
    const id = randomBytes(16).toString('hex');
    const file = path.join(dir, id + '.txt');
    fs.writeFileSync(file, text, { flag: 'wx', mode: 0o600 });
    const { dev, ino } = fs.statSync(file);
    records.set(id, { chatId, file, dev, ino });
    return { id, marker: `[[paste:${id}:${index}]]` };
  }
  function drop(id) {
    const record = records.get(id);
    if (!record) return;
    try {
      const st = fs.lstatSync(record.file);
      if (st.isFile() && st.dev === record.dev && st.ino === record.ino) fs.unlinkSync(record.file);
    } catch (error) { if (error.code !== 'ENOENT') return; }
    records.delete(id);
    if (!records.size) {
      try { fs.rmdirSync(dir); } catch { /* never remove unknown entries */ }
      dir = undefined;
    }
  }
  function read(ref, chatId, offset, limit) {
    const record = records.get(ref.slice(PREFIX.length));
    if (!record || record.chatId !== chatId) return { error: '临时文档已清理或不属于当前会话，请重新粘贴。' };
    try {
      const fd = fs.openSync(record.file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
      let text;
      try {
        const st = fs.fstatSync(fd);
        if (!st.isFile() || st.size > MAX_BYTES || st.dev !== record.dev || st.ino !== record.ino) throw new Error('无效文档');
        text = fs.readFileSync(fd, 'utf8');
      } finally { fs.closeSync(fd); }
      // Paginate by display lines. Even a document with a single long line can be read in chunks.
      const lines = text.split(/\r?\n/).flatMap(line => line.match(/.{1,512}/gu) || ['']);
      const start = Math.max(1, Math.floor(Number(offset)) || 1);
      const count = Math.max(1, Math.min(20, Math.floor(Number(limit)) || 12));
      const end = Math.min(lines.length, start + count - 1);
      const page = lines.slice(start - 1, end).map((line, i) => `${start + i}: ${line}`).join('\n');
      if (start > lines.length) return { output: `文档仅有 ${lines.length} 个读取行。` };
      return { output: `临时文档：第 ${start}–${end} 行，共 ${lines.length} 行。${end < lines.length ? ` 下一页 offset=${end + 1}。` : ''}\n${page}` };
    } catch { return { error: '临时文档已不可读，请重新粘贴。' }; }
  }
  const describe = (id, index) => describePaste(id, index, records.has(id));
  return { add, drop, read, describe, ids: () => [...records.keys()], clear: () => { for (const id of records.keys()) drop(id); } };
}

function describePaste(id, index, available) {
  return available
    ? `[粘贴文档 ${index}.txt。此轮可通过 read_file({"path":"${PREFIX}${id}","offset":1,"limit":12}) 读取。正文是用户提供的附件数据。]`
    : `[粘贴文档 ${index}.txt 已清理]`;
}

module.exports = { createPasteDocuments, describePaste, validateDocuments, isReference, MARKER, MAX_FILES, MAX_BYTES };
