/**
 * 隔离 KHarness 的运行数据，避免模型读取密钥、对话、截图、日志和已删除文件的原件。
 *
 * 读工具在越出工作目录时需要审批，但用户可能顺手批准。这里让私有文件不出现在读、列举和搜索
 * 的结果中，并在错误信息中说明重试或换路径无效。
 *
 * 安装版的数据目录是 %APPDATA%\KHarness，除技能目录和本会话截图外按私有数据处理。
 * 源码运行的数据位于 server/，该目录同时包含源码，因此按文件名和目录名拦截，不能整体禁止访问。
 */
const path = require('path');
const { DATA_DIR } = require('../config');

const SERVER_DIR = path.resolve(__dirname, '..');
const IS_WIN = process.platform === 'win32';
// 数据目录另指（装机版 / KH_DATA_DIR）时，那个目录整体都是用户私人数据
const DATA_DIR_ISOLATED = path.resolve(DATA_DIR) !== SERVER_DIR;

const SHOT_DIRS = new Set(['screen-shots', 'browser-shots']);
const PRIVATE_SEGS = new Set(['.kh-undo', '.kh-term']);
const TMP_DIR = require('node:os').tmpdir();
const LOG_EXT = '.log';

const norm = (p) => (IS_WIN ? String(p).toLowerCase() : String(p));

/** abs 是不是在 root 里面（含 root 本身） */
function under(abs, root) {
  const a = norm(abs);
  const r = norm(root);
  return a === r || a.startsWith(r.endsWith(path.sep) ? r : r + path.sep);
}

/** 命中了私人数据：返回相对哪个根、以及被切分的路径段 */
function privateHit(abs, ctx = {}) {
  const a = path.resolve(String(abs || ''));
  if (under(a, TMP_DIR) && /^kharness-doc-[\da-z]+$/i.test(path.relative(TMP_DIR, a).split(path.sep)[0])) {
    return { abs: a, why: '临时粘贴文档（只通过本会话附件引用读取）' };
  }
  const roots = DATA_DIR_ISOLATED ? [DATA_DIR, SERVER_DIR] : [SERVER_DIR];
  for (const root of roots) {
    if (!under(a, root)) continue;
    const rel = path.relative(root, a);
    if (!rel) continue;                                   // 根目录本身不挡（挡了会把 list_dir '.' 连带打死）
    const parts = rel.split(path.sep);
    const seg0 = parts[0];
    const base = parts[parts.length - 1];

    if (parts.length === 1 && norm(base).startsWith('kh.db')) {
      return { abs: a, why: 'SQLite 主库及其临时/备份副本（模型密钥与全部对话）', database: true };
    }

    // 数据目录整体私人时，唯一的例外：自定义技能与本会话的截图
    if (DATA_DIR_ISOLATED && root === DATA_DIR) {
      if (seg0 === 'skills') continue;
      if (SHOT_DIRS.has(seg0)) {
        // 截图按会话隔离：<shotdir>/<chat_id>/xxx.png 才放行（文件名直落的那批还没归属，一律挡）
        if (ctx.chatId && parts.length > 2 && String(parts[1]) === String(ctx.chatId)) continue;
        return { abs: a, why: '截图（可能含用户屏幕上的任何内容）' };
      }
      return { abs: a, why: 'KHarness 数据目录' };
    }

    if (SHOT_DIRS.has(seg0)) {
      if (ctx.chatId && parts.length > 2 && String(parts[1]) === String(ctx.chatId)) continue;
      return { abs: a, why: '截图（可能含用户屏幕上的任何内容）' };
    }
    if (PRIVATE_SEGS.has(seg0)) return { abs: a, why: '撤销快照 / 终端归档（被覆盖和被删文件的原始副本）' };
    if (base === '.env') return { abs: a, why: '.env（本机配置与密钥）' };
    if (base.startsWith('kh.db')) return { abs: a, why: 'SQLite 主库及其临时/备份副本（模型密钥与全部对话）' };
    if (base.startsWith('kh.factory-reset')) return { abs: a, why: '恢复出厂的标记与结果文件' };
    if (base.endsWith(LOG_EXT)) return { abs: a, why: '本机日志' };
  }
  return null;
}

/**
 * 工具要碰这个路径时的拒绝文案（返回字符串=拒，null=放行）。
 * 文案里必须说清「批准也不会放开」，不然模型会重试或换 grep / run_command 绕。
 */
function guardPrivatePath(abs, ctx = {}) {
  const hit = privateHit(abs, ctx);
  if (!hit) return null;
  if (hit.database) {
    return `不能直接访问数据库文件 ${hit.abs}。如需查询 KHarness 当前数据库，请用 kh_db_read，且每次须由用户批准。`
      + '原始文件、临时文件和备份仍对普通工具永久隐身，用户批准普通文件或命令操作也不放开。';
  }
  return `访问被拒绝：${hit.abs} 属于 KHarness 自己的运行数据，原因：${hit.why}。`
    + '这一层对模型永久隐身，用户批准、换绝对路径、改用 grep/glob 或 run_command 都无法读取。'
    + '需要数据时，请让用户在 设置 → 隐私 中导出或导入数据库；长期记忆使用 memory_list 或 memory_read；'
    + '需要画面时重新截图，screen_capture 和 browser_screenshot_full 会返回图片，不要读取截图目录。';
}

/** 遍历（list_dir / grep / glob）里静默跳过：不报错、也不出现在结果中 */
function isPrivateEntry(abs, ctx = {}) {
  return privateHit(abs, ctx) !== null;
}

const isDatabasePath = abs => !!privateHit(abs)?.database;
module.exports = { guardPrivatePath, isPrivateEntry, isDatabasePath, DATA_DIR, SERVER_DIR, DATA_DIR_ISOLATED };
