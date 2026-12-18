/**
 * 文件搜索：GET /api/ai/files?chat_id=&q=
 *
 * 手机端输入 @ 时要补全文件。电脑端有 @ 引用文件，手机上原来什么都没有。
 *
 * 安全边界：只在**这条会话的 cwd** 里扫，不跨目录、不跟符号链接、跳过 node_modules/.git 之类，
 * 最多返回 50 条 —— 手机屏幕也放不下更多，而且扫全盘没有意义。
 */
const express = require('express');
const fs = require('fs');
const path = require('path');
const { db } = require('../database');

const router = express.Router();

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', '__pycache__', '.venv', 'target', 'out']);
const MAX_RESULTS = 50;
const MAX_SCAN = 20000;   // 扫这么多条就停，防止大仓库卡死

router.get('/', (req, res) => {
  const chatId = parseInt(req.query.chat_id);
  const q = String(req.query.q || '').trim().toLowerCase();

  let root = '';
  if (Number.isInteger(chatId) && chatId > 0) {
    const chat = db.prepare('SELECT cwd FROM ai_chats WHERE id = ?').get(chatId);
    root = String(chat?.cwd || '');
  }
  if (!root || !fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    return res.json({ code: 200, message: 'success', data: { root: '', files: [] } });
  }

  const out = [];
  let scanned = 0;
  const stack = [root];
  while (stack.length && out.length < MAX_RESULTS && scanned < MAX_SCAN) {
    const dir = stack.pop();
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { continue; }
    for (const e of entries) {
      if (++scanned > MAX_SCAN) break;
      const full = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name) || e.name.startsWith('.')) continue;
        stack.push(full);
        continue;
      }
      const rel = path.relative(root, full).split(path.sep).join('/');
      if (q && !rel.toLowerCase().includes(q)) continue;
      out.push({ path: full, rel, name: e.name });
      if (out.length >= MAX_RESULTS) break;
    }
  }
  // 相对路径短的排前面：通常就是根目录那几个常用文件
  out.sort((a, b) => a.rel.length - b.rel.length);
  res.json({ code: 200, message: 'success', data: { root, files: out } });
});

module.exports = router;
