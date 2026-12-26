const express = require('express');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const { exec, execFile } = require('child_process');
const multer = require('multer');
const { fetch } = require('undici');
const { db } = require('../database');
const { entityId } = require('../utils/entity-uuid');
const { historyRevision } = require('../utils/history-revision');
const { readInBackground } = require('../utils/read-worker-client');
const sessionRefs = require('../utils/session-references');
const { ok, fail, failErr, wrap } = require('../utils/respond');
const logbus = require('../utils/logbus');   // 上游每一趟都往「调试」日志总线记一行
const { sanitizeText } = require('../utils/sanitize');
const undoStore = require('../utils/undo');
const perms = require('../utils/permissions');
const thinking = require('../utils/thinking');
const texttool = require('../utils/texttool');
const recycle = require('../utils/recycle');
const trashStore = require('../utils/trash');   // 会话/项目回收站：删除前快照，恢复时按快照插回去
const remoteUtil = require('../utils/remote');   // SSH/SFTP 通道：远程项目/会话的目录校验与工具分叉
const remoteexec = require('../utils/remoteexec'); // 远程会话下接管命令与文件类工具的执行层
const notifier = require('../utils/notify');
const userdir = require('../utils/userdir');   // 当前用户的桌面（自由会话默认工作目录）
const { TOOL_SCHEMAS, resolveToolName, scheduledAction, SCHEDULED_ACTIONS } = require('../utils/schemas');
require('../utils/apitools');   // 副作用注册：桌面《API文档》整理出的外部接口工具
require('../utils/extools');    // 副作用注册：后台任务 / 长期记忆 / ask_user / 子智能体
require('../utils/inapp');      // 副作用注册：内置浏览器（动作实际在桌面窗口里执行）
const cuse = require('../utils/cuse');        // 副作用注册 + Computer Use 审批门：cu_*（仅实验室开关启用，不在工具页列出）
const pagecap = require('../utils/pagecap');   // 长文本进上下文前的预算 + 落盘 + 续取
const webFetchGuard = require('../utils/web-fetch-guard');   // web_fetch 的 SSRF 校验与受控重定向
const ctxparts = require('../utils/ctxparts'); // 工具往返入库 + 单条/总量 pruner（opencode 口径）
const proxylayer = require('../utils/proxy');   // 代理统一判定：全局禁用开关 + 代理连不上退回直连
const subagent = require('../utils/subagent');
const plantools = require('../utils/plantools');   // Plan 模式的计划任务工具（只在 plan_mode 开着时挂载，不进设置→工具）
const scheduledStore = require('../utils/scheduled-store');   // 定时/自动化任务：Agent 工具与设置页共用校验
const sidebar = require('../utils/sidebar');
const mcp = require('../utils/mcp');
const selfguard = require('../utils/selfguard');
const khDbRead = require('../utils/kh-db-read');
const APPROVED_DB_READ = Symbol('one approved KH database read');
const toolgate = require('../utils/toolgate');
const lanbridge = require('../utils/lanbridge');   // 局域网手机审批/回答桥
const aibroadcast = require('../utils/aibroadcast');   // 一轮生成的实时广播（两端同步）
const procguard = require('../utils/procguard');
const { buildShell } = require('../utils/shellcmd');
const shellprobe = require('../utils/shellprobe');   // 本机 shell 探测（Windows/Linux 共用一份）
const protocols = require('../utils/protocols');
const { reviewableDirectory, requestReview, requestOperationReview, reviewMetadata, requestAdvice, vetoKHarnessKill } = require('../utils/approval-review');
const AUTO_REVIEWED_DIRECTORY = Symbol('directory checked by auto review');
const turntrace = require('../utils/turntrace');   // 中断回合的工具轨迹清单（#267）

const { readHistoryPage, stripLegacyToolLog } = require('../utils/chat-history');
const { branchChat } = require('../utils/chat-branch');
const { CONTEXT_KIND, IMPORT_MAX_STEPS, exportContext } = require('../utils/chat-context-export');
const { parseSkillFile, readSkillEntries, readSkillResource, MAX_SKILL_BYTES } = require('../utils/agent-skills');

const router = express.Router();

// 对话活跃时间更新（模块级，供多处使用）
const touchChatStmt = db.prepare('UPDATE ai_chats SET updated_at = CURRENT_TIMESTAMP WHERE id = ?');

// ---------- 常量 ----------
const TEST_MESSAGE = '测试可用性，可用则回复"pass"，不需要其他多余文本。';
const TEST_TIMEOUT_MS = 30 * 1000;
const TEST_CONCURRENCY = 5;      // 同时测试的模型数上限
const REPLY_MAX_LEN = 2000;
const ERROR_MAX_LEN = 500;
/**
 * 把上游 fetch 的失败说清楚。Node 的 fetch 只会抛一句干巴巴的 "fetch failed"，
 * 真正的原因在 e.cause 里（UND_ERR_SOCKET / UND_ERR_BODY_TIMEOUT / ECONNRESET / ENOTFOUND /
 * 证书错误……），有时还嵌套两三层。以前只取 e.message，用户看到的就是「流式输出中断：fetch failed」
 * 且无处可查 —— 这里把 cause 链拼进消息，同时用 console.error 打一份到服务端日志
 * （装机版会落进 %APPDATA%\KHarness\desktop.log，出问题能事后翻）。
 */
function errDetail(e) {
  if (!e) return String(e);
  const bits = [];
  const push = (s) => { const v = String(s || '').trim(); if (v && !bits.includes(v)) bits.push(v); };
  if (e.code && !(e.cause && e.cause.code === e.code)) push(e.code);
  push(e.name && e.name !== 'Error' ? `${e.name}: ${e.message}` : (e.message || String(e)));
  let c = e.cause;
  for (let depth = 0; c && depth < 3; depth++, c = c.cause) {
    push([c.code, c.errno, c.syscall, c.message].filter(Boolean).join(' '));
  }
  const all = bits.join(' ');
  // 连接层自己的超时（不是上游回的错）：说清楚是「等多久没等到」，别让人以为是模型报错
  if (/UND_ERR_HEADERS_TIMEOUT/i.test(all)) {
    const min = Math.round((require('../utils/netclient').upstreamTimeout() || 0) / 60000);
    push(`（${min} 分钟内没等到上游的响应头：多半是代理或上游排队，本轮已中止，历史未受影响；可直接重发，或在 设置 → 常规 调大「上游响应超时」）`);
  } else if (/UND_ERR_BODY_TIMEOUT/i.test(all)) {
    const min = Math.round((require('../utils/netclient').upstreamTimeout() || 0) / 60000);
    push(`（上游开始响应后连续 ${min} 分钟没有新数据，按卡死中止；历史未受影响）`);
  }
  return bits.join('｜').substring(0, 600);
}
/**
 * 上游返回的错误正文往往是一整坨 JSON / 多行 HTML。直接塞进 note 会把提示刷成屏霸，
 * 又完全看不见重点。这里压成一行（换行→空格）再截断，细节全量仍写进服务端日志。
 */
function oneLine(text, max = 200) {
  return String(text ?? '').replace(/\s+/g, ' ').trim().substring(0, max);
}


const CHAT_TIMEOUT_MS = 120 * 1000;
const APP_ROOT = path.join(__dirname, '..', '..');           // 程序根目录（应用自己的东西写在这下面）
// 自由会话（没挂项目、也不是远程）的默认工作目录 = 当前用户的桌面。
// 以前这里用程序根，等于让 AI 默认在装机目录 / 仓库目录里写文件，是意外行为不是设计。
const AGENT_DEFAULT_CWD = userdir.desktop();
const RATE_LIMIT_RETRY = 2;      // 上游 429 自动重试次数
// 工具循环不设步数上限（第五十四轮他点名去掉的 60 步闸）：烧钱的死循环另有两道更准的兜底 ——
// 同工具同参数连续重复打断（repeat_break_threshold）与文字级卡带检测（stallwatch），
// 那两条判的是「没有进展」，比「步数多」诚实。
// 工具执行超时：run_command 单次命令默认 360 秒（设置项 cmd_timeout_seconds，0 = 不限制），
// 超时后杀整棵进程树并回喂「部分输出 + 改用 run_background」的建议；用户也可点「超时」按钮提前判定。
const DEFAULT_CMD_TIMEOUT_SECONDS = 360;
// read_file 分页时单次最多返回的行数（裁剪标记会提示用 offset/limit 精确取，别一次拉满）
const READ_FILE_MAX_LINES = 4000;

/**
 * read_file 的「行窗口」：offset = 起始行号（**1 起**，与编辑器/grep 输出一致）、limit = 最多多少行。
 * 返回 { text, total, start, end, more }；text 已经带上「第 X–Y 行 / 共 N 行」的标记行，
 * 模型据此知道自己在文件哪一段、以及下一段该传什么 offset（这正是裁剪标记要求的取法）。
 */
function readFileWindow(body, offset, limit, label) {
  const all = String(body == null ? '' : body).split('\n');
  const total = all.length;
  const rawOffset = Number(offset);
  const rawLimit = Number(limit);
  const start = Math.max(1, Math.min(total, Math.floor(Number.isFinite(rawOffset) && rawOffset > 0 ? rawOffset : 1)));
  const want = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.floor(rawLimit) : (total - start + 1);
  const count = Math.max(1, Math.min(want, READ_FILE_MAX_LINES, total - start + 1));
  const end = start + count - 1;
  const more = end < total;
  const head = `[${label || '文件'} 第 ${start}–${end} 行 / 共 ${total} 行`
    + (more ? `；还有 ${total - end} 行，接着读请传 offset=${end + 1}` : '（已到文件末尾）') + `]`;
  return { text: `${head}\n${all.slice(start - 1, end).join('\n')}`, total, start, end, more };
}

// 撤销快照落盘目录：<数据目录>/.kh-undo/（重启后历史步骤仍可撤销）
// 以前落在程序根目录 —— 装机版装进 Program Files 时那里只读，写不进去就等于「任何删除都可撤销」
// 这条承诺静默失效。第二个参数是老位置：只用来读/删已有快照，不做迁移（下次存自然进新目录）。
// 注意不是 AGENT_DEFAULT_CWD —— 后者现在是用户桌面，快照不该散到桌面上去。
undoStore.init(path.join(require('../config').DATA_DIR, '.kh-undo'), path.join(APP_ROOT, '.kh-undo'));
setImmediate(() => { try { undoStore.sweepOrphans(); } catch (e) { /* 清理失败不影响启动 */ } });

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// ---------- 平台 / Shell ----------
const os = require('os');
const IS_WIN = process.platform === 'win32';

const paste = require('../utils/paste-documents');
const pasteDocs = paste.createPasteDocuments();
process.once('exit', pasteDocs.clear);

// 当前 Agent Shell（settings 表 agent_shell；空 = 系统默认）
function getShellSetting() {
  return (db.prepare("SELECT value FROM settings WHERE key = 'agent_shell'").get()?.value || '').trim();
}

// settings 表里读一个数（压缩保留条数、审批等待时长这些都在那儿），带上下限防手滑
function numSetting(key, def, min, max) {
  let raw;
  try { raw = db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value; } catch (e) { return def; }
  const n = parseInt(raw);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
}

/**
 * 文字级卡带检测（判据与实现见 utils/stallwatch.js）。
 * 默认开；关掉或调阈值走 设置 → 常规 的 stall_guard_enabled / stall_min_chars。
 */
const stallwatch = require('../utils/stallwatch');
function stallGuardOn() {
  try {
    const v = db.prepare("SELECT value FROM settings WHERE key = 'stall_guard_enabled'").get()?.value;
    return v === undefined || v === null || v === '' ? true : v === '1';
  } catch (e) { return true; }
}
function stallMinChars() { return numSetting('stall_min_chars', 180, 60, 2000); }

/** 上下文自动压缩阈值（占窗口的百分比）。第六十九轮前写死 80%，没得调；现在是 设置 → 常规 的 compress_threshold */
function compressThresholdPct() { return numSetting('compress_threshold', 75, 10, 95); }

/**
 * 传给 protocols.buildChatRequest 的会话 ID（opencode 提供商专用，见 protocols.withOpencodeSession）。
 *
 * 上游拿它做**路由亲和**（同一会话固定落到同一台后端）与 **prompt 缓存**命中，
 * 所以它必须是「同一个对话从头到尾同一个值」——每一轮、每一次重试、进程重启后都不变，
 * 而且不同对话必须不同。用 chatId 派生正好满足：它是库里的主键，天然稳定且唯一。
 *
 * 千万别拿每次请求都变的 trace id / 时间戳来填：那等于每轮都换会话，
 * 路由亲和失效、缓存全不命中，还会被上游当成不同会话（官方文档专门点了这个坑）。
 * 没有会话可言的单发（测速、拉模型列表、标题）由 protocols 自己给 oneshot-<随机>。
 */
function opencodeSessionFor(chatId) {
  const id = Number(chatId) || 0;
  return id > 0 ? `kh-chat-${id}` : '';
}

// 本轮工具结果「自动落盘」总闸：默认关（设置 → 常规 可打开）。关掉之后本轮一个字都不折，全靠会话压缩与上游超长时的「裁尾 + 压缩 + 重发」自救。
// 走 设置 → 常规 的 round_tool_fold（一轮开始时读一次，中途改设置不影响正在跑的这一轮）。
function roundToolFoldOn() {
  try {
    const v = db.prepare("SELECT value FROM settings WHERE key = 'round_tool_fold'").get()?.value;
    return v === '1';
  } catch (e) { return false; }
}

// ---------- 编码自适配（中文环境核心修复） ----------
// Windows 中文系统下：cmd/PowerShell 控制台输出为 GBK(cp936)，而文件多为 UTF-8 或 ANSI(GBK)。
// Node 默认按 UTF-8 解码，GBK 字节流被错误解码成乱码。规则：
// 1) BOM 优先（UTF-8 / UTF-16LE / UTF-16BE）；2) 严格 UTF-8 解码失败 → 回退 GBK；3) 都失败 → 宽松 UTF-8
function makeDecoder(label, opts) { try { return new TextDecoder(label, opts); } catch (e) { return null; } }
const DEC_UTF8_STRICT = makeDecoder('utf-8', { fatal: true });
const DEC_UTF8 = makeDecoder('utf-8');
const DEC_UTF16LE = makeDecoder('utf-16le');
const DEC_UTF16BE = makeDecoder('utf-16be');
const DEC_GBK = makeDecoder('gbk');

function decodeTextSmart(buf) {
  const u8 = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  if (u8.length >= 3 && u8[0] === 0xef && u8[1] === 0xbb && u8[2] === 0xbf) {
    return DEC_UTF8 ? DEC_UTF8.decode(u8.subarray(3)) : u8.toString('utf8').replace(/^\uFEFF/, '');
  }
  if (u8.length >= 2 && u8[0] === 0xff && u8[1] === 0xfe && DEC_UTF16LE) return DEC_UTF16LE.decode(u8.subarray(2));
  if (u8.length >= 2 && u8[0] === 0xfe && u8[1] === 0xff && DEC_UTF16BE) return DEC_UTF16BE.decode(u8.subarray(2));
  if (DEC_UTF8_STRICT) {
    try { return DEC_UTF8_STRICT.decode(u8); } catch (e) { /* 非 UTF-8，走 GBK 回退 */ }
  } else if (DEC_UTF8) {
    return DEC_UTF8.decode(u8);
  }
  if (DEC_GBK) {
    try { return DEC_GBK.decode(u8); } catch (e) { /* GBK 也不行，最后兜底 */ }
  }
  return u8.toString('utf8');
}

// 命令行输出解码：与文件解码同一套规则（控制台代码页 GBK ↔ UTF-8 自适配）
function decodeConsoleOutput(buf) {
  return decodeTextSmart(buf);
}

// 首次启动探测：返回平台候选 shell 列表（前端弹窗用）。
// 候选只列**本机真实存在**的那些 —— 探测逻辑统一在 utils/shellprobe.js，别再在这里硬编码路径：
// 那份硬编码漏了 Git for Windows「仅为我安装」的 %LOCALAPPDATA%\Programs\Git，也漏了
// 非 usrmerge 发行版上的 /usr/bin/zsh，他报的「扫不到 Git Bash / 扫不到 zsh」就是这两条。
let shellCatalog;
router.get('/shell', wrap(async (req, res) => {
  const current = getShellSetting();
  let candidates = shellCatalog?.items || [];
  if (!shellCatalog || Date.now() - shellCatalog.at > 30_000) {
    try {
      candidates = await readInBackground(db.name, 'shells');
      shellCatalog = { at: Date.now(), items: candidates };
    } catch { /* Allow editing the configured shell without the optional candidate list. */ }
  }
  const mode = db.prepare("SELECT value FROM settings WHERE key = 'agent_shell_custom'").get();
  ok(res, { platform: process.platform, current, candidates, is_set: !!current, custom: mode ? mode.value === '1' : null });
}));

router.put('/shell', wrap(async (req, res) => {
  const raw = String(req.body?.shell || '').trim();
  if (raw.length > 260) return fail(res, 400, 'Shell 路径过长');
  // 解析成真实路径：展开 ~ 与 %VAR%、裸名走 PATH、按 basename 在探测结果里找。
  // 解析不了要**分清**是「不存在」还是「没有执行权限」——
  // 以前两种都糊成一句「Shell 不可执行或不存在」，他手填 zsh 时根本没法判断问题在哪。
  const resolved = shellprobe.resolveShellInput(raw);
  if (!resolved.ok) return fail(res, 400, resolved.message);
  const shell = resolved.path;
  const custom = !!shell && req.body?.custom === true;
  const save = db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP");
  db.transaction(() => {
    save.run('agent_shell', shell);
    save.run('agent_shell_custom', custom ? '1' : '0');
  })();
  ok(res, { shell }, shell ? `默认 Shell 已设为 ${shell}` : '已恢复系统默认 Shell');
}));

// 按所选 Shell 的调用格式执行命令（Shell 拼参与 run_background 共用 shellcmd，避免两条路径分叉）。
// holder：{ child, pid, manualTimeout } —— 供「停止」与「超时」按钮从请求作用域拿到正在跑的子进程。
// timeoutMs>0 时到点杀整棵进程树（procguard 只允许杀本服务登记过的 PID），并把已收集输出回喂模型。
function getCmdTimeoutMs() {
  const raw = db.prepare("SELECT value FROM settings WHERE key = 'cmd_timeout_seconds'").get()?.value;
  const n = parseInt(raw);
  if (raw === undefined || raw === null || raw === '' || !Number.isFinite(n)) return DEFAULT_CMD_TIMEOUT_SECONDS * 1000;
  return n <= 0 ? 0 : n * 1000; // 0 = 不限制
}

function runShellCommand(command, cwd, holder, timeoutMs) {
  const sh = buildShell(command);
  return new Promise((resolve) => {
    const outBuf = [];
    const errBuf = [];
    let settled = false;
    let timer = null;
    const concat = (list) => (list.length ? Buffer.concat(list) : Buffer.alloc(0));
    const partialText = () => {
      const parts = [decodeConsoleOutput(concat(outBuf))];
      if (errBuf.length) parts.push('[stderr]\n' + decodeConsoleOutput(concat(errBuf)));
      return parts.filter(Boolean).join('\n');
    };
    const finish = (r) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      timer = null;
      holder.child = null;
      holder.pid = null;
      holder.command = '';
      holder.startedAt = null;
      holder.manualTimeout = null;
      resolve(r);
    };
    const opts = { cwd, maxBuffer: 64 * 1024 * 1024, encoding: 'buffer', windowsHide: true };
    const done = (err, stdout, stderr) => {
      if (settled) return; // 超时分支已先行结算
      const out = [stdout, stderr].filter(Boolean).map(decodeConsoleOutput).join('\n[stderr]\n') || partialText();
      if (err && !stdout && !stderr && !out) return finish({ error: String(err.message) });
      finish({ output: out || '(无输出)' });
    };
    const child = sh ? execFile(sh.file, sh.args, opts, done) : exec(command, opts, done);
    if (child.stdout) child.stdout.on('data', c => outBuf.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c))));
    if (child.stderr) child.stderr.on('data', c => errBuf.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c))));
    procguard.claim(child.pid, sh ? sh.image : (IS_WIN ? 'cmd.exe' : 'sh'), 'run_command');
    holder.child = child;
    holder.pid = child.pid;
    holder.command = command;

    // 超时判定（定时器与「超时」按钮共用）：先杀树，再把部分输出与建议回喂，会话继续
    const triggerTimeout = async (byUser, waitedMs) => {
      if (settled) return false;
      const secs = Math.max(1, Math.round((waitedMs || (timeoutMs || 0)) / 1000));
      const partial = partialText();
      const k = await procguard.killTree(child.pid);
      const head = byUser
        ? `用户在第 ${secs} 秒手动判定该命令已超时，进程树已被终止。`
        : `命令运行超过 ${secs} 秒已超时，进程树已被终止。`;
      finish({
        error: head + (k.ok ? `（${k.note}）` : `（注意：进程树未能确认回收——${k.note}）`) +
          `\n已收集到的部分输出：\n${(partial || '(无输出)').substring(0, 6000)}` +
          `\n[系统提示] 命令未完成而不是环境故障：需要更久请改用 run_background 异步运行（不阻塞本轮），再用 background_status 查进度；` +
          `或者把命令拆小、加 head/tail/grep 过滤输出后重试。不要原样重跑同一条命令。`
      });
      return true;
    };
    const startedAt = Date.now();
    holder.startedAt = startedAt;
    holder.manualTimeout = () => triggerTimeout(true, Date.now() - startedAt);
    if (timeoutMs > 0) timer = setTimeout(() => { triggerTimeout(false, timeoutMs); }, timeoutMs);
  });
}

// ---------- AGENTS.md / AGENT.md 静态上下文 ----------
// 实现搬到 utils/agentsmd.js（第二十九轮之后）：主聊天、侧栏提问、托管工作者、子智能体
// 四条路共用一份收集逻辑，设置页与项目右键的编辑器也走同一套路径解析，
// 免得出现「界面改的文件和模型读的文件不是同一个」。
const agentsMd = require('../utils/agentsmd');
// 工具层里叫 collect / collectRemote，这里保留原来的调用名，改动面小一点
const { estimateTokens, AGENTS_MD_MAX_BYTES } = agentsMd;
const collectAgentsMd = agentsMd.collect;
const collectAgentsMdRemote = (hostRow, projectRoot, cwd) => agentsMd.collectRemote(hostRow, projectRoot, cwd);

// ---------- 敏感数据脱敏（只脱"进入 AI 上下文"的数据；AI 输出的代码绝不脱敏） ----------
let secretsCache = { revision: null, list: [] };
const contextRedaction = require('../utils/redact-context');
const readSecretPatterns = () => contextRedaction.readSecretPatterns(db);

function getSecretPatterns() {
  const revision = db.prepare('SELECT revision FROM context_redaction_revision WHERE id = 1').pluck().get();
  if (revision !== secretsCache.revision) secretsCache = { revision, list: readSecretPatterns() };
  return secretsCache.list;
}

function redactSecrets(text, patterns = getSecretPatterns()) {
  return contextRedaction.redactSecrets(text, patterns);
}

// ---------- 自定义技能（<数据目录>/skills/，遵循 opencode frontmatter 规范） ----------
// 以前放在 server/agent-skills-custom —— 装机版那就是包体内部，装到 Program Files 根本写不进去，
// 热同步/重装也会把用户自己导入的技能冲掉。数据目录才是它该待的地方。
const SKILLS_CUSTOM_DIR = path.join(require('../config').DATA_DIR, 'skills');
const skillStore = require('../utils/skill-store').makeSkillStore(SKILLS_CUSTOM_DIR, path.join(path.dirname(SKILLS_CUSTOM_DIR), '.kh-undo', 'skills'));
const MANAGED_TURN = Symbol('managedTurn');
function isManagementWrite(name, args) {
  const action = String(args?.action || '').trim().toLowerCase();
  return name === 'session-title' || name === 'context_compress'
    || (name === 'skill_manage' && ['create', 'update', 'delete', 'rollback'].includes(action));
}
function isScheduledWrite(name, args) {
  return ['create', 'update', 'delete'].includes(scheduledAction(name, args));
}
const SKILLS_LEGACY_DIR = path.join(__dirname, 'agent-skills-custom');

// 老位置有文件、新位置还没有 → 搬一次（只搬，不删老目录里的东西除非搬成功）
function migrateCustomSkills() {
  try {
    if (!fs.existsSync(SKILLS_LEGACY_DIR)) return 0;
    const files = fs.readdirSync(SKILLS_LEGACY_DIR).filter((f) => f.endsWith('.md'));
    if (!files.length) return 0;
    fs.mkdirSync(SKILLS_CUSTOM_DIR, { recursive: true });
    let moved = 0;
    for (const f of files) {
      const from = path.join(SKILLS_LEGACY_DIR, f);
      const to = path.join(SKILLS_CUSTOM_DIR, f);
      if (fs.existsSync(to)) continue;          // 新位置已有同名文件：不覆盖用户后来的版本
      fs.copyFileSync(from, to);
      fs.unlinkSync(from);
      moved++;
    }
    try { if (!fs.readdirSync(SKILLS_LEGACY_DIR).length) fs.rmdirSync(SKILLS_LEGACY_DIR); } catch (e) { /* 空目录删不掉无所谓 */ }
    if (moved) console.log(`[skills] 已把 ${moved} 个自定义技能从包体迁到 ${SKILLS_CUSTOM_DIR}`);
    return moved;
  } catch (e) {
    console.error('[skills] 迁移自定义技能失败：', e.message);
    return 0;
  }
}
setImmediate(migrateCustomSkills);

// ---------- 任务列表（Plan 模式） ----------
function getTasks(chatId) {
  return plantools.listTasks(chatId);
}

// 历史标签不展示，也不能修改计划状态；只接受工具调用。
function stripTaskTags(content) {
  return String(content || '').replace(/<plan>[\s\S]*?<\/plan>/gi, '').replace(/<task-status\b[^>]*\/?>/gi, '').trim();
}

// ---------- 工具审批（橙色=越界访问，红色=危险命令/敏感目录） ----------
const SENSITIVE_DIRS = /^\/(etc|root|sys|proc|boot|dev|usr|sbin|bin|lib|opt|srv|run|var)(\/|$)/;
// Windows 系统敏感目录（正则不依赖运行平台，Linux 上出现此类路径字符串同样拦截）
const SENSITIVE_DIRS_WIN = /^[a-zA-Z]:[\\/](windows|program files( \(x86\))?|programdata)([\\/]|$)/i;
/* 危险命令底噪（2026-10-24 重写，46 条边界用例全过）。
 *
 * 旧版两个毛病，都是他实拍出来的：
 *   ① 误伤：`\bformat\b` 命中 PowerShell 的 Format-Table / Format-List —— 一条纯查询被判成
 *      「格式化磁盘」弹红框；`\brd\b` 同理命中 `grep -rd`、`ls -rd` 这类参数。
 *   ② 漏判：`kill` 整词匹配不到 `taskkill` / `Stop-Process` / `Remove-Item` / `Format-Volume`
 *      这些 PowerShell 里真正会杀进程、删文件、格式化磁盘的 cmdlet。
 *
 * 现在的规矩：
 *   · Unix 短词前面不能是 '-'（`(?<!-)`）：`grep -rd` 是参数不是 rmdir，`--halt` 是开关不是关机；
 *   · `format` 只认「format D:」「format /q」「单独一个 format」，`Format-Table` 后面没空格因此安全；
 *   · PowerShell 的删除/杀进程/关机/格式化/清盘 cmdlet 显式列出，Format-Table 这种输出格式不在内。
 * 判红只影响「要不要人工点一下」，所以短词宁可放过几个参数形态，也别让纯查询天天弹红框。
 */
const DANGEROUS_CMD = new RegExp([
  String.raw`(?<!-)\b(?:rm|dd|mkfs(?:\.\w+)?|mke2fs|shutdown|reboot|halt|poweroff|fdisk|parted|blockdev|kill(?:all)?|pkill|chmod|chown|shred|wipefs|del|rd|rmdir|truncate)\b`,
  String.raw`\bformat(?=\s+[A-Za-z]:|\s+\/|\s+-?[a-z]*\s*$)`,
  String.raw`\bsudo\b|(?<!-)\bsu\b`,
  String.raw`\|\s*(?:ba|z|k)?sh\b`,
  String.raw`:\(\)\s*\{`,
  String.raw`\b(?:taskkill|Stop-Process|Stop-Computer|Stop-Service|Restart-Computer|Restart-Service|Remove-Item|Clear-Disk|Format-Volume|Clear-RecycleBin|Initialize-Disk)\b`,
].join('|'), 'i');

// 统一的审批判定：权限规则（黑/白名单）→ 审批模式（严格/默认/免除/FULL-SEND）→ 高权限底线
// 返回 { need, level:'orange'|'red'|null, reason, isHigh, denied?:string }
// 四种模式语义：
//   strict 严格：所有「修改类」工具调用（含工作目录内写文件/编辑/删除/建目录/执行的危险命令）一律先人工审批
//   default 默认：仅当操作越出工作目录、涉系统关键设置、或为危险命令时审批
//   exempt 免除：除高权限操作外全部自动放行
//   fullsend FULL-SEND：任何操作一律自动放行（**含全屏截取**）、黑名单/高priv/Computer Use 门/项目根边界全部跳过；
//            仍保留私有数据防护、专用数据库查询逐次审批和高危结束进程的单独闸门。
function decideApproval2(chatId, name, args, cwd, projectRoot, bypass, cuPre) {
  const mode = effectiveApprovalMode(chatId);
  const isAuto = mode === 'auto';
  // 自动审批模式按「自动审批权限等级」复用对应模式的审批范围，模式本身仍只显示「自动审批」。
  const policy = isAuto ? getAutoApprovalLevel() : mode;
  // 这条会话在远端：路径判定必须换成 posix（一次 SQLite 查表，微秒级）
  const remoteTurn = !!remoteHostFor(chatId);
  const subj = collectToolSubjects(name, args, cwd, remoteTurn);

  // KHarness 自己的运行数据（主库/日志/截图/撤销快照）在这一步之前就拒掉，连审批都不弹：
  // 用户不该看到「要读 kh.db 吗」这种问句，免除模式也不给过 —— 这条是隐身，不是权限。
  // execTool 里的 guardTargetPath 还会再挡一次（侧栏与托管是直调 execTool 的，不经过这里）。
  for (const p of subj.paths) {
    const priv = privatepaths.guardPrivatePath(p, { chatId });
    if (priv) return { need: false, level: null, reason: null, isHigh: false, denied: priv };
  }

  // 专用查询：普通模式、免除模式仍只由人工单次批准；仅「自动免除审批」等级交给审批模型自动裁决。
  if (name === 'kh_db_read') {
    if (perms.evaluate(subj).verdict === 'deny') return { denied: '权限黑名单禁止查询 KHarness 数据库。' };
    const autoReview = isAuto && policy === 'fullsend';
    return { need: true, level: 'red', isHigh: true, onceOnly: true, autoReview,
      reason: autoReview
        ? '只读查询 KHarness 数据库（自动免除审批交由审批模型裁决），返回数据将交给当前模型，可能包含私人记录。'
        : '只读查询 KHarness 数据库，返回数据将交给当前模型，可能包含私人记录。请核对表和字段；本次批准不会记住。' };
  }

  // FULL-SEND：隐身墙之上不再有任何闸门 —— 黑名单、高priv、Computer Use 门、MCP 破坏性、严格/默认审批全跳。
  // 自动免除审批也沿用这套范围；数据库与终止进程在该等级由后面的模型审核单独接管。
  if (policy === 'fullsend') return { need: false, level: null, reason: null, isHigh: false, fullSend: !isAuto };

  // 权限规则：黑名单直接拒绝（任何模式、含高权限底线之上），白名单免审批
  const pv = perms.evaluate(subj);
  if (pv.verdict === 'deny') {
    const label = { command: '命令', path: '路径', keyword: '关键词', tool: '工具' }[pv.rule.kind] || pv.rule.kind;
    const which = pv.rule.list === 'black' ? '黑名单' : '名单';
    return { need: false, level: null, reason: null, isHigh: false, denied: `权限${label}${which}拦截：命中规则「${pv.rule.pattern}」（${pv.rule.note || '无备注'}）。该操作被主人禁止，请改用其他方式完成，或与用户确认后再调整设置页规则。` };
  }
  // Computer Use 门（异步算好传进来）：黑名单之上、白名单与一切审批模式之前。
  // pass = 已对该进程/窗口放行或开了「全部开放」→ 任何模式都不再问；
  // need = 首次接触该目标或整屏截图 → 任何模式（含免除）都要当场确认。
  if (cuPre) {
    if (cuPre.pass) return { need: false, level: null, reason: null, isHigh: false, cuPass: true };
    if (cuPre.need) return { need: true, level: 'red', reason: cuPre.reason, isHigh: true, cuGrant: true };
  }
  const whiteAllowed = pv.verdict === 'allow';
  // 自带管理动作只处理已登记且归属当前会话的对象：名称里的 kill 不代表 shell 的 taskkill，
  // 不进入危险命令/进程终止审批；权限黑名单已在上方拦截。
  if (name === 'background_kill' || name === 'agent_kill') {
    return { need: false, level: null, reason: null, isHigh: false };
  }
  if (name === 'skill_manage' && isManagementWrite(name, args)) {
    return { need: true, level: 'orange', reason: `修改自定义技能：${String(args.action)} ${String(args.key || '')}`, isHigh: false, onceOnly: true };
  }

  // 识别高权限操作（任何模式下都必须审批；自动审批各等级由审批模型裁决）
  const isHigh = isHighPrivilege(name, args);
  const MUTATING_TOOLS = new Set(['write_file', 'edit_file', 'run_command', 'run_background', 'delete_file', 'create_dir', 'delete_dir', 'rename_file', 'move_file']);
  const isMutating = MUTATING_TOOLS.has(name) || isManagementWrite(name, args) || isScheduledWrite(name, args);
  const approvalTool = isAuto && name === 'run_background' ? 'run_command' : name;
  // In auto mode, also check the current directory of a project session. The project root remains a separate hard boundary.
  const base = checkApproval(approvalTool, args, cwd, projectRoot, remoteTurn);
  const level = base ? base.level : null;
  const reason = base ? base.reason : '';
  // 仅自动审批模式下，单参数新建目录保留「用户指令 + 目录名」的最小审核载荷。
  const directory = isAuto && !base && !remoteTurn && !cuPre ? reviewableDirectory(name, args, cwd, projectRoot) : null;

  if (isHigh) {
    const why = name === 'screen_capture'
      ? '全屏截取会把屏幕上的一切（包括 KHarness 之外的窗口和内容）交给模型。这是高权限操作：宽松审批下仍需你确认。'
      : (reason || '此操作涉及关机/重启/格式化磁盘等高风险权限操作，必须由你确认');
    return { need: true, level: 'red', reason: why, isHigh: true };
  }
  if (whiteAllowed) return { need: false, level: null, reason: null, isHigh: false, whitelisted: pv.rule };
  if (bypass && !isAuto) return { need: false, level: null, reason: null, isHigh };

  // MCP 工具是第三方能力，不天然享有 gate 工具的审批豁免：只有 server 自己在
  // tools/list 里标了 annotations.readOnlyHint 的才当只读放行；标了破坏性的抬到红色确认。
  // 黑白名单与「免除模式」仍在上面优先生效，用户想放开有明确出口。
  {
    const pol = toolgate.gatePolicy(name);
    if (pol.mcp && !pol.readOnly) {
      if (pol.destructive) {
        return { need: true, level: 'red', reason: reason || `MCP 工具 ${name} 自声明为破坏性操作，必须确认`, isHigh: true };
      }
      if (level) return { need: true, level, reason, isHigh: false };
      return { need: true, level: 'orange', reason: reason || `第三方 MCP 工具 ${name} 未声明只读，需确认后执行（可在设置里加入白名单免询问）`, isHigh: false };
    }
  }

  // 普通读操作（read/view_image/list/grep/glob/web_fetch/load_skill）、只读的后台任务与记忆查询、
  // 以及开关型扩展工具里的只读联网接口 —— 绝不需要审批
  const READ_ONLY = new Set(['read_file', 'view_image', 'list_dir', 'grep', 'glob', 'web_fetch', 'load_skill', 'use_skill',
    'background_status', 'background_list', 'session_read']);
  if (READ_ONLY.has(name) || toolgate.isGateTool(name)) {
    // 但读操作命中「越界/敏感目录」仍需审批（默认模式下原逻辑即如此）
    if (base) return { need: true, level, reason, isHigh: false };
    return { need: false, level: null, reason: null, isHigh };
  }

  if (policy === 'strict') {
    if (isMutating || level === 'red' || level === 'orange') {
      return { need: true, level: level === 'red' ? 'red' : 'orange', reason: reason || '严格模式下需要你手动确认本次更改', isHigh, ...(directory ? { directory } : {}) };
    }
    return { need: false, level: null, reason: null, isHigh };
  }

  if (policy === 'exempt') return { need: false, level: null, reason: null, isHigh };

  // default：仅越界/敏感/危险命令审批
  if (base) return { need: true, level, reason, isHigh: false, ...(directory ? { directory } : {}) };
  return { need: false, level: null, reason: null, isHigh: false, ...(directory ? { directory } : {}) };
}

// ---------- run_command 中真正指向 KHarness 数据库文件的参数识别 ----------
// 不能把命令里出现的任何 kh.db 字样都当成路径：grep/rg 的搜索模式、echo/printf 的文本、
// export 的变量值都不访问文件。只检查文件操作数、重定向目标和明确带路径的文件参数。
const DB_FILE_TOKEN = /(?:^|[\\/])kh\.db(?:$|[-.])/i;
const isDbFileToken = (tok) => {
  const t = String(tok || '').trim().replace(/^["'`]+|["'`]+$/g, '');
  return !!t && DB_FILE_TOKEN.test(t);
};
const progNameOf = (tok) => String(tok || '').split(/[\\/]/).pop().replace(/^["'`]+|["'`]+$/g, '').toLowerCase();
const PURE_REDIRECT_TOKEN = /^(?:\d*>>?|\d*<&?|&>>?)(?:.*)?$/;
const SILENT_DB_TEXT_CMDS = new Set([
  'export', 'declare', 'typeset', 'readonly', 'local', 'set', 'unset', 'echo', 'printf',
  'write-host', 'write-output', 'print', 'true', 'false', 'pwd', 'whoami', 'date',
]);
const GREP_LONG_WITH_ARG = new Set([
  '--regexp', '--file', '--max-count', '--after-context', '--before-context', '--context',
  '--directories', '--devices', '--include', '--exclude', '--exclude-dir', '--exclude-from',
  '--label', '--color', '--colour', '--binary-files', '--group-separator', '--max-depth',
  '--max-filesize', '--type', '--type-not', '--type-add', '--glob', '--iglob', '--threads',
  '--encoding', '--replace', '--context-separator', '--field-context-separator',
  '--field-match-separator', '--path-separator', '--pre', '--pre-glob', '--engine', '--sort',
  '--sortr', '--colors', '--color', '--max-columns',
]);

function redirectionDbTargets(seg) {
  const out = [];
  const s = String(seg || '');
  let quote = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if ((ch !== '>' && ch !== '<') || s[i - 1] === '=') continue;
    // 跳过操作符本身；<< 是 here-doc 标记，不是写文件目标
    if (ch === '<' && s[i + 1] === '<') { i++; continue; }
    const write = ch === '>';
    i++;
    if (write && s[i] === '>') i++;
    if (s[i] === '&' && /[0-9-]/.test(s[i + 1] || '')) { i++; continue; }
    if (write && s[i] === '&') i++;
    while (/\s/.test(s[i] || '')) i++;
    if (i >= s.length) break;
    let target = '';
    const q = s[i];
    if (q === '"' || q === "'") {
      i++;
      while (i < s.length && s[i] !== q) { target += s[i++]; }
    } else {
      while (i < s.length && !/[\s;&|<>]/.test(s[i])) target += s[i++];
    }
    if (isDbFileToken(target)) out.push(target);
    i--;
  }
  return out;
}

function grepDbFileArgs(args, kind) {
  const out = [];
  const isRg = kind === 'rg';
  const shortArg = isRg ? new Set('efmABCMjgtTEr') : new Set('efmABCdD');
  const longArg = GREP_LONG_WITH_ARG;
  let explicitPattern = false;
  let patternSeen = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') {
      for (const rest of args.slice(i + 1)) {
        if (!explicitPattern && !patternSeen) patternSeen = true;
        else if (isDbFileToken(rest)) out.push(rest);
      }
      break;
    }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const name = (eq >= 0 ? a.slice(0, eq) : a).toLowerCase();
      const val = eq >= 0 ? a.slice(eq + 1) : null;
      if (name === '--regexp') {
        explicitPattern = true;
        if (val === null) i++;
      } else if (name === '--file') {
        const file = val !== null ? val : args[++i];
        if (isDbFileToken(file)) out.push(file);
      } else if (longArg.has(name) && val === null) i++;
      continue;
    }
    if (a.startsWith('-') && a.length > 1) {
      for (let k = 1; k < a.length; k++) {
        const ch = a[k];
        if (ch === 'e') {
          explicitPattern = true;
          if (k === a.length - 1) i++;
          break;
        }
        if (ch === 'f') {
          const file = k < a.length - 1 ? a.slice(k + 1) : args[++i];
          if (isDbFileToken(file)) out.push(file);
          break;
        }
        if (shortArg.has(ch)) {
          if (k === a.length - 1) i++;
          break;
        }
      }
      continue;
    }
    if (!explicitPattern && !patternSeen) patternSeen = true;
    else if (isDbFileToken(a)) out.push(a);
  }
  return out;
}

function findstrDbFileArgs(args) {
  const out = [];
  let explicitPattern = false;
  let patternSeen = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (/^\/c:/i.test(a)) { explicitPattern = true; continue; }
    if (a === '/c') { explicitPattern = true; i++; continue; }
    if (/^\/[gf]:/i.test(a)) {
      const file = a.slice(3);
      if (isDbFileToken(file)) out.push(file);
      continue;
    }
    if (a === '/g' || a === '/f') {
      const file = args[++i];
      if (isDbFileToken(file)) out.push(file);
      continue;
    }
    if (a.startsWith('/')) continue;
    if (!explicitPattern && !patternSeen) patternSeen = true;
    else if (isDbFileToken(a)) out.push(a);
  }
  return out;
}

function commandDbTargets(command) {
  const out = [];
  for (const rawSeg of selfguard.splitSegments(String(command || ''))) {
    const seg = String(rawSeg || '');
    for (const t of redirectionDbTargets(seg)) out.push(t);
    const tokens = perms.splitArgs(seg).filter((t) => !PURE_REDIRECT_TOKEN.test(t));
    let i = 0;
    while (i < tokens.length) {
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i])) { i++; continue; }
      const p = progNameOf(tokens[i]);
      if (p === 'env') {
        i++;
        while (i < tokens.length) {
          if (tokens[i] === '-u' || tokens[i] === '-C' || tokens[i] === '-S') { i += 2; continue; }
          if (tokens[i].startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i])) { i++; continue; }
          break;
        }
        continue;
      }
      if (p === 'command' || p === 'builtin' || p === 'nohup' || p === 'time') { i++; continue; }
      break;
    }
    if (i >= tokens.length) continue;
    const prog = progNameOf(tokens[i]);
    const args = tokens.slice(i + 1);
    if (SILENT_DB_TEXT_CMDS.has(prog)) continue;
    if (prog === 'git' || prog === 'git.exe') {
      let sub = 0;
      while (sub < args.length) {
        const a = args[sub];
        if (a === '-C' || a === '-c' || a === '--git-dir' || a === '--work-tree' || a === '--namespace') { sub += 2; continue; }
        if (a.startsWith('-')) { sub++; continue; }
        break;
      }
      if (/^(grep|grep\.exe)$/i.test(args[sub] || '')) {
        out.push(...grepDbFileArgs(args.slice(sub + 1), 'grep'));
        continue;
      }
    }
    if (['grep', 'egrep', 'fgrep', 'grep.exe'].includes(prog)) { out.push(...grepDbFileArgs(args, 'grep')); continue; }
    if (prog === 'rg' || prog === 'rg.exe') { out.push(...grepDbFileArgs(args, 'rg')); continue; }
    if (prog === 'findstr' || prog === 'findstr.exe') { out.push(...findstrDbFileArgs(args)); continue; }
    for (const a of args) {
      const cleaned = String(a).replace(/^-[-\w]+=/, '').replace(/^[A-Za-z_][A-Za-z0-9_]*=/, '');
      if (isDbFileToken(cleaned)) out.push(cleaned);
    }
  }
  return out;
}

// 收集一次工具调用的判定对象：命令原文 + 全部涉及路径（绝对化）+ 参数文本
// remote=true 时路径按 posix 绝对化（远程会话的 cwd 是 /home/user 这种远端路径，
// 用 path.resolve 会得出 D:\home\user，越界判定立刻全错 → 每次操作都弹审批）
function collectToolSubjects(name, args, cwd, remote = false) {
  const paths = [];
  const keywords = [];
  let command = '';
  const pushPath = (raw) => {
    if (typeof raw !== 'string' || !raw.trim()) return;
    if (remote) { paths.push(remoteexec.rj(cwd, raw)); return; }
    // /d/test 这种 Git Bash 写法先还原成 D:\test，否则 resolve 出来是 D:\d\test
    const fixed = msysToWinPath(raw);
    try { paths.push(path.resolve(cwd || process.cwd(), fixed)); } catch (e) { paths.push(fixed); }
  };
  if (name === 'run_command' || name === 'run_background') {
    // 后台任务与前台命令同等对待：命令内容一样要过危险命令判定与权限规则
    command = String(args?.command || '');
    // 命令里出现的绝对路径（含 Windows 盘符路径）；/c、/y 等开关已由 permissions 模块排除
    for (const p of perms.extractPaths(command)) pushPath(p);
    if (!remote) {
      // 普通 Shell 不作为数据库查询入口。只认真正的文件参数/重定向目标，不误伤 grep 搜索词等文本。
      for (const target of commandDbTargets(command)) pushPath(target);
    }
    keywords.push(command);
  } else {
    pushPath(args?.path);
    pushPath(args?.new_path);
    pushPath(args?.to);
    pushPath(args?.url);
    // Computer Use：把目标进程/窗口摊成关键词，让黑名单能按 exe= / title= / launch= 精确封禁
    if (cuse.isCuTool(name)) for (const s of cuse.subjects(args)) keywords.push(s);
    for (const [k, v] of Object.entries(args || {})) {
      if (typeof v === 'string') keywords.push(`${k}=${v}`);
    }
  }
  return { tool: name, command, paths, keywords };
}

const FILE_TARGET_TOOLS = new Set(['read_file', 'view_image', 'write_file', 'edit_file', 'list_dir', 'grep', 'glob', 'delete_file', 'delete_dir', 'create_dir', 'rename_file']);

/**
 * 「在工作目录内」的判据 —— 免除审批就是拿它决定要不要审（他报的：工作目录 A:\ 时访问 A:\xiaoyuren
 * 被判成越界）。以前本地这条是 `p.startsWith(cwd + path.sep)`，而**工作目录自己带尾分隔符时**
 * （盘符根 `D:\`、POSIX 根 `/`）拼出来成了 `D:\\` / `//`，根底下任何路径都不带这个双分隔符 →
 * 一律判越界；顺带盘符大小写（cwd=`D:\x`、目标 `d:\x\a.txt`）也一并冤枉。
 * 本地交给 insideRoot（path.relative 天然规避盘符大小写与尾分隔符），远程按 posix 自己算、根单独处理。
 */
function withinCwd(p, cwd, remote) {
  if (!cwd) return false;
  if (remote) return p === cwd || p.startsWith(cwd.endsWith('/') ? cwd : cwd + '/');
  return insideRoot(p, cwd);
}

function checkApproval(name, args, cwd, projectRoot = null, remote = false) {
  if (name === 'read_file' && paste.isReference(args?.path)) return null;
  const rp = remote ? remoteUtil.posixPath(cwd || '/') : cwd;   // 远程会话一律用 posix 的 cwd 做边界
  if (FILE_TARGET_TOOLS.has(name)) {
    // 项目会话：文件工具由 guardTargetPath 硬边界统一处理（拒绝时作为 tool_result 让 AI 反思），不走人工审批
    if (projectRoot) return null;
    const targets = [args?.path, name === 'rename_file' ? args?.new_path : null].filter(v => typeof v === 'string' && v.trim());
    for (const t of targets) {
      const fixed = remote ? t : msysToWinPath(t);
      const p = remote ? remoteexec.rj(rp, fixed) : path.resolve(cwd, fixed);
      // 对原始输入与 resolve 结果都做检测（跨平台：Windows 盘符路径在 Linux 上 resolve 后会被当相对路径拼接）
      if (SENSITIVE_DIRS.test(p) || SENSITIVE_DIRS_WIN.test(p) || SENSITIVE_DIRS.test(t) || SENSITIVE_DIRS_WIN.test(t)) {
        return { level: 'red', reason: `访问系统敏感目录：${p}` };
      }
      if (!withinCwd(p, remote ? rp : cwd, remote)) return { level: 'orange', reason: `访问工作目录之外的路径：${p}（当前目录 ${rp}）` };
    }
    return null;
  }
  if (name === 'run_command') {
    const cmd = String(args?.command || '');
    if (/\b(sudo|su)\b/.test(cmd)) return { level: 'red', reason: '命令请求管理员(sudo/su)权限' };
    if (DANGEROUS_CMD.test(cmd)) return { level: 'red', reason: '命令包含潜在危险操作（删除/格式化/关机/杀进程等）' };
    if (SENSITIVE_DIRS.test(cmd) || SENSITIVE_DIRS_WIN.test(cmd)) return { level: 'red', reason: '命令涉及系统敏感目录' };
    // 命令中出现的绝对路径若在工作目录之外 → 橙色审批
    // 注意：/c、/y、/Force 这类命令行开关不是路径（旧实现按正则贪婪匹配会把它们误判为越界路径）
    for (const raw of perms.extractPaths(cmd)) {
      const fixed = remote ? raw : msysToWinPath(raw);
      const p = remote ? remoteexec.rj(rp, fixed) : (path.isAbsolute(fixed) ? path.normalize(fixed) : path.resolve(cwd || process.cwd(), fixed));
      if (SENSITIVE_DIRS.test(p)) return { level: 'red', reason: `命令涉及系统敏感目录：${p}` };
      if (withinCwd(p, remote ? rp : cwd, remote)) continue;
      // Git Bash 里的 /dev/null、/tmp 这类 POSIX 系统路径不算越界（它们在 Windows 上没有盘符可言）
      if (!remote && /^\/(dev|tmp|usr|bin|sbin|etc|proc|var)(\/|$)/.test(raw)) continue;
      if (/^\/(tmp|usr\/bin|bin|sbin)(\/|$)/.test(p) || p === '/usr/bin/env') continue; // 系统可执行/临时目录不算越界
      if (!remote && process.platform !== 'win32' && !p.startsWith('/')) continue;
      return { level: 'orange', reason: `命令涉及工作目录之外的路径：${p}` };
    }
    return null;
  }
  return null;
}

// ---------- 审批模式（严格 strict / 默认 default / 自动 auto / 免除 exempt / FULL-SEND fullsend） ----------
// 存储：settings 表 approval_mode，null/空 = default
const APPROVAL_MODES = ['default', 'strict', 'auto', 'exempt', 'fullsend'];
// 「自动审批」模式内部采用的审批权限等级；不进入上面的审批模式列表，也不改变会话/全局的模式值。
const AUTO_APPROVAL_LEVELS = ['strict', 'default', 'exempt', 'fullsend'];

function selectedReviewModel() {
  const id = Number(db.prepare("SELECT value FROM settings WHERE key = 'approval_model_row_id'").get()?.value || 0);
  if (!Number.isSafeInteger(id) || id < 1) return null;
  return db.prepare(`SELECT m.id AS review_model_id, m.model_id, p.base_url, p.api_key, p.proxy_enabled, p.proxy_host, p.proxy_port,
    p.api_style, p.full_url, p.max_tokens, p.custom, p.name AS provider_name,
    COALESCE((SELECT value FROM settings WHERE key = 'approval_review_prompt'), '') AS review_prompt
    FROM ai_models m JOIN ai_providers p ON p.id = m.provider_id
    WHERE m.id = ? AND COALESCE(m.disabled, 0) = 0`).get(id);
}

function getApprovalMode() {
  return (db.prepare("SELECT value FROM settings WHERE key = 'approval_mode'").get()?.value || 'default');
}
function setApprovalMode(m) {
  if (!APPROVAL_MODES.includes(m)) return false;
  db.prepare("INSERT INTO settings (key, value) VALUES ('approval_mode', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP").run(m);
  return true;
}
// 会话级审批模式：写入 ai_chats.approval_mode（空串=跟随全局）。
// 存库而非进程内 Map，避免多窗口/新会话共用同一个 key 相互覆盖，且重启后仍保持
function getChatApprovalMode(chatId) {
  if (!Number.isInteger(chatId) || chatId <= 0) return '';
  try {
    return String(db.prepare('SELECT approval_mode FROM ai_chats WHERE id = ?').get(chatId)?.approval_mode || '');
  } catch (e) { return ''; }
}
function setChatApprovalMode(chatId, mode) {
  if (!Number.isInteger(chatId) || chatId <= 0) return false;
  const v = APPROVAL_MODES.includes(mode) ? mode : '';
  try { db.prepare('UPDATE ai_chats SET approval_mode = ? WHERE id = ?').run(v, chatId); } catch (e) { return false; }
  return true;
}
function effectiveApprovalMode(chatId) {
  const mode = getChatApprovalMode(chatId) || getApprovalMode();
  return APPROVAL_MODES.includes(mode) ? mode : 'default';
}

function getAutoApprovalLevel() {
  const raw = String(db.prepare("SELECT value FROM settings WHERE key = 'approval_auto_level'").get()?.value || '').trim();
  return AUTO_APPROVAL_LEVELS.includes(raw) ? raw : 'default';
}

/** FULL-SEND 是否对这条会话生效（越级面的唯一开关，见 decideApproval2 与 guardTargetPath） */
function isFullSend(chatId) {
  const mode = effectiveApprovalMode(chatId);
  if (mode === 'fullsend') return true;
  return mode === 'auto' && getAutoApprovalLevel() === 'fullsend';
}

// ---------- 高权限操作识别（免除模式下仍需审批，且不弹 Windows 通知） ----------
// 关机/重启/格式化磁盘/操作盘符/管理员权限提升 等
/* 高权限命令：这些是「关机 / 格式化 / 动引导与分区 / 直接改注册表与服务」，
 * 任何审批模式（含免除、FULL-SEND）都要用户当场点一下。
 *
 * 和 DANGEROUS_CMD 一样踩过 format 的坑：这里原来是裸词 `format`，
 * 于是 `Get-Process ... | Format-Table` 被判成高权限 —— 而这条判定排在
 * exempt / fullsend 之前，所以**免除模式下照样弹红框**（他实拍的那次就是它）。
 * 同理：halt 会命中 asphalt、parted 会命中 departed，都补 \b；短词前面不能是 '-'。
 */
const HIGH_PRIV_REC = new RegExp([
  String.raw`(?<!-)\b(?:shutdown|reboot|halt|poweroff|mkfs(?:\.\w+)?|fdisk|parted|diskpart|chkdsk|bootrec|bcdedit|takeown|icacls|fsutil|mountvol|wmic)\b`,
  String.raw`\bformat(?=\s+[A-Za-z]:|\s+\/|\s+-?[a-z]*\s*$)`,
  String.raw`\b(?:clean\s+all|label\s+[a-zA-Z]:|reg\s+delete|sc\s+delete|sfc\s*\/|dism)\b`,
  String.raw`powershell\s+-command.*(?:remove-item|stop-service|set-service|format-volume|clear-disk)`,
].join('|'), 'i');
const HIGH_PRIV_PATH = /^[a-zA-Z]:[\\/](windows|program files( \(x86\))?|programdata|recovery|system volume information)([\\/]|$)/i;
function isHighPrivilege(name, args) {
  // 全屏截取拍的是用户整块屏幕（KHarness 之外开着什么都在图里），属高权限：
  // 免除审批、白名单、bypass 都不能放过 —— 这条判定在 decideApproval2 里排在所有放行分支之前。
  if (name === 'screen_capture') return true;
  if (name === 'run_command') {
    const cmd = String(args?.command || '');
    if (/^(shutdown|reboot|halt|poweroff)\b/i.test(cmd.trim())) return true;
    if (HIGH_PRIV_REC.test(cmd)) return true;
  }
  // 直接对系统分区/EFI 盘符操作
  const p = String(args?.path || '');
  if (HIGH_PRIV_PATH.test(path.resolve('.', p))) return true;
  return false;
}
/** 自动审批评审模型能看到的最小操作载荷：用户指令（已脱敏）+ 工具名 + 脱敏截断后的参数。 */
function autoReviewPayload(name, args, dec, requestText, patterns, autoLevel) {
  const clip = (v, n) => redactSecrets(String(v ?? ''), patterns).slice(0, n);
  const summarize = (v, depth = 0) => {
    if (v === null || typeof v === 'number' || typeof v === 'boolean') return v;
    if (typeof v === 'string') return clip(v, 1200);
    if (depth >= 2) return clip(JSON.stringify(v), 600);
    if (Array.isArray(v)) return v.slice(0, 20).map((x) => summarize(x, depth + 1));
    if (typeof v === 'object') {
      const out = {};
      let n = 0;
      for (const [k, x] of Object.entries(v)) {
        if (n++ >= 20) break;
        out[k] = summarize(x, depth + 1);
      }
      return out;
    }
    return clip(v, 200);
  };
  const safeArgs = summarize(name === 'skill_manage' ? { action: args?.action, key: args?.key, revision_id: args?.revision_id } : args || {});
  if ((name === 'run_command' || name === 'run_background') && safeArgs && typeof safeArgs === 'object') {
    safeArgs.command = redactSecrets(String(args?.command ?? ''), patterns).slice(0, 4000);
  }
  return {
    request: String(requestText || '').trim(),
    autoLevel,
    tool: name,
    args: safeArgs,
    ...approvalCallTime(),
    level: dec.level || null,
    high: !!dec.isHigh,
    reason: clip(dec.reason || '', 300),
  };
}
function approvalCallTime(now = new Date()) {
  let local = '';
  let timezone = '';
  try {
    local = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'medium' }).format(now);
    timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch (e) { /* 环境缺 Intl 时至少保留 ISO 时间 */ }
  return { called_at: now.toISOString(), called_at_local: local, timezone };
}

// ---------- 审批等待：挂起工具执行，等待前端用户裁决 ----------
const pendingApprovals = new Map();

// 每个模型「已验证可用」的思考参数样式（modelId|mode|effort → 样式序号）
const thinkingStyleCache = new Map();

/**
 * 解析「这一发该直接用第几种思考参数样式」。
 *   返回 undefined = 没结论，从第一种开始试；
 *         -1        = 已证实全都不支持，一个参数都不发；
 *         n         = 第 n 种可用。
 * 内存 cache 优先（同一进程内刚测出来的结论），其次读持久的 thinking_style ——
 * 重启后 cache 是空的，只靠内存的话每个模型都要重新七连试。
 */
function resolveThinkingVariant(row, norm, variants, variantKey, cache = thinkingStyleCache) {
  const hit = cache.get(variantKey);
  if (hit !== undefined) return hit;
  const saved = String((row && row.thinking_style) || '');
  if (saved === 'unsupported') return -1;
  const m = saved.match(/^([a-z]+):(.+)$/);
  if (m && m[1] === norm.mode) {
    const i = variants.findIndex((v) => v.label === m[2]);
    if (i >= 0) return i;
  }
  return undefined;
}

/* 自动学到的工具体征**只记在内存**（2026-12-10 用户要求）：
 * 调用模型时不再顺手改它的配置 —— 以前这里会把 auto 探测的结果写进 ai_models.tool_style，
 * 于是一次上游抽风就能把模型的设置从 native 改成 text，用户打开模型列表一看「它自己变了」。
 * 现在：进程内生效（同一次运行里不再重复试错），重启即忘；
 * 只有用户在「模型列表」里手动设置（PATCH /models/:id/tool-style）才写库。 */
const autoToolStyle = new Map();   // modelRowId -> 'text'
function persistToolStyle(row, style) {
  if (!row || !row.id) return;
  row.tool_style = style;
  autoToolStyle.set(Number(row.id), style);
}

/** 读取工具风格：内存里的自动学习优先（不落库），其次是用户自己配的。 */
function effectiveToolStyle(row) {
  if (!row || !row.id) return 'auto';
  return autoToolStyle.get(Number(row.id)) || String(row.tool_style || 'auto');
}

// 原生模式下发现模型「用文本写调用」：累计 2 次才判定为文本协议模型（避免把举例当成调用而误改体征）
function noteTextAttempt(row) {
  const n = (Number(row.tool_fail_count) || 0) + 1;
  row.tool_fail_count = n;
  if (n >= 2) {
    persistToolStyle(row, 'text');
    row.tool_fail_count = 0;
    return true;
  }
  return false;
}

function waitApproval(id, deniedList, onExpire, { onceOnly = false } = {}) {
  return new Promise((resolve) => {
    // 等待时长可在「设置 → 常规」改；到点按拒绝处理，不让一轮对话永远挂在那儿
    const waitMs = numSetting('approval_timeout_seconds', 180, 30, 3600) * 1000;
    let timer = null;
    // 统一出口：超时/随流终止都算「用户没裁决」。前端那张审批卡必须跟着退场，
    // 否则它挂在队列里点一下就是一个 404（他报的「赖着不走」）。
    const settle = (r) => {
      if (!pendingApprovals.has(id)) return;
      pendingApprovals.delete(id);
      if (timer) clearTimeout(timer);
      resolve(r);
      if (r.timeout) { try { onExpire && onExpire(); } catch (e) { /* 流已断开 */ } }
    };
    timer = setTimeout(() => settle({ allow: false, timeout: true }), waitMs);
    const approve = allow => settle({ allow });
    approve.onceOnly = onceOnly;
    pendingApprovals.set(id, approve);
    deniedList.push(() => settle({ allow: false, timeout: true }));
  });
}

// 「始终允许」记忆：chatId -> Set（文件/目录前缀、命令全文），会话级内存（重启清空）
const chatAlwaysAllow = new Map();
const normalizeAllowPath = (p) => {
  let s = path.resolve(String(p || ''));
  if (process.platform === 'win32') s = s.toLowerCase();
  return s;
};
const addAlwaysAllow = (chatId, entry) => {
  if (!chatAlwaysAllow.has(chatId)) chatAlwaysAllow.set(chatId, new Set());
  chatAlwaysAllow.get(chatId).add(entry);
};
// 匹配：条目为路径前缀（含自身与子路径）或命令全文
const isAlwaysAllowed = (chatId, kind, value) => {
  const set = chatAlwaysAllow.get(chatId);
  if (!set) return false;
  const norm = kind === 'path' ? normalizeAllowPath(value) : String(value || '').trim();
  if (set.has(norm)) return true;
  if (kind === 'path') {
    for (const e of set) {
      // 路径条目：value 以该前缀开头（目录内全部允许）
      if (!e.includes('cmd:')) {
        const sep = process.platform === 'win32' ? '\\\\' : '/';
        if (norm === e || norm.startsWith(e + sep)) return true;
      }
    }
  }
  return false;
};

// 审批裁决端点（前端批准/拒绝；always=true 时把目标加入本会话的始终允许清单）
router.post('/chat/approve', wrap((req, res) => {
  const id = String(req.body?.id || '');
  const resolver = pendingApprovals.get(id);
  if (!resolver) return fail(res, 404, '审批请求不存在或已过期');
  const remember = !!(!resolver.onceOnly && req.body?.allow && req.body?.always && req.body?.target);
  if (remember) {
    const chatId = parseInt(req.body.chat_id);
    if (Number.isInteger(chatId)) {
      const t = req.body.target;
      if (t.kind === 'path') addAlwaysAllow(chatId, normalizeAllowPath(t.value));
      else addAlwaysAllow(chatId, `cmd:${t.value}`);
      // 该路径已获始终允许：后续同路径/子路径不再弹窗
    }
  }
  resolver(!!req.body?.allow);
  notifyMobileResolved('approval', id, { allow: !!req.body?.allow });
  ok(res, null, req.body?.allow ? (remember ? '已批准，后续同目标不再询问' : '已批准') : '已拒绝');
}));

// ---------- 正在运行的工具句柄（供「超时」按钮定位到本会话当前命令） ----------
// 只登记 holder 本身，不登记任何外部可传入的 PID：手动超时只能作用于本服务自己起的进程。
const activeHolders = new Map(); // chatId -> holder

/**
 * 两条会改同一段上下文的通道要互斥：
 *   liveTurnChats —— 这条会话现在有一回合在跑（SSE 还开着）
 *   pressingChats —— 这条会话现在有一次压缩在跑（/chat/press 或 /chat/context）
 * 压缩会把旧消息 archived=1、重写摘要与锚点；同一时刻发出去的那一轮手里攥的还是压缩前那份整包，
 * 两边各自记账的结果就是屏幕上的数与模型实际吃进去的数彻底脱节（他第八十二轮报的「压缩中还能发消息」）。
 */
const liveTurnChats = new Set();
const pressingChats = new Set();

/**
 * 「这一回合的中止器 + 结束信号」：撤回消息时要**先让这一轮真正停下**再删。
 *
 * 为什么必须有：撤回原来只发一个 abort（前端关掉 SSE），server 侧 `res 'close'` 才把上游打断 ——
 * 那是异步的。撤回那次 HTTP 请求往往先到，于是「消息已经删了、那一轮还在跑」：
 * 它跑完照旧落库（虽然现在有 userMsgExists 这道闸）、照旧重写锚点/高水位，
 * 下一发还攥着撤回前那份 upstreamMsgs —— 表现就是他报的「撤回之后上下文被污染、百分比不对」。
 */
const liveTurns = new Map(); // chatId -> { abort, done: Promise, runId }
router.get('/active-turns', wrap((req, res) => {
  ok(res, { runs:[...liveTurns.entries()].map(([chat_id, turn]) => ({ chat_id, run_id:turn.runId })) });
}));

/**
 * 「正在跑的压缩」的中止器：手动 / 自动压缩都登记在这里，`/chat/press/cancel` 按 chatId 取消。
 * 以前压缩只能干等（一次摘要几秒到几十秒），旧代码连按钮都没有 disabled；现在要有入口能停。
 */
const compressAborters = new Map(); // chatId -> { ac, startedAt, manual }

/**
 * 一次压缩的 signal 与登记/注销。
 * - 自己带一个 AbortController：取消压缩只中止摘要请求，不该把整回合的流一起掐掉；
 * - 同时挂到本回合的 signal 上：用户按「停止」时压缩也跟着停，不留孤儿请求；
 * - **没有自动超时**。这里原来有一条 120 秒硬超时，实测是错的：上下文长的时候摘要
 *   本来就要一两分钟以上（用户连试三次，每次都在 118~119 秒被掐断），而 abort 又被
 *   上层归类成「用户取消」，于是屏幕上写着「压缩失败：已取消压缩（历史保持原样）」
 *   —— 自相矛盾、还把真实耗时的锅扣在了自己头上。压缩现在只会因为
 *   「用户点取消」「用户点停止 / 关页面」而中断；想判断它是不是卡死，看压缩卡片里
 *   实时流出来的摘要正文（t:'compress' 的 out 增量）。
 */
function openCompressSignal(chatId, turnSignal, manual) {
  const key = Number(chatId) || 0;
  const ac = new AbortController();
  const onTurnAbort = () => { try { ac.abort(); } catch (e) { /* 已结束 */ } };
  if (turnSignal) turnSignal.addEventListener('abort', onTurnAbort);
  const rec = { ac, startedAt: Date.now(), manual: !!manual };
  if (key) compressAborters.set(key, rec);
  return {
    signal: ac.signal,
    abort: () => { try { ac.abort(); } catch (e) { /* 已结束 */ } },
    elapsed: () => Date.now() - rec.startedAt,
    isManual: () => rec.manual,
    cleanup: () => {
      if (turnSignal) turnSignal.removeEventListener('abort', onTurnAbort);
      if (key && compressAborters.get(key) === rec) compressAborters.delete(key);
    },
  };
}

// ---------- ask_user：AI 主动提问（复用审批那套「挂起 → SSE → 前端裁决」通道） ----------
const pendingQuestions = new Map(); // id -> { resolve, chatId }

/**
 * 没有超时。用户没回答就一直挂着 —— 他 2026-10-10 点名要去掉超时机制（走开一会儿回来还能接着答）。
 * 放行只有三条：用户答了 / 用户点取消（deniedList 里的 cancel）/ 这一轮结束（releaseQuestionsForChat、finally 清孤儿）。
 */
function waitQuestion(id, chatId, deniedList, onExpire) {
  return new Promise((resolve) => {
    const finish = (r) => {
      if (!pendingQuestions.has(id)) return;
      pendingQuestions.delete(id);
      const i = deniedList.indexOf(cancel);
      if (i >= 0) deniedList.splice(i, 1);
      resolve(r);
      // 用户没答上（随流取消/被新一轮顶掉）：前端那张问答卡同样要退场，留着点它就是 404
      if (!r.answered) { try { onExpire && onExpire(); } catch (e) { /* 流已断开 */ } }
    };
    const cancel = () => finish({ answered: false, cancelled: true });
    pendingQuestions.set(id, { resolve: (r) => finish(r), chatId });
    deniedList.push(cancel);
  });
}

// 用户在问题挂着时直接发起新一轮对话：视为「未回答」并立刻放行，免得两条流互相等
function releaseQuestionsForChat(chatId, note) {
  for (const [id, q] of [...pendingQuestions.entries()]) {
    if (q.chatId !== chatId) continue;
    q.resolve({ answered: false, superseded: true, note: note || '用户未回答该问题，直接发起了新一轮对话' });
  }
}

/**
 * 电脑端裁决后，把「已结束」回执推给手机。
 * 没有这个回执时：人在电脑上点了批准/拒绝/回答，手机那张卡会一直挂着，再点一下就是「已失效」。
 * 同时把补投队列里同一目标、还没发出去的项撤掉 —— 免得手机刚连上又收到一张已经没用的卡。
 */
function notifyMobileResolved(kind, id, extra) {
  try {
    if (!lanbridge.enabled()) return;
    const sid = String(id || '');
    if (!sid) return;
    lanbridge.dropQueued((p) => p && String(p.kind) === kind && String(p.id) === sid);
    lanbridge.push(Object.assign({ kind: 'resolved', for: kind, id: sid }, extra || {}));
  } catch (e) { /* 桥没开或已关闭，忽略 */ }
}

// 局域网手机桥：手机对 ask_user 提问的回复，经 lanbridge 的 reply 分发到这里，
// 与电脑端 /chat/answer 同一套 resolve 出口。
// 注意两端协议差异（2026-10-16 实测抓包）：手机 App 回的 payload 只有 { answered, answer }，
// 既没有 kind 也没有 id —— 所以不能再用 payload.kind === 'question' 过滤（那样每条回复都被丢掉，
// 表现为「手机点完没反应、ask_user 永远不回传」）。改为用 push 时登记的 seq 上下文 ctx 认领；
// 若将来手机端补上了 kind/id，也继续兼容。
lanbridge.onReply((payload, seq, ctx) => {
  const qid = (ctx && ctx.kind === 'question')
    ? String(ctx.id)
    : (payload?.kind === 'question' ? String(payload.id) : '');
  if (!qid) return;   // 不是提问的回复（如审批的 reply 已经由 pendingReplies 消费），忽略
  const q = pendingQuestions.get(qid);
  if (!q) return;   // 提问已结束（这一轮过去了），忽略
  // 「取消」的两种表达都认：显式 cancel 字段，或回答了但内容为空（手机端点了取消/没填）
  const cancelIt = payload?.cancel === true || payload?.cancelled === true;
  if (cancelIt) {
    q.resolve({ answered: false, cancelled: true });
    // 手机取消了提问：主动推给电脑端，让那条提问横幅立刻退场（否则一直挂着点一下就是 404）
    const sendIt = chatSenders.get(q.chatId);
    if (sendIt) { try { sendIt({ t: 'question_resolved', id: qid, cancelled: true }); } catch (e) { /* 流已关 */ } }
    return;
  }
  const answer = String(payload?.answer ?? '').trim().substring(0, 2000);
  if (!answer) {
    // 有回复但内容为空：按取消处理，绝不能让电脑端横幅干挂着
    q.resolve({ answered: false, cancelled: true });
    const sendIt = chatSenders.get(q.chatId);
    if (sendIt) { try { sendIt({ t: 'question_resolved', id: qid, cancelled: true }); } catch (e) { /* 流已关 */ } }
    return;
  }
  q.resolve({ answered: true, answer });
  const sendIt = chatSenders.get(q.chatId);
  if (sendIt) { try { sendIt({ t: 'question_resolved', id: qid, answer }); } catch (e) { /* 流已关 */ } }
});

router.post('/chat/answer', wrap((req, res) => {
  const id = String(req.body?.id || '');
  const q = pendingQuestions.get(id);
  if (!q) return fail(res, 404, '该提问已结束（这一轮已经过去了，重新提问即可）');
  if (req.body?.cancel) {
    q.resolve({ answered: false, cancelled: true });
    notifyMobileResolved('question', id, { cancelled: true });
    return ok(res, null, '已取消，AI 会自行决定下一步');
  }
  const answer = String(req.body?.answer ?? '').trim().substring(0, 2000);
  if (!answer) return fail(res, 400, '回答内容为空（不想回答请点「取消」）');
  q.resolve({ answered: true, answer });
  notifyMobileResolved('question', id, { answer });
  ok(res, null, '已回答');
}));

// 「超时」按钮：让当前正在跑的命令立刻按超时处理（杀进程树 + 回喂部分输出），会话继续
router.post('/chat/tool-timeout', wrap(async (req, res) => {
  const chatId = parseInt(req.body?.chat_id);
  if (!Number.isInteger(chatId)) return fail(res, 400, '缺少 chat_id');
  const holder = activeHolders.get(chatId);
  if (!holder || typeof holder.manualTimeout !== 'function' || !holder.child) {
    return fail(res, 409, '当前会话没有正在运行的命令，无需判定超时');
  }
  const cmd = String(holder.command || '').substring(0, 120);
  const okIt = await holder.manualTimeout();
  ok(res, { triggered: !!okIt }, okIt ? `已按超时处理：${cmd || '当前命令'}` : '该命令已经结束了');
}));

// ---------- /insert 安全边界缓冲区 与 /skills-load 会话技能 ----------
const INSERT_MAX_ITEMS = 20;
const INSERT_MAX_CHARS = 2000;

function readJsonCol(chatId, col) {
  try {
    const raw = db.prepare(`SELECT ${col} AS v FROM ai_chats WHERE id = ?`).get(chatId)?.v;
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.map(x => String(x)) : [];
  } catch (e) { return []; }
}

function writeJsonCol(chatId, col, list) {
  try {
    db.prepare(`UPDATE ai_chats SET ${col} = ? WHERE id = ?`).run(JSON.stringify(list || []), chatId);
    return true;
  } catch (e) { return false; }
}

const readInsertBuffer = (chatId) => readJsonCol(chatId, 'insert_buffer');
const clearInsertBuffer = (chatId) => writeJsonCol(chatId, 'insert_buffer', []);

function appendInsertBuffer(chatId, text, maxChars = INSERT_MAX_CHARS) {
  const body = String(text ?? '').trim().substring(0, maxChars);
  if (!body) return { error: '插入内容为空' };
  const list = readInsertBuffer(chatId);
  list.push(body);
  while (list.length > INSERT_MAX_ITEMS) list.shift();
  writeJsonCol(chatId, 'insert_buffer', list);
  return { list };
}

// 安全边界取用：取出即清空（UI 与缓冲区一起清），一条提示词只注入一次
function takeInsertBuffer(chatId) {
  const list = readInsertBuffer(chatId);
  if (list.length) clearInsertBuffer(chatId);
  return list;
}

function insertedPromptText(lines) {
  return '[工具结果回喂时插入提示词_用户输入]\n' + lines.map(l => `- ${l}`).join('\n') +
    '\n（以上是用户在工具中断点临时补充的指示，来自本机界面输入，优先级高于此前你自己制定的计划；请据此调整后续动作，必要时先重排任务再继续）';
}

// 消息队列里的「立刻插话」：写入同一条插话缓冲区，并让正在跑的回合按下安全中断键。
// 不杀掉整回合，也不丢掉已输出内容；下一发上游请求会带上这条用户消息。
const INTERJECT_MAX_CHARS = 20000;
router.post('/chats/:id/interject', wrap((req, res) => {
  const chatId = Number(req.params.id);
  const live = Number.isInteger(chatId) ? liveTurns.get(chatId) : null;
  if (!live || typeof live.interject !== 'function') return ok(res, { active: false, items: readInsertBuffer(chatId) }, '当前没有进行中的回复');
  if (String(req.body?.text ?? '').trim().length > INTERJECT_MAX_CHARS) return fail(res, 400, `插话内容最多 ${INTERJECT_MAX_CHARS} 字`);
  const r = appendInsertBuffer(chatId, req.body?.text, INTERJECT_MAX_CHARS);
  if (r.error) return fail(res, 400, r.error);
  if (!live.interject()) {
    const list = readInsertBuffer(chatId);
    const i = list.lastIndexOf(r.list[r.list.length - 1]);
    if (i >= 0) list.splice(i, 1);
    writeJsonCol(chatId, 'insert_buffer', list);
    return ok(res, { active: false, items: list }, '当前回复已结束');
  }
  ok(res, { active: true, items: readInsertBuffer(chatId) }, '已作为插话发送');
}));

const getLoadedSkills = (chatId) => readJsonCol(chatId, 'loaded_skills');

router.get('/chats/:id/insert', wrap((req, res) => {
  const chatId = entityId(db, 'ai_chats', req.params.id);
  ok(res, { items: readInsertBuffer(chatId), max: INSERT_MAX_ITEMS, max_chars: INSERT_MAX_CHARS });
}));

router.post('/chats/:id/insert', wrap((req, res) => {
  const chatId = entityId(db, 'ai_chats', req.params.id);
  const r = appendInsertBuffer(chatId, req.body?.text);
  if (r.error) return fail(res, 400, r.error);
  ok(res, { items: r.list }, `已加入待注入队列（当前 ${r.list.length} 条，将在工具结果回喂时注入）`);
}));

router.put('/chats/:id/insert', wrap((req, res) => {
  const chatId = entityId(db, 'ai_chats', req.params.id);
  if (!Number.isInteger(chatId) || chatId < 1) return fail(res, 400, '无效的对话ID');
  if (!Array.isArray(req.body?.items)) return fail(res, 400, 'items 必须是数组');
  if (req.body.items.length > INSERT_MAX_ITEMS) return fail(res, 400, `最多保留 ${INSERT_MAX_ITEMS} 条插话`);
  const items = [];
  for (const raw of req.body.items) {
    const body = String(raw ?? '').trim();
    if (!body) return fail(res, 400, '插话内容不能为空');
    if (body.length > INTERJECT_MAX_CHARS) return fail(res, 400, `插话内容最多 ${INTERJECT_MAX_CHARS} 字`);
    items.push(body);
  }
  if (!writeJsonCol(chatId, 'insert_buffer', items)) return fail(res, 500, '保存插话失败');
  ok(res, { items }, `已更新 ${items.length} 条插话`);
}));

router.delete('/chats/:id/insert', wrap((req, res) => {
  const chatId = entityId(db, 'ai_chats', req.params.id);
  clearInsertBuffer(chatId);
  ok(res, { items: [] }, '待注入提示词已清空');
}));

// 单条删除：以前只有一把「清空全部」，写错一条就得整堆丢掉（他要的那条）
router.delete('/chats/:id/insert/:index', wrap((req, res) => {
  const chatId = entityId(db, 'ai_chats', req.params.id);
  const idx = parseInt(req.params.index);
  const list = readInsertBuffer(chatId);
  if (!Number.isInteger(idx) || idx < 0 || idx >= list.length) {
    return fail(res, 404, '该条目已不存在，请刷新列表');
  }
  const [removed] = list.splice(idx, 1);
  writeJsonCol(chatId, 'insert_buffer', list);
  ok(res, { items: list, removed }, '已删除这条待注入提示词');
}));

router.get('/chats/:id/skills', wrap((req, res) => {
  const loaded = getLoadedSkills(entityId(db, 'ai_chats', req.params.id));
  if (req.query.loaded_only === '1') return ok(res, { loaded });
  ok(res, { loaded, available: listSkills().map(s => ({ name: s.name, description: s.description, source: s.source || '内置', has_dir: !!s.dir })) });
}));

router.put('/chats/:id/skills', wrap((req, res) => {
  const chatId = entityId(db, 'ai_chats', req.params.id);
  const wanted = Array.isArray(req.body?.loaded) ? req.body.loaded.map(x => String(x).trim()).filter(Boolean) : [];
  const valid = new Set(listSkills().map(s => s.name));
  const kept = wanted.filter(n => valid.has(n)).slice(0, 12);
  const skipped = wanted.filter(n => !valid.has(n));
  writeJsonCol(chatId, 'loaded_skills', kept);
  ok(res, { loaded: kept }, kept.length
    ? `已加载 ${kept.length} 个技能${skipped.length ? `（忽略不存在的：${skipped.join('、')}）` : ''}`
    : '已清空会话技能');
}));

// 从项目下的会话中移除同名常驻技能，不修改技能库或其他项目。
router.post('/chats/:id/skills/unload', wrap((req, res) => {
  const chatId = Number(req.params.id);
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  if (!Number.isSafeInteger(chatId) || chatId < 1 || !name) return fail(res, 400, '请指定会话和技能名称');
  const chat = db.prepare('SELECT project_id FROM ai_chats WHERE id = ?').get(chatId);
  if (!chat) return fail(res, 404, '会话不存在');
  const remove = db.transaction(() => {
    const ids = chat.project_id
      ? db.prepare('SELECT id FROM ai_chats WHERE project_id = ?').all(chat.project_id)
      : [{ id: chatId }];
    const update = db.prepare('UPDATE ai_chats SET loaded_skills = ? WHERE id = ?');
    let removed = 0;
    for (const { id } of ids) {
      const current = getLoadedSkills(id);
      const kept = current.filter(skill => skill !== name);
      if (kept.length !== current.length) {
        update.run(JSON.stringify(kept), id);
        removed++;
      }
    }
    return removed;
  });
  ok(res, { removed: remove(), loaded: getLoadedSkills(chatId), scope: chat.project_id ? 'project' : 'chat' });
}));

// ---------- 上下文导入 / 导出 ----------
// 导出的是「能接着聊」的完整上下文：正文 + 思考 + 工具轨迹 + 会话摘要与参数。
// 默认过 redactSecrets（导出的文件会离开本机，工具结果里可能夹带密钥）；raw=1 才出明文。
// 图片本来就只以 [[img:token]] 形式存在于正文、dataURL 从不落盘，所以导出天然不含二进制。
const IMPORT_MAX_MESSAGES = 2000;
const IMPORT_MAX_CONTENT = 200000;   // 单条正文上限

router.get('/chats/:id/context', wrap((req, res) => {
  const id = entityId(db, 'ai_chats', req.params.id);
  const shareOnly = req.query.scope === 'share';
  const raw = !shareOnly && ['1', 'true'].includes(String(req.query.raw ?? ''));
  // 每次导出获取独立规则快照，避免刚新增或更换的密钥仍受短期缓存影响。
  const patterns = raw ? [] : readSecretPatterns();
  const data = exportContext(db, id, { raw, shareOnly, redactSecrets: (text) => redactSecrets(text, patterns) });
  res.set('Cache-Control', 'no-store');
  return data ? ok(res, data) : fail(res, 404, '对话不存在');
}));

// 导入上下文 → 新建一个会话。绝不覆盖已有会话，避免误操作把在聊的记录冲掉。
router.post('/chats/import', wrap((req, res) => {
  const ctx = req.body;
  if (!ctx || typeof ctx !== 'object') return fail(res, 400, '导入内容为空');
  if (ctx.kind !== CONTEXT_KIND) return fail(res, 400, '不是 KHarness 的上下文导出文件（缺少 kind 标识）');
  if (!Array.isArray(ctx.messages) || !ctx.messages.length) return fail(res, 400, '文件里没有任何消息');
  if (ctx.messages.length > IMPORT_MAX_MESSAGES) {
    return fail(res, 400, `消息 ${ctx.messages.length} 条，超过导入上限 ${IMPORT_MAX_MESSAGES} 条`);
  }
  // 归一 + 校验每条
  const clean = [];
  for (const m of ctx.messages) {
    const role = m?.role === 'user' ? 'user' : (m?.role === 'assistant' ? 'assistant' : null);
    if (!role) continue;
    // 导入文件不携带图片本体，外部 token 也不应解析为本机图片。
    let content = typeof m.content === 'string' ? stripImageTokens(m.content) : '';
    if (content.length > IMPORT_MAX_CONTENT) content = content.substring(0, IMPORT_MAX_CONTENT) + '\n…（导入时截断）';
    if (!content.trim()) continue;
    const reasoning = typeof m.reasoning === 'string' ? stripImageTokens(m.reasoning).substring(0, IMPORT_MAX_CONTENT) : '';
    let stepsJson = '[]';
    if (Array.isArray(m.steps) && m.steps.length) {
      // 外来的轨迹是只读记录，不能引用这台机器的撤销快照或临时截图。
      const steps = m.steps.slice(0, IMPORT_MAX_STEPS).filter(s => s && typeof s === 'object' && !Array.isArray(s))
        .map(({ undo_id, image_token, ...step }) => step);
      stepsJson = JSON.stringify(steps);
      if (stepsJson.length > 400000) stepsJson = '[]';   // 轨迹过大就舍弃，正文优先
    }
    clean.push({
      role, content, reasoning,
      steps_json: stepsJson,
      archived: m.archived ? 1 : 0,
      unfinished: m.unfinished ? 1 : 0,
      created_at: typeof m.created_at === 'string' && m.created_at.length <= 35 && Number.isFinite(Date.parse(m.created_at))
        ? m.created_at : null,
    });
  }
  if (!clean.length) return fail(res, 400, '文件里没有可用的消息（role 非 user/assistant 或正文为空）');

  // 模型：优先按 model_id 找回同名模型，找不到就用库里第一个可用模型
  const wanted = String(ctx.chat?.model?.model_id || '').trim();
  let modelRow = wanted
    ? db.prepare('SELECT id, model_id FROM ai_models WHERE model_id = ? ORDER BY id ASC LIMIT 1').get(wanted)
    : null;
  const modelFallback = !modelRow;
  if (!modelRow) modelRow = db.prepare('SELECT id, model_id FROM ai_models ORDER BY id ASC LIMIT 1').get();
  if (!modelRow) return fail(res, 400, '本机还没有任何可用模型，请先到「模型」页添加提供商与模型');

  // 项目：按名字匹配；匹配不上就退回本机默认工作目录
  const projectName = String(ctx.chat?.project || '').trim();
  let projectId = null;
  if (projectName) {
    const p = db.prepare('SELECT id, root_path FROM projects WHERE name = ? ORDER BY id ASC LIMIT 1').get(projectName);
    if (p) { projectId = p.id; }
  }
  let cwd = '';
  if (projectId) cwd = path.resolve(db.prepare('SELECT root_path FROM projects WHERE id = ?').get(projectId).root_path);
  else {
    const imported = String(ctx.chat?.cwd || '').trim();
    // 导入的绝对路径在本机确实存在才沿用，否则用默认目录
    cwd = (imported && path.isAbsolute(imported) && fs.existsSync(imported)) ? imported : AGENT_DEFAULT_CWD;
  }

  const srcTitle = String(ctx.chat?.title || '').trim().substring(0, 60) || '导入的会话';
  const title = `${srcTitle}（导入）`.substring(0, 60);
  // 导入的会话：源文件里带了窗口就照搬，没带就留 0（跟随全局默认）——
  // 别再拿「全局默认」的值填进会话行，那会让「按实测峰值封顶」这条路失效（见 /chat 里那段注释）
  const limit = Number.isInteger(ctx.chat?.context_limit) && ctx.chat.context_limit >= 0 ? ctx.chat.context_limit : 0;

  const insert = db.prepare(`
    INSERT INTO ai_chat_messages (chat_id, role, content, reasoning, steps_json, archived, unfinished, model_row_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP))
  `);
  let chatId = 0;
  db.transaction(() => {
    const r = db.prepare('INSERT INTO ai_chats (user_id, model_row_id, title, project_id, cwd, plan_mode, context_limit) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(1, modelRow.id, title, projectId, cwd, ctx.chat?.plan_mode ? 1 : 0, limit);
    chatId = Number(r.lastInsertRowid);
    if (typeof ctx.chat?.thinking_level === 'string') {
      db.prepare('UPDATE ai_chats SET thinking_level = ? WHERE id = ?').run(ctx.chat.thinking_level.substring(0, 20), chatId);
    }
    // 会话文件只携带历史和参数，不授予本机权限；导入后由用户在本机明确调整审批模式。
    db.prepare("UPDATE ai_chats SET approval_mode = 'strict', title_named = 1 WHERE id = ?").run(chatId);
    if (ctx.chat?.summary) {
      db.prepare('UPDATE ai_chats SET summary = ? WHERE id = ?').run(String(ctx.chat.summary).substring(0, 12000), chatId);
    }
    for (const m of clean) {
      insert.run(chatId, m.role, m.content, m.reasoning, m.steps_json, m.archived, m.unfinished, modelRow.id, m.created_at);
    }
  })();

  /* 导入的会话：用量现在直接按「下一发那一包」算（摘要 + 消息 + 正文之外那坨），所以不需要再倒推锚点。
     正文之外那坨优先用全机参照值（同一份提示词、同一批工具，导入的会话同样适用），
     第一轮真实回执到手后由 noteLivePackage 校准成这条会话自己的实测值。
     导出文件里那份 ctx_overhead_tokens 仍然照原样存进库（历史数据，留给以后分析），但显示不再读它。 */
  const ov = Number(ctx.chat?.ctx_overhead_tokens);
  if (Number.isInteger(ov) && ov > 0) setOverhead(chatId, ov);
  settleContextAfterShrink(chatId);

  ok(res, {
    chat_id: chatId,
    title,
    cwd,
    messages: clean.length,
    archived: clean.filter(m => m.archived).length,
    model: modelRow.model_id,
    model_fallback: modelFallback,
    project_matched: !!projectId,
    redacted_source: ctx.redacted === true,
  }, `已导入为会话「${title}」：${clean.length} 条消息` +
    (modelFallback ? `（原模型不在本机，已改用 ${modelRow.model_id}）` : '') +
    (projectId ? '' : (projectName ? `（本机没有项目「${projectName}」，工作目录用 ${cwd}）` : '')));
}));

// 系统通知回退通道：浏览器 Web Notification 未授权时，由本机弹 Windows 通知
router.post('/notify', wrap(async (req, res) => {
  const r = await notifier.notify(req.body?.title, req.body?.body);
  if (!r.ok) return fail(res, 502, `系统通知发送失败：${r.error}`);
  ok(res, null, '已发送系统通知');
}));

// 读取/设置全局审批模式（default / strict / exempt）
router.get('/approval-mode', wrap((req, res) => {
  ok(res, { mode: getApprovalMode(), modes: APPROVAL_MODES });
}));
router.put('/approval-mode', wrap((req, res) => {
  const mode = String(req.body?.mode || '');
  if (!APPROVAL_MODES.includes(mode)) return fail(res, 400, `无效的审批模式（${APPROVAL_MODES.join('/')}）`);
  setApprovalMode(mode);
  // 全局审批改了要通知所有端：手机上切了「免除」，电脑端那排按钮不跟着变，
  // 下一步它还会按旧等级把命令拦下来（他报的「手机上改了审批、电脑端不同步」）
  try {
    aibroadcast.emit({
      chat_id: 0,
      evt: { t: 'approval', scope: 'global', mode: getApprovalMode() },
      from: String(req.headers['x-kh-client'] || ''),
    });
  } catch (e) { /* 广播失败不影响保存 */ }
  ok(res, { mode }, `审批模式已设为 ${mode}`);
}));
// 会话级审批模式（存库；mode='' 表示恢复跟随全局）
router.post('/approval-mode/override', wrap((req, res) => {
  const mode = String(req.body?.mode || '');
  if (mode && !APPROVAL_MODES.includes(mode)) return fail(res, 400, '无效的审批模式');
  const chatId = parseInt(req.body?.chat_id);
  if (Number.isInteger(chatId) && chatId > 0) {
    setChatApprovalMode(chatId, mode);
    // 会话级审批变更同样广播：另一端正开着这条会话，头顶那排审批按钮必须跟着变
    try {
      const after = db.prepare(`SELECT c.id, c.title, c.model_row_id, c.context_limit, c.approval_mode, c.plan_mode, c.agent_mode, c.readonly, c.thinking_level, c.cwd, m.display_name AS model_name
        FROM ai_chats c LEFT JOIN ai_models m ON c.model_row_id = m.id WHERE c.id = ?`).get(chatId);
      if (after) {
        aibroadcast.emit({
          chat_id: chatId,
          evt: { t: 'config', chat_id: chatId, chat: after, approval_effective: effectiveApprovalMode(chatId) },
          from: String(req.headers['x-kh-client'] || ''),
        });
      }
    } catch (e) { /* 广播失败不影响保存 */ }
    return ok(res, { mode: mode || getApprovalMode(), scope: 'chat' }, mode ? `本会话审批模式设为 ${mode}` : '本会话恢复跟随全局审批模式');
  }
  if (mode) setApprovalMode(mode);
  try {
    aibroadcast.emit({
      chat_id: 0,
      evt: { t: 'approval', scope: 'global', mode: getApprovalMode() },
      from: String(req.headers['x-kh-client'] || ''),
    });
  } catch (e) { /* 广播失败不影响保存 */ }
  ok(res, { mode: getApprovalMode(), scope: 'global' }, `全局审批模式设为 ${getApprovalMode()}`);
}));

// ---------- 外部 API 工具（设置里可选启用；先启用才注入工具清单） ----------
router.get('/tools', wrap((req, res) => {
  ok(res, toolgate.listForUi());
}));

/**
 * 整组开关：一个套装（某个 MCP 服务器 / 内置增强 / 外部接口）十几个工具，
 * 逐个点十几次不叫功能。只接受已注册的名字，注册表里没有的直接忽略并回报，
 * 免得前端拼错名字时静默以为生效了。
 */
router.post('/tools/bulk', wrap((req, res) => {
  const names = Array.isArray(req.body?.names) ? req.body.names.map(String) : [];
  const enabled = !!req.body?.enabled;
  if (!names.length) return fail(res, 400, 'names 不能为空');
  const hit = [];
  const miss = [];
  for (const n of names) {
    if (!toolgate.registry.has(n)) { miss.push(n); continue; }
    const cur = toolgate.configOf(n);
    toolgate.upsert(n, enabled, cur);
    hit.push(n);
  }
  ok(res, { changed: hit.length, ignored: miss },
    enabled ? `已启用 ${hit.length} 个工具${miss.length ? `（忽略未注册 ${miss.length} 个）` : ''}`
      : `已停用 ${hit.length} 个工具${miss.length ? `（忽略未注册 ${miss.length} 个）` : ''}`);
}));

// 启用/停用 + 保存该工具的配置（配置项由注册表声明，未知键忽略）
router.put('/tools/:name', wrap((req, res) => {
  const name = String(req.params.name || '');
  const def = toolgate.registry.get(name);
  if (!def) return fail(res, 404, '未知的工具');
  const cur = toolgate.configOf(name);
  const next = {};
  for (const f of (def.configFields || [])) {
    const v = req.body?.config?.[f.key];
    if (v === undefined || v === null || v === '') { next[f.key] = cur[f.key] ?? f.def; continue; }
    if (f.type === 'number') {
      const n = Number(v);
      if (!Number.isFinite(n)) return fail(res, 400, `${f.label} 必须是数字`);
      if (f.min != null && n < f.min) return fail(res, 400, `${f.label} 不能小于 ${f.min}`);
      if (f.max != null && n > f.max) return fail(res, 400, `${f.label} 不能大于 ${f.max}`);
      next[f.key] = n;
    } else if (f.type === 'bool') {
      next[f.key] = !!v;
    } else {
      next[f.key] = String(v).substring(0, 500);
    }
  }
  const enabled = req.body?.enabled === undefined ? toolgate.isEnabled(name) : !!req.body.enabled;
  toolgate.upsert(name, enabled, next);
  ok(res, { name, enabled }, enabled ? `${def.label} 已启用，下次对话即可调用` : `${def.label} 已停用`);
}));

// 设置页「试跑」：真实调用一次（外部接口会消耗积分、run_background 会真的起一个进程），返回原始输出
router.post('/tools/:name/test', wrap(async (req, res) => {
  const name = String(req.params.name || '');
  const tool = toolgate.registry.get(name);
  if (!tool) return fail(res, 404, '未知的工具');
  const args = (req.body && typeof req.body.args === 'object' && req.body.args) || {};
  const ctx = { chatId: null, cwd: AGENT_DEFAULT_CWD, testRun: true };
  try {
    const r = await tool.run(args, ctx);
    if (r.error) return ok(res, { ok: false, text: String(r.error).substring(0, 4000) }, '调用返回错误');
    ok(res, { ok: true, text: String(r.output || '').substring(0, 8000) }, '调用成功');
  } catch (e) {
    failErr(res, 500, '试跑异常', e);
  }
}));

/* ---------- 整库导出 / 导入（桌面端与仓库端之间搬数据唯一的口子） ---------- */

router.get('/database', wrap(async (req, res) => {
  const info = require('../utils/dbio').status({ counts: false });
  if (req.query.counts !== '0') {
    try { info.counts = await readInBackground(db.name, 'counts'); } catch { /* Status is still available. */ }
  }
  ok(res, info);
}));

// 导出走在线备份：直接读 kh.db 文件会漏掉 WAL 里还没落盘的部分（这个坑踩过一次）
router.get('/database/export', wrap(async (req, res) => {
  const dbio = require('../utils/dbio');
  const { file, size } = await dbio.exportSnapshot();
  const name = `kharness-${new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19)}-${size}B.db`.replace(/\.db$/, '.db');
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  fs.createReadStream(file)
    .on('error', (e) => { if (!res.headersSent) fail(res, 500, `读取备份失败：${e.message}`); res.end(); })
    .on('close', () => { fs.rm(file, { force: true }, () => {}); })
    .pipe(res);
}));

// 导入只「暂存」：真替换发生在下次启动打开连接之前，见 utils/sqlitefile.js
router.post('/database/import', wrap(async (req, res) => {
  const dbio = require('../utils/dbio');
  const r = dbio.stageImport(req.body, String(req.get('x-file-name') || req.query.name || 'import.db'));
  if (r.error) return fail(res, 400, r.error);
  const counts = Object.entries(r.counts || {}).map(([k, v]) => `${k} ${v}`).join('，');
  ok(res, r, `已暂存待应用的数据库（${counts}）。重启后生效。`);
}));

router.post('/database/import/cancel', wrap((req, res) => {
  const r = require('../utils/dbio').cancelPending();
  ok(res, null, r.message);
}));

/* ---------- MCP 服务器：外部能力热插拔 ----------
   工具一旦 discover 出来就并进 toolgate，所以「启用开关 / 试跑 / 用量统计」这些都用现成的
   （见 /tools 与 /tools/:name/test）。这里只管 server 的连接与增删改。 */

router.get('/mcp/servers', wrap((req, res) => {
  ok(res, mcp.listForUi());
}));

// 建 + 按 enabled 立刻连一次（连不上也保留配置，把原因回出来，方便在设置页看到）
// 建 + 按 enabled 立刻连一次。**握手必须在后台**：stdio 走 npx 时要现拉包，
// 冷启动实测能到几十秒（INIT_TIMEOUT 给到了 120s），同步等一定把前端 30s 超时打爆
//（用户实测 POST /ai/mcp/servers timeout of 30000ms exceeded）。
// 现在：落库即返回 { connecting: true }；连接结果由 mcp.connect 自己写进 status/last_error，
// 设置页轮询 GET /mcp/servers 看状态从 connecting → live / error。
router.post('/mcp/servers', wrap(async (req, res) => {
  const r = mcp.create(req.body || {});
  if (r.error) return fail(res, 400, r.error);
  const row = mcp.rowOf(r.id);
  if (!row || !row.enabled) return ok(res, { row, connecting: false }, '已保存（未启用）');
  ok(res, { row, connecting: true }, '已保存，正在连接…');
  mcp.connect(row).catch(() => { /* 失败原因已由 connect 写进 status/last_error */ });
}));

/* 粘贴 JSON 导入：{"mcpServers": {"argus": {"command": "...", "args": ["--mcp"]}}}，
   一次可以导多条；同名已存在的就按更新处理（导入不是「重建」，用户改过的东西不能被覆盖掉）。
   与单条新建一样，**先落库再后台连接**，不让握手把请求拖到超时。 */
router.post('/mcp/servers/import', wrap(async (req, res) => {
  const parsed = mcp.parseImportJson(req.body && (req.body.json || req.body.text));
  if (parsed.error) return fail(res, 400, parsed.error);
  const existing = new Map(mcp.rows().map((r) => [r.name, r]));
  const results = [];
  for (const { name, body } of parsed.servers) {
    try {
      const has = existing.get(name);
      if (has) {
        const r = mcp.update(has.id, { ...body, enabled: body.enabled ? 1 : 0 });
        results.push({ name, ok: !r.error, id: r.row ? r.row.id : has.id, updated: true, error: r.error || '' });
      } else {
        const r = mcp.create(body);
        results.push({ name, ok: !r.error, id: r.id || null, updated: false, error: r.error || '' });
      }
    } catch (e) {
      results.push({ name, ok: false, error: String((e && e.message) || e) });
    }
  }
  const okOnes = results.filter((r) => r.ok);
  // 启用的逐个后台连接（每个失败原因各自落到 status/last_error）
  for (const r of okOnes) {
    const row = mcp.rowOf(r.id);
    if (row && row.enabled) mcp.connect(row).catch(() => { /* 状态已写库 */ });
  }
  const failed = results.filter((r) => !r.ok);
  ok(res, { results },
    failed.length
      ? `已处理 ${results.length} 条，${failed.length} 条失败：${failed.map((f) => `${f.name}（${f.error}）`).join('；')}`
      : `已导入 ${okOnes.length} 个 server${okOnes.some((r) => r.updated) ? '（同名已更新）' : ''}，正在后台连接…`);
}));

router.put('/mcp/servers/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  const cur = mcp.rowOf(id);
  if (!cur) return fail(res, 404, '没有这个 MCP server');
  const r = mcp.update(id, req.body || {});
  if (r.error) return fail(res, 400, r.error);
  mcp.disconnect(id);
  if (!r.row || !r.row.enabled) return ok(res, { row: r.row, connecting: false }, '已保存');
  ok(res, { row: r.row, connecting: true }, '已保存，正在连接…');
  mcp.connect(r.row).catch(() => { /* 同上：失败原因在 status/last_error */ });
}));

router.delete('/mcp/servers/:id', wrap((req, res) => {
  const r = mcp.remove(Number(req.params.id));
  if (r.error) return fail(res, 404, r.error);
  ok(res, null, r.message);
}));

/* 重连：与新建/编辑同一口径 —— **不许同步等握手**。
   握手最长 120s（npx 还要现拉包），同步等一定把前端 30s 超时打爆
   （用户实测点「重连」报 timeout of 30000ms exceeded）。这里断开即返回，
   连接转后台，结果由 mcp.connect 写进 status/last_error，设置页轮询看。 */
router.post('/mcp/servers/:id/reconnect', wrap(async (req, res) => {
  const row = mcp.rowOf(Number(req.params.id));
  if (!row) return fail(res, 404, '没有这个 MCP server');
  mcp.disconnect(row.id);
  ok(res, { connecting: true }, '正在重连…');
  mcp.connect(row).catch(() => { /* 失败原因已写进 status/last_error */ });
}));

/* ---------- 内置浏览器通道：服务端排队，桌面窗口取动作并回填 ---------- */

// 长轮询取下一个动作（25s 内没动作就返回 null，让窗口那头重新挂一个）
router.get('/browser/poll', wrap(async (req, res) => {
  const inapp = require('../utils/inapp');
  const controller = new AbortController();
  const close = () => controller.abort();
  res.once('close', close);
  try {
    const action = await inapp.poll(controller.signal);
    if (res.destroyed) {
      if (action) inapp.report(action.id, null, '浏览器面板已断开，操作未送达。');
      return;
    }
    ok(res, action);
  } finally { res.off('close', close); }
}));

// 回填结果。id 对不上（已超时）也不报错给窗口，只说没等到
router.post('/browser/report', wrap((req, res) => {
  const inapp = require('../utils/inapp');
  const id = Number(req.body?.id);
  const done = inapp.report(id, req.body?.result, req.body?.error);
  ok(res, { accepted: done }, done ? '' : '该动作已超时或不存在');
}));

router.get('/browser/status', wrap((req, res) => {
  ok(res, require('../utils/inapp').status());
}));

// 权限规则（命令/路径/关键词/工具 × 黑白名单）
router.get('/permissions', wrap((req, res) => {
  let rows = [];
  try { rows = db.prepare('SELECT * FROM perm_rules ORDER BY id ASC').all(); } catch (e) { rows = []; }
  ok(res, { rules: rows, kinds: perms.KINDS, lists: perms.LISTS, matches: perms.MATCHES });
}));
router.post('/permissions', wrap((req, res) => {
  const v = perms.validateRule(req.body);
  if (v.error) return fail(res, 400, v.error);
  const r = v.value;
  db.prepare('INSERT INTO perm_rules (kind, list, pattern, match, enabled, note) VALUES (?, ?, ?, ?, ?, ?)')
    .run(r.kind, r.list, r.pattern, r.match, r.enabled, r.note);
  perms.reload();
  ok(res, null, '规则已添加并立即生效');
}));
router.put('/permissions/:id', wrap((req, res) => {
  const id = parseInt(req.params.id);
  const v = perms.validateRule(req.body);
  if (v.error) return fail(res, 400, v.error);
  const r = v.value;
  db.prepare('UPDATE perm_rules SET kind = ?, list = ?, pattern = ?, match = ?, enabled = ?, note = ? WHERE id = ?')
    .run(r.kind, r.list, r.pattern, r.match, r.enabled, r.note, id);
  perms.reload();
  ok(res, null, '规则已更新');
}));
router.delete('/permissions/:id', wrap((req, res) => {
  db.prepare('DELETE FROM perm_rules WHERE id = ?').run(parseInt(req.params.id));
  perms.reload();
  ok(res, null, '规则已删除');
}));
// 试跑：给定工具/命令/路径，看会被哪条规则判定（不执行任何操作）
router.post('/permissions/test', wrap((req, res) => {
  const tool = String(req.body?.tool || '');
  const command = String(req.body?.command || '');
  const paths = Array.isArray(req.body?.paths) ? req.body.paths.map(String) : [];
  ok(res, perms.test({ tool, command, paths, keywords: [String(req.body?.text || '')] }));
}));

// ---------- 文件操作撤销 / 回收站 ----------
// 快照由 utils/undo 落盘 + 入库（重启后历史步骤的「撤销」按钮依然有效）

// 读取目标的原始字节（不存在返回 null；目录标记 isDir）
async function snapshotOf(p) {
  let st = null;
  try { st = await fsp.stat(p); } catch (e) { return { existed: false, isDir: false, buf: null }; }
  if (st.isDirectory()) return { existed: true, isDir: true, buf: null };
  try { return { existed: true, isDir: false, buf: await fsp.readFile(p) }; }
  catch (e) { return { existed: true, isDir: false, buf: null }; }
}

// 记录一个可撤销操作；chatId 用于后续按会话清理
function recordUndo(targetPath, snapshot, chatId, label) {
  return undoStore.record({ ...snapshot, path: targetPath, chatId, label });
}

// 撤销一个操作：恢复文件/目录到操作前状态（原始字节丢失时明确告知不可恢复）
// 成功后把「已撤销」持久写回该条回复的 steps_json，并在正文追加撤销说明——
// 这样刷新后按钮仍是禁用态、大模型下一轮能从上下文里知道改动已不再生效、轨迹页也检索得到
router.post('/undo', wrap(async (req, res) => {
  const opId = String(req.body?.op_id || '');
  const chatId = parseInt(req.body?.chat_id);
  const messageId = parseInt(req.body?.message_id);
  // 远程操作的撤销走另一条异步通路（把快照推回远端 / 从远端回收站 rename 回来），
  // 本地那条 apply() 一行没动，避免为远程给成熟路径加 await
  const opRow = undoStore.peek(opId);
  const r = opRow && opRow.remote_id ? await undoStore.applyRemote(opId) : undoStore.apply(opId);
  if (!r.ok) return fail(res, r.error && r.error.includes('不存在') ? 404 : 409, r.error);

  let target = null;
  if (Number.isInteger(chatId) && chatId > 0) {
    target = Number.isInteger(messageId) && messageId > 0
      ? db.prepare('SELECT id, content, steps_json FROM ai_chat_messages WHERE id = ? AND chat_id = ?').get(messageId, chatId)
      : db.prepare("SELECT id, content, steps_json FROM ai_chat_messages WHERE chat_id = ? AND role = 'assistant' ORDER BY id DESC LIMIT 1").get(chatId);
  }
  if (target) {
    let steps = [];
    try { steps = JSON.parse(target.steps_json || '[]'); } catch (e) { steps = []; }
    let marked = false;
    if (Array.isArray(steps)) {
      for (const st of steps) {
        if (st && st.undo_id === opId) {
          st.undone = true;
          st.undone_at = new Date().toISOString();
          st.undo_note = `用户已撤销：${r.label || st.name || ''} → ${r.path}`;
          marked = true;
        }
      }
    }
    const marker = `[撤销记录 ${opId}]`;
    let content = String(target.content || '');
    if (!content.includes(marker)) {
      content += `\n\n${marker} 操作「${r.label || ''}」已被用户撤销，${r.path} 已恢复到该操作之前的状态。请勿再假定这次改动仍然生效。`;
    }
    db.prepare('UPDATE ai_chat_messages SET content = ?, steps_json = ? WHERE id = ?')
      .run(content, marked ? JSON.stringify(steps) : target.steps_json, target.id);
    touchChatStmt.run(chatId);
  }
  ok(res, { path: r.path, label: r.label, message_id: target ? target.id : null }, r.message);
}));

/**
 * 「从此回退」（#215）：把这条消息起到会话末尾的**文件改动**一次性退回，消息一条都不删。
 * 和「撤回」的分工：撤回只删消息不动文件；从此回退只动文件不删消息。
 * 三个必须对的点：
 *   1) 倒序应用（从最近一次改动往回退）—— 同一个文件被改过几轮时，正序会停在中间版本；
 *   2) 只有成功才标 undone —— 失败的快照要留着，用户能单条重试（同类项目在这点标错过，之后补不回来）；
 *   3) 不跨会话 —— undo_ops 按 chat_id 归属，别的会话/别的分支的改动绝不被这次带回。
 */
router.post('/undo/from-message', wrap(async (req, res) => {
  const chatId = parseInt(req.body?.chat_id);
  const messageId = parseInt(req.body?.message_id);
  if (!Number.isInteger(chatId) || !Number.isInteger(messageId)) return fail(res, 400, '缺 chat_id 或 message_id');

  const rows = db.prepare('SELECT id, role, content, steps_json FROM ai_chat_messages WHERE chat_id = ? AND id >= ? ORDER BY id DESC')
    .all(chatId, messageId);
  if (!rows.length) return fail(res, 404, '没找到那条消息（可能已被删除）');

  const ids = [];
  const seen = new Set();
  let skipped = 0;
  for (const r of rows) {
    let steps = [];
    try { steps = JSON.parse(r.steps_json || '[]'); } catch (e) { steps = []; }
    for (const st of (Array.isArray(steps) ? steps : [])) {
      if (!st || !st.undo_id) continue;
      if (st.undone) { skipped += 1; continue; }            // 之前单条撤销过的，这里跳过并计入回报
      if (seen.has(st.undo_id)) continue;
      seen.add(st.undo_id);
      ids.push(st.undo_id);                                  // rows 已按 id 倒序 → 这里天然是从新到旧
    }
  }
  if (!ids.length) return ok(res, { done: 0, skipped, failed: [] }, skipped ? `这一段没有还能回退的改动（${skipped} 处此前已单独撤销）` : '这一段没有可回退的文件改动');

  const applied = [];
  const failed = [];
  for (const opId of ids) {
    const row = undoStore.peek(opId);
    if (!row) { skipped += 1; continue; }                    // 快照已被释放（库里的墓碑或已被清），当已处理
    if (row.chat_id && Number(row.chat_id) !== chatId) { skipped += 1; continue; }
    const r = row.remote_id ? await undoStore.applyRemote(opId) : undoStore.apply(opId);
    if (r && r.ok) applied.push({ path: r.path, label: r.label || '' });   // apply 内部已把这条标成已撤销
    else failed.push({ op_id: opId, error: (r && r.error) || '未知原因' });
  }

  // 标步骤 + 给模型留话：只在最后一条 assistant 消息后追加**一条**合并说明
  // （逐个文件塞 marker 会把上下文撑起来，而模型需要知道的只是「这批改动都不算了」）
  if (applied.length) {
    for (const r of rows) {
      let steps = [];
      try { steps = JSON.parse(r.steps_json || '[]'); } catch (e) { continue; }
      let changed = false;
      for (const st of (Array.isArray(steps) ? steps : [])) {
        if (!st || !st.undo_id || seen.has(st.undo_id) === false) continue;
        if (failed.some(f => f.op_id === st.undo_id)) continue;   // 失败的不标，留着让用户单条重试
        st.undone = true;
        st.undone_at = new Date().toISOString();
        st.undo_note = `用户从此回退：${st.name || ''} → ${st.path || ''}`;
        changed = true;
      }
      db.prepare('UPDATE ai_chat_messages SET steps_json = ? WHERE id = ?').run(changed ? JSON.stringify(steps) : r.steps_json, r.id);
    }
    const lastAssistant = rows.find(r => r.role === 'assistant') || rows[0];
    const marker = `[整段回退 ${new Date().toISOString()}]`;
    let content = String(lastAssistant.content || '');
    if (!content.includes(marker)) {
      const list = applied.slice(0, 40).map(a => `${a.label || a.path}`).join('、');
      content += `\n\n${marker} 用户从这条消息起手动回退了 ${applied.length} 处文件改动（${list}${applied.length > 40 ? '…' : ''}），相关路径已恢复到那次操作之前的状态。请勿再假定这些改动仍然生效；如需继续，先重新读取相关文件确认现状。`;
    }
    db.prepare('UPDATE ai_chat_messages SET content = ? WHERE id = ?').run(content, lastAssistant.id);
    touchChatStmt.run(chatId);
  }

  const msg = applied.length
    ? `已回退 ${applied.length} 处文件改动${failed.length ? `，${failed.length} 处失败` : ''}${skipped ? `，${skipped} 处跳过` : ''}`
    : '这些改动没能回退（可能都失败或已被单独撤销）';
  ok(res, { done: applied.length, skipped, failed, items: applied }, msg);
}));

// 查询撤销记录状态（前端渲染历史步骤时判断按钮是否仍可用）
router.get('/undo/:opId', wrap((req, res) => {
  const row = undoStore.peek(String(req.params.opId || ''));
  if (!row) return ok(res, { available: false, undone: false });
  ok(res, { available: !row.undone, undone: !!row.undone, path: row.path, type: row.type, label: row.label });
}));


// 删除文件：严格模式必须入回收站（绝不直接抹掉）；失败即报错，不静默降级为永久删除
async function deleteFileSafe(p, useRecycle) {
  if (!useRecycle) { fs.unlinkSync(p); return 'perm'; }
  try {
    await recycle.moveToRecycle(p);
    return 'recycle';
  } catch (e) {
    throw new Error(`入回收站失败（${e.message}），已取消删除以免不可恢复`);
  }
}


// 撤回消息：删除指定用户消息及其之后的所有消息（上下文回退）
//
// 顺序很关键：**先让在跑的那一轮真正停下，再删**。以前只发一个 abort（前端关掉 SSE），
// server 侧要等 res 'close' 才把上游打断 —— 那是异步的，而撤回这条 HTTP 请求往往先到。
// 于是「消息已经删了、那一轮还在跑」：它跑完会重写锚点与高水位（百分比看着不对），
// 下一发请求手里攥的还是撤回前那份 upstreamMsgs（上下文被污染）。
router.post('/chat/retract', wrap(async (req, res) => {
  const chatId = parseInt(req.body?.chat_id);
  const messageId = parseInt(req.body?.message_id);
  if (!Number.isInteger(chatId) || chatId < 1) return fail(res, 400, '无效的对话ID');
  if (!Number.isInteger(messageId) || messageId < 1) return fail(res, 400, '无效的消息ID');
  const chat = db.prepare('SELECT id FROM ai_chats WHERE id = ? AND user_id = ?').get(chatId, 1);
  if (!chat) return fail(res, 404, '对话不存在');
  const target = db.prepare('SELECT id, content FROM ai_chat_messages WHERE id = ? AND chat_id = ?').get(messageId, chatId);
  if (!target) return fail(res, 404, '消息不存在');
  // ① 停这一轮并等它收尾（最多 8 秒）：超时也照删 —— 撤回是用户的明确动作，
  //    不能因为上游卡住就不让撤；只是尽量把「删完它又写回来」的窗口关掉。
  const liveTurn = liveTurns.get(chatId);
  if (liveTurn) {
    try { liveTurn.abort(); } catch (e) { /* 已经结束 */ }
    await Promise.race([liveTurn.done, new Promise((r) => setTimeout(r, 8000))]);
  }
  // 撤回这一轮时，它可能正挂在 ask_user 上等用户选。
  // 不释放的话：这条 waitQuestion 一直挂着，等用户下次随手点了那张卡（或手机上旧卡的回执被认领），
  // 工具就「回答」了 —— 已经撤掉的那一轮会接着往下跑，界面上就冒出第二份回复
  //（他报的「ask_user 撤回之后有几条一模一样的 AI 回复」）。这里把它当作「已被取代」放行。
  try { releaseQuestionsForChat(chatId, '这一轮已被撤回，问题作废'); } catch (e) { /* 没有挂起的问题 */ }
  const doomed = db.prepare(
    'SELECT id, content FROM ai_chat_messages WHERE chat_id = ? AND id >= ? AND COALESCE(archived, 0) = 0'
  ).all(chatId, messageId);
  // 正文与部件**同一个事务**删：进程在两条之间被 kill 的话，会留下「消息没了、部件还在」的孤儿
  // （不会串进上下文，但导出/统计会算进不存在的回合，库也一直涨）。
  let deletedCount = 0;
  db.transaction(() => {
    deletedCount = db.prepare('DELETE FROM ai_chat_messages WHERE chat_id = ? AND id >= ?').run(chatId, messageId).changes;
    // 回合的部件跟着正文一起删：turn_id 就是那一回合的 user 消息 id，>= messageId 的一律作废。
    try { db.prepare('DELETE FROM ai_chat_parts WHERE chat_id = ? AND turn_id >= ?').run(chatId, messageId); } catch (e) { /* 旧库无表 */ }
  })();
  // ② 这一轮万一还在跑（8 秒超时那条出口），也让它在下一个安全边界重建基底，
  //    别把刚撤回的内容继续发给上游 —— 那就是「撤回不干净」。
  markBaseDirty(chatId);
  const usage = settleContextAfterRetract(chatId, doomed);
  touchChatStmt.run(chatId);
  // 撤回也要广播：另一端本来还挂着那几条（提问 + 已产出的回复），不通知它就一直显示着，
  // 甚至还能对着已经不存在的那条继续「重发」。
  try {
    aibroadcast.emit({
      chat_id: chatId,
      evt: { t: 'retract', chat_id: chatId, message_id: messageId, deleted: deletedCount, usage },
      from: String(req.headers['x-kh-client'] || ''),
    });
  } catch (e) { /* 广播失败不影响撤回 */ }
  ok(res, { deleted: deletedCount, content: target.content, usage }, `已撤回 ${deletedCount} 条消息`);
}));

// ---------- 视觉文件内存仓库 ----------
// 上传的图片只存内存、绝不落盘；30 分钟 TTL 自动销毁，删除对话不影响（token 随时间自然失效）
const IMAGE_TTL_MS = 30 * 60 * 1000;
const IMAGE_STORE_MAX_BYTES = 80 * 1024 * 1024;
let attachmentRevision = 0;
const imageStore = new Map(); // token -> { dataUrl, size, createdAt }

setInterval(() => {
  const cutoff = Date.now() - IMAGE_TTL_MS;
  for (const [k, v] of imageStore) {
    if (v.createdAt < cutoff) { imageStore.delete(k); attachmentRevision++; }
  }
}, 10 * 60 * 1000).unref();

function imageStorePut(dataUrl) {
  // 超出总容量时按最旧优先淘汰
  const size = dataUrl.length;
  let total = 0;
  for (const v of imageStore.values()) total += v.size;
  while (total + size > IMAGE_STORE_MAX_BYTES && imageStore.size) {
    const oldestKey = [...imageStore.entries()].sort((a, b) => a[1].createdAt - b[1].createdAt)[0][0];
    total -= imageStore.get(oldestKey).size;
    imageStore.delete(oldestKey);
  }
  const token = crypto.randomBytes(16).toString('hex');
  imageStore.set(token, { dataUrl, size, createdAt: Date.now() });
  attachmentRevision++;
  return token;
}

// 截图类工具（browser_screenshot_full / screen_capture）把 PNG 落在 DATA_DIR 里，
// 这里读回来丢进 imageStore，回喂文本前插一条 [[img:token]] —— buildUpstreamContent 会把它
// 换成 OpenAI 的 image_url 内容块，Anthropic 那边由 protocols 转成 tool_result 里的 image block。
const shotfeed = require('../utils/shotfeed');
function feedTextWithShot(result, echoText, chatId) {
  return shotfeed.feedTextWithShot(result, echoText, imageStorePut, { chatId });
}

// Playground 上传视觉图片（仅内存，10MB 上限，自动销毁）
const chatUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1 }
});

router.post('/chat/upload', (req, res) => {
  chatUpload.single('file')(req, res, (err) => {
    if (err) {
      const msg = err.code === 'LIMIT_FILE_SIZE' ? '图片最大 10MB' : '上传失败';
      return fail(res, 400, msg);
    }
    const file = req.file;
    if (!file) return fail(res, 400, '请选择图片文件');
    if (!/^image\//.test(file.mimetype)) return fail(res, 400, '仅支持图片文件');
    const dataUrl = `data:${file.mimetype};base64,${file.buffer.toString('base64')}`;
    const token = imageStorePut(dataUrl);
    ok(res, { token });
  });
});

// 通过随机 token 查看已上传图片（token 即访问凭证，图片过期自动 404）
router.get('/chat/image/:token', (req, res) => {
  const img = imageStore.get(String(req.params.token));
  if (!img) return fail(res, 404, '图片已销毁或不存在');
  const meta = img.dataUrl.slice(5, img.dataUrl.indexOf(','));
  const mime = meta.split(';')[0] || 'image/png';
  const b64 = img.dataUrl.slice(img.dataUrl.indexOf(',') + 1);
  res.setHeader('Content-Type', mime);
  res.setHeader('Cache-Control', 'private, max-age=600');
  res.end(Buffer.from(b64, 'base64'));
});

// ---------- Agent 模式：技能 + 工具 ----------

// 技能库：server/agent-skills/*.md（内置）+ server/agent-skills-custom/*.md（用户自定义导入）
// 格式遵循通用 skills 规范：frontmatter（name/description）+ 正文；放入文件即生效
const SKILLS_DIR = path.join(__dirname, '../agent-skills');

/**
 * 技能来源目录（按优先级从低到高，后者覆盖前者）。
 *
 *   ① server/agent-skills/*.md          内置示例（随包发布）
 *   ② <数据目录>/skills/                用户自己放进来的（KH 原生形态）
 *   ③ ~/.agents/skills/<name>/SKILL.md  主流 agent 的技能目录（只读；Agent Skills 规范）
 *   ④ KH_SKILLS_DIR                     额外的目录，多个用 path.delimiter 分隔
 *
 * ③ 是这次要的兼容点：Claude Code / Codex / opencode 那批工具都往 ~/.agents/skills 装技能，
 * KH 以前只扫自己的两个目录，于是那边装的一概看不见。
 */
function skillSourceDirs() {
  const list = [
    { dir: SKILLS_DIR, label: '内置' },
    { dir: SKILLS_CUSTOM_DIR, label: '自定义' },
    { dir: path.join(os.homedir(), '.agents', 'skills'), label: '外部' },
  ];
  for (const d of String(process.env.KH_SKILLS_DIR || '').split(path.delimiter)) {
    if (d.trim()) list.push({ dir: d.trim(), label: '外部' });
  }
  return list;
}

function listSkills() {
  const byName = new Map();
  // 先低优先级、后高优先级：同名时高优先级那份覆盖（用户自己装的总该赢过内置示例）
  for (const src of skillSourceDirs()) {
    for (const ent of readSkillEntries(src.dir)) {
      try {
        if (fs.statSync(ent.file).size > MAX_SKILL_BYTES) continue;
        const raw = fs.readFileSync(ent.file, 'utf8');
        const s = parseSkillFile(ent.file, raw, ent.dir);
        s.key = ent.dir ? path.basename(ent.dir) : path.basename(ent.file).replace(/.md$/i, '');
        s.custom = src.label === '自定义';
        s.source = src.label;
        s.source_dir = src.dir;
        s.entry_path = ent.file;
        byName.set(s.name, s);
      } catch (e) { /* 单文件损坏跳过 */ }
    }
  }
  const all = [...byName.values()];

  /* 认「包 + 子技能」结构。
   *
   * 典型的 remotion 那套：remotion-best-practices 是入口（正文里写满了「要做 X 就 load
   * ./remotion-create/REFERENCE.md」这种路由），它自己的目录下也带着 12 个子技能副本；
   * 但装的时候**每个子技能又在顶层装了一份**。结果清单里并排躺着 15 个 remotion-*，
   * 模型看不出谁是入口，只会挑一个名字最像的，然后反复 load 试错。
   *
   * 判据：A 的目录里存在 <B>/SKILL.md，且 B 本身也在清单里 → B 记成 A 的子技能。
   * 子技能仍可被 @点名 或 load_skill 直接调用，只是**不在清单里平铺**，由入口技能带出来。
   */
  const byDir = new Map();
  for (const s of all) if (s.dir) byDir.set(path.resolve(s.dir).toLowerCase(), s);
  const byNameLower = new Map(all.map((s) => [s.name.toLowerCase(), s]));
  for (const s of all) {
    s.children = [];
    if (!s.dir) continue;
    let subs = [];
    try { subs = fs.readdirSync(s.dir, { withFileTypes: true }); } catch (e) { continue; }
    for (const it of subs) {
      if (!it.isDirectory()) continue;
      /* 判据用「子目录名 == 顶层某个技能名」，而不是「子目录里有 SKILL.md」：
       * remotion 那个包里，子目录放的是 REFERENCE.md（正文按行号引用它），
       * 只有顶层那份才是 SKILL.md。按 SKILL.md 判会一个都认不出来。 */
      const child = byNameLower.get(it.name.toLowerCase());
      if (!child || child === s) continue;
      // 再确认父目录里真有个同名子目录（不是仅凭名字巧合）
      if (!fs.existsSync(path.join(s.dir, it.name))) continue;
      s.children.push(child.name);
      child.parent = s.name;
    }
  }
  return all;
}

/** 裸 @ 同名时由当前目录的文件占先；@$ 明确选择技能，不访问文件系统。 */
async function skillMentionsIn(text, skills, fileExists = async () => false) {
  const s = String(text || '');
  if (!s.includes('@') || !Array.isArray(skills) || !skills.length) return [];
  const byName = new Map(skills.map(x => [String(x.name || '').toLowerCase(), x]));
  const out = [];
  const checked = new Map();
  const tokens = /@(?:"(?:""|[^"\r\n])*"?|(?:tool|session):[^\s@，。；：、!?！？)）\]}】」』<>]*|(\$?)([^\s@$)）\]}】」』，。、；：!?！？'"`<>]+))/gu;
  let adjacent = -1;
  for (let m; (m = tokens.exec(s));) {
    if (m.index > 0 && m.index !== adjacent && !/[\s(（\[{【「『，。；：、!?！？]/u.test(s[m.index - 1])) {
      tokens.lastIndex = m.index + 1;
      continue;
    }
    adjacent = /^@(?:"|tool:|\$)/u.test(m[0]) ? tokens.lastIndex : -1;
    const name = m[2];
    if (!name || /[\\/:]/.test(name)) continue;
    const hit = byName.get(name.toLowerCase());
    if (!hit || out.includes(hit)) continue;
    if (!m[1]) {
      if (!checked.has(name)) checked.set(name, await fileExists(name));
      if (checked.get(name)) continue;
    }
    out.push(hit);
  }
  return out;
}

async function cwdEntryExists(name, cwd, remoteHost) {
  try {
    if (remoteHost) await remoteUtil.sftp.stat(remoteHost, remoteexec.rj(cwd, name));
    else await fsp.lstat(path.join(cwd, name));
    return true;
  } catch (e) {
    // 无法确定文件是否存在时，不意外注入技能；显式 @$ 仍然可用。
    return !['ENOENT', 'NO_SUCH_FILE', 2].includes(e?.code);
  }
}

const AGENT_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'kh_db_read',
      description: '只读查询 KHarness 自己的数据库。任何审批模式都要用户当次批准，数据会回喂给模型。空参数列出表；只填 table 查看字段；table + columns 读取指定字段。不能执行 SQL 或修改数据库。',
      parameters: {
        type: 'object', properties: {
          ...Object.fromEntries(Object.entries(TOOL_SCHEMAS.kh_db_read).map(([key, field]) =>
            [key, { type: field.type, description: field.desc }])),
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_command',
      description: '在服务器上以 shell 执行命令并等待其结束。工作目录由会话 /dir 决定。默认单次 360 秒超时（用户可在设置里改，0=不限制），超时会终止整棵进程树并返回已收集的部分输出。预计要跑很久（装依赖、大仓构建、watch、起服务）的命令不要用本工具，改用 run_background 异步启动再用 background_status 查进度。',
      parameters: {
        type: 'object',
        properties: { command: { type: 'string', description: '要执行的 shell 命令' } },
        required: ['command']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'view_image',
      description: '看一张磁盘上的图片，像素会直接进到你的上下文里（read_file 只能读文本，图片内容它拿不到）。适合看设计稿、截图、照片、图表、报错画面。工作目录内的图片免审批，目录外的会弹审批。gif 取首帧，bmp 可能不被模型支持。',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string', description: '图片路径（相对当前工作目录或绝对路径）' } },
        required: ['path']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: '读取服务器上的文本文件（相对路径基于当前工作目录，自动识别 UTF-8/GBK 编码）。不传 offset/limit 时返回完整内容；'
        + '传了就是按行取：offset=起始行号（1 起）、limit=行数，返回开头会标「第 X–Y 行 / 共 N 行」。'
        + '超大的文件在进入上下文时会被裁剪（中间那段不发出来），要那几行就用 offset/limit 精确取，不要整份重读（重读会被裁到同一段）。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '文件路径' },
          offset: { type: 'number', description: '从第几行开始返回（1 起），默认 1 = 文件开头' },
          limit: { type: 'number', description: '本次最多返回多少行（上限 4000），默认到文件末尾' }
        },
        required: ['path']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: '覆盖式写入：用 content 整体替换目标文件，用于新建文件或确实需要整体重写的场景。修改已有文件时优先使用 edit_file，避免重写整个文件（会丢上下文、diff 也难以审阅）。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '文件路径(相对当前工作目录或绝对路径)' },
          content: { type: 'string', description: '完整文件内容' }
        },
        required: ['path', 'content']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'edit_file',
      description: '对已有文件做精确替换:把唯一匹配的 old_text 替换为 new_text。只改局部时优先用此工具,改动会以彩色 diff 展示给用户。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '文件路径(相对当前工作目录或绝对路径)' },
          old_text: { type: 'string', description: '要替换的原文(必须在文件中精确且唯一出现)' },
          new_text: { type: 'string', description: '替换后的新内容' }
        },
        required: ['path', 'old_text', 'new_text']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'list_dir',
      description: '列出目录内容（目录名以 / 结尾）',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string', description: '目录路径，默认当前工作目录' } },
        required: []
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'grep',
      description: '按正则表达式递归搜索目录下所有文本文件的内容，返回「文件:行号: 匹配行」列表。自动跳过 node_modules/.git/dist 等目录和二进制文件。查代码、找关键字优先用本工具，比在 shell 里敲 grep/findstr 更快更稳。（旧名 search_files 仍可用）',
      parameters: {
        type: 'object',
        properties: {
          pattern: { type: 'string', description: '正则表达式（JavaScript 语法）' },
          path: { type: 'string', description: '搜索的起始目录，默认当前工作目录' },
          include: { type: 'string', description: '文件名过滤，如 *.js、*.{ts,vue}（可选）' }
        },
        required: ['pattern']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'glob',
      description: '按通配符模式递归查找文件并只返回路径列表（不看内容）。支持 **（跨目录）、*（文件名内）、?（单字符）、{a,b}（多选一）。pattern 不含 / 时匹配任意层级的文件名。自动排除 .git/node_modules/__pycache__/.venv 等噪音目录，最多 500 条，输出相对路径。定位文件比 list_dir 逐层翻更快。（旧名 find_files 仍可用）',
      parameters: {
        type: 'object',
        properties: {
          pattern: { type: 'string', description: '通配符模式，如 **/*.ts、src/*.{js,vue}、package.json' },
          path: { type: 'string', description: '查找的起始目录，默认当前工作目录' }
        },
        required: ['pattern']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'web_fetch',
      description: '抓取网页/接口内容并转为纯文本（自动去除 HTML 标签/脚本）。用于查文档、看 API 返回等。仅支持 http/https。'
        + '正文很长时是分页返回的：结尾会写「第 X–Y 字，全文 N 字」，要接着读就把返回里的 offset 原样传回来'
        + '（续取走上一次的缓存，不重复请求站点）。别为了找一句把整篇翻完，先看前段，需要定位就换 web_search/关键词。',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: '完整的 http/https 地址' },
          offset: { type: 'number', description: '从第几个字符开始返回（上一次结尾提示的 next 值），默认 0' },
          limit: { type: 'number', description: '本次最多返回多少字符，默认 8000，上限 40000' }
        },
        required: ['url']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'load_skill',
      description: '加载一个技能的完整说明（专项知识库/操作手册）。技能详情不占用系统提示词，执行对应专项任务前必须先调用本工具获取完整步骤。目录形态的技能（含 references/ 等附带文件）会在返回结果里列出附件清单，需要细节时用 file 参数直接取，不必再走 read_file。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '技能名称' },
          file: { type: 'string', description: '可选。技能目录内的相对路径（如 references/search.md），用于取该技能的附带文档' }
        },
        required: ['name']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'delete_file',
      description: '删除文件。任何模式下都会在操作旁提供「撤销」按钮：撤销可把文件恢复到删除前状态。严格审批模式下必须先入系统回收站（入站失败则中止删除）；默认/免除模式下直接删除但保留快照。',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string', description: '要删除的文件路径（相对工作目录或绝对路径）' } },
        required: ['path']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'delete_dir',
      description: '删除目录（整个目录树）。执行前先做整树快照，操作旁提供「撤销」按钮可原样恢复目录；快照容量超限（约 3000 个文件或 200MB）会拒绝执行。严格审批模式下删除会先放入系统回收站。删除文件请用 delete_file。',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string', description: '要删除的目录路径（相对工作目录或绝对路径）' } },
        required: ['path']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'create_dir',
      description: '创建目录（可递归创建多级）。创建后操作旁提供撤销按钮，可删除刚创建的目录。',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string', description: '要创建的目录路径' } },
        required: ['path']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'rename_file',
      description: '重命名/移动文件。操作记录撤销快照，可恢复原名。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '原文件路径' },
          new_path: { type: 'string', description: '新文件路径' }
        },
        required: ['path', 'new_path']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'scheduled_task',
      description: '管理 KHarness 的定时（自动化）任务，支持增删改查：list 查看全部、get 查看单个、create 新建、update 修改、delete 删除。'
        + '定时任务可按每天/工作日/每周/自定义周或月/仅一次/RRULE 规则运行；执行位置支持新建会话并复用（new_reuse）、每次新建会话（new_each）或使用已有会话（existing，此时沿用该会话模型）。'
        + '只能查看或管理由当前会话创建或由用户创建的任务。写操作按工作目录内文件修改的审批范围处理。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['list', 'get', 'options', 'create', 'update', 'delete'], description: '要执行的操作；options 列出可选工作区、模型和会话' },
          id: { type: 'number', description: '任务 ID（get / update / delete 必填）' },
          name: { type: 'string', description: '任务名称' },
          prompt: { type: 'string', description: '任务内容/提示词（create 必填）' },
          schedule_type: { type: 'string', enum: ['daily', 'weekdays', 'weekly', 'custom', 'once', 'rrule'], description: '重复方式：daily 每天、weekdays 工作日、weekly 每周、custom 自定义按周/月、once 仅一次、rrule 自定义规则' },
          time_of_day: { type: 'string', description: '执行时间 HH:MM 或 HH:MM:SS（24 小时制）' },
          weekday: { type: 'number', description: 'weekly 模式下的星期（0=周日…6=周六）' },
          custom_mode: { type: 'string', enum: ['weekly', 'monthly'], description: 'custom 模式：weekly 按周 / monthly 按月' },
          weekdays: { type: 'string', description: 'custom + weekly 的星期列表，如 "1,3,5"（0=周日）' },
          month_days: { type: 'string', description: 'custom + monthly 的日期列表，如 "1,15,31"' },
          run_date: { type: 'string', description: 'once 模式的日期 YYYY-MM-DD' },
          timezone: { type: 'string', description: '时区（可留空，默认系统时区）' },
          rrule: { type: 'string', description: 'rrule 模式文本，包含两行：DTSTART;TZID=Asia/Shanghai:20261218T230600 和 RRULE:FREQ=DAILY;COUNT=1' },
          exec_mode: { type: 'string', enum: ['new_reuse', 'new_each', 'existing'], description: '执行位置：new_reuse 新建会话并复用 / new_each 每次新建会话 / existing 使用已有会话' },
          project_id: { type: 'number', description: '关联工作区（项目 ID，0 或不传=默认工作区）' },
          project_uuid: { type: 'string', description: '关联工作区 UUID' },
          target_chat_id: { type: 'number', description: 'exec_mode=existing 时的已有会话 ID（模型与强度将沿用该会话）' },
          target_chat_uuid: { type: 'string', description: '已有会话 UUID' },
          model_id: { type: 'number', description: '模型 ID（新建会话模式必填）' },
          thinking_level: { type: 'string', enum: ['minimal', 'low', 'medium', 'high', 'xhigh', 'auto'], description: '思考强度' },
          notify: { type: 'string', enum: ['important', 'always', 'fail', 'none'], description: '通知方式' },
          enabled: { type: 'boolean', description: '是否启用' }
        },
        required: ['action']
      }
    }
  }
];

const scheduleDescriptions = { list: '列出可管理的定时任务', get: '读取指定定时任务', options: '查询定时任务的可用模型、会话和工作区',
  create: '创建定时任务', update: '更新定时任务', delete: '删除定时任务' };
for (const [name, description] of Object.entries({
  ...Object.fromEntries(Object.entries(SCHEDULED_ACTIONS).map(([tool, action]) => [tool, scheduleDescriptions[action] + '。仅管理当前会话创建或用户创建的任务。'])),
  skill_manage: '管理 KHarness 自定义技能：列出、读取、创建单文件或标准目录、更新入口、移入回收站、查看历史和回滚。内置和外部技能不在此工具的写入范围内。',
  'session-title': '为当前未命名会话设置简短标题。用户或 Agent 已命名时不覆盖。',
  session_read: '读取本会话中用户用 @ 引用过的其他会话最近若干轮上下文（用户/助手可见正文及最新摘要，不含思考、工具轨迹和附件）。仅限本会话用户 @ 过的会话，无需审批；其他会话无权访问。uuid 可取 referenced-sessions 里的 uuid。',
  context_info: '读取当前会话的上下文占用、窗口、配置阈值与实际压缩线。',
  context_compress: '请求在本批工具结果完成后立即压缩当前会话，即使还未到压缩线。最近交互仍按原规则保留。',
})) {
  const fields = TOOL_SCHEMAS[name];
  const properties = Object.fromEntries(Object.entries(fields).map(([key, f]) => [key, { type: f.type, description: f.desc }]));
  AGENT_TOOLS.push({ type: 'function', function: { name, description, parameters: {
    type: 'object', properties, required: Object.keys(fields).filter((key) => fields[key].required),
  } } });
}

// ---------- 子智能体宿主 ----------
// subagent.js 不 require 本文件（会成环），要用的能力在这里注入：
//   execTool      —— 复用同一套工具执行（路径防护 / 编码自适配 / 黑名单都白嫖）
//   builtinToolDefs —— 按白名单挑内置工具定义
//   emitSubagent   —— 把子智能体进度转成父会话 SSE 上的一条 subagent 事件
// 每个会话开始流式响应时把自己的 send 注册进来，结束即摘除。
const subagentSenders = new Map();   // chatId -> send(evt)
// 回合内主动推事件（手机裁决后让电脑端审批卡/提问横幅退场）：chatId -> send(evt)。
// 与 subagentSenders 同角色但语义不同，分开维护，避免「子智能体进度」和「裁决回执」互相覆盖。
const chatSenders = new Map();       // chatId -> send(evt)
subagent.setHost({
  defaultCwd: AGENT_DEFAULT_CWD,
  execTool: (...a) => execTool(...a),
  toolResultContent: (result, text, chatId) => buildUpstreamContent('tool', feedTextWithShot(result, text, chatId).text).content,
  redact: (s) => redactSecrets(s),
  resolveToolName: (n) => resolveToolName(n),
  builtinToolDefs: (names) => AGENT_TOOLS.filter(t => names.has(t.function?.name)),
  emitSubagent: (evt) => {
    const send = subagentSenders.get(evt.chat_id);
    if (!send) return;
    try { send({ t: 'subagent', ...evt }); } catch (e) { /* 流已关，进度丢掉无所谓 */ }
  },
});

// 右栏「子智能体」面板用：列表 / 详情 / 停止 / 删除
router.get('/subagents', wrap((req, res) => {
  const cid = parseInt(req.query?.chat_id);
  ok(res, subagent.list(Number.isInteger(cid) && cid > 0 ? cid : null));
}));

router.get('/subagents/:id', wrap((req, res) => {
  const d = subagent.detail(String(req.params.id || ''));
  if (d.error) return fail(res, 404, d.error);
  ok(res, d);
}));

router.post('/subagents/kill', wrap((req, res) => {
  // chat_id 决定「这条会话有没有资格停它」：别的会话派出去的分身停不了（与后台任务同一口径）
  const r = subagent.kill(String(req.body?.agent_id || ''), parseInt(req.body?.chat_id) || null);
  if (r.error) return fail(res, 400, r.error);
  ok(res, null, r.message);
}));

// 主会话被停止时，把它派出去、还在跑的分身全部连带中止（前端 stop() 打这一枪）
router.post('/subagents/kill-chat', wrap((req, res) => {
  const cid = parseInt(req.body?.chat_id);
  if (!Number.isInteger(cid) || cid <= 0) return fail(res, 400, '缺少 chat_id');
  const r = subagent.killChat(cid);
  ok(res, r, r.killed.length ? `已请求停止本会话的 ${r.killed.length} 个子智能体` : '本会话没有还在跑的子智能体');
}));

router.post('/subagents/delete', wrap((req, res) => {
  const r = subagent.remove(String(req.body?.agent_id || ''), parseInt(req.body?.chat_id) || null);
  if (r.error) return fail(res, 400, r.error);
  ok(res, null, r.message);
}));

// 人工直接下发一个子智能体任务（不经过主模型）
router.post('/subagents/spawn', wrap((req, res) => {
  const r = subagent.spawn({
    name: req.body?.name, task: req.body?.task, model: req.body?.model,
    cwd: req.body?.cwd, chatId: parseInt(req.body?.chat_id) || null,
  });
  if (r.error) return fail(res, 400, r.error);
  ok(res, r, `已派出子智能体 ${r.name || r.id}`);
}));

// ---------- 侧栏提问（Sidebar AI）----------
// 只读、硬锁工作目录的旁路小助手（引擎见 utils/sidebar.js）。
// 它不写文件、不执行命令、不进主会话上下文，所以主 Agent 正在跑时也能用。
sidebar.setHost({
  defaultCwd: AGENT_DEFAULT_CWD,
  execTool: (...a) => execTool(...a),
  resolveToolName: (n) => resolveToolName(n),
  builtinToolDefs: (names) => AGENT_TOOLS.filter(t => names.has(t.function?.name)),
});



/**
 * 停止这一轮生成（手机端那个停止按钮打的就是这里）。
 *
 * 以前手机端调的是 /api/ai/chat/stop，服务端根本没有这个路由 —— 手机只是本地把 SSE 关了，
 * 电脑上那一轮还在跑，跑完继续写库、继续往事件流广播，于是「点了停止它还在说」。
 * 这里真正 abort 发起方的上游请求：abort 会触发 res 'close' / keepalive 清理那条路径。
 */
router.post('/chat/stop', wrap((req, res) => {
  const chatId = parseInt(req.body?.chat_id);
  if (!Number.isInteger(chatId) || chatId < 1) return fail(res, 400, '无效的对话ID');
  const t = liveTurns.get(Number(chatId));
  if (!t) return ok(res, { stopped: false }, '这一轮已经结束了');
  try { t.abort(); } catch (e) { /* 已经结束 */ }
  try {
    aibroadcast.emit({
      chat_id: chatId,
      evt: { t: 'stopped', chat_id: chatId },
      from: String(req.headers['x-kh-client'] || ''),
    });
  } catch (e) { /* 广播失败不影响停止 */ }
  ok(res, { stopped: true }, '已停止');
}));



router.get('/sidebar/threads', wrap((req, res) => {
  ok(res, sidebar.listThreads());
}));

router.get('/sidebar/thread', wrap((req, res) => {
  const d = sidebar.threadWithMessages(req.query?.id);
  if (d.error) return fail(res, 404, d.error);
  ok(res, d);
}));

router.post('/sidebar/thread', wrap((req, res) => {
  const r = sidebar.createThread({
    title: req.body?.title, cwd: req.body?.cwd, modelRowId: req.body?.model_row_id,
  });
  ok(res, r);
}));

router.post('/sidebar/thread/rename', wrap((req, res) => {
  const r = sidebar.renameThread(req.body?.id, req.body?.title);
  if (r.error) return fail(res, 400, r.error);
  ok(res, null, '已改名');
}));

router.post('/sidebar/thread/delete', wrap((req, res) => {
  const r = sidebar.deleteThread(req.body?.id);
  if (r.error) return fail(res, 400, r.error);
  ok(res, null, '已删除');
}));

// 提问：SSE 流式。客户端断开（关面板 / 点停止）即 abort 这一轮。
router.post('/sidebar/chat', (req, res) => {
  const content = String(req.body?.content || '');
  const threadId = parseInt(req.body?.thread_id) || 0;
  const modelRowId = parseInt(req.body?.model_row_id);
  const cwd = typeof req.body?.cwd === 'string' ? req.body.cwd.trim() : '';
  if (!content.trim()) return fail(res, 400, '问题不能为空');
  if (cwd) {
    try {
      if (!fs.statSync(cwd).isDirectory()) return fail(res, 400, `不是目录：${cwd}`);
    } catch (e) { return fail(res, 400, `工作目录不存在或不可访问：${cwd}`); }
  }

  const controller = new AbortController();
  res.on('close', () => { try { controller.abort(); } catch (e) { /* 已结束 */ } });
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  const send = (obj) => {
    try {
      res.write(`data: ${JSON.stringify(obj)}\n\n`);
      if (typeof res.flush === 'function') res.flush();
    } catch (e) { /* 客户端已断开 */ }
  };

  (async () => {
    try {
      await sidebar.runTurn({
        threadId, content, cwd,
        model: Number.isInteger(modelRowId) && modelRowId > 0 ? modelRowId : undefined,
        onEvent: send, signal: controller.signal,
      });
    } catch (e) {
      send({ t: 'error', message: String(e?.message || e).substring(0, 300) });
    } finally {
      res.end();
    }
  })();
});


// 按行计算两文本差异,输出与 opencode 编辑块一致的展示结构:
// 每行带 1 起始行号(最终文件中的序号)。删除行显示其变更位置的行号,新增/上下文行
// 依次递增(一增一删同号计)。随后把变化的连续行聚合成 hunks,每个 hunk 带上、下各
// 4 行上下文;相距超过 8 行的两个 hunk 不会共享上下文,块间以 gap 标记(……更多行)省略。
function computeUnifiedDiff(oldText, newText) {
  const aRaw = (oldText || '').split('\n');
  const bRaw = (newText || '').split('\n');

  // 公共前后缀修剪:edit_file 是局部替换,修剪后 LCS 规模骤减,同时规避大文件 O(n*m) 内存膨胀
  let start = 0;
  while (start < aRaw.length && start < bRaw.length && aRaw[start] === bRaw[start]) start++;
  let endA = aRaw.length, endB = bRaw.length;
  while (endA > start && endB > start && aRaw[endA - 1] === bRaw[endB - 1]) { endA--; endB--; }
  const a = aRaw.slice(start, endA), b = bRaw.slice(start, endB);
  const n = a.length, m = b.length;

  const ops = []; // {t:'ctx'|'add'|'del', text:string},行号统一在下一步分配
  for (let k = 0; k < start; k++) ops.push({ t: 'ctx', text: aRaw[k] });
  if (n * m > 4 * 1024 * 1024) {
    // 修剪后仍过大(如整文件重写且无公共行):退化为整块删除+新增,不再做 LCS
    for (let i = 0; i < n; i++) ops.push({ t: 'del', text: a[i] });
    for (let j = 0; j < m; j++) ops.push({ t: 'add', text: b[j] });
  } else if (n > 0 || m > 0) {
    const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    // 从头追踪得到有序操作序列;优先删后增,保证"5- / 5+"同号成对
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (a[i] === b[j]) { ops.push({ t: 'ctx', text: a[i] }); i++; j++; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) { ops.push({ t: 'del', text: a[i] }); i++; }
      else { ops.push({ t: 'add', text: b[j] }); j++; }
    }
    while (i < n) { ops.push({ t: 'del', text: a[i] }); i++; }
    while (j < m) { ops.push({ t: 'add', text: b[j] }); j++; }
  }
  for (let k = endA; k < aRaw.length; k++) ops.push({ t: 'ctx', text: aRaw[k] });

  // 分配行号:ctx/add 占用新文件行号依次递增;del 不递增,与紧随的新增行同号
  let curNew = 1;
  for (const op of ops) { op.new = curNew; if (op.t !== 'del') curNew++; }

  // 聚合成变化块:间隔 ≤8 行上下文的连续变化合并为一个 hunk(否则上下文会重叠重复),
  // 超过 8 行间隔的拆分展示,块间以 gapBefore 标记中间有省略行
  const changes = [];
  ops.forEach((op, idx) => { if (op.t !== 'ctx') changes.push(idx); });
  const groups = [];
  let gs = -1, prev = -1;
  for (const idx of changes) {
    if (gs === -1) gs = idx;
    else if (idx - prev - 1 > 8) { groups.push([gs, prev]); gs = idx; }
    prev = idx;
  }
  if (gs !== -1) groups.push([gs, prev]);

  const segments = [];
  groups.forEach(([from, to], g) => {
    const before = [];
    for (let p = from - 1, up = 0; p >= 0 && ops[p].t === 'ctx' && up < 4; p--, up++) before.unshift(ops[p]);
    const after = [];
    for (let q = to + 1, dn = 0; q < ops.length && ops[q].t === 'ctx' && dn < 4; q++, dn++) after.push(ops[q]);
    segments.push({ before, change: ops.slice(from, to + 1), after, gapBefore: g > 0 });
  });
  return segments;
}

// 文件 diff 展示数据:展平成 [{kind:'ctx'|'add'|'del'|'gap', line, text}] 列表,
// gap 行(……更多行)表示两个 hunk 之间被省略的未变更内容
function buildFileDiff(oldText, newText) {
  const out = [];
  for (const s of computeUnifiedDiff(oldText, newText)) {
    if (s.gapBefore) out.push({ kind: 'gap', line: null, text: '……更多行' });
    for (const l of s.before) out.push({ kind: 'ctx', line: l.new, text: l.text });
    // 合并 hunk 内部夹带的未变行同样是 ctx,按其实际类型映射,不得误标为 add
    for (const l of s.change) out.push({ kind: l.t, line: l.new, text: l.text });
    for (const l of s.after) out.push({ kind: 'ctx', line: l.new, text: l.text });
  }
  return out;
}

// 新建文件:整体作为 add 展示;超长文件截断为头尾各 300 行,中间以 gap 标记省略
/**
 * 审批框的「审阅」数据（#214）：批准之前先看清它到底要干什么。
 * 参数在这一步已经完整（我们是等参数生成完才弹审批，不做流式提前审批），
 * 所以能算出真 diff —— 不猜、不只显示原文。
 * 返回 null 表示这个工具没什么可预览的，前端退回展示参数本身。
 */
async function buildApprovalPreview(name, args, cwd) {
  const abs = (raw) => { try { return resolveInCwd(cwd, raw ?? ''); } catch (e) { return ''; } };
  const readOld = async (p) => {
    try {
      const buf = await fsp.readFile(p);
      if (buf.length > 1024 * 1024) return { tooBig: buf.length };
      return { text: decodeTextSmart(buf) };
    } catch (e) { return { missing: e.code === 'ENOENT' }; }
  };
  const cap = (rows) => (rows.length > 600 ? { rows: rows.slice(0, 600), truncated: true } : { rows, truncated: false });

  if (name === 'write_file') {
    const p = abs(args?.path);
    const content = String(args?.content ?? '');
    const old = await readOld(p);
    if (old.missing) { const d = cap(buildNewFileDiff(content)); return { kind: 'diff', path: p, isNew: true, added: d.rows.length, diff: d.rows, truncated: d.truncated }; }
    if (old.tooBig) return { kind: 'note', path: p, note: `目标文件 ${Math.round(old.tooBig / 1024)}KB 太大，没法先算 diff；批准后仍会执行` };
    const d = cap(buildFileDiff(old.text, content));
    return { kind: 'diff', path: p, isNew: false, sizeBefore: old.text.length, added: d.rows.filter(r => r.kind === 'add').length, removed: d.rows.filter(r => r.kind === 'del').length, diff: d.rows, truncated: d.truncated };
  }
  if (name === 'edit_file') {
    const p = abs(args?.path);
    const oldText = String(args?.old_text ?? '');
    const newText = String(args?.new_text ?? '');
    const old = await readOld(p);
    if (old.missing) return { kind: 'note', path: p, note: '目标文件不存在，edit_file 这次会失败（要新建请让模型改用 write_file）' };
    if (old.tooBig) return { kind: 'note', path: p, note: `目标文件 ${Math.round(old.tooBig / 1024)}KB 太大，不预览` };
    let n = 0;
    for (let i = old.text.indexOf(oldText); i >= 0; i = old.text.indexOf(oldText, i + oldText.length)) { n += 1; if (n > 2) break; }
    const will = n === 1 ? 'ok' : (n === 0 ? 'nomatch' : 'many');
    const next = will === 'ok' ? old.text.replace(oldText, newText) : old.text;
    const d = cap(buildFileDiff(old.text, next));
    return {
      kind: 'diff', path: p, isNew: false, applies: will,
      note: will === 'nomatch' ? '注意：现在文件里找不到这段原文，批准了也会失败（模型大概是在凭印象改）'
        : will === 'many' ? '注意：这段原文在文件里出现多次，edit_file 要求唯一匹配，会失败' : '',
      added: d.rows.filter(r => r.kind === 'add').length, removed: d.rows.filter(r => r.kind === 'del').length,
      diff: d.rows, truncated: d.truncated,
    };
  }
  if (name === 'delete_file' || name === 'delete_dir') {
    const p = abs(args?.path);
    let info = null;
    try { const st = await fsp.stat(p); info = st.isDirectory() ? { dir: true } : { dir: false, size: st.size }; } catch (e) { /* 不存在就说不存在 */ }
    return {
      kind: 'danger', path: p, isDir: !!(info && info.dir), size: info && info.size,
      note: !info ? '这个路径现在不存在（批准了也会失败）'
        : (info.dir ? '目标是一个目录，连同里面的文件一起没' : `目标是一个 ${Math.round((info.size || 0) / 1024)}KB 的文件`),
    };
  }
  if (name === 'rename_file') {
    return { kind: 'rename', from: abs(args?.path), to: abs(args?.new_path || args?.to) };
  }
  if (name === 'run_command' || name === 'run_background') {
    const cmd = String(args?.command || '');
    let paths = [];
    try { paths = perms.extractPaths(cmd); } catch (e) { paths = []; }
    return { kind: 'command', command: cmd, cwd, shell: getShellSetting(), paths };
  }
  return null;
}

function buildNewFileDiff(content) {
  const lines = (content || '').split('\n');
  const out = lines.map((text, i) => ({ kind: 'add', line: i + 1, text }));
  if (out.length > 600) {
    return [...out.slice(0, 300), { kind: 'gap', line: null, text: '……更多行' }, ...out.slice(-300)];
  }
  return out;
}

const fsp = fs.promises;

// ---------- Tool Call 参数严格校验（模型常捏造参数名/产出非法 JSON） ----------
// 轻量 JSON 修复：去尾逗号、全角引号/冒号/逗号、包裹非 JSON 输出
function repairJson(raw) {
  let s = String(raw || '').trim();
  // 剥离 markdown 代码围栏与前后缀文本，取首个 {...} 或 [...] 块
  const m = s.match(/[[{][\s\S]*[\]}]/);
  if (m) s = m[0];
  s = s.replace(/[，]/g, ',').replace(/[：]/g, ':').replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
  s = s.replace(/,\s*([}\]])/g, '$1');
  return s;
}

// 内置 + 已启用的扩展工具（外部 API 接口 / 后台任务 / 记忆 / ask_user）的参数 schema
// planOn：Plan 模式的三个计划工具只有会话开了 Plan 才挂载（这是能力开关）。
// 参数校验那一层不看它，plan 的 schema 恒在（见 validateToolArgs）—— 校验是安全网，
// 不该因为会话没开 Plan 就把自己那三个工具的参数说明也一起摘掉。
function allToolSchemas(planOn) {
  return { ...TOOL_SCHEMAS, ...toolgate.schemas(), ...(planOn ? plantools.PLAN_SCHEMAS : {}) };
}

// 本次请求实际可用的工具清单（扩展工具按设置里的开关动态挂载，改完不用重启）
function activeAgentTools(planOn) {
  return AGENT_TOOLS.concat(toolgate.definitions()).concat(planOn ? plantools.PLAN_TOOLS : []);
}

// Completion only: exposing a name does not change tool availability or approval.
router.get('/mentions/tools', wrap((req, res) => {
  const tools = activeAgentTools(req.query.plan === '1');
  ok(res, [...new Set(tools.map(t => t.function?.name).filter(Boolean))]);
}));

// 会话候选只读标题与 UUID，不在输入时读取聊天内容。
router.get('/mentions/sessions', wrap((req, res) => {
  const wanted = req.query.chat_id;
  const id = entityId(db, 'ai_chats', wanted);
  const own = id && db.prepare('SELECT id, cwd FROM ai_chats WHERE id = ? AND user_id = 1').get(id);
  if (wanted && !own) return fail(res, 404, '当前会话不存在');
  ok(res, sessionRefs.listSessionReferences(db, { query: req.query.q, chatId: own?.id, cwd: own?.cwd || req.query.cwd }));
}));

// ---------- 工具能力地图（每轮随开关状态现算） ----------
// 目标：别让模型「知道有这个工具，但关键时刻想不到调用」。上面那段手写的「使用工具的规则」
// 只讲得到文件/命令/记忆这几个常用的，外部接口、文本工具、MCP 那一大片只出现在 tools 表里，
// 弱一点的模型根本不会去翻。这里把本轮**真要发出去的那份工具表**压成一张分组一览塞进 system。
// 数据源就是 activeAgentTools(planMode)，所以这张图永远和实际能力一致 —— 不手写第二份清单（那份必腐烂）。
// 开关：settings.tool_capability_map（默认开；关掉就退回只有 rules 那段）。
function capabilityHint(text, max) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  const first = s.split(/[。；;（(，,、]/)[0] || s;
  return first.length > max ? first.slice(0, max) + '…' : first;
}

function capabilityMapOn() {
  try {
    const v = db.prepare("SELECT value FROM settings WHERE key = 'tool_capability_map'").get()?.value;
    return v === undefined || v === null || v === '' ? true : v === '1';   // 默认开
  } catch (e) { return true; }
}

function buildCapabilityMap(planOn) {
  const live = activeAgentTools(planOn).map(t => (t && t.function && t.function.name) || '').filter(Boolean);
  if (!live.length) return '';
  const gate = new Map(toolgate.listForUi().map(x => [x.name, x]));
  const builtinDesc = new Map(AGENT_TOOLS.map(t => [t.function.name, t.function.description]));
  const buckets = new Map();
  for (const n of live) {
    const g = gate.get(n);
    const cat = g ? (g.category || (g.kind === 'mcp' ? 'MCP' : '扩展接口')) : '内置';
    const hint = g ? capabilityHint(g.label || g.description, 12) : capabilityHint(builtinDesc.get(n), 14);
    if (!buckets.has(cat)) buckets.set(cat, []);
    buckets.get(cat).push(hint ? `${n}(${hint})` : n);
  }
  const lines = [...buckets.entries()].map(([cat, arr]) => `· ${cat}：${arr.join(' ')}`);
  return `可用工具一览（本轮共 ${live.length} 个，随设置里的开关实时变化）。动手前先扫一眼，不要默认只有 read_file/run_command 这几个：\n${lines.join('\n')}`;
}

// 上游要求 assistant.tool_calls[].arguments 必须是合法 JSON 字符串。
// 模型输出被截断或吐空时 rawArgs 可能是残缺片段（如 `{"path":"foo`），
// 原样回喂会让下一个请求整包被拒成 400「Assistant tool call arguments must be valid JSON」，
// 本轮彻底走不动。所以进上游消息前先修复，修不好退化成 {} —— 参数缺失另有
// validateToolArgs 那条路径负责把可行动的提示回喂给模型。
function safeArgsJson(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return '{}';
  try {
    const o = JSON.parse(s);
    return (o && typeof o === 'object' && !Array.isArray(o)) ? s : '{}';
  } catch (e) { /* 继续尝试修复 */ }
  try {
    const o = JSON.parse(repairJson(s));
    return (o && typeof o === 'object' && !Array.isArray(o)) ? JSON.stringify(o) : '{}';
  } catch (e) { return '{}'; }
}

// 就地修掉上游消息里所有非法的 tool_call 参数，返回改动条数。
// 用于「已经发出去过坏参数、上游开始持续 400」时的自愈重试。
function sanitizeUpstreamToolCalls(list) {
  let fixed = 0;
  for (const m of list) {
    if (!m || m.role !== 'assistant' || !Array.isArray(m.tool_calls)) continue;
    for (const c of m.tool_calls) {
      const raw = c?.function?.arguments;
      const ok = safeArgsJson(raw);
      if (ok !== raw) {
        if (!c.function) c.function = { name: c?.function?.name || '', arguments: ok };
        else c.function.arguments = ok;
        fixed++;
      }
    }
  }
  return fixed;
}

// 上游因「工具调用参数不是合法 JSON」而拒绝整个请求的特征
function isToolArgsError(status, body) {
  return status === 400 && /arguments must be valid JSON|tool call.*arguments|invalid json.*arguments/i.test(String(body || ''));
}

/**
 * 上游以「输入太长」拒绝整包。各家措辞不一但都带长度语义；判得太宽会把普通 400 当溢出治，
 * 所以只认明确的 context/length/token 组合词。
 *
 * 免费层/配额型的 prompt 上限也算这一类（他实测撞到的 orcarouter 就是这种）：
 * 「This prompt is longer than the free tier allows」既没写 context 也没写 too long，
 * 老正则认不出来 → 直接罢工。他的口径是「宁多不少，先把这一包裁小压一遍再发，别把错误丢给用户」。
 */
function isContextLengthError(status, body) {
  const s = Number(status);
  if (s !== 400 && s !== 413 && s !== 500 && s !== 502) return false;
  const t = String(body || '');
  // 免费层单请求 prompt 上限：code/reason 里带 prompt_cap 的，或正文明说 prompt 比允许的长
  if (/err_free_prompt_cap|prompt[_ ]cap|prompt is (?:too long|longer than|over)|longer than the free tier/i.test(t)) return true;
  return /context[_ ]length|maximum context|context window|input (length|tokens)|too many tokens|exceed\w{0,3}\s.{0,24}(context|token|length)|range of (input|context) length/i.test(t);
}

/**
 * 「整包被掐断」与「上游在 200 的流里下发临时错误」：这两种都不是请求本身有问题，
 * 原样重发一次基本就好 —— 他报的现象正是「刷新一下又能继续了」。
 * 典型形状：undici 复用了一条 keep-alive 连接，而服务端已经半关它，于是正文读一半报
 * `TypeError: terminated` / ECONNRESET；以及流里下发 "Unable to process your request right now"、
 * "Upstream stream terminated unexpectedly before completion" 这类网关话术。
 * 判据必须和「这一个字都还没吐出来」配套用：吐过字再整发重发就是重复刷屏，那种走续写。
 */
function isStreamDropError(e) {
  const c = (e && e.cause) || {};
  const s = `${(e && e.message) || ''} ${c.code || ''} ${c.message || ''}`;
  return /terminated|ECONNRESET|ECONNREFUSED|socket hang up|UND_ERR_SOCKET|UND_ERR_CONNECT|other side closed|Premature close|network/i.test(s);
}
function isTransientUpstreamChunk(e) {
  if (!e || !e.__khUpstream) return false;
  return /unable to process|try again|later|temporar|overload|rate limit|upstream stream terminated|invalid request|bad gateway|service unavailable|no_available_workers/i.test(String(e.message || ''));
}

/**
 * 「半死的复用连接」：连接级、请求一个字节都没发出去（undici 从池里拿了一条对面已经关掉的
 * keep-alive socket）。fetchUpstream 里只重试这一类，不含 ECONNREFUSED / DNS 失败 ——
 * 那种是真连不上，重试 16 次只会把「模型池换下一个」拖成几分钟的白等。
 */
function isHalfDeadSocket(e) {
  const c = (e && e.cause) || {};
  const s = `${(e && e.message) || ''} ${c.code || ''} ${c.message || ''}`;
  return /ECONNRESET|ECONNABORTED|socket hang up|UND_ERR_SOCKET|other side closed|Premature close|EPIPE/i.test(s);
}

// 上游请求超时后的重试次数（设置项 upstream_timeout_retry_max，默认 8；0 = 不重试）
function upstreamTimeoutRetryMax() {
  const n = parseInt(db.prepare("SELECT value FROM settings WHERE key = 'upstream_timeout_retry_max'").get()?.value);
  return Number.isInteger(n) && n >= 0 ? n : 8;
}

/**
 * 是不是「上游请求超时」这一类错误。
 * undici 的超时会抛 UND_ERR_CONNECT_TIMEOUT / UND_ERR_HEADERS_TIMEOUT / UND_ERR_BODY_TIMEOUT，
 * AbortSignal.timeout 抛 TimeoutError，代理链路上还会见到 ETIMEDOUT / "socket timed out"。
 * ECONNREFUSED / DNS 失败不算超时（那是连不上，退直连或换模型才有意义）。
 */
function isUpstreamTimeout(e) {
  const c = (e && e.cause) || {};
  const s = ((e && e.name) || '') + ' ' + ((e && e.message) || '') + ' ' + (c.code || '') + ' ' + (c.message || '');
  return /TimeoutError|UND_ERR_(CONNECT|HEADERS|BODY)_TIMEOUT|ETIMEDOUT|timed?\s*out/i.test(s);
}

// 上游不可用的重试上限（网关状态码与流内断流共用这一把尺）；和 429 的 rl_retry_max 各算各的
function gwRetryMax() {
  const n = parseInt(db.prepare("SELECT value FROM settings WHERE key = 'gw_retry_max'").get()?.value);
  return Number.isInteger(n) && n >= 0 ? n : 8;
}

/**
 * 整包被判超长时，就地裁**这次要发出去**的消息序列 —— 库里一条都不删。
 * 从尾部往前圈出约两倍需求的区间，把其中最占体积的几条换成一句省略占位（先 tool 结果、再长正文），
 * 因为溢出几乎总是工具返回值撑的，丢最肥的几条最省、也最少破坏语义。
 * 三条红线：system（index 0）与最后一条永远留；带 tool_calls 的 assistant 和它的 tool 回执**只许缩不许删** ——
 * 少一条配对，上游会用另一个 400 把整包再拒一次，症状和原错误一模一样。
 */
function shedTailForOverflow(msgs, tools, ratio = 0.2) {
  const sizeOf = (m) => (
    estimateTokens(typeof m.content === 'string' ? m.content : JSON.stringify(m.content || ''))
    + (m.tool_calls ? estimateTokens(JSON.stringify(m.tool_calls)) : 0)
  );
  const total = packageTokens(msgs, tools);
  const need = Math.ceil(total * ratio);
  const PLACE = '（这一段因超出上游长度限制被省略了。本地记录没有删——如果你还需要它，请重新用对应工具读一次）';
  const cands = [];
  let span = 0;
  // 最后一条一般要留（那是用户刚说的、或模型正要往下接的）。但如果它就是那条肥得压不动的工具回执，
  // 超长正是它撑的 —— 这里只许「换成占位」不许「删掉」，tool_call_id 与配对都还在，上游不会因此另抛一个 400。
  const lastIdx = msgs.length - 1;
  const startIdx = msgs[lastIdx] && msgs[lastIdx].role === 'tool' ? lastIdx : lastIdx - 1;
  for (let i = startIdx; i >= 1; i--) {
    cands.push(i);
    span += sizeOf(msgs[i]);
    if (span >= need * 2) break;
  }
  cands.sort((a, b) => sizeOf(msgs[b]) - sizeOf(msgs[a]));
  let shed = 0;
  let touched = 0;
  for (const i of cands) {
    if (shed >= need) break;
    const m = msgs[i];
    const before = sizeOf(m);
    if (before < 64) continue;          // 短句省不出什么，替换它只是白丢信息
    if (Array.isArray(m.content)) m.content = [{ type: 'text', text: PLACE }];
    else m.content = PLACE;
    shed += Math.max(0, before - sizeOf(m));
    touched += 1;
  }
  return { shed, touched, total, need };
}

// 返回 null = 通过；返回 string = 给 AI 的校验错误（作为 tool_result 触发反思重试）
function validateToolArgs(name, args) {
  const schema = { ...allToolSchemas(), ...plantools.PLAN_SCHEMAS }[resolveToolName(name)];
  if (!schema) return null;
  const errs = [];
  for (const [key, rule] of Object.entries(schema)) {
    const v = args?.[key];
    if (v === undefined || v === null || v === '') {
      if (rule.required) errs.push(`缺少必填参数 "${key}"（${rule.desc}）`);
      continue;
    }
    if (rule.type === 'string' && typeof v !== 'string') errs.push(`参数 "${key}" 应为字符串，实际为 ${typeof v}`);
  }
  if (errs.length) {
    const expected = Object.entries(schema).map(([k, r]) => `"${k}"${r.required ? '(必填)' : '(可选)'}: ${r.desc}`).join(', ');
    return `参数校验失败：${errs.join('；')}。工具 ${name} 的正确参数：${expected}。请修正后重试。`;
  }
  return null;
}

// 错误分类：是否 AI 无能为力（不允许反复重试浪费 token）
function isFatalToolError(name, args, errText) {
  const e = String(errText || '');
  return /ENOENT|EACCES|EPERM|不存在|没有写权限|权限|not found|no such file|is not a directory|Access is denied|拒绝访问/i.test(e);
}

const privatepaths = require('../utils/privatepaths');

// 路径安全防护（跨平台，文件类工具在执行前统一调用）：
// 1) KHarness 自己的运行数据（主库/日志/截图/撤销快照）对模型隐身，批准也不会放开（utils/privatepaths.js）
// 2) 项目会话硬边界：目标真实路径必须位于项目根内（符号链接/junction 解析后也不得逃逸，bypass 不越过）
// 3) 自由会话：表面路径在工作目录内、但真实路径经链接逃出 → 拒绝并提示（防止链接攻击绕过审批）
// 返回 null = 放行；{ error } = 拒绝（作为 tool_result 返回给 AI 反思修正）
async function guardTargetPath(raw, cwd, projectRoot, chatId) {
  const p = resolveInCwd(cwd, raw ?? '.');
  let real = null;
  try {
    real = await fsp.realpath(p);
  } catch (e) {
    if (e.code !== 'ENOENT') return { error: `路径不可访问：${p}（${e.message}）` };
    // 目标不存在（新建文件场景）：逐级向上找最近存在的祖先目录，以其真实路径为基拼接
    let anc = path.dirname(p);
    let ancReal = null;
    for (;;) {
      try { ancReal = await fsp.realpath(anc); break; } catch (e2) {
        if (e2.code !== 'ENOENT') return { error: `路径不可访问：${p}（${e2.message}）` };
        const next = path.dirname(anc);
        if (next === anc) return { error: `路径不可解析：${p}` };
        anc = next;
      }
    }
    real = path.join(ancReal, path.relative(anc, p));
  }

  // 自己的数据先挡：这里用解析过链接的真实路径，所以「把 kh.db 做成符号链接到项目里」也照样挡得住
  const priv = privatepaths.guardPrivatePath(real, { chatId });
  if (priv) return { error: priv };

  // FULL-SEND：下面的项目根/工作目录边界一并跳过（越级访问系统关键位置是他给这一档定的用途）。
  // 上面的隐身墙不动 —— 那一堵护的是主库里的真实密钥，不属于审批面。
  if (isFullSend(chatId)) return null;

  if (projectRoot) {
    let rootReal = null;
    try { rootReal = await fsp.realpath(path.resolve(projectRoot)); } catch (e) {
      return { error: `项目根目录不可访问：${projectRoot}` };
    }
    if (!insideRoot(real, rootReal)) {
      return { error: `访问被拒绝：项目会话只能操作项目目录内的路径。目标 ${p} 实际指向 ${real}，位于项目根 ${projectRoot} 之外（注意：不得通过符号链接或 .. 越出项目）。请改用项目内的路径。` };
    }
    return null;
  }

  // 自由会话：表面路径在 cwd 内但真实位置逃出 cwd → 链接攻击提示
  const surfIn = insideRoot(p, cwd);
  let cwdReal = cwd;
  try { cwdReal = await fsp.realpath(cwd); } catch (e) { /* cwd 不可解析时退回表面路径 */ }
  if (surfIn && !insideRoot(real, cwdReal)) {
    return { error: `目标路径是指向工作目录之外的符号链接（${p} → ${real}）。已被安全策略拦截；如确需访问该位置请使用绝对路径并让用户确认。` };
  }
  return null;
}

// 递归搜索/查找时跳过的目录（依赖产物与版本库等）
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'out', '.next', '.venv', 'venv', '__pycache__', '.idea', '.vscode', '.kh-undo', '.pytest_cache', '.turbo', '.parcel-cache', 'coverage']);

// 通配符转正则：** 跨目录、* 单段内任意、? 单字符、{a,b} 多选一；其余字符按字面匹配
function globToRx(pat) {
  const conv = (seg) => String(seg)
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '\u0001')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]')
    .replace(/\u0001/g, '.*');
  let re = '';
  let i = 0;
  while (i < pat.length) {
    if (pat.startsWith('**/', i)) { re += '(?:.*/)?'; i += 3; continue; }
    if (pat.startsWith('**', i)) { re += '.*'; i += 2; continue; }
    if (pat[i] === '{') {
      const end = pat.indexOf('}', i + 1);
      if (end === -1) { re += conv(pat[i]); i++; continue; }
      re += '(?:' + pat.slice(i + 1, end).split(',').map(conv).join('|') + ')';
      i = end + 1;
      continue;
    }
    re += conv(pat[i]);
    i++;
  }
  return new RegExp('^' + re + '$', 'i');
}

// 模糊匹配（服务端）：子序列 + 编辑距离容错，用于搜索/检索的容错
function fuzzyMatchServer(haystack, needle) {
  if (!needle) return true;
  const t = String(haystack).toLowerCase();
  const q = String(needle).toLowerCase().trim();
  if (!q) return true;
  if (t.includes(q)) return true;
  let ti = 0, qi = 0;
  while (ti < t.length && qi < q.length) { if (t[ti] === q[qi]) qi++; ti++; }
  if (qi === q.length) return true;
  if (q.length <= 8) {
    const words = t.split(/[\s\-_\/\.]+/);
    for (const w of words) {
      if (levenshteinServer(w, q) <= 1) return true;
      if (q.length >= 4 && levenshteinServer(w, q) <= 2) return true;
    }
  }
  return false;
}
function levenshteinServer(a, b) {
  const m = a.length, n = b.length;
  if (Math.abs(m - n) > 2) return 3;
  const dp = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
}

// 远程执行层要用到本文件的差异算法与超时设置，注入而不是复制一份，避免两份实现漂移
remoteexec.setHost({ buildFileDiff, buildNewFileDiff, decodeTextSmart, getCmdTimeoutMs });

/** 这个会话属于哪台远程主机（null = 本机）。提示词与 execTool 都要用，收在一处查。 */
function remoteHostFor(chatId) {
  if (!chatId) return null;
  const rid = db.prepare('SELECT remote_id FROM ai_chats WHERE id = ?').get(chatId)?.remote_id;
  if (!rid) return null;
  return db.prepare('SELECT * FROM ai_remote_hosts WHERE id = ?').get(rid) || null;
}

/**
 * 一个工具允许的参数键（白名单）：内置工具取 TOOL_SCHEMAS，MCP/扩展工具取它们的 nativeSchema。
 * 拿不到 schema 时返回 null（表示「不认识这个工具」，不做过滤）。
 */
function allowedArgKeys(name) {
  const b = AGENT_TOOLS.find((t) => t.function.name === name);
  if (b) return new Set(Object.keys((b.function.parameters && b.function.parameters.properties) || {}));
  try {
    const t = toolgate.registry.get(name);
    if (t && t.nativeSchema && t.nativeSchema.properties) return new Set(Object.keys(t.nativeSchema.properties));
  } catch (e) { /* 没注册过就算了 */ }
  return null;
}

/* 工具执行看门狗（2026-12-15）：之前所有调用点都是直接 await execTool —— 任何一条工具
 * 底层不 settle（第三方 MCP / 外部接口的 socket 半死、某个 await 卡在系统调用里……），
 * AI 就永远停在「工具调用后等返回值」那一步，界面上那张工具卡一直转圈。
 * 这里给每一条工具回执加一个硬上限：到点就把它当成「这一发失败」回喂给模型，
 * 让模型能换方案或告诉用户，而不是整轮干等。
 *   · run_command 自己就有 cmd_timeout_seconds（用户可以显式设 0 = 不限）→ 不重复设上限
 *   · ask_user / agent_wait / wait_subagent 是「等人 / 等子智能体」的等待型工具，有各自的放行口
 *     （用户作答 / 实测结束），不能拿一个钟把它们掐掉
 *   · 其余一律 300 秒：远远超过最慢的合法执行（web_fetch 20s、MCP 120s、外部接口 20s），
 *     正常流程永远碰不到它，只兜「真的挂死了」
 *   · 任何异常都转成 { error } 回执，别让一个 throw 把整轮打断（并发快道里还会连坐整批） */
const TOOL_WATCHDOG_MS = 300 * 1000;
const TOOL_NO_WATCHDOG = new Set(['run_command', 'ask_user', 'agent_wait', 'wait_subagent']);

async function execTool(...a) {
  const nm = resolveToolName(a[0]);
  const call = Promise.resolve().then(() => execToolInner(...a))
    .catch((e) => ({ error: nm + ' 执行异常：' + String((e && e.message) || e).substring(0, 300) }));
  if (TOOL_NO_WATCHDOG.has(nm)) return call;
  let timer = null;
  const timeup = new Promise((resolve) => {
    timer = setTimeout(() => resolve({
      error: nm + ' 执行超过 ' + Math.round(TOOL_WATCHDOG_MS / 1000) + ' 秒仍未返回，已放弃等待本次调用。' +
        '不要原样重试；改用其它方式完成，或改用后台任务（run_background）再查 background_status。'
    }), TOOL_WATCHDOG_MS);
  });
  try {
    return await Promise.race([call, timeup]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function execToolInner(rawName, args, cwd, holder = { child: null }, projectRoot = null, readonlyMode = false, approvalModeNow = 'default', chatId = null, ctx = {}) {
  // holder 传 null 会让 run_command 的收尾（holder.child = null）在子进程回调里抛
  // TypeError —— 那地方不在任何 promise 链上，整个服务进程会被未捕获异常带走。
  // 侧栏/托管这类嵌套调用方本来就常传 null，这里统一兜一层。
  if (!holder || typeof holder !== 'object') holder = { child: null };
  // 旧工具名兼容：模型沿用 search_files / find_files 时按新名执行（清单里只出新的 grep / glob）
  const name = resolveToolName(rawName);
  /* 按 schema 丢多余参数。
   *
   * 模型偶尔会自作主张多塞一个 `cwd`（或 `path` 给不需要路径的工具）—— 上游 function calling
   * 并不校验未知键，于是它会一路走到执行层，最后以「参数一行一个」的样子显示在卡片上，
   * 用户看到的是一个根本不存在的参数。这里按 schema 白名单过滤，并让模型知道丢了什么。 */
  let droppedArgs = [];
  try {
    if (args && typeof args === 'object' && !Array.isArray(args)) {
      const allowed = allowedArgKeys(name);
      if (allowed && allowed.size) {
        for (const k of Object.keys(args)) {
          if (allowed.has(k)) continue;
          droppedArgs.push(k);
          delete args[k];
        }
      }
    }
  } catch (e) { /* 过滤失败就按原样执行 */ }
  if (droppedArgs.length) {
    // 让日志里看得见「模型多传了什么」：这类参数用户会在卡片上看到，但工具根本不认
    console.error(`[execTool] ${name} 丢弃多余参数：${droppedArgs.join(', ')}`);
  }
  /* 防误杀 KHarness 本体（唯一执行口，比审批层更靠得住）：
   * 子智能体、文本协议、侧栏试跑、远程会话都从这里走，所以在这一层拦最彻底。
   * hard = 能明确定位到本进程（自己的 PID / 父 PID / 命令里带 kharness）→ 直接不执行；
   * soft = 按同名 exe 结束进程（node.exe 之类）→ 不在这里拦，交给审批层强制高危审批，
   *        因为那可能是用户真想清掉的同名进程，硬拒会误伤正常操作。 */
  {
    const sk = selfguard.inspectSelfKill(args && args.command);
    /* 主流程（runAgent）会在 ctx 里带 approveSoftSelfKill：那种情况 soft 交给上层弹高危审批。
       子智能体 / 侧栏试跑没有审批界面，同样命中就只能直接拒 —— 否则它们能把 KHarness 杀掉。 */
    if (sk && sk.level === 'soft' && !(ctx && ctx.approveSoftSelfKill)) {
      return {
        output: null,
        error: '已拒绝：' + sk.why + '。这个执行入口（子智能体/试跑）没有人工审批界面，不能执行可能结束 KHarness 的命令；'
          + '要清进程请用精确的 PID 或明确的进程名，并在主会话里执行（那里会弹审批让你确认）。',
        denied: true,
      };
    }
    if (sk && sk.level === 'hard') {
      return {
        output: null,
        error: '已拒绝：' + sk.why + '。KHarness 正在为当前对话服务，杀掉它会让你和用户同时失去这个会话。\n'
          + '要重启服务请让用户自己操作；要清理别的进程请用精确的 PID / 进程名（不要指向 KHarness 或 node/electron）。',
        denied: true,
      };
    }
  }
  // 只读模式：禁止一切修改/执行类工具，仅允许查看（read/list/grep/glob/web_fetch/load_skill 与只读扩展工具）
  // 内置浏览器同理：开页面/读结构算查看，点击/输入/按键算改动（可能提交表单），只读模式下拦掉
  const MUTATE_TOOLS = new Set(['run_command', 'run_background', 'write_file', 'edit_file', 'delete_file', 'delete_dir', 'create_dir', 'rename_file',
    'browser_click', 'browser_type', 'browser_press', 'browser_select', 'browser_lock', 'browser_unlock']);
  // Computer Use 的改动类动作并入只读模式禁用集（点击/输入/按键/滚动/关窗/启动/拖拽/激活）
  for (const n of cuse.CU_MUTATE) MUTATE_TOOLS.add(n);
  if (readonlyMode && MUTATE_TOOLS.has(name)) {
    return { error: '只读模式已开启：当前禁止修改文件、执行命令与启动后台任务（用户可通过界面 /mode read-only 关闭）。请仅使用查看类工具，或向用户说明需要写权限才能继续。' };
  }
  // 只读模式同样挡住「没自声明只读」的 MCP 工具：第三方能力无法证明自己不写文件
  if (readonlyMode) {
    const pol = toolgate.gatePolicy(name);
    if (pol.mcp && !pol.readOnly) {
      return { error: `只读模式已开启：MCP 工具 ${name} 未声明 readOnlyHint，无法确认它只做查看，已拒绝执行。请让用户关闭只读模式，或到设置页把它加入白名单。` };
    }
  }
  if (FILE_TARGET_TOOLS.has(name) && [args?.path, args?.new_path].some(paste.isReference)) {
    if (name !== 'read_file') return { error: '临时文档只允许 read_file。' };
    return pasteDocs.read(args.path, chatId, args.offset, args.limit);
  }
  // 远程会话：命令与文件类工具改走 SSH/SFTP 执行层（utils/remoteexec.js），
  // 路径边界、审批、只读门这些前置判断都已经在上面跑过了，两边规则一致。
  // 与文件系统无关的工具（web_fetch / 记忆 / 子智能体 / MCP / 内置浏览器）返回 undefined，继续走本地。
  // 注意：连接被删但会话还挂着 remote_id 时**必须报错**，不能退回本地执行 ——
  // 否则 /srv/app 这类远端路径会被 path.resolve 到本机盘符上真写文件。
  const remoteId = chatId ? db.prepare('SELECT remote_id FROM ai_chats WHERE id = ?').get(chatId)?.remote_id : null;
  if (remoteId) {
    const hostRow = db.prepare('SELECT * FROM ai_remote_hosts WHERE id = ?').get(remoteId);
    if (!hostRow) return { error: `这个会话属于远程连接（id=${remoteId}），但连接已被删除，无法执行 ${name}。请重新建立连接或改用本地会话。` };
    const r = await remoteexec.execRemoteTool(hostRow, name, args, cwd, { projectRoot, chatId, holder });
    if (r !== undefined) return r;
  }
  // 能识别到的数据库文件参数，即使在没有审批界面的入口也不能直接执行。
  if (name === 'run_command' || name === 'run_background') {
    for (const target of collectToolSubjects(name, args, cwd).paths) {
      if (privatepaths.isDatabasePath(target)) return { error: khDbRead.NO_APPROVAL, denied: true };
      const real = await fsp.realpath(target).catch(() => target);
      if (privatepaths.isDatabasePath(real)) return { error: khDbRead.NO_APPROVAL, denied: true };
    }
  }
  // 文件类工具：先过路径安全防护
  if (FILE_TARGET_TOOLS.has(name)) {
    const guard = await guardTargetPath(name === 'grep' || name === 'glob' ? (args?.path || '.') : args?.path, cwd, projectRoot, chatId);
    if (guard) return guard;
    if (name === 'rename_file' && (args?.new_path || args?.to)) {
      const dest = await guardTargetPath(args.new_path || args.to, cwd, projectRoot, chatId);
      if (dest) return dest;
    }
  }
  try {
    // Plan 模式的计划任务工具。不注册进 toolgate：它的开关是「这个会话开没开 Plan」，
    // 不是用户去设置页勾的那一格，挂进工具页只会多出一个永远勾不动的死项。
    if (plantools.PLAN_NAMES.has(name)) return await plantools.exec(name, args, { chatId, cwd });
    // 开关型扩展工具（外部 API 接口 + 后台任务/记忆/ask_user）：未启用时明确告知模型，避免它反复尝试
    if (toolgate.isGateTool(name)) return await toolgate.run(name, args, Object.assign({ chatId, cwd }, ctx));
    if (isManagementWrite(name, args)) {
      if (readonlyMode) return { error: '只读模式下不能执行此操作。' };
      if (!ctx[MANAGED_TURN]) return { error: '此操作只能由当前会话的 Agent 工具循环执行。' };
    }
    const scheduleOp = scheduledAction(name, args);
    if (Object.hasOwn(SCHEDULED_ACTIONS, name) || name === 'scheduled_task') {
      if (readonlyMode && isScheduledWrite(name, args)) return { error: '只读模式已开启：当前不能新建、修改或删除定时任务。' };
      if (isScheduledWrite(name, args) && !ctx[MANAGED_TURN]) return { error: '更改定时任务须由当前会话的 Agent 工具循环执行。' };
      return scheduledStore.execTool({ ...args, action: scheduleOp }, { chatId });
    }
    switch (name) {
      case 'skill_manage': {
        const result = skillStore.execute(args);
        return result.error ? { error: result.error } : { output: JSON.stringify(result, null, 2) };
      }
      case 'session-title': {
        const title = sanitizeText(String(args.title || '').replace(/\s+/g, ' '), 60);
        if (!title) return { error: '会话名称不能为空。' };
        const changed = db.prepare('UPDATE ai_chats SET title = ?, title_named = 1, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND title_named = 0').run(title, chatId);
        if (!changed.changes) return { error: '会话不存在或已有名称，不会覆盖现有名称。' };
        ctx[MANAGED_TURN].title(title);
        return { output: `本会话已命名：${title}` };
      }
      case 'session_read': {
        if (!chatId) return { error: '当前没有会话。' };
        try {
          const patterns = readSecretPatterns();
          const data = sessionRefs.readReferencedSessionContext(db, {
            chatId,
            session: args?.session || args?.uuid,
            rounds: args?.rounds,
            redact: text => redactSecrets(text, patterns),
          });
          return { output: JSON.stringify(data) };
        } catch (e) {
          if (!sessionRefs.isReferenceError(e)) throw e;
          return { error: e.message, ...(e.code === 'unauthorized' ? { denied: true } : {}) };
        }
      }
      case 'context_info': {
        if (!chatId) return { error: '当前没有会话。' };
        const usage = chatContextUsage(chatId);
        const w = resolveContextWindow(chatId);
        const threshold = compressThresholdPct();
        const line = w.limit ? resolveCompressLine(chatId, w.limit, threshold) : null;
        return { output: JSON.stringify({ used_tokens: usage.used, basis: usage.basis, window_tokens: w.limit,
          configured_window: w.configured, source: w.source, percent: w.limit ? usage.used / w.limit * 100 : null,
          threshold_percent: threshold, compression_line_tokens: line,
          at_or_above_line: line == null ? null : usage.used >= line }) };
      }
      case 'context_compress':
        return ctx[MANAGED_TURN].compress();
      case 'kh_db_read': {
        if (!ctx[APPROVED_DB_READ]) return { error: khDbRead.NO_APPROVAL, denied: true };
        return { output: JSON.stringify(khDbRead.readDatabase(args)) };
      }
      case 'run_command': {
        // 单次超时（设置项 cmd_timeout_seconds，0=不限）；到点杀进程树并回喂部分输出。
        // 用户也可点操作条上的「超时」按钮提前触发同一逻辑（holder.manualTimeout），会话不中断。
        return await runShellCommand(String(args.command || ''), cwd, holder, getCmdTimeoutMs());
      }
      case 'view_image': {
        const p = resolveInCwd(cwd, args.path || '');
        if (!/\.(png|jpe?g|webp|gif|bmp)$/i.test(p)) {
          return { error: `view_image 只吃图片文件（png/jpg/jpeg/webp/gif/bmp），你要看的是 ${path.basename(p)}。文本请用 read_file。` };
        }
        const st = await fsp.stat(p).catch(() => null);
        if (!st || !st.isFile()) return { error: `图片不存在或不是文件：${p}` };
        if (st.size > shotfeed.MAX_BYTES) {
          return { error: `图片 ${Math.round(st.size / 1024)}KB 超过单张 ${Math.round(shotfeed.MAX_BYTES / 1024 / 1024)}MB 上限，画面进不来。请让用户压缩一张小的，或说明看不了。` };
        }
        // image_trusted：这张图不在截图目录里，回喂那一层（shotfeed）需要允许读任意路径。
        // 越界审批与 KHarness 自身数据的墙都在上面挡过，这里只是不再按截图目录筛。
        return { output: `已把图片 ${p}（${Math.round(st.size / 1024)}KB）的画面交给你看`, path: p, image_file: p, image_trusted: true };
      }
      case 'read_file': {
        const p = resolveInCwd(cwd, args.path || '');
        const d = decodeTextSmart(await fsp.readFile(p));
        if (!d) return { output: '(空文件)' };
        /* 行号分页（第一百一十七轮）。
         *
         * 为什么必须有：工具结果入库时会被 pruner 裁掉中间那一段（ctxparts.pruneToolOutput），
         * 裁剪标记里写着「要那一段就带 offset/limit 重新取」。而 read_file 以前只能整份读 ——
         * 重读又会被裁到同一段，那几行物理上拿不到，模型只能反复试、或者放弃。
         * opencode 的 read 工具本来就有 offset/limit，这里补齐。
         *
         * 语义：offset = 起始行号（**1 起**，与编辑器/grep 的输出一致）；limit = 最多返回多少行。
         * 两个都不传 = 整份返回（老行为不变，裁剪交给 pruner）。 */
        const pageOffset = Number(args?.offset);
        const pageLimit = Number(args?.limit);
        const wantsPage = (Number.isFinite(pageOffset) && pageOffset > 0) || (Number.isFinite(pageLimit) && pageLimit > 0);
        if (!wantsPage) return { output: d || '(空文件)' };
        const lines = d.split('\n');
        if (Number.isFinite(pageOffset) && pageOffset > lines.length) {
          return { output: `(文件只到第 ${lines.length} 行，offset=${Math.floor(pageOffset)} 超出末尾)`, path: p };
        }
        const w = readFileWindow(d, pageOffset, pageLimit, path.basename(p));
        return { output: w.text, path: p };
      }
      case 'write_file': {
        const p = resolveInCwd(cwd, args.path || '');
        const content = String(args.content ?? '');
        let prev = null;
        try { prev = decodeTextSmart(await fsp.readFile(p)); } catch (e) {/* 不存在=新建 */}
        // 记录撤销快照（原始字节；覆盖/新建前的状态）
        const snap = await snapshotOf(p);
        const opId = recordUndo(p, { type: 'file', buf: snap.buf, existed: snap.existed }, chatId, `写入 ${path.basename(p)}`);
        await fsp.writeFile(p, content);
        const diff = prev === null ? buildNewFileDiff(content) : buildFileDiff(prev, content);
        return {
          output: `已${prev === null ? '创建' : '覆盖'} ${p}(${content.length} 字符)`,
          diff, path: p, new_file: prev === null, undo_id: opId
        };
      }
      case 'edit_file': {
        const p = resolveInCwd(cwd, args.path || '');
        const oldText = String(args.old_text ?? '');
        const newText = String(args.new_text ?? '');
        if (!oldText) return { error: 'edit_file:old_text 不能为空', path: p };
        let prev;
        try { prev = decodeTextSmart(await fsp.readFile(p)); }
        catch (e) { return { error: `edit_file:目标文件不存在:${p}`, path: p }; }
        // 换行符自适应：模型常把 CRLF 文件里的原文写成 LF，导致精确匹配失败
        let needle = oldText, replacement = newText, matched = prev.indexOf(needle);
        if (matched === -1 && /\r\n/.test(prev)) {
          const crlf = (s) => s.replace(/\r?\n/g, '\r\n');
          const lf = (s) => s.replace(/\r\n/g, '\n');
          if (prev.indexOf(crlf(oldText)) !== -1) { needle = crlf(oldText); replacement = crlf(newText); }
          else if (oldText.includes('\n') && prev.indexOf(lf(oldText)) !== -1) { needle = lf(oldText); replacement = lf(newText); }
          matched = prev.indexOf(needle);
        }
        if (matched === -1) {
          return { error: `edit_file:未找到要替换的原文(请先 read_file 确认内容一致)`, path: p };
        }
        if (prev.indexOf(needle, matched + needle.length) !== -1) {
          return { error: `edit_file:原文出现多次,匹配不唯一,未做任何修改,请用 read_file 确认并给出更长的唯一片段`, path: p };
        }
        const next = prev.slice(0, matched) + replacement + prev.slice(matched + needle.length);
        // 记录撤销快照（编辑前完整原始字节）
        const snap = await snapshotOf(p);
        const opId = recordUndo(p, { type: 'file', buf: snap.buf, existed: true }, chatId, `编辑 ${path.basename(p)}`);
        await fsp.writeFile(p, next);
        return {
          output: `已编辑 ${p}`,
          diff: buildFileDiff(prev, next),
          path: p,
          new_file: false,
          undo_id: opId
        };
      }
      case 'delete_file': {
        const p = resolveInCwd(cwd, args.path || '');
        const snap = await snapshotOf(p);
        if (!snap.existed) return { error: `delete_file:目标文件不存在:${p}`, path: p };
        if (snap.isDir) return { error: `delete_file:目标是目录(${p})，本工具只删除文件`, path: p };
        // 任何模式下都先记快照；严格模式必须入回收站，非严格模式直接删除但可用快照恢复
        const strict = approvalModeNow === 'strict';
        const opId = recordUndo(p, { type: 'delete', buf: snap.buf, existed: true, isDir: false }, chatId, `删除 ${path.basename(p)}`);
        let how = '已永久删除（可撤销恢复）';
        if (strict) {
          try { await deleteFileSafe(p, true); how = '已移入系统回收站（可撤销恢复）'; }
          catch (e) { return { error: `${e.message}`, path: p, undo_id: opId }; }
        } else {
          fs.unlinkSync(p);
        }
        return { output: `已删除 ${p}（${how}）`, path: p, undo_id: opId, deleted: true };
      }
      case 'delete_dir': {
        const p = resolveInCwd(cwd, args.path || '');
        let st = null;
        try { st = await fsp.stat(p); } catch (e) { return { error: `delete_dir:目录不存在:${p}`, path: p }; }
        if (!st.isDirectory()) return { error: `delete_dir:目标不是目录:${p}（删除单个文件请用 delete_file）`, path: p };
        if (path.parse(p).root === p) return { error: `delete_dir:拒绝删除文件系统根目录 ${p}`, path: p };
        // 先做整树快照：快照失败（超限/无权限）就不删除，保证「任何删除都可撤销」
        const opId = undoStore.recordTree({ path: p, chatId, label: `删除目录 ${path.basename(p)}` });
        if (!opId || opId.error) return { error: `delete_dir:${(opId && opId.error) || '快照失败'}，已取消删除`, path: p };
        // 严格模式必须入回收站；非严格模式回收站不可用时退回递归删除（快照已在，仍可撤销）
        let how;
        try {
          await deleteFileSafe(p, true);
          how = '已移入系统回收站（可用撤销整树恢复）';
        } catch (e) {
          if (approvalModeNow === 'strict') return { error: `${e.message}`, path: p, undo_id: opId };
          fs.rmSync(p, { recursive: true, force: true });
          how = '已递归删除（可用撤销整树恢复）';
        }
        return { output: `已删除目录 ${p}（${how}）`, path: p, undo_id: opId, deleted: true };
      }
      case 'create_dir': {
        const p = resolveInCwd(cwd, args.path || '');
        const reviewed = ctx[AUTO_REVIEWED_DIRECTORY];
        if (reviewed) {
          const current = reviewableDirectory(name, args, cwd, projectRoot);
          if (!current || current.base !== reviewed.base || current.name !== reviewed.name || approvalModeNow !== 'auto') {
            return { error: '目录或审批模式已变化，未创建目录。', path: p };
          }
          fs.mkdirSync(p);
          const undo = recordUndo(p, { type: 'dir', buf: null, existed: false }, chatId, `创建目录 ${path.basename(p)}`);
          return { output: `已创建目录 ${p}`, path: p, undo_id: undo };
        }
        if (fs.existsSync(p)) return { error: `create_dir:目录已存在:${p}`, path: p };
        const opId = recordUndo(p, { type: 'dir', buf: null, existed: false }, chatId, `创建目录 ${path.basename(p)}`);
        fs.mkdirSync(p, { recursive: true });
        return { output: `已创建目录 ${p}`, path: p, undo_id: opId };
      }
      case 'rename_file': {
        const p = resolveInCwd(cwd, args.path || '');
        const np = resolveInCwd(cwd, args.new_path || args.to || '');
        if (!fs.existsSync(p)) return { error: `rename_file:原文件不存在:${p}`, path: p };
        const opId = recordUndo(np, { type: 'rename', buf: null, existed: true, oldPath: p }, chatId, `重命名 ${path.basename(p)}`);
        fs.renameSync(p, np);
        return { output: `已重命名 ${p} → ${np}`, path: np, new_file: false, undo_id: opId };
      }
      case 'list_dir': {
        const p = resolveInCwd(cwd, args.path || '.');
        const list = await fsp.readdir(p, { withFileTypes: true });
        // 自己的数据不列出来：让模型连「这里有主库/截图」都不知道，才会去用正路（memory_* / 重新截图）
        const out = list
          .filter(e => !privatepaths.isPrivateEntry(path.join(p, e.name), { chatId }))
          .map(e => (e.isDirectory() ? e.name + '/' : e.name)).join('\n');
        return { output: out || '(空目录)' };
      }
      case 'grep': {
        const base = resolveInCwd(cwd, args.path || '.');
        const st = await fsp.stat(base).catch(() => null);
        if (!st || !st.isDirectory()) return { error: `grep:目录不存在:${base}`, path: base };
        let rx;
        try { rx = new RegExp(String(args.pattern || ''), 'i'); }
        catch (e) { return { error: `grep:正则无效:${e.message}`, path: base }; }
        const incRx = args.include ? globToRx(String(args.include)) : null;
        const entries = await fsp.readdir(base, { recursive: true, withFileTypes: true });
        const lines = [];
        const MAX_HITS = 400;
        let truncated = false;
        for (const ent of entries) {
          if (!ent.isFile()) continue;
          const full = path.join(ent.parentPath || ent.path, ent.name);
          const rel = path.relative(base, full).split(path.sep).join('/');
          if (rel.split('/').some(seg => SKIP_DIRS.has(seg))) continue;
          if (privatepaths.isPrivateEntry(full, { chatId })) continue;   // 自己的数据：搜不到也列不出
          if (incRx && !incRx.test(ent.name)) continue;
          let buf;
          try { buf = await fsp.readFile(full); } catch (e) { continue; }
          if (buf.length > 2 * 1024 * 1024 || buf.includes(0)) continue; // 跳过超大文件/二进制
          const ls = decodeTextSmart(buf).split('\n');
          const plainPattern = String(args.pattern || '').replace(/[.*+?^${}()|[\]\\]/g, '').trim();
          const isSimplePattern = plainPattern.length > 0 && plainPattern.length === String(args.pattern || '').trim().length;
          for (let i = 0; i < ls.length; i++) {
            if (rx.test(ls[i])) {
              lines.push(`${rel}:${i + 1}: ${ls[i].trim()}`);
            } else if (isSimplePattern && fuzzyMatchServer(ls[i], plainPattern)) {
              lines.push(`${rel}:${i + 1}: ${ls[i].trim()} (模糊)`);
            } else continue;
            if (lines.length >= MAX_HITS) { truncated = true; break; }
          }
          if (truncated) break;
        }
        return { output: (lines.join('\n') || '(无匹配)') + (truncated ? `\n…（命中已达 ${MAX_HITS} 行上限被截断，请缩小 path 范围或加 include 过滤）` : '') };
      }
      case 'glob': {
        const base = resolveInCwd(cwd, args.path || '.');
        const st = await fsp.stat(base).catch(() => null);
        if (!st || !st.isDirectory()) return { error: `glob:目录不存在:${base}`, path: base };
        const pat = String(args.pattern || '').trim();
        if (!pat) return { error: 'glob:pattern 不能为空', path: base };
        const rx = globToRx(pat);
        const nameOnly = !pat.includes('/'); // 不含 / 的模式按“任意层级下的文件名”匹配
        const entries = await fsp.readdir(base, { recursive: true, withFileTypes: true });
        const out = [];
        const MAX_PATHS = 500;
        for (const ent of entries) {
          if (!ent.isFile()) continue;
          const full = path.join(ent.parentPath || ent.path, ent.name);
          const rel = path.relative(base, full).split(path.sep).join('/');
          if (rel.split('/').some(seg => SKIP_DIRS.has(seg))) continue;
          if (privatepaths.isPrivateEntry(full, { chatId })) continue;   // 自己的数据：搜不到也列不出
          if (nameOnly ? rx.test(ent.name) : rx.test(rel)) out.push(rel);
          if (out.length >= MAX_PATHS) break;
        }
        const capNote = out.length >= MAX_PATHS ? `\n…（已达 ${MAX_PATHS} 条上限，结果被截断：请收窄 pattern 或指定更小的 path）` : '';
        let output = out.join('\n') || '(无匹配)';
        // 无精确匹配时，对简单文件名尝试模糊匹配（不含通配符的纯文本）
        if (!out.length && !/[*?{\[]/.test(pat)) {
          const fuzzyOut = [];
          for (const ent of entries) {
            if (!ent.isFile()) continue;
            const full = path.join(ent.parentPath || ent.path, ent.name);
            const rel = path.relative(base, full).split(path.sep).join('/');
            if (rel.split('/').some(seg => SKIP_DIRS.has(seg))) continue;
            if (privatepaths.isPrivateEntry(full, { chatId })) continue;   // 自己的数据：搜不到也列不出
            if (fuzzyMatchServer(ent.name, pat) || fuzzyMatchServer(rel, pat)) fuzzyOut.push(rel + ' (模糊)');
            if (fuzzyOut.length >= 30) break;
          }
          if (fuzzyOut.length) output = fuzzyOut.join('\n') + '\n…(模糊匹配)';
        }
        return { output: output + capNote };
      }
      case 'web_fetch': {
        const url = String(args.url || '').trim();
        if (!/^https?:\/\//i.test(url)) return { error: 'web_fetch:仅支持 http/https 地址' };
        const offset = Math.max(0, Number(args.offset) || 0);
        const cap = Math.min(40000, Math.max(500, Number(args.limit) || pagecap.DEFAULT_CAP));
        // 续取优先读上次落盘的全文：同一页翻几次不该再打站点（省流量，也躲开限流）
        if (offset > 0) {
          const hit = pagecap.readCache('fetch', url);
          if (hit) {
            const w = pagecap.windowOf(hit.text, { offset, cap, prefix: 'fetch', key: url, keepCache: false });
            return { output: w.text + '\n（本段取自上次抓取的缓存，未重新请求站点）' };
          }
        }
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 20000);
        try {
          const resp = await webFetchGuard.fetchPublicText(url, {
            signal: ctrl.signal,
            headers: { 'user-agent': 'Mozilla/5.0 KHarness/1.0', accept: 'text/html,application/json,text/plain,*/*' }
          });
          const ctype = resp.headers.get('content-type') || '';
          const raw = await resp.text();
          // 出错页的响应体以前是整份原样回喂的（错误页往往比正文还长），一样要过预算
          if (!resp.ok) {
            const w = pagecap.windowOf(raw || '', { offset, cap, prefix: 'fetch', key: url });
            return { error: `web_fetch:HTTP ${resp.status} ${ctype}（响应体 ${w.total} 字${w.more ? `，下面只有前 ${w.raw.length} 字` : ''}）`, output: w.text || null };
          }
          let text = raw;
          if (/html/i.test(ctype) || /^\s*<(!doctype|html)/i.test(raw)) {
            text = raw
              .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
              .replace(/<(script|style)\b[^>]*>[\s\S]*$/gi, ' ')
              .replace(/<[^>]+>/g, ' ')
              .replace(/&nbsp;/gi, ' ')
              .replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;/gi, "'")
              .replace(/[ \t]+/g, ' ')
              .replace(/\n\s*\n\s*\n+/g, '\n\n')
              .trim();
          }
          if (!text) return { output: '(空内容)' };
          const w = pagecap.windowOf(text, { offset, cap, prefix: 'fetch', key: url });
          return { output: w.text };
        } catch (e) {
          return { error: `web_fetch:${e.name === 'AbortError' ? '请求超时(20 秒)' : e.message}` };
        } finally {
          clearTimeout(timer);
        }
      }
      case 'load_skill':
      case 'use_skill': {
        const wanted = String(args.name || '').trim();
        const skill = listSkills().find(s => s.name === wanted);
        if (!skill) {
          return { error: `技能不存在：${wanted}。可用技能：${listSkills().map(s => s.name).join(', ') || '(无)'}` };
        }
        /* 主流技能是「目录 + SKILL.md + references/*.md」：正文里大量细节被拆到 references 下，
         * 按 SKILL.md 的指引按需读。所以这里支持 file 参数直接在技能目录内取文件 ——
         * 让模型去 read_file 绝对路径会撞工作目录越界审批（外部技能在 ~/.agents 下），
         * 一次「带路径的读」比一次审批体验好得多。 */
        const rel = String(args.file || '').trim();
        if (rel) {
          if (!skill.dir) return { error: '此技能没有附带资源。' };
          try {
            const text = readSkillResource(skill.dir, rel, target => privatepaths.guardPrivatePath(target, { chatId }));
            return { output: `【技能：${skill.name} · ${rel}】\n${text}`.substring(0, 60000) };
          } catch (e) {
            return { error: e.code ? '无法读取指定资源：' + e.code : e.message };
          }
        }
        // 目录形态：把「还有哪些文件可按需取」告诉模型，否则它拿到正文也不知道 references 存在
        let extra = '';
        if (skill.dir) {
          const files = [];
          const walk = (d, prefix) => {
            try {
              for (const it of fs.readdirSync(d, { withFileTypes: true })) {
                if (it.name === 'SKILL.md') continue;
                const relPath = prefix ? `${prefix}/${it.name}` : it.name;
                if (it.isDirectory()) walk(path.join(d, it.name), relPath);
                else files.push(relPath);
                if (files.length >= 40) return;
              }
            } catch (e) { /* 读不了的子目录跳过 */ }
          };
          walk(skill.dir, '');
          if (files.length) {
            extra = `\n\n【本技能还附带以下文件，需要细节时用 load_skill(name="${skill.name}", file="<路径>") 取】\n${files.join('\n')}`;
          }
        }
        return { output: `【技能：${skill.name}】\n${skill.body}${extra}`.substring(0, 20000) };
      }
      default:
        return { error: `未知工具：${name}` };
    }
  } catch (e) {
    return { error: e.message };
  }
}

// agent 系统提示词：cwd / 平台与 Shell / AGENTS.md 长期记忆 / 技能惰性加载 / Plan 模式协议
/**
 * 技能正文注入上限（@技能 与 /skills-load 两条路共用）。
 * 以前写死 8000 字符：remotion 那种长技能（路由表 + 21 条规则）会被截在半路上，
 * 模型只读到半张表，剩下的子技能就永远找不到。与 load_skill 的 20000 对齐。
 */
const SKILL_INJECT_MAX = 20000;

function agentSystemPrompt(cwd, opts = {}) {
  const { projectRoot, planMode, agentsFiles, readonlyMode, loadedSkills, onceSkills, remote, sessionReferences } = opts;
  const cmdTimeoutSec = Math.round(getCmdTimeoutMs() / 1000);
  const shell = getShellSetting() || (IS_WIN ? 'cmd.exe（系统默认）' : process.env.SHELL || 'bash');
  // 远程会话必须让模型知道「自己在哪台机器上」，否则它会端出 Windows 路径和 cmd 语法
  const platformNote = remote
    ? `运行平台：远程 Linux 主机 ${remote.username}@${remote.host}:${remote.port}（命令经 SSH 执行、文件经 SFTP 读写，本机不是目标机器）。` +
      '命令一律用 POSIX/bash 语法；路径一律是远端绝对路径（如 /srv/app 或 ~/proj），不要用 Windows 盘符与反斜杠；' +
      '远端家目录是 ' + (remote.home || remote.default_cwd || '/') + '。'
    : IS_WIN
      ? '运行平台：Windows。命令需符合当前 Shell 语法；路径分隔符为 \\，含空格路径需加引号。'
      : '运行平台：Linux/macOS。使用 POSIX 命令语法。';
  const skills = listSkills();
  const lines = [
    remote ? '你是运行在本机 KHarness 中的开发运维助手，通过 SSH 直接操作那台远程 Linux 机器（主人本人使用）。'
           : '你是运行在本机 KHarness 中的开发运维助手，可以通过工具直接操作这台机器（主人本人使用）。',
    `当前工作目录：${cwd}（用户可用 /dir 指令切换，仅影响工具执行；相对路径一律基于该目录解析）。`,
    platformNote,
    remote ? '当前 Shell：远端登录 shell（由 sshd 拉起，通常是 bash）。'
           : `当前 Shell：${shell}（run_command 将使用它执行命令）。`,
    '使用工具的规则：',
    '- 执行命令前先想清楚必要性；绝不执行毁灭性命令（如 rm -rf /）；改代码前先读文件确认现状',
    '- 找文件用 glob(通配符→只给路径)、搜内容用 grep(正则,自动跳过 node_modules/.git)，查网页/文档用 web_fetch；这些专用工具优先于在 shell 里敲 grep/findstr/ls 组合',
    `- run_command 会等待命令结束，单次上限 ${cmdTimeoutSec > 0 ? cmdTimeoutSec + ' 秒（超时会终止整棵进程树并只回部分输出）' : '不限（用户可手动判定超时）'}；` +
      '装依赖、大仓构建、watch、起服务这类长任务一律用 run_background 异步跑，再用 background_status/background_list 查进度，不要用前台命令干等',
    '- 命令输出很长时用 head/tail/grep 收窄；需要读完整长输出时改读文件',
    '- 修改已有文件优先用 edit_file(只替换唯一匹配片段,改动会以彩色 diff 反馈给用户);write_file 是覆盖式写入，只用于新建文件或确实需要整体重写',
    '- 遇到「必须由用户拍板、选错方向代价大」的分叉时用 ask_user（会弹选项让用户点选或自己输入）；一般性偏好请自己合理决定并在回复里说明假设，不要动不动就问',
    '- 值得跨会话记住的用户偏好/环境事实/踩坑原因用 memory_write 沉淀下来；动手前若不确定既往约定，先 memory_list 再 memory_read（不要凭印象猜名字）',
    '- 工具调用参数必须严格按 schema 命名（例如路径参数是 path，不是 folder/dir/filepath）',
    '- @path/to/file 或 @"path with spaces/file" 是用户引用的文件或目录，可为相对路径或绝对路径。读取时使用完整路径，不要截断空格和标点。@tool:工具名 引用的是工具，不是文件；仍遵循本轮工具清单和权限规则。',
    '- 用户用 @ 引用的其他会话会附带只读快照；需要查看这些会话最近更多或更新的上下文时，调用 session_read（session/uuid 用 referenced-sessions 里的 uuid，rounds 指定最近多少轮）。只允许读取本会话用户 @ 过的会话，无需审批；其他会话无权访问。',
    '- 需要执行命令、读写文件、列出目录等实际操作时，必须调用对应的工具函数完成，禁止只用文字描述操作过程或假装已执行',
    '- 用户消息里以 [工具结果回喂时插入提示词_用户输入] 开头的段落，是主人在工具返回结果后临时补充的指示，优先级高于你此前的计划，必须据此调整后续动作'
  ];
  // 输出纪律（2026-12-01）：思考/正文碎片化复读与 sleep 硬等，都是实测踩到的循环形态。
  // 写成明确的「禁止清单」而不是泛泛的「保持专注」—— 模型对具体反例的服从率明显更高。
  lines.push('', [
    '输出纪律（违反即被视为空转，系统会自动打断）：',
    '- 思考与回复中**禁止出现由一两个字组成的独立碎行**（如「做。」「号。」单独成行），',
    '  也禁止把一句话拆成多个重复短句刷屏；发现自己输出这种碎片，立即停止并直接给出结论或发起工具调用。',
    '- 不要用碎片化的「执行日志体」来表现推进感：每一步用完整句子写清「做什么、为什么、预期结果」。',
    '- 等待长任务（编译/安装/训练）**禁止用 sleep / Start-Sleep 轮询硬等**：用 run_background 启动，',
    '  之后用 background_status 查进度；同一回合内同一等待命令最多出现 2 次，超过会被系统打断。',
    '- 同一工具调用（同名同参数）不要原样重复发起；结果没变化就换方法或向用户汇报。',
  ].join('\n'));
  // 工具能力地图：随本轮开关状态现算，压成按分组的紧凑一览（关掉走 settings.tool_capability_map=0）
  if (capabilityMapOn()) {
    const capMap = buildCapabilityMap(planMode);
    if (capMap) lines.push(capMap);
  }
  if (projectRoot) {
    lines.push(`- 本会话绑定项目，项目根目录：${projectRoot}。所有文件操作与命令的工作目录都被限制在该目录内，越界访问会被安全策略直接拒绝，请始终使用项目内路径。`);
  }
  if (Array.isArray(sessionReferences) && sessionReferences.length) {
    const items = sessionReferences.slice(0, 30).map(r => `${r.label || '未命名会话'}（${r.uuid}）`).join('、')
      + (sessionReferences.length > 30 ? ` 等共 ${sessionReferences.length} 个` : '');
    lines.push(`- 本会话用户已 @ 引用且授权你用 session_read 查询的会话：${items}。可随时调用 session_read 读取这些会话最近指定轮数的上下文，无需审批；此清单之外的会话无权读取。`);
  }
  if (readonlyMode) {
    lines.push('- 【只读模式已开启】用户禁止任何修改操作：write_file / edit_file / run_command / run_background 均不可用，调用会被直接拒绝。请仅使用 read_file / list_dir / grep / glob / web_fetch 等查看类工具；需要修改时，先向用户说明并获得许可。');
  }
  // 技能惰性加载：system prompt 只给名字清单，详情由 load_skill 按需取回，避免撑爆上下文。
  // 「包 + 子技能」结构（remotion 那套）只列入口，子技能折进括号里 —— 15 个名字平铺会让模型
  // 随手挑一个名字最像的然后反复试错，而它真正该做的是先读入口技能里的路由表。
  {
    const tops = skills.filter((s) => !s.parent);
    const parts = tops.map((s) => (Array.isArray(s.children) && s.children.length
      ? `${s.name}（入口，含 ${s.children.length} 个子技能：${s.children.join('、')}；先 load 它，再按它里面的指引取子技能）`
      : s.name));
    lines.push(skills.length
      ? `- 可用技能（${tops.length} 个入口 / 共 ${skills.length} 个）：${parts.join('；')}。技能详情不在此展开；执行对应专项任务（部署/重启/git/数据库等）前，先调用 load_skill(name) 获取完整说明再行动。用户可用 @$技能名 明确加载技能；裸 @名称 优先引用当前工作目录下同名文件。`
      : '- 当前无可用技能');
  }
  // /skills-load：用户在界面上为本会话勾选的技能，正文直接注入（无需模型再调 load_skill）
  if (Array.isArray(loadedSkills) && loadedSkills.length) {
    for (const s of loadedSkills.slice(0, 12)) {
      if (!s || !s.body) continue;
      lines.push(`\n<<用户为本次会话加载的技能：${s.name}（必须遵循）>>\n${String(s.body).substring(0, SKILL_INJECT_MAX)}`);
    }
    lines.push(`（以上 ${Math.min(loadedSkills.length, 12)} 个技能由主人通过 /skills-load 常驻本会话，不需要再调用 load_skill 重复获取）`);
  }
  // @技能名：主人用 @ 点名的技能只活在**这一轮**（下一轮上文里就没有它了），
  // 所以措辞要写清单轮性质，别让它以为这是长期约定。
  if (Array.isArray(onceSkills) && onceSkills.length) {
    for (const s of onceSkills.slice(0, 6)) {
      if (!s || !s.body) continue;
      lines.push(`\n<<本轮由主人点名 ${s.name} 临时加载的技能（只在这一轮生效，必须遵循）>>\n${String(s.body).substring(0, SKILL_INJECT_MAX)}`);
    }
  }
  // AGENTS.md 长期记忆（哈希校验热加载；全局兜底 + 项目/目录覆盖叠加）
  // 拼装文本交给 utils/agentsmd.promptBlock —— 侧栏/托管/子智能体三条路用同一个函数，
  // 四处的措辞与格式不会走偏。
  const block = agentsMd.promptBlock(agentsFiles || collectAgentsMd(projectRoot, cwd), agentsMd.promptVars(cwd));
  if (block) lines.push('', block);
  if (planMode) {
    lines.push('', [
      '[任务模式（Plan 模式）已开启——计划用工具维护，不要再写 <plan> / <task-status> 那种正文标签]',
      '1. 接到需要多步完成的任务时，先调 plan_write 把任务列进右侧「计划」面板（一条一步，控制在 15 条以内），然后再开始执行。',
      '2. 每开始一项就 plan_update(seq, "doing")，做完置 "done"，做不下去置 "failed" 并在 error 里写清卡在哪（用户不看日志也能懂进度）。每完成一项同步一次，不要等全部结束才汇报。',
      '3. seq 取工具返回文本行首的编号，不要凭记忆猜；不确定就 plan_list 看一眼当前列表。',
      '4. plan_write 是整表重建：再调一次会把已有进度清回未开始。只有计划内容真的变了才重发，逐项推进用 plan_update。',
      '5. 计划里某条不再需要（用户改需求、或已并入别的条目）用 plan_delete(seq) 删掉；整份计划作废才用 plan_delete(all=true) 清空。删完编号会重排成 1..n，以返回里的为准。',
      '6. 某步骤失败且无法自行修复（权限/资源不存在等）时，把该项标 failed 并继续其余任务，最后向用户总结。',
      '7. 简单问答（无需多步执行）不必建计划，直接回答。'
    ].join('\n'));
  }
  // 外部 API 工具：仅在设置里启用后才告知模型（未启用的不要提，免得它凭空调用）
  const apiNotes = toolgate.promptNotes();
  if (apiNotes) lines.push(apiNotes);
  const cuNotes = cuse.promptNotes();
  if (cuNotes) lines.push(cuNotes);
  return lines.join('\n');
}

// ---------- 对话压缩（/press、/context、自动压缩共用） ----------

/** 至少留在正文里的最近消息条数（= 最近一整轮交换：上一条 assistant 回复 + 刚插入的这条 user） */
const COMPRESS_KEEP_FLOOR = 2;
/** 单条消息进摘要输入时的裁剪上限。长回复的结论在**结尾**，只留开头等于只留过程不留结论，所以裁剪保头也保尾 */
const SUMMARY_PER_MSG_CHARS = 4000;
/** 摘要输入的总预算。超了按「最新优先 + 留一段最早背景」双端裁 —— 绝不从头截（那是以前丢内容的元凶） */
const SUMMARY_TRANSCRIPT_CHARS = 60000;
/** 摘要本身的长度上限。它会跟着之后每一发请求一起发出去，不能无限涨 */
const SUMMARY_MAX_CHARS = 12000;
/** 摘要必须覆盖的标题（用来判断模型有没有按要求输出结构，见 compressChat 的重试） */
const SUMMARY_HEADINGS = ['## 目标', '## 要求与约束', '## 已定决策', '## 工作进展', '## 下一步', '## 关键事实'];
/**
 * 压缩时**至少**保留多少 token 的最近对话原样（opencode 的 `keep` 默认值 15,000）。
 *
 * 以前只按「消息条数」保留（默认 2 条）：最后两轮里可能挂着几条 16k tok 的工具结果，
 * 压完只少了摘要以外的一点点，接着又过线 —— 表现就是「压了跟没压一样」。
 * 现在条数是下限，token 是真正的目标：留够 15k 或留到没得留为止。
 */
const COMPRESS_KEEP_TOKENS = 15000;
// 手动压缩与达到上下文上限都直接开始压缩，不再按待压缩 token 数拦截。

/** 单条消息进摘要输入的裁剪（保头保尾，中间标注省略了多少字） */
function clipForSummary(text, cap = SUMMARY_PER_MSG_CHARS) {
  const t = stripImageTokens(String(text || '')).trim();
  if (t.length <= cap) return t;
  const head = Math.floor(cap * 0.55);
  const tail = cap - head;
  return `${t.slice(0, head)}\n…（此处省略 ${t.length - cap} 字）…\n${t.slice(-tail)}`;
}

/**
 * 拼给摘要器的对话记录。
 *
 * **双端保留**：从最新往回吃满大头的预算，再从最旧往后补一段背景。
 * 为什么不能像以前那样 `transcript.substring(0, 24000)`：toCompress 是「旧 → 新」排序，
 * 从前截等于把**最近正在做的事**整段丢掉，而那些消息紧接着就被 archived 归档 ——
 * 既没进摘要、又不在上下文里，永久消失。实测真库 chat 73：被归档的 id 998~1029 中，
 * 1024~1029 这 6 条约 4.7k 字正是这样丢掉的（累计字符数 28410 已越过 24000 那条线）。
 * 现在超预算丢的是**中间那段较早的记录**，而且会明写出来 —— 最近的事一定进摘要。
 */
function buildSummaryTranscript(rows) {
  const parts = rows.map(r => ({ w: r.role === 'user' ? '用户' : 'AI', t: clipForSummary(r.content) }));
  const total = parts.reduce((a, p) => a + p.t.length + 4, 0);
  if (total <= SUMMARY_TRANSCRIPT_CHARS) return parts.map(p => `${p.w}: ${p.t}`).join('\n');

  const tailBudget = Math.floor(SUMMARY_TRANSCRIPT_CHARS * 0.7);
  const headBudget = SUMMARY_TRANSCRIPT_CHARS - tailBudget;
  const head = [];
  let hn = 0;
  for (let i = 0; i < parts.length; i++) {                     // 从最旧往后：补一段背景
    if (hn + parts[i].t.length > headBudget) break;
    hn += parts[i].t.length + 4; head.push(i);
  }
  const lastHead = head.length ? head[head.length - 1] : -1;
  const tail = [];
  let tn = 0;
  for (let i = parts.length - 1; i > lastHead; i--) {          // 从最新往回：保证最近的事进摘要
    if (tn + parts[i].t.length > tailBudget) break;
    tn += parts[i].t.length + 4; tail.push(i);
  }
  tail.reverse();
  const out = head.map(i => `${parts[i].w}: ${parts[i].t}`);
  if (head.length && tail.length && tail[0] > lastHead + 1) {
    out.push(`…（中间 ${tail[0] - lastHead - 1} 条较早的记录因过长未进入本次摘要，正文仍完整留在本地库里）…`);
  }
  out.push(...tail.map(i => `${parts[i].w}: ${parts[i].t}`));
  return out.join('\n');
}

/**
 * 压缩时「保留最近多少条消息」的计数（opencode 的 `keep` 口径）。
 *
 * rows 按时间升序（最旧在前）；partsByTurn 是 turn_id → 部件数组（工具往返也算进保留量）。
 * 规则：至少 keepFloor 条；从最新往回一直加，直到累计 token 达到 keepTokens 或没有更多消息。
 * 返回【要保留的条数】（0..rows.length）。
 */
function compressKeepCount(rows, partsByTurn, keepFloor, keepTokens = COMPRESS_KEEP_TOKENS) {
  const list = Array.isArray(rows) ? rows : [];
  const floor = Math.min(Math.max(Number(keepFloor) || 0, 0), list.length);
  const target = Math.max(0, Number(keepTokens) || 0);
  const tokOf = (r) => {
    let n = estimateTokens(r.content || '') + (r.session_refs_json ? estimateTokens(r.session_refs_json) : 0);
    for (const p of (partsByTurn && partsByTurn.get(r.id)) || []) {
      n += Number(p.meta && p.meta.tokens) || estimateTokens(p.payload || '');
    }
    return n;
  };
  let keep = 0;
  let acc = 0;
  for (let i = list.length - 1; i >= 0; i--) {
    acc += tokOf(list[i]);
    keep = list.length - i;
    if (keep >= floor && acc >= target) break;
  }
  return keep;
}

// 用当前模型把可读上下文压缩为摘要：写入 ai_chats.summary，被压缩消息归档（保留最近几条由设置决定）
async function compressChat(chatId, modelRow, dispatcher, signal, send = null) {
  const chat = db.prepare('SELECT summary FROM ai_chats WHERE id = ?').get(chatId);
  const rows = db.prepare(
    "SELECT id, role, content, session_refs_json FROM ai_chat_messages WHERE chat_id = ? AND COALESCE(archived, 0) = 0 ORDER BY id ASC"
  ).all(chatId);
  // 保留最近 N 条不归档（设置-常规「压缩保留条数」，0 = 一条不留全压进摘要）。
  //
  // 默认尽量留下最近一整轮（下限 2 条：上一条 assistant 回复 + 刚插入的 user），模型接得上话。
  // 条数只是下限：从最新往回数，直到攒够 COMPRESS_KEEP_TOKENS（opencode 的 keep=15k）或没有更多消息。
  // 只按条数留是 1.4.5 的老毛病 —— 最后两条挂着几万 tok 的工具结果时，压完等于没压。
  // 手动压缩或达到上限时即使全部历史都在保留预算内，也压掉最早一条（见下）。
  const keepFloor = Math.min(Math.max(numSetting('compress_keep_messages', 2, 0, 50), COMPRESS_KEEP_FLOOR), rows.length);
  const keepParts = loadChatParts(chatId);
  let keep = compressKeepCount(rows, keepParts, keepFloor, COMPRESS_KEEP_TOKENS);
  // 保留预算覆盖全部历史时也至少归档最早一条：手动压缩和达线触发都必须真正开始压缩。
  if (rows.length > 0) keep = Math.min(keep, rows.length - 1);
  const toCompress = rows.slice(0, rows.length - keep);
  if (toCompress.length === 0) {
    return { skipped: true, length: (chat.summary || '').length, message: '没有可压缩的对话内容' };
  }

  const transcript = buildSummaryTranscript((() => {
    // 工具往返现在也是上下文的一部分，摘要必须看得见它们 —— 否则「刚查出来的结论」
    // 会随历史一起被归档，摘要里一个字都没有，模型下一轮彻底失忆。
    // 每条结果按摘要预算再裁一次（摘要输入本身有总预算，见 buildSummaryTranscript）。
    const partsByTurn = loadChatParts(chatId);
    const out = [];
    for (const r of toCompress) {
      out.push(r.role === 'user' ? { ...r, content: sessionRefs.replaceSessionMentions(r.content, label => `[会话引用：${label}]`) } : r);
      if (r.role !== 'user') continue;
      const cited = sessionRefs.renderSessionSnapshot(sessionRefs.readSessionSnapshot(r.session_refs_json));
      if (cited) out.push({ role: 'user', content: cited });
      const list = partsByTurn.get(r.id) || [];
      const lines = list
        .filter(p => p.kind === 'tool_result')
        .map(p => `· 工具 ${p.name || '?'} 返回：${clipForSummary(String(p.payload || '').replace(/\s+/g, ' '), 600)}`);
      if (lines.length) out.push({ role: 'assistant', content: `[本回合的工具结果]\n${lines.join('\n')}` });
    }
    return out;
  })());

  const prev = chat.summary ? `[此前摘要]\n${chat.summary}\n\n` : '';
  /* 摘要模板照 opencode 的结构化 checkpoint：固定几个标题，逼模型把「下一步」和「关键事实」写清楚。
   * 以前是一句自由散文要求（"保留主题与结论、关键命令/文件路径、未完成任务…"），压两三次之后
   * 摘要就开始漂：越写越泛、把 AGENTS.md 里的约定又复述一遍、真正该记住的下一步反而没了。
   * 另外明确告诉它「不要复述系统提示词/AGENTS.md/工具说明」—— 那部分是下一个 AI 一定会重新收到的，
   * 写进摘要纯属浪费 token。 */
  const prompt = [
    '请把下面的对话记录压缩成一份结构化摘要，供另一个 AI 接手继续做。',
    '严格按这些 Markdown 标题输出（不适用的写「（无）」）：',
    '## 目标', '## 要求与约束', '## 已定决策', '## 工作进展', '### 已完成', '### 进行中', '### 受阻', '## 下一步', '## 关键事实',
    '规则：',
    '- 短句、单行要点；不要散文段落，不要嵌套列表。',
    '- 精确保留文件路径、命令、函数名、报错原文、数字、URL、标识符。',
    '- 只保留仍然没被回答、仍然需要行动的需求；新记录已经解决的就不要重复。',
    '- 不要复述系统提示词、AGENTS.md、工具说明、环境信息（下一个 AI 会重新收到这些）。',
    '- 不要提「上下文被压缩」「摘要」这类关于摘要过程本身的话，也不要调用工具。',
    '- 若输入已带 [此前摘要]，把其中仍然成立的事实合并进来；被新记录推翻的就更新掉。',
    '直接输出摘要正文（Markdown），不要前言、不要解释。',
    '',
    prev + '[对话记录]\n' + transcript,
  ].join('\n');

  // 摘要请求：一次不够再来一次（opencode 的 nudge）。模型偶尔会无视模板、回一段散文，
  // 这时追加一句提醒重发；两次都不成也只接受内容（格式不完美不该让整轮对话压不了）。
  const summaryFilled = (t) => SUMMARY_HEADINGS.filter((h) => String(t || '').includes(h)).length >= 2;
  /* 摘要现在是**流式**的，理由不是为了快，是为了「看得见」：
   * 长上下文的一次摘要可能跑好几分钟，以前界面上只有一张写着「正在压缩…」的静态卡，
   * 用户分不清它是在慢慢生成、还是卡死了（他这轮的原话：「压缩过程的内容也向用户展示，
   * 可以点击展开查看压缩输出，方便用户判断是卡死还是超时」）。
   * 现在每来一段增量就往前端推一帧 t:'compress' + out（增量）+ chars（累计字数），
   * 前端那张卡展开就是实时的摘要正文。
   * 节流 300ms：一帧一条 SSE，逐字推会把流刷爆；首帧不节流，点了就能看到有东西在动。 */
  let lastPush = 0;
  let pendingOut = '';   // 节流期间攒下的增量：必须攒起来一起发，只发「当前这一小段」会让正文中间缺字
  const flushOut = (full, force) => {
    if (!send || !pendingOut) return;
    const nowMs = Date.now();
    if (!force && nowMs - lastPush < 300) return;
    lastPush = nowMs;
    const payload = pendingOut;
    pendingOut = '';
    try { send({ t: 'compress', phase: 'running', out: payload, chars: full.length, streaming: true }); } catch (e) { /* 客户端断了就算了 */ }
  };
  const pushOut = (piece, full) => { pendingOut += piece; flushOut(full, false); };
  const callSummary = async (messages, attempt) => {
    const req = protocols.buildChatRequest(modelRow, { model: modelRow.model_id, messages, stream: true }, { sessionId: opencodeSessionFor(chatId) });
    const resp = await fetch(req.url, {
      method: req.method,
      headers: req.headers,
      body: JSON.stringify(req.body),
      dispatcher,
      signal
    });
    if (!resp.ok) {
      const detail = (await resp.text().catch(() => '')).substring(0, 200);
      throw new Error(`压缩请求失败 HTTP ${resp.status}: ${detail}`);
    }
    // 有的上游无视 stream 参数、直接回一整个 JSON：那条路照旧整体解析，别在这儿硬啃 SSE
    const ctype = String(resp.headers.get('content-type') || '');
    if (!resp.body || !ctype.includes('event-stream')) {
      const data = await resp.json();
      const text = stripThinking(protocols.normalizeReply(modelRow, data).choices?.[0]?.message?.content || '');
      if (text) { pushOut(text, text); flushOut(text, true); }
      return text;
    }
    const normalize = protocols.createChunkNormalizer(modelRow);
    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let acc = '';
    for (;;) {
      let done, value;
      try {
        ({ done, value } = await reader.read());
      } catch (e) {
        /* 取消 / 停止：**必须抛出去**，不能把半截摘要当结果返回。
         * 这里踩过一次（2026-11-30 当天）：为了「取消时也留点东西」，曾经 `return stripThinking(acc)`，
         * 结果上层看到的是「摘要非空、成功」，于是把**写了一半的摘要写进 ai_chats.summary 并把历史归档** ——
         * 用户点了取消，历史却被一段断句的摘要顶掉了，下一轮模型拿着半句话接着编。
         * 取消的语义只有一个：什么都没变。 */
        throw e;
      }
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const payload = trimmed.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        let json = null;
        try { json = normalize(JSON.parse(payload), payload); } catch (e) { continue; }
        if (!json) continue;
        if (json.error) throw new Error(`上游错误：${json.error.message || JSON.stringify(json.error).substring(0, 200)}`);
        const delta = json.choices?.[0]?.delta;
        const piece = delta && typeof delta.content === 'string' ? delta.content : '';
        if (!piece) continue;
        acc += piece;
        pushOut(piece, acc);
      }
    }
    flushOut(acc, true);   // 收尾把最后攒着的那一截也发出去，别让卡片尾部缺一段
    return stripThinking(acc);
  };
  // attempt 只是为了让卡片上说得出「这是第 2 次重写」，不影响逻辑
  let summary = (await callSummary([{ role: 'user', content: prompt }], 1)).substring(0, SUMMARY_MAX_CHARS);
  if (!summaryFilled(summary)) {
    pendingOut = '';   // 第一次那半截不能拼到第二次的输出里
    if (send) { try { send({ t: 'compress', phase: 'running', retry: true, note: '上一次没按标题输出，正在重写' }); } catch (e) { /* 忽略 */ } }
    const nudged = await callSummary([
      { role: 'user', content: prompt },
      { role: 'assistant', content: summary || '（无输出）' },
      { role: 'user', content: '你上一次没有按要求的 Markdown 标题输出。不要调用工具，直接用上面列出的那些标题重写一份摘要。' },
    ], 2);
    if (nudged.trim()) summary = nudged.substring(0, SUMMARY_MAX_CHARS);
  }
  if (!summary.trim()) throw new Error('压缩结果为空');

  // 压缩前先取一次用量对象，让「生成期那份旧估算」跟着退场（见 reanchorAfterCompress）。
  // 不再需要 fixedOverhead：用量按库算，压缩后库自己就小了，system/工具 schema 本来就不在库里。
  /* 摘要与归档必须**同一个事务**落库。
   *
   * 以前是两条独立语句：进程在两条之间被 kill（断电 / 强杀 / 崩溃）的话，库里就是
   * 「摘要已写、消息没归档」—— 下一轮装配时，摘要描述的那段对话**又原样重放一遍**，
   * 上下文里同一件事出现两次，模型接着复读（这正是「上下文污染」的一种来路）。
   * SQLite 事务是原子的：要么都落，要么都不落，崩溃恢复后自动回滚到压缩前。 */
  db.transaction(() => {
    db.prepare('UPDATE ai_chats SET summary = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(summary, chatId);
    const archive = db.prepare('UPDATE ai_chat_messages SET archived = 1 WHERE id = ?');
    for (const id of toCompress.map(r => r.id)) archive.run(id);
  })();
  // 库变了：用量本来就按库算，所以它自己就对了；这里只需让生成期那份旧估算退场、把高水位落到新值。
  reanchorAfterCompress(chatId);
  return { skipped: false, length: summary.length, summary, archived: toCompress.length };
}

/** 上游实测出来的「真实天花板」（0 = 还没撞过墙）。见 database.js 里这一列的注释。 */
function ceilingTokens(chatId) {
  try {
    return Math.max(0, Number(db.prepare('SELECT ctx_ceiling_tokens FROM ai_chats WHERE id = ?').get(chatId)?.ctx_ceiling_tokens) || 0);
  } catch (e) { return 0; }   // 旧库无列
}

/**
 * 一个模型「一条实测证据都没有」时用的兜底分母：200000。
 * 与 opencode 的 UNKNOWN_WINDOW 同一个数、同一个用途 ——
 * 分母不能是「用户手填的 100 万」（对绝大多数模型是三倍以上的假数），
 * 也不能是本会话峰值（那会让百分比恒等于 100%）。20 万是这两家都认的经验中位数。
 */
const UNKNOWN_WINDOW = 200000;
/**
 * 一张图按多少 token 计（opencode 同值）。以前写 1000，比 opencode 的 1500 低了三分之一：
 * 图多的会话会低估整包、压缩触发得比该触发的更晚。三处估算（packageTokens / assembledMsgTokens /
 * assembleHistoryBase 的超额扣减）都引用这一个常量，别再各写一个数。
 */
const { createHistoryReader, IMAGE_TOKEN_ESTIMATE, HISTORY_MAX_MESSAGES } = require('../utils/history-package');
const { assembleHistoryBase, buildUpstreamContent, loadChatParts, replayTurnParts } =
  createHistoryReader(db, { getImage: id => imageStore.get(id), pasteDocs, redactSecrets });

/**
 * 记下「上游真的以输入超长拒了这一包」。
 * 被拒的那一包是按同一把尺量过的（× 校准系数），所以真实上限必定**低于**它 ——
 * 取它当天花板是保守的（宁可早一点压缩，也不要再撞一次）。只往下收、不往上抬：这是实测事实，不是估计。
 */
function noteCeiling(chatId, sentTokens) {
  const n = Math.round(Number(sentTokens) || 0);
  if (!chatId || !(n > 0)) return;
  try {
    const cur = ceilingTokens(chatId);
    if (!cur || n < cur) db.prepare('UPDATE ai_chats SET ctx_ceiling_tokens = ? WHERE id = ?').run(n, chatId);
  } catch (e) { /* 旧库无列 */ }
}

/**
 * 撞上超长时的取数口径：noteLivePackage 刚存下的那一发本地整包估算**就是**上游实际收到的大小量级。
 * 不再乘校准尺 —— 那把尺子已经退出用量计算（opencode / DSH 都不做这种缩放）。
 * 本地估算偏保守（实测约 +20%），拿它当天花板只会更早压缩，方向是安全的。
 */
function noteCeilingFromLive(chatId) {
  const rec = livePackageRaw(chatId);
  if (!rec || !(rec.tokens > 0)) return;
  noteCeiling(chatId, Math.round(rec.tokens));
}

// 上下文窗口按「会话设定 → 模型 max_context → 全局默认」依次取值，最后再被「上游实测天花板」封顶。
// 三处都是 0 时返回 0：没有窗口就没有百分比可言，自动压缩也就无从触发。
//
// 为什么要那层封顶：这一百多个模型的 max_context 几乎全是 0（探测接口也探不到），于是窗口一路落到
// 全局 default_context_limit —— 它被设成了 1000000。60% 的自动压缩线因此落在 60 万 token，
// 而真实模型（十几万到二十几万）根本装不下，压缩**永远不触发**，历史只能靠静默截断，表现就是
// 「模型刚说完就忘」。天花板一旦被实测到，窗口当场收到真值量级，压缩线也就跟着落到能触发的位置。
/**
 * 上下文窗口解析。
 *
 *   limit      —— 生效分母：**你设的那个数**（会话 → 模型声明 → 全局默认）
 *   configured —— 你设的那个数（会话 → 模型声明 → 全局默认），与 limit 同值，除非撞过墙
 *
 * 为什么不拿「历史最大一发」当分母（第一百一十四轮，用户拍掉的）：
 * 那是把「我最多走过 3 公里」当成「车最多跑 3 公里」。他设 100 万，屏幕上却写着
 * 「48,166 / 478,320 tok｜设定 1,000,000，按实测能力 478,320 计」—— 荒谬。
 *
 * 唯一能把分母压下去的是 **ceiling**：上游真的以「输入超长」拒过某一包。
 * 那不是推断，是既成事实。撞过一次之后窗口封顶到它、压缩线随之落下，于是只撞一次。
 */
function resolveContextWindow(chatId) {
  const chat = db.prepare(
    'SELECT c.context_limit, m.max_context FROM ai_chats c LEFT JOIN ai_models m ON c.model_row_id = m.id WHERE c.id = ?'
  ).get(chatId) || {};
  const n = (v) => { const x = parseInt(v); return Number.isInteger(x) && x > 0 ? x : 0; };
  const g = n(db.prepare("SELECT value FROM settings WHERE key = 'default_context_limit'").get()?.value);

  // 你设的值：会话行 > 模型声明 > 全局默认。一条都没有才算「没设」。
  let configured = 0, source = 'none';
  if (n(chat.context_limit)) { configured = n(chat.context_limit); source = 'chat'; }
  else if (n(chat.max_context)) { configured = n(chat.max_context); source = 'model'; }
  else if (g) { configured = g; source = 'default'; }

  /* 分母**只认你设的那个数**，撞过墙也不改（第一百一十八轮，按他的要求「取 opencode / DSH 的长处」）。
   *
   * 以前这里会把分母压到 `ctx_ceiling_tokens`（被上游拒收那一发的本地估算）。两个毛病：
   *   ① 本地估算系统性偏高（实测真实/估算 ≈ 0.83），压出来的分母比真实窗口还大，压缩线仍旧到不了；
   *   ② 屏幕上会出现「设定 1,000,000，按实测上限 XXX 计」，他明确骂过这种「分母偷偷改小」。
   * opencode 与 DSH 的共同做法是**永不改窗口**：窗口是声明出来的量，撞墙由「overflow 立刻压缩」来兜。
   * 我们现在也这样：见 maybeAutoCompress 的 force 参数。`ctx_ceiling_tokens` 仍记录（诊断用），不再参与判定。
   */
  // 一条能算的数都没有（没设窗口、模型没声明）：兜底 20 万。
  // 这是 opencode 的 UNKNOWN_WINDOW —— 没有它，百分比和压缩线都无从谈起。
  const limit = configured || UNKNOWN_WINDOW;
  return {
    limit,
    configured,
    source: configured ? source : 'default',
    effective_limit: limit,
    effective_source: 'configured',
  };
}

/**
 * 自动压缩的**触发线**（token）。与窗口彻底分开算。
 *
 * 公式照搬 deepseek-harness 的 compaction-basic（默认值一字不改）：
 *
 *     阈值 = floor( min(W × thresholdRatio, W − 输出预留 O − 余量 B) )
 *     thresholdRatio = 0.8，B = 65,536
 *
 * 为什么要有后半截 `W − O − B`：光按比例算，窗口一大就把线放到离上限很近的地方
 * （W=100 万 → 80 万），而真实模型根本装不下那么长的请求，压缩永远到不了那个点，
 * 只能等上游拒收。DSH 的解法是「先扣掉请求输出预留和 64k 余量」，再用比例封顶。
 * 我们以前用「撞墙之后收到实测天花板 × 0.95」来处理同一件事 —— 那要真撞一次才生效，
 * 现在两条并用：没撞过就有 64k 余量兜着，撞过的仍然优先听实测值。
 *
 * 刻意**不**拿「历史峰值 × 0.9」压线：峰值是「成功过的最大一发」，
 * 用它压线等于每轮成功之后下一轮必然触发压缩，会把一条长会话压成连续摘要（细节全丢）。
 */
function resolveCompressLine(chatId, limit, thrPct) {
  if (!limit || !(limit > 0)) return 0;
  const pct = Math.min(100, Math.max(1, Number(thrPct) || 80));
  const outReserve = outputReserveTokens(chatId);
  /* 余量（headroom）以前是 DSH 的常量 65,536，照抄在 12.8 万 / 20 万的窗口上等于把阈值架空：
   *   200k 设 80% → min(160,000, 200,000−8,192−65,536=126,272) = 126,272
   *   200k 设 95% → 还是 126,272 —— 用户改设置一点用没有，屏幕上永远停在 63%。
   * 118 轮他点名要求「压缩线按我设的阈值来」，所以余量改成**随窗口缩放**：
   *   8% 窗口，夹在 [8k, 64k]（64k 仍是 DSH 那头上限，大窗口行为不变）。
   * 这样 200k 设 80% 就是 160,000（80%），设 95% 是 176,000（88%，被输出预留与余量兜住）。
   */
  const HEADROOM_MIN = 8192;
  const HEADROOM_MAX = 65536;
  const headroom = Math.min(HEADROOM_MAX, Math.max(HEADROOM_MIN, Math.round(limit * 0.08)));
  // 分母就是传进来的 limit —— 也就是**你设的那个窗口**（撞过墙时它已经是实测天花板）。
  const byRatio = Math.round(limit * pct / 100);
  const byCeilingOfWindow = Math.floor(limit - outReserve - headroom);
  const line = Math.min(byRatio, byCeilingOfWindow > 0 ? byCeilingOfWindow : byRatio);
  return Math.max(line, 8000);
}

/**
 * 请求的输出预留（压缩阈值里那个 O）。
 * 取这条会话所用模型的 max_tokens；取不到就按 8192 —— 也就是「一次回复大概能有多长」。
 * 夹在 [1024, 65536]：太小等于没预留，太大会把阈值压到窗口的一半以下。
 */
function outputReserveTokens(chatId) {
  try {
    const row = db.prepare(
      `SELECT p.max_tokens AS mt FROM ai_chats c
       LEFT JOIN ai_models m ON c.model_row_id = m.id
       LEFT JOIN ai_providers p ON m.provider_id = p.id
       WHERE c.id = ?`
    ).get(chatId);
    const n = parseInt(row?.mt);
    if (Number.isInteger(n) && n > 0) return Math.min(65536, Math.max(1024, n));
  } catch (e) { /* 旧库/无模型：用默认值 */ }
  return 8192;
}

/** 一批上游消息（外加 tools schema）按经验尺子换成 token —— 与 agentsmd 的估算同一把尺，保证可比 */
function packageTokens(msgs, tools) {
  let n = 0;
  // 发出去的整包只保留最近两张图（protocols.buildChatRequest 里裁的，见 MAX_IMAGES_PER_REQUEST），
  // 这里也要按同样的张数算：按 1 张会低估，按全部估则一张 4MB 图能被估成上百万 tok 触发误压缩。
  let imagesLeft = protocols.MAX_IMAGES_PER_REQUEST || 1;
  for (const m of msgs || []) {
    // content 数组是带图的那条（截图回喂 / 用户附图）。不能 JSON.stringify —— 那样会把
    // base64 整串按字符估 token，一张图报出上百万 tok，直接误触发自动压缩。
    // 文字块照常估，图片块按上游通用口径记一笔固定量。
    if (Array.isArray(m.content)) {
      for (const part of m.content) {
        if (!part || typeof part !== 'object') continue;
        if (part.type === 'text') n += estimateTokens(String(part.text || ''));
        else if (part.type === 'image_url' && imagesLeft > 0) { n += IMAGE_TOKEN_ESTIMATE; imagesLeft--; }
      }
    } else {
      n += estimateTokens(typeof m.content === 'string' ? m.content : JSON.stringify(m.content || ''));
    }
    if (m.tool_calls) n += estimateTokens(JSON.stringify(m.tool_calls));
  }
  if (tools && tools.length) n += estimateTokens(JSON.stringify(tools));
  return n;
}

/**
 * 生成过程中的「实时整包」。
 *
 * 为什么要有这一层：一轮 Agent 可能连开几十个工具，那些工具结果只躺在 `upstreamMsgs` 里、
 * 从不入库 —— `chatContextUsage` 光读库看不见它们，而**上游看到的正是这一包**。
 * 所以每次真的往上游发请求之前都要按「这一次实际发出去的整包」（system + 历史 + 工具结果 + 工具 schema）
 * 估一次记在内存里，它有两个读者：
 *
 *   1) **压缩判定**（maybeAutoCompress）：必须用这个数，否则压缩线永远到不了真包的位置，
 *      只能等上游拒收、再被超长自救把工具结果换成一句占位符 —— 模型于是「忘了刚读的文件」。
 *   2) **界面标注**：只在它明显大于「下一发」时额外说一句（`live` 字段）。
 *
 * 它**不参与**用量显示的主数字（`used` / `next_request`）：工具结果回合结束就不带了，
 * 下一发真的没有它们，算进去就会造出「生成中 28%、结束掉回 8%」的过山车。
 * 回合结束拿到真实 prompt_tokens 后作废（`recordContextAnchor` / 压缩后都清）。
 */
const livePkgByChat = new Map();

/**
 * 「本回合已经吐出来、但还没入库」的输出 token（第一百一十一轮）。
 *
 * 为什么必须单独记：`chatContextUsage` 是从**库**里量正文的，而正在生成的这条回复还没入库 ——
 * 于是整个流式过程中主数字一动不动（他报的「中间无论怎么输出 token 都不涨，跟焊死了一样」），
 * 只有工具轮的 `live` 在涨。这个 Map 补的就是那一段：流式每来一段累加，读数时加进 used；
 * 回合结束（done/error）清空 —— 那一刻回复已经入库，base 自己就包含它，既不重复也不会掉。
 *
 * 跨工具轮**不重置**：一个回合连开十个工具，中间那些输出同样是「这一回合已经发生过的事」，
 * 盯着屏幕看的时候它们不该凭空消失。
 */
const liveOutTokByChat = new Map();
function addLiveOut(chatId, text) {
  const n = Number(chatId);
  if (!n || !text) return;
  liveOutTokByChat.set(n, (liveOutTokByChat.get(n) || 0) + estimateTokens(String(text)));
}
function liveOutTokens(chatId) {
  return liveOutTokByChat.get(Number(chatId)) || 0;
}
function clearLiveOut(chatId) {
  liveOutTokByChat.delete(Number(chatId));
}

/* ===================== 上下文度量：锚点 + 增量 =====================
 *
 * 这一段是第一百一十二轮按 opencode / deepseek-harness 的 token meter 重写的。
 * 两家的做法其实是同一条：
 *
 *   opencode：用量 = 上游最近一次真实的 input/cache token 锚点 + 只估「之后新增的增量」
 *             （无 EMA 高水位、无「读数时回写库」、窗口就是模型元数据里的 limit.context）
 *   deepseek-harness：一个 tokenMeter 给所有决策定价，测的是「最新一次已记录的真实请求 envelope
 *             + 当前表层」，压力阈值 = floor(min(W×0.8, W − 输出预留 − 64k))；
 *             窗口永远来自适配器声明的容量，**溢出只做「压缩后重试」，从不改窗口**
 *
 * 我们以前错在三点，全都会让同一个数在屏幕上跳：
 *   ① 拿「整段历史」去估再乘校准尺 —— 误差随历史放大（3 万 token 的会话偏 5% 就是 1500 tok）
 *   ② 开销有 real / est 两套单位，real 每一发都重算（工具轮把它顶到 3.5 倍），下一发又算回来
 *   ③ 高水位把「生成中那一发（含工具结果）」钉进显示，回合结束再落回 —— 忽高忽低
 *
 * 现在只有一个公式（第一百一十六轮定稿）：
 *   used = 锚点(真 token，整发) + (当前整包 − 锚点那一刻的整包)
 * 锚点就是上游回执里数出来的 prompt+completion，一个字都不用猜；增量按本地估算 1:1 加，不乘任何系数。
 */
function anchorRealTokens(chatId) {
  try { return Math.max(0, Number(db.prepare('SELECT ctx_anchor_tokens FROM ai_chats WHERE id = ?').get(chatId)?.ctx_anchor_tokens) || 0); } catch (e) { return 0; }
}
function anchorBodyTokens(chatId) {
  try { return Math.max(0, Number(db.prepare('SELECT ctx_anchor_body FROM ai_chats WHERE id = ?').get(chatId)?.ctx_anchor_body) || 0); } catch (e) { return 0; }
}
/** 记一次锚点：real = 这一发的真 token（prompt+completion，即「这一发吃完之后」的表层大小），bodyEst = 那一刻的正文估算 */
function setContextAnchor(chatId, real, bodyEst) {
  const n = Math.round(Number(real) || 0);
  const b = Math.max(0, Math.round(Number(bodyEst) || 0));
  if (!chatId || !(n > 0)) return;
  try { db.prepare('UPDATE ai_chats SET ctx_anchor_tokens = ?, ctx_anchor_body = ? WHERE id = ?').run(n, b, chatId); } catch (e) { /* 旧库无列 */ }
}
/** 锚点作废（压缩 / 撤回 / 删消息之后）：下一次真实回执重新学 */
function clearContextAnchor(chatId) {
  if (!chatId) return;
  try { db.prepare('UPDATE ai_chats SET ctx_anchor_tokens = 0, ctx_anchor_body = 0 WHERE id = ?').run(chatId); } catch (e) { /* 旧库无列 */ }
}

/**
 * 「正文之外那部分开销」：system 提示词 + 几十个工具 schema + 固定头，实测约三四千 tok。
 * 来源是「上游真实回执」减「当时的正文估算」（recordContextAnchor），压缩时也用同一个口径补记。
 *
 * 为什么要单独存：导入进来的会话没有锚点可依据，只报正文会低估一个数量级 —— 界面写着 3%，
 * 模型那边其实已经嫌长。有这份实测值就能按「开销 + 正文」给它起底（settleContextAfterShrink）。
 * 撤回**不拿它做绝对落值**：上一轮跑过工具时这里存的其实是「system + schema + 那一发的工具轨迹」，
 * 轨迹重量下一轮并不发出去，用它落值会让同一条撤回的降幅忽大忽小（见 settleContextAfterRetract）。
 */
/**
 * 「正文之外那一坨」的**旧口径**备份：system + 工具 schema + 那一发真的带上过的工具轨迹（实测值 − 当时正文）。
 *
 * 注意：**用量显示已经不再读它了**（第一百轮改口径时去掉的）。原因是它是个混合量 ——
 * 上一轮只要跑过工具，那几十万 token 的工具结果就被算成了「固定开销」，
 * 拿它当「下一发要发的东西里正文之外那部分」会虚高好几倍（实测 chat 70 存了 98449，真值 14k 出头）。
 * 现在显示用 `ctx_overhead_est`（同尺实测，不含工具结果），兜底用全机参照值 globalOverhead()。
 * 这一列仍然写、仍然随导出导入走，只是降级成历史数据，留给以后做分析用。
 */
function overheadTokens(chatId) {
  try {
    return Math.max(0, Number(db.prepare('SELECT ctx_overhead_tokens FROM ai_chats WHERE id = ?').get(chatId)?.ctx_overhead_tokens) || 0);
  } catch (e) { return 0; }   // 旧库无列
}

/**
 * 「正文之外那一坨」的**本地估算**（system 提示词 + 工具 schema，不含工具结果）。
 * 与上面那个 overheadTokens 的区别：那个是「真实回执 − 当时正文」倒推的混合量，只在有回执时才准；
 * 这个是每次真发请求前直接量出来的同一把尺（与正文估算同一个函数量），所以能和正文估算直接相加。
 */
function overheadEstTokens(chatId) {
  try {
    return Math.max(0, Number(db.prepare('SELECT ctx_overhead_est FROM ai_chats WHERE id = ?').get(chatId)?.ctx_overhead_est) || 0);
  } catch (e) { return 0; }   // 旧库无列
}

function setOverhead(chatId, tokens) {
  const n = Math.max(0, Math.round(Number(tokens) || 0));
  if (!chatId || !(n > 0)) return;
  try {
    db.prepare('UPDATE ai_chats SET ctx_overhead_tokens = ? WHERE id = ?').run(n, chatId);
  } catch (e) { /* 旧库无列时忽略 */ }
}

/**
 * 「正文之外那坨」的**全机参照值**（system 提示词 + 工具 schema + AGENTS.md + 技能清单）。
 *
 * 它对同一个安装配置下的所有会话都差不多 —— 同一份提示词、同一批工具。所以一条会话还没发过请求、
 * 自己那份 `ctx_overhead_est` 还是 0 时，拿这个值兜底。为什么需要：只报正文会低估一个数量级
 * （实测「三条短消息正文 38 tok，整包 5619 tok」），界面就会显示个位数百分比，而模型那边早已经嫌长。
 *
 * 内存一份 + settings 一份：重启之后、这条会话还没发过请求之前，也有个数可用，
 * 不会退回「只剩正文」那种离谱的小值。
 */
let globalOverheadEst = null;
function globalOverhead() {
  if (globalOverheadEst != null) return globalOverheadEst;
  let v = 0;
  try {
    v = Math.max(0, Number(db.prepare("SELECT value FROM settings WHERE key = 'ctx_overhead_est_global'").get()?.value) || 0);
    if (!v) {
      // 那个键是「这个进程第一次真发请求」时写下的；在那之前（刚启动、或刚从旧版本升上来）
      // 拿库里各会话实测过的那一坨取中位数当参照：它们是同一个安装配置下的同一坨东西
      // （同一份提示词、同一批工具），中位数比「退回 0」准得多，也不会被个别超大的 AGENTS.md 带跑偏。
      const vals = db.prepare('SELECT ctx_overhead_est AS v FROM ai_chats WHERE ctx_overhead_est > 0')
        .all().map(r => Number(r.v)).filter(n => n > 0).sort((a, b) => a - b);
      if (vals.length) v = vals[Math.floor(vals.length / 2)];
    }
  } catch (e) { /* 读不到就当没有 */ }
  globalOverheadEst = v;
  return v;
}
function setGlobalOverhead(tokens) {
  const n = Math.round(Number(tokens) || 0);
  if (!(n > 0)) return;
  const prev = globalOverhead();
  // 量级守卫：这一坨是「同一份提示词 + 同一批工具」，同一台机器上不该跳三倍。
  // 跳了说明这次量到的是畸形包（超长 AGENTS.md 临时注入、某协议把 schema 塞进 system 等），
  // 采信就会把**所有会话**的兜底值一起带偏 —— 那是「正常用着用着上下文口径就变了」的来源之一。
  if (prev > 0 && (n > prev * 3 || n < prev * 0.34)) return;
  // 变化不超过 2%（且至少 50 tok）就不写库，免得每发请求都 UPDATE settings
  if (prev && Math.abs(n - prev) <= Math.max(50, prev * 0.02)) { globalOverheadEst = n; return; }
  globalOverheadEst = n;
  try {
    db.prepare("INSERT INTO settings (key, value) VALUES ('ctx_overhead_est_global', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(n));
  } catch (e) { /* 写不进也不影响请求 */ }
}

/**
 * 上下文「真的变小了」之后的统一收口（导入会话用）。
 * 用量按库算：库里少了它就少，不需要再落任何值。这里只清掉两样**旧口径的残留** ——
 * 生成期那份临时估算，以及记在「改之前那个大包」上的锚点。
 */
function settleContextAfterShrink(chatId) {
  if (!chatId) return null;
  clearLivePackage(chatId);
  clearContextAnchor(chatId);
  return chatContextUsage(chatId);
}

/**
 * 撤回消息（含「从此回退」）的收口：正文与部件都删掉了，用量自己就变小了。
 * deleted 参数只为兼容调用点。
 */
function settleContextAfterRetract(chatId, deleted) {
  if (!chatId) return null;
  clearLivePackage(chatId);
  /* 锚点**不清**。
   *
   * used = 锚点真实值 + (现在整包 − 记锚点那一刻的整包)，撤回只是让「现在整包」变小，
   * 差值天然就是删掉那一段的量 —— 这正是用户要看到的「减少幅度」。
   * 以前这里连锚点一起清（clearContextAnchor），撤回后 used 退回**纯本地估算**
   * （本机尺子比真实高约 20%），屏幕上就出现「撤了一条 1k tok 的消息，百分比反而涨了」。
   *
   * 唯一需要清锚点的时机是压缩之后（reanchorAfterCompress）：那时候上游看到的包
   * 已经不是原样重放了，锚点对应的整包真的不存在了。撤回不改变这一点。
   */
  return chatContextUsage(chatId);
}

function noteLivePackage(chatId, msgs, tools) {
  if (!chatId || !Array.isArray(msgs)) return;
  try {
    const t = packageTokens(msgs, tools);
    // 「正文之外那一坨」= system（第 0 条）+ 工具 schema，不含任何工具结果。
    // 它是 used 的一部分（见 chatContextUsage：local = 正文 + 这坨），
    // 也是撞上超长时估算「上游到底收到了多大一包」的依据（noteCeilingFromLive）。
    const oh = packageTokens(msgs[0] && msgs[0].role === 'system' ? [msgs[0]] : [], tools);
    livePkgByChat.set(Number(chatId), { tokens: t, oh, at: Date.now() });
    if (oh > 0) {
      // 这一坨是「同一个安装配置下所有会话共用」的（同一份提示词、同一批工具），所以同时记一份全机参照值：
      // 一条会话还没发过请求时，用量显示就靠它兜底，不至于退回「只报正文」那种低估一个数量级的数。
      setGlobalOverhead(oh);
      const prev = overheadEstTokens(chatId);
      // 变化超过 2%（或至少 50 tok）才写库，免得每发都 UPDATE 一次
      if (Math.abs(oh - prev) > Math.max(50, prev * 0.02)) {
        db.prepare('UPDATE ai_chats SET ctx_overhead_est = ? WHERE id = ?').run(Math.round(oh), chatId);
      }
    }
  } catch (e) { /* 估算失败不影响请求 */ }
}

function clearLivePackage(chatId) { livePkgByChat.delete(Number(chatId)); }

/** 只在「这一场生成还活着」时采信：超过 10 分钟没刷新就当成陈旧值 */
function livePackageRaw(chatId) {
  const rec = livePkgByChat.get(Number(chatId));
  if (!rec) return null;
  if (Date.now() - rec.at > 10 * 60 * 1000) { livePkgByChat.delete(Number(chatId)); return null; }
  return rec;
}

function livePackageTokens(chatId) {
  const rec = livePackageRaw(chatId);
  return rec ? rec.tokens || 0 : 0;
}

/**
 * 估算尺的校准系数：同一个请求体，「上游真实回执的 prompt_tokens」÷「本地 packageTokens」。
 * 这把尺（CJK 0.6 tok/字、其余 0.25）和真实 tokenizer 差多少，谁也没资格拍一个数 ——
 * 所以配一对存下来，用它自己量自己。0 = 这条会话还没校过（按 1 用）。
 */
function estCalib(chatId) {
  try {
    const v = Number(db.prepare('SELECT ctx_est_calib FROM ai_chats WHERE id = ?').get(chatId)?.ctx_est_calib) || 0;
    return v > 0 ? v : 0;
  } catch (e) { return 0; }   // 旧库无列
}

/**
 * 手动压缩对「正在跑的那一轮」生效的口子。
 *
 * `/press`、`/context` 是独立的 HTTP 请求：它们改库（写摘要、把旧消息 archived=1、重设锚点），
 * 但回合中间那个循环手里还攥着**压缩前**的整包 `upstreamMsgs`。于是界面按新锚点显示 3%，
 * 实际发出去的仍是全文 —— 这就是他说的「压完看着空了，模型那边还是撑爆」。
 * 这里只放一个脏标记：下一发请求前（安全边界）按 `buildBaseMsgs()` 重建基底，输出一个字都不打断。
 */
const baseDirtyChats = new Set();
const markBaseDirty = (chatId) => { const n = Number(chatId); if (n) baseDirtyChats.add(n); };
function consumeBaseDirty(chatId) {
  const n = Number(chatId);
  if (!n || !baseDirtyChats.has(n)) return false;
  baseDirtyChats.delete(n);
  return true;
}

/* ══════════════════════════════════════════════════════════════════════════════
 * 「什么进上下文」的唯一一份定义。
 *
 * 上游每发一次请求，正文部分必然是 assembleHistoryBase() 的返回值，再当场叠加少数几条合成消息。
 * 用量显示（chatContextUsage）、主循环装配（buildBaseMsgs）都必须走这里 ——
 * 只要有两处各自拼一遍，「界面显示的」和「真正发出去的」迟早分家，而历史上每一次错账都是这么来的。
 *
 * 【进上下文】
 *   1. system 提示词（身份 + 规范 + 技能清单 + 工具索引 + AGENTS.md）。不在这里，由主循环加；
 *      它的重量单独记在 ctx_overhead_est 里，用量函数负责加上。
 *   2. 工具 schema（native 协议下的 activeAgentTools；文本协议下没有）。同上，算进 ctx_overhead_est。
 *   3. ai_chats.summary —— 作为一对合成消息（user 摘要 / assistant 确认）插在历史最前面。
 *   4. ai_chat_messages 里 COALESCE(archived,0)=0 的消息，按 id 升序，最新的在后。
 *      截断后开头若是悬挂的 assistant（它对应的 user 已被截掉），一直丢到最近一条 user 为止 ——
 *      畸形上下文比少几条更糟。
 *   5. 继续生成指令（continueSynthetic）、子智能体交回（subagent.takeDeliveries）。不落库，由主循环加。
 *   6. 本场生成内的工具调用与工具结果（upstreamMsgs 内存里那把）。**不落库，回合结束即从上下文消失。**
 *
 * 【不进上下文】
 *   · archived=1 的消息：正文仍在库里、界面上照常显示，但不再发给上游。
 *   · steps_json（工具轨迹）：只有**中断的回合**把 turntrace.traceDigest 拼进 assistant 正文，
 *     才间接进上下文；正常跑完的回合不拼 —— 所以「上一轮读过的文件内容」下一轮是真的不在上下文里。
 *   · reasoning（思考过程）：只有被手动停止、且正文为空的回合才并入正文。
 *   · usage_json / speaker / model_row_id / created_at / unfinished：纯记账与界面字段。
 *   · 超出 HISTORY_MAX_MESSAGES 的旧消息（防呆上限，正常路径下压缩会先把它们归档）。
 *   · 图片超过 protocols.MAX_IMAGES_PER_REQUEST 张的部分（只保留最近那几张）。
 * ══════════════════════════════════════════════════════════════════════════════ */

/* ══════════════════════════════════════════════════════════════════════════════
 * 会话部件：工具调用与工具结果**入库**
 *
 * 以前：assistant 正文进 ai_chat_messages，工具轨迹进 steps_json（只给界面看），
 * 而真正发给上游的工具往返只活在内存 upstreamMsgs 里，回合结束即蒸发。
 * 结果就是「上一轮读过的文件，下一轮真的不在上下文里」，模型只能反复读、或者忘掉刚查到的结论。
 *
 * 现在：一次工具往返 = 若干条 ai_chat_parts（text / tool_call / tool_result），
 * 跟正文一样落库，下一发按原顺序重放。三个关键约束：
 *   ① turn_id = 回合开始时那条 user 消息的 id —— 归属当场就有，跑崩了也不会留下无主部件；
 *   ② 顺序靠自增 id —— assistant(tool_calls) 必须在它对应的 tool 消息之前；
 *   ③ 落库即裁剪（ctxparts.pruneToolOutput：50KiB/2000 行触发，保留头 800 行 + 尾 200 行、总量 ≤12k tok），
 *      否则「结果进上下文」会立刻变成「结果撑爆上下文」。
 * ══════════════════════════════════════════════════════════════════════════════ */

const insertPartStmt = () => db.prepare(
  'INSERT INTO ai_chat_parts (chat_id, turn_id, kind, call_id, name, payload, meta) VALUES (?, ?, ?, ?, ?, ?, ?)'
);

/** 记一条部件。失败不抛（上下文记账永远不该弄崩一次对话）。 */
function appendChatPart(chatId, turnId, part) {
  if (!chatId || !turnId || !part || !part.kind) return 0;
  try {
    const info = insertPartStmt().run(
      Number(chatId), Number(turnId), String(part.kind),
      String(part.call_id || ''), String(part.name || ''),
      String(part.payload == null ? '' : part.payload),
      JSON.stringify(part.meta || {})
    );
    return Number(info.lastInsertRowid) || 0;
  } catch (e) {
    return 0;
  }
}

/**
 * 历史工具结果的**总量** pruner（第二层，削「可逆的」）。
 *
 * 只用在一个地方：**上下文已达压缩线**、准备压缩之前先试一次。
 *
 * 第一百一十八轮的事故就是这里：以前它在 maybeAutoCompress 的最前面被无条件调用，
 * 预算按「窗口 10%」算，W=200k 时只有 20,000 tok —— 而单条工具结果硬顶就有 16,000 tok。
 * 于是读了两个文件就「超出预算」，模型刚看过的内容被抹成占位符，用户在 16% 就被迫压缩。
 * 现在两道闸门：
 *   ① 调用方必须先确认 used >= 压缩线，没到线一条都不动（见 maybeAutoCompress）；
 *   ② 目标水位是「压缩线 × 0.85」而不是窗口百分比 —— 只削到刚好不必牺牲对话摘要，
 *      而不是把工具结果砍到窗口的十分之一；
 *   ③ 当前回合的工具结果永不清理（模型下一步就要用）。
 *
 * 返回清理条数（>0 时调用方要 rebuild base）。
 */
function pruneToolParts(chatId, limit, opts = {}) {
  if (!chatId) return 0;
  const win = Number(limit) || resolveContextWindow(chatId).limit || 0;
  const line = Number(opts.line) || 0;
  const used = Number(opts.used);
  // 闸门①：没给压缩线、或还没到线 —— 一条都不动。宁可留给压缩，也不悄悄删用户的历史。
  if (!(line > 0) || !(used > 0) || used < line) return 0;
  let rows = [];
  try {
    rows = db.prepare(
      `SELECT p.id, p.turn_id, p.name, p.payload, p.meta
         FROM ai_chat_parts p
         JOIN ai_chat_messages m ON m.id = p.turn_id AND m.chat_id = p.chat_id
        WHERE p.chat_id = ? AND p.kind = 'tool_result' AND COALESCE(m.archived, 0) = 0
        ORDER BY p.id ASC`
    ).all(chatId);
  } catch (e) { return 0; }
  if (!rows.length) return 0;
  const items = rows.map((r) => {
    let meta = {};
    try { meta = r.meta ? JSON.parse(r.meta) : {}; } catch (e) { meta = {}; }
    return {
      id: r.id, name: r.name, turn_id: r.turn_id, text: r.payload || '', meta,
      tokens: Number(meta.tokens) || estimateTokens(r.payload || ''),
      chars: String(r.payload || '').length,
    };
  });
  // 闸门②：目标 = 压缩线 × 0.85。工具结果只准占到「目标 − 非工具部分」，
  // 非工具部分（正文、system、schema）本身就把水位顶过目标时，只保最近的 protect。
  const total = items.reduce((n, it) => n + Math.max(0, it.tokens), 0);
  const nonTool = Math.max(0, used - total);
  const target = Math.max(1, Math.floor(line * ctxparts.PRUNE_TARGET_RATIO));
  const protect = ctxparts.protectForWindow(win);
  const budget = Math.max(protect, target - nonTool);
  // 闸门③：当前回合一整段受保护
  let curTurn = 0;
  try {
    const r = db.prepare(
      "SELECT MAX(id) AS id FROM ai_chat_messages WHERE chat_id = ? AND role = 'user' AND COALESCE(archived, 0) = 0"
    ).get(chatId);
    curTurn = Number(r && r.id) || 0;
  } catch (e) { curTurn = 0; }
  const pr = ctxparts.pruneHistoryResults(items, { budget, protect, keepTurnId: curTurn });
  if (!pr.pruned) return 0;
  const upd = db.prepare('UPDATE ai_chat_parts SET payload = ?, meta = ? WHERE id = ?');
  try {
    db.transaction(() => {
      for (let i = 0; i < pr.items.length; i++) {
        const it = pr.items[i];
        if (!it.pruned) continue;
        const meta = { ...(items[i].meta || {}), tokens: it.tokens, pruned: true };
        upd.run(it.text, JSON.stringify(meta), it.id);
      }
    })();
  } catch (e) { return 0; }
  markBaseDirty(chatId);
  return pr.pruned;
}

/**
 * 写一条工具结果部件（写入即裁剪）。
 *
 * 返回值就是「实际进上下文的那段文本」—— 调用方必须用它去回喂 upstreamMsgs，
 * 否则「发出去的」和「库里记的」从这一刻起就分家了（界面数字、压缩判定全跟着错）。
 */
function appendToolResultPart(chatId, turnId, call, text, textMode) {
  const raw = String(text == null ? '' : text);
  // 裁剪可关（设置 → 常规 的 round_tool_fold）：关掉时仍有一个 512KB 的硬上限防脏数据。
  const pruned = roundToolFoldOn()
    ? ctxparts.pruneToolOutput(raw, { key: `${chatId}|${call.id || call.name}|${raw.length}|${raw.slice(0, 80)}` })
    : { text: raw.length > 524288 ? raw.slice(0, 524288) + '\n…[单条结果超过 512KB，其余部分已丢弃]' : raw, meta: { tokens: estimateTokens(raw), raw_chars: raw.length, truncated: raw.length > 524288 } };
  appendChatPart(chatId, turnId, {
    kind: 'tool_result',
    call_id: call.id || '',
    name: call.name || '',
    payload: pruned.text,
    meta: { ...pruned.meta, text: !!textMode },
  });
  return pruned.text;
}

// SQLite triggers advance the revision even for same-length edits, restores and archived rows.
const histMeasureCache = new Map();
function historyKey(chatId) {
  const sig = historyRevision(db, chatId);
  return sig && `${sig}:${attachmentRevision}`;
}
function rememberHistory(sig, data) {
  const rec = { tok: data.tok, count: data.count, parts: data.parts, by: data.by };
  if (sig) {
    if (histMeasureCache.size >= 200) histMeasureCache.delete(histMeasureCache.keys().next().value);
    histMeasureCache.set(sig, rec);
  }
  return rec;
}
function measureHistory(chatId) {
  const sig = historyKey(chatId);
  return (sig && histMeasureCache.get(sig)) || rememberHistory(sig, assembleHistoryBase(chatId, { measureOnly: true }));
}

async function measureHistoryInBackground(chatId) {
  const sig = historyKey(chatId);
  const cached = sig && histMeasureCache.get(sig);
  if (cached) return cached;
  const images = [...imageStore.keys()];
  const docs = pasteDocs.ids();
  const data = await readInBackground(db.name, 'history', { chatId, images, docs }, sig || `chat:${chatId}`);
  if (!data.key || `${data.key}:${attachmentRevision}` !== sig || historyKey(chatId) !== sig) return null;
  return rememberHistory(sig, data);
}

/**
 * 上下文用量 —— opencode / DSH 口径（第一百一十六轮：删掉校准尺，锚点改成整发）。
 *
 * 只回答一个问题：「下一次请求要发出去的那一包有多大？」
 *
 *     整包 = 摘要 + 未归档消息 + 工具往返部件 + 正文之外的开销（system + 工具 schema）
 *     used = 锚点(真 token) + (现在整包 − 记锚点那一刻的整包)
 *
 * 锚点 = 最近一次真实回执的「整发」（prompt + completion + reasoning），
 * 锚点整包 = 同一时刻本地估算的整包。两边口径对齐，相减只留下「锚点之后新增/减少的那一段」。
 *
 * 没有校准尺（opencode 与 DSH 都没有这个东西）：那把「真实 prompt ÷ 本地估算」的乘数
 * 会让同一份历史在不同回合被换算成不同数字（取决于这一段里中文/代码/工具输出的比例），
 * 而它换来的精度是假的 —— 增量本来就是估算，历史部分本来就是真实回执。
 * 实测本机那把这尺是 0.8337（本地估比真实高 20%），删掉它之后首发的估算会偏高约 20%，
 * 那正是「宁多不少」的方向。
 *
 * 没有高水位：工具结果现在就在库里（ai_chat_parts），回合结束不会蒸发，
 * 数字自然只随内容涨落；压缩 / 撤回 / 总量 pruner 会让它下降 —— 那几次是上下文真的变小了。
 * 没有推断窗口：分母只有「你设的 → 模型声明的 → 全局默认」，撞过超长才被实测天花板封顶。
 */
/**
 * 「下一次请求要发出去的那一包」的本地估算 —— **唯一**定义。
 *
 * 锚点记录与显示必须用同一个函数：以前锚点那边自己拼了一遍（漏了 globalOverhead 兜底），
 * 算出来的 aLocal 比 local 少一截，于是「增量」每发都凭空多出那次开销。
 */
/**
 * 本轮已注入、但**只活在内存 upstreamMsgs 里**的 /insert 内容（`takeInsertBuffer` 取出即清库）。
 *
 * 不记这一笔，用量面板就会漏算：发出去的包里有这段提示词、库里查不到，
 * 于是「插了 2000 字进去，百分比一点没动」。它跟着这一轮走 —— 轮结束就清掉，
 * 因为下一轮重建 base 时这段已经不存在了（注入本来就是一次性的）。
 */
const insertedTokByChat = new Map(); // chatId -> { tokens, at }

function noteInsertedTokens(chatId, text) {
  const t = estimateTokens(String(text || ''));
  if (!chatId || t <= 0) return;
  const prev = insertedTokByChat.get(Number(chatId));
  // 同一轮里可能注入多次（多个安全边界），累加而不是覆盖
  const sum = (prev && Date.now() - prev.at < 30 * 60 * 1000 ? prev.tokens : 0) + t;
  insertedTokByChat.set(Number(chatId), { tokens: sum, at: Date.now() });
}

function clearInsertedTokens(chatId) { insertedTokByChat.delete(Number(chatId)); }

function insertedTokens(chatId) {
  const rec = insertedTokByChat.get(Number(chatId));
  if (!rec) return 0;
  if (Date.now() - rec.at > 30 * 60 * 1000) { insertedTokByChat.delete(Number(chatId)); return 0; }
  return rec.tokens;
}

function localPackageEstimate(chatId, opts = {}) {
  const hist = opts.history || measureHistory(chatId);
  const oh = Math.max(0, Number(opts.overhead) || 0) || overheadEstTokens(chatId) || globalOverhead() || 0;
  const outTok = opts.noLive ? 0 : liveOutTokens(chatId);
  // /insert 注入的那段不在库里（取出即清空），但它确实在发出去的包里 —— 单独加回来
  const injected = opts.noLive ? 0 : insertedTokens(chatId);
  return { hist, body: hist.tok, oh, outTok, injected, total: oh + hist.tok + outTok + injected };
}

function chatContextUsage(chatId, opts = {}) {
  const pack = localPackageEstimate(chatId, opts);
  const hist = pack.hist;
  const body = pack.body;
  const oh = pack.oh;
  const calib = estCalib(chatId) || 1;
  // 生成中还没入库的输出：与整包同一把尺（估算）。
  // 工具轮里它每结束一发就被 clearLiveOut 归零（那段输出已经随部件/回复落库，不清就会算两遍）。
  const outTok = pack.outTok;
  // 「下一次请求要发出去的那一包」的本地估算
  const local = pack.total;
  const aReal = anchorRealTokens(chatId);
  const aLocal = anchorBodyTokens(chatId);
  /* 主口径 —— 与 opencode / DSH 一字不差的公式：
   *
   *     used = 锚点(真 token) + (现在整包 − 记锚点那一刻的整包)
   *
   * 锚点 = 最近一次真实回执的「整发」（prompt + completion + reasoning，opencode 的 measured），
   * 锚点整包 = 那一发结束时本地估算的整包（含那次输出）。两边口径对齐，相减得到的就是
   * 「锚点之后新增/减少的那一段」，全程不乘任何缩放系数。
   *
   * 为什么不再乘校准尺（这一轮删掉的东西）：opencode 与 DSH 都没有这个系数。
   * 它们只让误差落在「增量」上——因为增量本来就是估算的，而历史部分用真实回执。
   * 我们额外乘一把「真实 prompt ÷ 本地估算」的尺子，等于把估算偏差又乘回历史之上，
   * 而这把尺子取决于这一段内容的构成（中文多则偏大、代码多则偏小），
   * 于是同一份历史在不同回合被换算成不同数字——正是「百分比自己会动」的来源。
   * 实测本机的尺子长这样：ctx_est_calib = 0.8337（本地估比真实高约 20%）。
   *
   * 允许增量为负：压缩、撤回、总量 pruner 写回库都会让包真的变小，此时数字就该变小
   * （opencode 的 estimated 与 DSH 的 signed surfaceDelta 都是这个行为）。
   */
  const hasAnchor = aReal > 0 && aLocal > 0;
  const used = hasAnchor
    ? Math.max(0, Math.round(aReal + (local - aLocal)))
    : Math.max(0, Math.round(local));
  const { limit, configured, source, effective_limit, effective_source } = resolveContextWindow(chatId);
  return {
    used,
    // 兼容字段：next_request / live / peak 现在都是同一个量。
    // 工具结果入库之后，「这一发」和「下一发」在内容上是同一件事 —— 不再需要两套数字互相解释。
    next_request: used,
    live: used,
    peak: 0,
    body,
    high_water: 0,
    overhead: oh,
    calib,
    anchored: aReal > 0 && aLocal > 0,
    anchor_real: aReal,
    anchor_body: aLocal,
    overhead_source: oh > 0 ? 'est' : 'none',
    basis: 'next-request',
    // 分母就是你**设的那个窗口**；只有上游真的以「输入超长」拒过某一包时才会被实测天花板封顶。
    limit: effective_limit,
    limit_source: source,
    configured_limit: configured,
    effective_source,
    history_count: hist.count,
    history_tok: body,
    overhead_tok: oh,
    tool_parts: hist.parts || 0,
    ceiling: ceilingTokens(chatId),
  };
}

/**
 * 压缩之后：整包变小了，锚点必须作废（它记的是压缩前那一发），下一发真实回执重新校准。
 * 高水位已经不存在了 —— 用量按库算，库里少了它就少，不需要额外落值。
 */
function reanchorAfterCompress(chatId) {
  clearLivePackage(chatId);
  clearContextAnchor(chatId);
}

/**
 * 收到一发真实回执：记锚点（口径照 opencode 的 `measured`）。
 *
 *   real  = prompt_tokens + completion_tokens + reasoning_tokens
 *   local = 这一发结束时本地估算的整包（含这次输出 —— 此刻它还没入库，走 liveOut）
 *
 * 为什么 real 要带上输出：下一发重放的正是「这一发吃进去的整包 + 它吐出来的 assistant 消息」，
 * 而 anchor 与 local 必须描述同一件事。opencode 的 `estimatePrompt` 就是这么算的
 * （`input + cache.read + cache.write + output + reasoning`），它估的「锚点之后新增」才不重不漏。
 * 以前这里只存 prompt，local 却含输出，两者差一条回复 —— 增量里凭空少算一段。
 *
 * 校准值 ctx_est_calib 仍写一份，**只作诊断**（真实 prompt ÷ 本地整包估算），
 * 不再参与 used：opencode 与 DSH 都没有这个乘数（见 chatContextUsage 的注释）。
 */
function recordContextAnchor(chatId, usage, localEst) {
  if (!chatId || !usage) return;
  const prompt = Math.round(Number(usage.prompt_tokens) || 0);
  if (!(prompt > 0)) return;
  const real = prompt
    + Math.round(Number(usage.completion_tokens) || 0)
    + Math.round(Number(usage.reasoning_tokens) || 0);
  // 与显示用同一个函数：锚点整包 / 当前整包必须是同一把尺，否则相减出来的增量是假的。
  //
  // 依赖一个顺序约束：**这一发的输出在这个时候还没入库**（正文/部件都在回合末尾才写），
  // 所以 pack.total 里的 liveOut 就是它、且只有它 —— 不会重复也不会漏。
  // 改动调用顺序（比如先 appendChatPart 再记锚点）必须回到这里重新对账。
  const pack = localPackageEstimate(chatId);
  const local = Math.max(1, Math.round(pack.total));
  setContextAnchor(chatId, real, local);
  const ratio = prompt / local;
  if (Number.isFinite(ratio) && ratio > 0) {
    try { db.prepare('UPDATE ai_chats SET ctx_est_calib = ? WHERE id = ?').run(Math.min(6, Math.max(0.2, ratio)), chatId); } catch (e) { /* 旧库无列 */ }
  }
  clearLivePackage(chatId);
}

// 手动压缩（/press 指令）。不传 model_row_id 就用本会话正在用的那个模型，
// 而不是报「请先选择一个模型」——那等于把功能锁死了。
function modelRowForCompress(chatId, modelRowId) {
  const SELECT = `
    SELECT m.model_id, p.base_url, p.api_key, p.proxy_enabled, p.proxy_host, p.proxy_port,
           p.api_style, p.full_url, p.max_tokens, p.custom
    FROM ai_models m JOIN ai_providers p ON m.provider_id = p.id WHERE m.id = ?
  `;
  const given = parseInt(modelRowId);
  if (Number.isInteger(given) && given > 0) {
    const row = db.prepare(SELECT).get(given);
    if (row) return row;
  }
  const own = db.prepare('SELECT model_row_id FROM ai_chats WHERE id = ?').get(chatId);
  if (own?.model_row_id) {
    const row = db.prepare(SELECT).get(own.model_row_id);
    if (row) return row;
  }
  // 会话记的模型已被删：退到库里第一个可用模型
  const any = db.prepare('SELECT id FROM ai_models ORDER BY id ASC LIMIT 1').get();
  return any ? db.prepare(SELECT).get(any.id) : null;
}

// 手动压缩（/press 指令 + 右栏「压缩上下文」按钮）
// 为什么改成 SSE 而不是普通 JSON：一次摘要要等上游十几到几十秒，以前这段时间界面上什么都没有
// （按钮连 disabled 都没有），没人判断得了「在跑」还是「卡死」。事件形状与自动压缩完全一致
// （t:'compress' 的 start/skipped/done/failed），前端那套压缩卡片直接复用。
// 校验类的失败仍然回 JSON —— 那种情况压根没开始跑，不需要进度。
router.post('/chat/press', wrap(async (req, res) => {
  const chatId = parseInt(req.body?.chat_id);
  if (!Number.isInteger(chatId) || chatId < 1) return fail(res, 400, '无效的对话ID');
  const chat = db.prepare('SELECT id FROM ai_chats WHERE id = ? AND user_id = ?').get(chatId, 1);
  if (!chat) return fail(res, 404, '对话不存在');
  const modelRow = modelRowForCompress(chatId, req.body?.model_row_id);
  if (!modelRow) return fail(res, 400, '本机没有可用模型，无法压缩。请先到「模型」页添加提供商与模型。');
  // 与「这一回合还在跑」互斥：压缩会归档旧消息、重写摘要与锚点，而那一轮手里攥的是压缩前的整包，
  // 两边各记各的账，屏幕上的数就和模型实际吃进去的彻底脱节（前端此时会把压缩按钮置灰，这里是第二道闸）。
  if (liveTurnChats.has(chatId)) return fail(res, 409, '这条会话还在生成，先停止或等这一轮跑完再压缩');
  if (pressingChats.has(chatId)) return fail(res, 409, '这条会话已经有一次压缩在跑了');
  pressingChats.add(chatId);
  // 这一轮的编号：广播帧带上它，发起方据此把「自己这轮的回声」丢掉。
  // 只靠 x-kh-client 头不够 —— 经过任何一层会吞自定义头的代理，发起方就会把自己的轮次
  // 再渲染一遍（界面里叠出好几份相同回复就是这么来的）。
  const runId = require('crypto').randomUUID();
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
    'X-KH-Run-Id': runId
  });
  const send = (obj) => {
    try {
      res.write(`data: ${JSON.stringify(obj)}\n\n`);
      if (typeof res.flush === 'function') res.flush();
    } catch (e) { /* 客户端已断开 */ }
  };
  let sig = null;
  let beat = null;
  try {
    const { limit, configured, source } = resolveContextWindow(chatId);
    const usage = chatContextUsage(chatId);
    const pct = limit ? Math.round(usage.used / limit * 100) : 0;
    // from 是「窗口从哪来」（与自动压缩同一个字段、同一套文案），manual 才是「谁按的」：
    // 手动压缩没有 80% 这条线，卡片文案不能写成「已达 80%」。
    const fromLabel = { chat: '会话设定', model: '模型上限', default: '全局默认' }[source] || source || '';
    send({ t: 'compress', phase: 'start', used: usage.used, limit, configured, percent: pct, basis: usage.basis, from: fromLabel, manual: true, model: modelRow.model_id });
    const dispatcher = proxylayer.proxyFor(modelRow);
    // 关窗口 / 切走页面就中止上游请求，别让它继续烧钱（和主对话那条 res 'close' 同一套判据）
    sig = openCompressSignal(chatId, null, true);
    res.on('close', () => { if (!res.writableEnded) sig.abort(); });
    // 进度心跳：摘要是一次「发出去 → 等几十秒」的请求，中间一个字都没有。
    // 以前这段时间界面上只有一句静态的「正在压缩…」，看着跟卡死一样（他这轮报的「压缩过程未体现」）。
    beat = setInterval(() => send({ t: 'compress', phase: 'running', elapsed_ms: sig.elapsed(), manual: true }), 2000);
    if (beat.unref) beat.unref();
    try {
      const r = await compressChat(chatId, { ...modelRow, base_url: modelRow.base_url }, dispatcher, sig.signal, send);
      if (r.skipped) {
        send({ t: 'compress', phase: 'skipped', used: usage.used, limit, percent: pct, message: r.message || '最近交互保留中，没有可压缩的内容' });
      } else {
        const after = chatContextUsage(chatId);
        // 让正在跑的那一轮在下次发请求前换基底，否则界面显示压完了、发出去的还是压缩前那份全文
        markBaseDirty(chatId);
        send({
          t: 'compress', phase: 'done', used: usage.used, limit, percent: pct,
          after: after.used, after_basis: after.basis, chars: r.length, archived: r.archived,
          summary: r.summary, model: modelRow.model_id,
        });
      }
    } catch (e) {
      // 取消 ≠ 失败：用户点了「取消压缩」时历史一个字节都没改，不该报红；
      // 前端那颗按钮这时要变回「压缩上下文」，卡片写「已取消」。
      const aborted = e && (e.name === 'AbortError' || e.code === 'ABORT_ERR' || /abort/i.test(String(e.message || '')));
      if (aborted) {
        send({ t: 'compress', phase: 'cancelled', used: usage.used, limit, percent: pct, message: '已取消压缩，历史保持原样' });
      } else {
        send({ t: 'compress', phase: 'failed', used: usage.used, limit, percent: pct, message: String(e.message || e).substring(0, 160) });
      }
    }
  } finally {
    if (beat) clearInterval(beat);
    if (sig) sig.cleanup();
    pressingChats.delete(chatId);   // 无论走到哪一条出口，这条会话的「压缩中」都必须放手
  }
  res.end();
}));

// 取消正在跑的压缩（手动 / 自动都算）。他这轮点名的「压缩无法取消」：
// 以前只有「关掉页面 / 切走」能让它停，而界面上一颗能点的按钮都没有。
router.post('/chat/press/cancel', wrap((req, res) => {
  const chatId = parseInt(req.body?.chat_id);
  if (!Number.isInteger(chatId) || chatId < 1) return fail(res, 400, '无效的对话ID');
  const rec = compressAborters.get(chatId);
  if (!rec) return ok(res, { cancelled: false, message: '这条会话当前没有正在跑的压缩' });
  rec.ac.abort();
  logbus.push({ tag: 'op', text: `会话 ${chatId} 的上下文压缩已按用户要求取消（已跑 ${Math.round((Date.now() - rec.startedAt) / 1000)} 秒）` });
  ok(res, { cancelled: true, message: '已取消压缩，历史保持原样' });
}));

// 设定上下文窗口并立即压缩（/context 指令）
router.post('/chat/context', wrap(async (req, res) => {
  const chatId = parseInt(req.body?.chat_id);
  const limit = parseInt(req.body?.limit);
  if (!Number.isInteger(chatId) || chatId < 1) return fail(res, 400, '无效的对话ID');
  if (!Number.isInteger(limit) || limit < 1000 || limit > 2147483647) {
    return fail(res, 400, '上下文窗口需为 1000 ~ 2147483647 的整数（token 数）');
  }
  const chat = db.prepare('SELECT id FROM ai_chats WHERE id = ? AND user_id = ?').get(chatId, 1);
  if (!chat) return fail(res, 404, '对话不存在');
  // 这条路由「设完窗口顺手压一次」，所以和 /press 用同一套互斥（判定挡在写库之前：被拒不等于半个改动落了下去）
  if (liveTurnChats.has(chatId)) return fail(res, 409, '这条会话还在生成，等这一轮跑完再改窗口（改窗口会顺带压缩历史）');
  if (pressingChats.has(chatId)) return fail(res, 409, '这条会话已经有一次压缩在跑了');
  db.prepare('UPDATE ai_chats SET context_limit = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(limit, chatId);

  // 改窗口**不等于**要压缩。以前这条路由无条件压一次：把窗口从 1M 调到 500k、当前才用 3%，
  // 也照样把历史归档进摘要 —— 摘要是有损的，用户只是改了把尺子，却白白丢了一段细节。
  // 现在的规矩：只有「改完之后真的越过压缩线」才压。压缩线与自动压缩**同一个公式**
  // （resolveCompressLine：min(W×阈值, W−输出预留−64k)），不能一边按比例、一边按扣余量算。
  const usageNow = chatContextUsage(chatId);
  const thr = compressThresholdPct();
  const line = resolveCompressLine(chatId, limit, thr);
  const nowPct = limit > 0 ? Math.round(usageNow.used / limit * 100) : 0;
  if (usageNow.used < line) {
    const effThr2 = Math.max(1, Math.min(100, Math.round(line / limit * 100)));
    return ok(res, {
      ...usageNow,
      compressed: { skipped: true, message: `当前用量 ${nowPct}% 未达压缩线（${line} tok ≈ ${effThr2}%），未压缩` },
    }, `上下文窗口已设为 ${limit} token（当前 ${nowPct}%，未达压缩线 ${line} tok，历史保持原样）`);
  }

  const modelRow = modelRowForCompress(chatId, req.body?.model_row_id);
  if (!modelRow) {
    // 没模型 = 压根没压（不能报「历史已压缩」，那是假话）
    return ok(res, { ...usageNow, compressed: { skipped: true, message: '本机没有可用模型，未压缩' } },
      `上下文窗口已设为 ${limit} token（本机没有可用模型，未压缩；历史保持原样）`);
  }
  /* 这里**不再压缩**，只把窗口落地并让前端接着调 /chat/press。
   *
   * 为什么：压缩要跑一两分钟以上，而这条路由只能回一个 JSON —— 等待期间界面上
   * 一句进度都没有，用户分不清卡死还是慢（他这轮的原话）。而 /chat/press 本来就是
   * SSE：有压缩卡片、有实时摘要正文、还有「取消压缩」按钮。改窗口顺带压缩这件事
   * 原样保留，只是执行的那条腿换成了看得见的那条。
   * 客户端（client/src/features/chat/chatStore.js 的 setContext）看到 compress_pending
   * 就自己去开 /chat/press；不认这个字段的老客户端仍然是「窗口改了、历史没动」，
   * 不会误以为已经压过。 */
  return ok(res, { ...usageNow, compress_pending: true },
    `上下文窗口已设为 ${limit} token（当前 ${nowPct}%，已达压缩线），正在压缩历史…`);
}));

/* ---------- 上下文体检 / 修复（用户手动触发，不做任何自动修复） ----------
 *
 * 针对的是历史上几个 bug 留下的**库内损伤**（2026-11-30 ~ 12-01 那批）：
 *   ① 取消压缩曾把半截摘要写进 summary 并把消息归档 → 模型拿着断句摘要接着编（复读）；
 *   ② 压缩「写摘要」与「归档」曾拆在两条语句，进程被 kill 会留下半套状态
 *      （摘要已写消息没归档 = 同一件事两份；或归档了却没摘要 = 那段历史模型看不到了）；
 *   ③ 工具调用缺回执（协议中途切换 / 中断）→ 发请求时出口会自动兜底，但库里仍是坏的。
 * 装配期的重复（剥前缀失败、中途压缩两份）只影响**发出去的那一包**，库里是好的，升级即愈。
 *
 * 原则：体检只读；修复必须用户点按钮，而且每个动作都说明它做什么、丢什么。
 */
router.get('/chat/context/health', wrap(async (req, res) => {
  const chatId = parseInt(req.query?.chat_id);
  if (!Number.isInteger(chatId) || chatId < 1) return fail(res, 400, '无效的对话ID');
  const chat = db.prepare('SELECT summary FROM ai_chats WHERE id = ? AND user_id = ?').get(chatId, 1);
  if (!chat) return fail(res, 404, '对话不存在');
  const summary = String(chat.summary || '');
  const total = db.prepare('SELECT COUNT(*) AS n FROM ai_chat_messages WHERE chat_id = ?').get(chatId).n;
  const archived = db.prepare('SELECT COUNT(*) AS n FROM ai_chat_messages WHERE chat_id = ? AND COALESCE(archived, 0) = 1').get(chatId).n;
  const unarchived = total - archived;

  const findings = [];
  if (summary.trim() && unarchived > 0) {
    findings.push({
      type: 'summary-overlap',
      message: `存在摘要（${summary.length} 字），同时还有 ${unarchived} 条未归档消息。若这段摘要被写坏过（半截、或与历史重叠），上下文里同一件事会出现两份 —— 典型表现就是复读。`,
    });
  }
  if (archived > 0 && !summary.trim()) {
    findings.push({
      type: 'archived-no-summary',
      message: `有 ${archived} 条消息被归档，却没有摘要。那段历史模型已经看不到了（半套状态的另一面）。`,
    });
  }
  const calls = db.prepare(
    "SELECT turn_id, call_id FROM ai_chat_parts WHERE chat_id = ? AND kind = 'tool_call' AND COALESCE(call_id, '') != ''"
  ).all(chatId);
  const have = new Set(db.prepare(
    "SELECT turn_id || '|' || call_id AS k FROM ai_chat_parts WHERE chat_id = ? AND kind = 'tool_result'"
  ).all(chatId).map((r) => r.k));
  const dangling = calls.filter((c) => !have.has(c.turn_id + '|' + c.call_id));
  if (dangling.length) {
    findings.push({
      type: 'dangling-tool-calls',
      message: `有 ${dangling.length} 个工具调用没有回执。发请求时会自动补占位（不 400），但库里仍是坏的。`,
    });
  }
  if (!findings.length) {
    findings.push({ type: 'ok', message: '未发现疑似污染：摘要 / 归档状态与工具配对都正常。' });
  }
  ok(res, {
    chat_id: chatId,
    summary_len: summary.length,
    total, archived, unarchived,
    dangling_tool_calls: dangling.length,
    findings,
  });
}));

router.post('/chat/context/repair', wrap(async (req, res) => {
  const chatId = parseInt(req.body?.chat_id);
  const mode = String(req.body?.mode || '');
  if (!Number.isInteger(chatId) || chatId < 1) return fail(res, 400, '无效的对话ID');
  if (!['restore', 'fill-tool-results'].includes(mode)) {
    return fail(res, 400, 'mode 只能是 restore（恢复全部历史并清空摘要）/ fill-tool-results（补齐缺失的工具回执）');
  }
  const chat = db.prepare('SELECT id FROM ai_chats WHERE id = ? AND user_id = ?').get(chatId, 1);
  if (!chat) return fail(res, 404, '对话不存在');

  if (mode === 'restore') {
    let unarchived = 0;
    db.transaction(() => {
      unarchived = db.prepare('UPDATE ai_chat_messages SET archived = 0 WHERE chat_id = ? AND COALESCE(archived, 0) = 1').run(chatId).changes;
      db.prepare("UPDATE ai_chats SET summary = '', updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(chatId);
    })();
    markBaseDirty(chatId);
    logbus.push({ tag: 'op', text: `会话 ${chatId} 已手动恢复全部历史：取消归档 ${unarchived} 条、清空摘要（上下文修复）` });
    return ok(res, { mode, unarchived }, `已恢复全部历史：取消归档 ${unarchived} 条、清空摘要。上下文变长了，建议接着点「压缩上下文」用修复后的逻辑重新压一次。`);
  }

  // fill-tool-results：给缺回执的 tool_call 补一条占位 tool_result 部件（库里从此配对完整）
  const calls = db.prepare(
    "SELECT turn_id, call_id, name FROM ai_chat_parts WHERE chat_id = ? AND kind = 'tool_call' AND COALESCE(call_id, '') != ''"
  ).all(chatId);
  const have = new Set(db.prepare(
    "SELECT turn_id || '|' || call_id AS k FROM ai_chat_parts WHERE chat_id = ? AND kind = 'tool_result'"
  ).all(chatId).map((r) => r.k));
  const dangling = calls.filter((c) => !have.has(c.turn_id + '|' + c.call_id));
  if (!dangling.length) return ok(res, { mode, filled: 0 }, '没有缺失回执的工具调用，无需补齐。');
  const ins = db.prepare(
    "INSERT INTO ai_chat_parts (chat_id, turn_id, kind, call_id, name, payload, meta) VALUES (?, ?, 'tool_result', ?, ?, ?, ?)"
  );
  const text = '（这次工具调用没有留下结果：可能被中断、中途切换了工具协议，或这条结果已被归档/撤回 —— 由「上下文修复」补齐）';
  db.transaction(() => {
    for (const c of dangling) ins.run(chatId, c.turn_id, c.call_id, c.name || '', text, '{}');
  })();
  markBaseDirty(chatId);
  logbus.push({ tag: 'op', text: `会话 ${chatId} 已手动补齐 ${dangling.length} 条缺失的工具回执（上下文修复）` });
  return ok(res, { mode, filled: dangling.length }, `已补齐 ${dangling.length} 条缺失的工具回执。`);
}));

// Agent 信息（默认目录 + 技能列表）
router.get('/agent/info', wrap((req, res) => {
  ok(res, {
    cwd: AGENT_DEFAULT_CWD,
    skills: listSkills().map(({ name, description }) => ({ name, description }))
  });
}));

// 判断 dir 是否位于 root 内（含 root 本身）；用 path.relative 规避 Windows 盘符大小写问题
function insideRoot(dir, root) {
  const rel = path.relative(root, dir);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Git Bash / MSYS 把 C:\x 写成 /c/x，WSL 写成 /mnt/c/x。
 *
 * 这两种形式在 Windows 上必踩一个坑：`path.isAbsolute('/d/test')` 是 true，
 * 但 `path.normalize('/d/test')` 得到 `\d\test` —— **没有盘符**，
 * 于是 insideRoot 拿它和 `D:\test` 比必然判成「不在工作目录内」，
 * 工作目录就在 D:\test 时访问 `/d/test` 也照样弹越界审批。
 * 所以在任何 resolve / 比较之前先还原成盘符路径。
 *
 * 只认「/ + 单个字母 + 斜杠或结尾」：/d/test、/c/Users、/mnt/d/test。
 * /dev/null、/tmp/x、/home/user 的第二个字符都不是斜杠，不会被误当盘符。
 */
function msysToWinPath(p) {
  if (process.platform !== 'win32') return p;
  const s = String(p || '');
  let m = /^\/mnt\/([a-zA-Z])(?=\/|$)/.exec(s);
  if (m) return m[1].toUpperCase() + ':' + (s.slice(m[0].length) || '\\');
  m = /^\/([a-zA-Z])(?=\/|$)/.exec(s);
  if (m) return m[1].toUpperCase() + ':' + (s.slice(m[0].length) || '\\');
  return s;
}

/**
 * 工具路径的唯一入口：先还原 Git Bash / WSL 写法，再按 cwd 解析。
 *
 * 全仓 16 处工具都要走这里 —— `path.resolve(cwd, '/d/test')` 在 Windows 上给出的是
 * `D:\d\test`（'/' 被当成当前盘符的根，盘符字母成了目录名），于是「工作目录就是 D:\test、
 * 访问 /d/test」被判越界，read_file 直接 ENOENT 到 D:\d\...
 */
function resolveInCwd(cwd, raw) {
  return path.resolve(cwd || process.cwd(), msysToWinPath(String(raw ?? '.')));
}

// 浏览器传来的路径是否为绝对路径（POSIX 根 / Windows 盘符 / UNC）
function isAbsPath(p) {
  return /^([a-zA-Z]:[\\/]|\\\\|\/)/.test(p);
}

// 切换/校验工作目录（/dir 指令）
// body: { path, chat_id?, base? }
// - 相对路径以 base（前端当前 cwd）或会话存量 cwd 为基解析
// - 会话绑定项目时，只允许切到项目根目录及其子目录；校验通过后持久化到会话
router.post('/chat/cwd', wrap(async (req, res) => {
  const p = String(req.body?.path || '').trim();
  if (!p) return fail(res, 400, '请提供目录路径');

  // 基准目录：会话存量 cwd > 前端传入 base > 默认目录
  let base = AGENT_DEFAULT_CWD;
  const chatId = parseInt(req.body?.chat_id);
  let chatRow = null;
  let projectName = null;
  if (Number.isInteger(chatId) && chatId > 0) {
    chatRow = db.prepare(`
      SELECT c.id, c.cwd, c.project_id, c.remote_id, p.name AS project_name, p.root_path AS project_root
      FROM ai_chats c LEFT JOIN projects p ON p.id = c.project_id WHERE c.id = ?
    `).get(chatId);
    if (!chatRow) return fail(res, 404, '对话不存在');
    if (chatRow.cwd) base = chatRow.cwd;
  }
  if (typeof req.body?.base === 'string' && req.body.base.trim()) base = req.body.base.trim();

  // 远程会话：路径按 posix 拼、目录存在性用 SFTP 查，边界仍是「项目根内」
  if (chatRow && chatRow.remote_id) {
    const hostRow = db.prepare('SELECT * FROM ai_remote_hosts WHERE id = ?').get(chatRow.remote_id);
    if (!hostRow) return fail(res, 404, '该会话所属的远程连接已被删除');
    // 基准目录同样只能认远端路径：前端传来的 base / 库里存的旧值都可能是本机 Windows 路径
    const remoteBase = remoteexec.resolveCwd({
      agent: true, bodyCwd: req.body?.base, chatCwd: chatRow.cwd, projectRoot: chatRow.project_root, host: hostRow,
    });
    const resolved = remoteexec.rj(remoteBase, p);
    const st = await remoteUtil.sftp.stat(hostRow, resolved).catch(() => null);
    if (!st) return fail(res, 400, `远端目录不存在或读不到：${resolved}`);
    if (st.type !== 'dir') return fail(res, 400, `不是目录：${resolved}`);
    if (chatRow.project_root) {
      const root = remoteUtil.posixPath(chatRow.project_root);
      if (resolved !== root && !resolved.startsWith(root + '/')) {
        return fail(res, 400, `项目「${chatRow.project_name}」的会话只能切换到远端项目目录内（项目根：${root}）`);
      }
      projectName = chatRow.project_name;
    }
    db.prepare('UPDATE ai_chats SET cwd = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(resolved, chatRow.id);
    return ok(res, { cwd: resolved, project_name: projectName, remote_id: chatRow.remote_id });
  }

  // /d/test 这种 Git Bash 写法要先还原成 D:\test：path.resolve('/d/test') 会给出 D:\d\test
  const fixedP = msysToWinPath(p);
  const resolved = path.resolve(isAbsPath(fixedP) ? fixedP : path.resolve(base, fixedP));
  let st;
  try { st = fs.statSync(resolved); } catch (e) {
    return fail(res, 400, `目录不存在或不可访问：${resolved}`);
  }
  if (!st.isDirectory()) return fail(res, 400, `不是目录：${resolved}`);

  if (chatRow && chatRow.project_root) {
    const root = path.resolve(chatRow.project_root);
    if (!insideRoot(resolved, root)) {
      return fail(res, 400, `项目「${chatRow.project_name}」的会话只能切换到项目目录内（项目根：${root}）`);
    }
    projectName = chatRow.project_name;
  }

  if (chatRow) {
    db.prepare('UPDATE ai_chats SET cwd = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(resolved, chatRow.id);
  }
  ok(res, { cwd: resolved, project_name: projectName });
}));

// ---------- @文件提及：给输入框列目录候选（本地列 fs，远程列 SFTP） ----------
// 只列一层：调用方把「目录部分」传 path、「正在打的文件名前缀」传 q。
//
// 边界（@ 补全的越界修复）：这个接口以前 path 给什么列什么 —— 绝对路径和 ../ 都不检查，
// 也不做 realpath，于是输入 @../../ 就能把工作目录之外的文件名一路列出来（连 ~/.ssh 里的私钥
// 文件名都能看见），而它根本不过审批。现在本地与远端都夹在「会话可浏览的根」内：
// 项目会话 = 项目根，自由会话 = 会话 cwd，远端会话 = 远端 cwd。
// 确实要引用根外的文件，把绝对路径直接写进消息：模型调 read_file 时会走越界审批，比这里静默列目录安全。
const posixTrim = (p) => String(p || '/').replace(/\/+$/, '') || '/';

async function browseRootError(raw, baseLocal, rootLocal, baseRemote) {
  if (baseRemote) {
    const dir = remoteexec.rj(baseRemote, raw || '.');
    const root = posixTrim(baseRemote);
    if (dir === root || dir.startsWith(root + '/')) return null;
    return `只能浏览远端工作目录 ${baseRemote} 内的文件（收到 ${raw} → ${dir}）`;
  }
  // 与文件类工具同一套基准：相对 baseLocal 解析、硬锁进 rootLocal（项目会话就是项目根，自由会话就是 cwd）
  const g = await guardTargetPath(raw || '.', baseLocal, rootLocal);
  return g ? `只能浏览 ${rootLocal} 内的文件：${g.error}` : null;
}

router.get('/fs/ls', wrap(async (req, res) => {
  const chatId = parseInt(req.query?.chat_id) || null;
  const raw = String(req.query?.path || '');
  const q = String(req.query?.q || '').toLowerCase();
  const limit = Math.min(Math.max(parseInt(req.query?.limit) || 80, 1), 300);
  const chatRow = chatId
    ? db.prepare('SELECT c.cwd, c.remote_id, p.root_path AS project_root FROM ai_chats c LEFT JOIN projects p ON p.id = c.project_id WHERE c.id = ?').get(chatId)
    : null;
  const host = chatRow?.remote_id ? remoteHostFor(chatId) : null;
  const keep = (name, isDir) => {
    if (isDir && (name === '.git' || name === 'node_modules')) return true;   // 保留但排在后面，见 sort
    if (!q) return !name.startsWith('.') || name === q;
    return name.toLowerCase().includes(q);
  };
  const rank = (a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1);

  if (host) {
    // 远端：一律 posix，绝不过本地 path.resolve（Windows 上会把 /srv/app 变成 \srv\app）
    const base = remoteUtil.posixPath(chatRow?.cwd || host.default_cwd || host.home || '/');
    const out = await browseRootError(raw, null, null, base);
    if (out) return fail(res, 403, out + '。要引用该目录外的文件，请把绝对路径直接写进消息（模型读取时会走审批确认）');
    const dir = remoteexec.rj(base, raw || '.');
    try {
      const items = await remoteUtil.sftp.list(host, dir);
      const list = items
        .filter((it) => keep(it.name, it.type === 'dir'))
        .map((it) => ({ name: it.name, dir: it.type === 'dir' }))
        .sort(rank)
        .slice(0, limit);
      return ok(res, { path: dir, remote: true, host_id: host.id, items: list });
    } catch (e) {
      return failErr(res, 400, `列不出远端目录 ${dir}`, e);
    }
  }

  const baseLocal = chatRow?.cwd || chatRow?.project_root || AGENT_DEFAULT_CWD;
  const bad = await browseRootError(raw, baseLocal, chatRow?.project_root || baseLocal, null);
  if (bad) return fail(res, 403, bad + '。要引用该目录外的文件，请把绝对路径直接写进消息（模型读取时会走审批确认）');
  const dirLocal = path.resolve(isAbsPath(raw) ? raw : path.resolve(baseLocal, raw || '.'));
  try {
    const names = await fsp.readdir(dirLocal);
    const out = [];
    for (const n of names) {
      if (!keep(n, false)) continue;
      let isDir = false;
      try { isDir = (await fsp.stat(path.join(dirLocal, n))).isDirectory(); } catch (e) { continue; }
      out.push({ name: n, dir: isDir });
    }
    out.sort(rank);
    ok(res, { path: dirLocal, remote: false, items: out.slice(0, limit) });
  } catch (e) {
    failErr(res, 400, `列不出目录 ${dirLocal}`, e);
  }
}));

// ---------- 项目与会话分离 ----------

// 项目列表（含各项目下的会话数）
router.get('/projects', wrap((req, res) => {
  const projects = db.prepare(`
    SELECT p.id, p.uuid, p.name, p.root_path, p.created_at, p.sort_order, p.remote_id, p.pinned,
           (SELECT COUNT(*) FROM ai_chats c WHERE c.project_id = p.id) AS chat_count
    FROM projects p
    ORDER BY p.sort_order ASC, p.created_at ASC, p.id ASC
  `).all();
  ok(res, projects);
}));

// 标准化用户输入的路径：剥离成对引号（复制路径常带引号）、Windows 盘符大写归一、
// path.resolve 消解 ./ ../ 重复斜杠与尾斜杠；中文/空格路径由 fs API 原生支持，无需转义
function normalizeInputPath(p) {
  let s = String(p || '').trim();
  if ((s.startsWith('"') && s.endsWith('"') && s.length > 1) || (s.startsWith("'") && s.endsWith("'") && s.length > 1)) {
    s = s.slice(1, -1).trim();
  }
  s = s.replace(/^([a-zA-Z]):/, (m, d) => `${d.toUpperCase()}:`);
  return path.resolve(s);
}

function validateProjectRoot(root) {
  let st;
  try { st = fs.statSync(root); } catch (e) { return `目录不存在：${root}`; }
  if (!st.isDirectory()) return `不是目录：${root}`;
  try { fs.accessSync(root, fs.constants.W_OK); } catch (e) { return `目录没有写权限：${root}`; }
  return null;
}

// 远程项目根目录校验：一个字节都不碰本地 fs —— 用 SFTP 看它存不存在、是不是目录。
async function validateRemoteRoot(host, root) {
  if (!root || root === '/') return `远端项目目录要写成绝对路径（如 /srv/${host.name}）`;
  if (root.length > 300) return '远端路径过长';
  try {
    const st = await remoteUtil.sftp.stat(host, root);
    if (st.type !== 'dir') return `远端目标不是目录：${root}`;
  } catch (e) {
    return `远端目录不存在或读不到：${root}（${e.message}）`;
  }
  return null;
}

// 新建项目 { name, root_path }；带 remote_id 就是远程项目（root_path 是远端绝对路径）
router.post('/projects', wrap(async (req, res) => {
  const name = sanitizeText(req.body?.name, 60);
  if (!name) return fail(res, 400, '项目名称不能为空');
  if (!String(req.body?.root_path || '').trim()) return fail(res, 400, '请提供项目工作目录');
  const remoteId = parseInt(req.body?.remote_id);
  if (Number.isInteger(remoteId) && remoteId > 0) {
    const host = db.prepare('SELECT * FROM ai_remote_hosts WHERE id = ?').get(remoteId);
    if (!host) return fail(res, 404, '远程连接不存在');
    const root = remoteUtil.posixPath(req.body.root_path);
    const err = await validateRemoteRoot(host, root);
    if (err) return fail(res, 400, err);
    const r = db.prepare('INSERT INTO projects (name, root_path, remote_id) VALUES (?, ?, ?)').run(name, root, remoteId);
    return ok(res, db.prepare('SELECT * FROM projects WHERE id = ?').get(r.lastInsertRowid), '远程项目已创建');
  }
  const root = normalizeInputPath(req.body.root_path);
  const err = validateProjectRoot(root);
  if (err) return fail(res, 400, err);
  const r = db.prepare('INSERT INTO projects (name, root_path) VALUES (?, ?)').run(name, root);
  ok(res, db.prepare('SELECT * FROM projects WHERE id = ?').get(r.lastInsertRowid), '项目已创建');
}));

// 更新项目（改名 / 改工作目录）。远程项目走 SFTP 校验，路径按 posix 归一。
router.put('/projects/:id', wrap(async (req, res) => {
  const id = entityId(db, 'projects', req.params.id);
  if (!Number.isInteger(id) || id < 1) return fail(res, 400, '无效的项目ID');
  const row = db.prepare('SELECT * FROM projects WHERE id = ?').get(id);
  if (!row) return fail(res, 404, '项目不存在');
  const name = req.body?.name !== undefined ? sanitizeText(req.body.name, 60) : row.name;
  if (!name) return fail(res, 400, '项目名称不能为空');
  if (row.remote_id) {
    const host = db.prepare('SELECT * FROM ai_remote_hosts WHERE id = ?').get(row.remote_id);
    if (!host) return fail(res, 404, '该项目所属的远程连接已不存在');
    let root = row.root_path;
    if (req.body?.root_path !== undefined) {
      root = remoteUtil.posixPath(req.body.root_path);
      const err = await validateRemoteRoot(host, root);
      if (err) return fail(res, 400, err);
    }
    db.prepare('UPDATE projects SET name = ?, root_path = ? WHERE id = ?').run(name, root, id);
    let resetRemote = 0;
    if (root !== row.root_path) {
      // 根目录变了：其下会话的 cwd 若不在新根内，重置为新根（远端路径用前缀判断，别用本地 path 模块）
      const chats = db.prepare('SELECT id, cwd FROM ai_chats WHERE project_id = ?').all(id);
      for (const c of chats) {
        if (c.cwd && c.cwd !== root && !c.cwd.startsWith(root + '/')) {
          db.prepare('UPDATE ai_chats SET cwd = ? WHERE id = ?').run(root, c.id);
          resetRemote += 1;
        }
      }
    }
    return ok(res, { id, uuid: row.uuid, name, root_path: root, remote_id: row.remote_id, chats_reset: resetRemote },
      resetRemote ? `项目已更新，${resetRemote} 条会话的目录已不在新根内，重置为项目根` : '项目已更新');
  }
  let root = row.root_path;
  if (req.body?.root_path !== undefined) {
    if (!String(req.body.root_path || '').trim()) return fail(res, 400, '请提供项目工作目录');
    root = normalizeInputPath(req.body.root_path);
    const err = validateProjectRoot(root);
    if (err) return fail(res, 400, err);
  }
  db.prepare('UPDATE projects SET name = ?, root_path = ? WHERE id = ?').run(name, root, id);
  let reset = 0;
  if (root !== row.root_path) {
    // 根目录变更：其下会话的 cwd 若不在新根内，重置为项目根
    // （只改库里的会话字段 —— 改名与改目录都不许动磁盘上的任何文件/目录，这是他的硬口径）
    const chats = db.prepare('SELECT id, cwd FROM ai_chats WHERE project_id = ?').all(id);
    for (const c of chats) {
      if (c.cwd && !insideRoot(c.cwd, root)) {
        db.prepare('UPDATE ai_chats SET cwd = ? WHERE id = ?').run(root, c.id);
        reset += 1;
      }
    }
  }
  ok(res, { id, uuid: row.uuid, name, root_path: root, chats_reset: reset },
    reset ? `项目已更新，${reset} 条会话的目录已不在新根内，重置为项目根` : '项目已更新');
}));

router.post('/projects/:id/pin', wrap((req, res) => {
  const id = entityId(db, 'projects', req.params.id);
  if (!Number.isInteger(id) || id < 1) return fail(res, 400, '无效的项目ID');
  if (!db.prepare('SELECT id FROM projects WHERE id = ?').get(id)) return fail(res, 404, '项目不存在');
  const pinned = req.body?.pinned ? 1 : 0;
  db.prepare('UPDATE projects SET pinned = ? WHERE id = ?').run(pinned, id);
  ok(res, { id, pinned }, pinned ? '项目已置顶' : '项目已取消置顶');
}));

// 删除项目
// 项目下还有会话时：未带 confirm=1 返回 409 + 会话数，由前端确认后带 confirm=1 级联删除（会话+消息）
// 删除前整份快照进回收站（ai_trash），所以回收站里的「恢复」是真能把会话和消息拿回来的
router.delete('/projects/:id', wrap((req, res) => {
  const id = entityId(db, 'projects', req.params.id);
  if (!Number.isInteger(id) || id < 1) return fail(res, 400, '无效的项目ID');
  const row = db.prepare('SELECT id, name FROM projects WHERE id = ?').get(id);
  if (!row) return fail(res, 404, '项目不存在');
  const cnt = db.prepare('SELECT COUNT(*) AS n FROM ai_chats WHERE project_id = ?').get(id).n;
  const confirmed = req.query.confirm === '1' || req.body?.confirm === true;
  if (cnt > 0 && !confirmed) {
    return res.status(409).json({ code: 409, message: `项目「${row.name}」下还有 ${cnt} 个会话`, data: { chat_count: cnt } });
  }
  const trashId = db.transaction(() => trashStore.trashProject(id))();
  ok(res, { removed_chats: cnt, trash_id: trashId }, `项目已删除${cnt ? `（含 ${cnt} 个会话）` : ''}，可在回收站恢复`);
}));

// ---------- 工具 ----------
function validateBaseUrl(url) {
  return typeof url === 'string' && /^https?:\/\//.test(url.trim()) && url.trim().length <= 300;
}

function normalizeBaseUrl(url) {
  return url.trim().replace(/\/+$/, '');
}

function validateHomeUrl(url) {
  if (url === undefined || url === null || url === '') return '';
  const s = String(url).trim();
  if (!/^https?:\/\/\S+$/i.test(s) || s.length > 300) return null;
  return s;
}

// 自定义协议：核心字段必填（不猜、不自动探测，用户填什么就按什么发）；
// 思考/错误/用量路径允许留空（很多上游根本没有这些字段）
const CUSTOM_REQUIRED_FIELDS = ['chat_url', 'method', 'headers', 'body', 'content_path', 'stream_content_path', 'list_url', 'list_path'];
const CUSTOM_OPTIONAL_FIELDS = ['reasoning_path', 'stream_reasoning_path', 'error_path', 'usage_prompt_path', 'usage_completion_path', 'done_value'];
const CUSTOM_DEFAULTS = { method: 'POST', done_value: '[DONE]', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer {{key}}' } };

function validateCustomConfig(raw) {
  let cfg = raw;
  if (typeof cfg === 'string') {
    try { cfg = JSON.parse(cfg); } catch (e) { return { error: '自定义协议配置不是合法 JSON' }; }
  }
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) return { error: '自定义协议配置必须是 JSON 对象' };
  const out = {};
  for (const k of CUSTOM_REQUIRED_FIELDS) {
    const v = cfg[k];
    if (v === undefined || v === null || (typeof v === 'string' && !v.trim()) || (typeof v === 'object' && !Object.keys(v).length)) {
      return { error: `自定义协议缺少必填字段「${k}」（所有字段都要显式填写，不自动探测）` };
    }
    out[k] = v;
  }
  for (const k of CUSTOM_OPTIONAL_FIELDS) {
    const v = cfg[k];
    out[k] = (v === undefined || v === null) ? (CUSTOM_DEFAULTS[k] ?? '') : v;
  }
  if (!/^(GET|POST|PUT|PATCH)$/i.test(String(out.method))) return { error: '自定义协议的 method 只能是 GET/POST/PUT/PATCH' };
  if (typeof out.headers !== 'object' || Array.isArray(out.headers)) return { error: '自定义协议的 headers 必须是 JSON 对象' };
  if (typeof out.body !== 'object' || Array.isArray(out.body)) return { error: '自定义协议的 body 必须是 JSON 对象模板（值里可用 {{model}} {{messages}} {{prompt}} {{system}} {{stream}} {{temperature}} {{max_tokens}} {{tools}} {{key}} {{base}}）' };
  for (const k of [...CUSTOM_REQUIRED_FIELDS, ...CUSTOM_OPTIONAL_FIELDS]) {
    if (typeof out[k] === 'string' && out[k].length > 300) return { error: `自定义协议字段「${k}」过长（≤300 字符）` };
  }
  return { value: out };
}

const trimEndpointPath = pathname => pathname.replace(/\/+$/, '');

function validateProviderBody(body) {
  const name = sanitizeText(body.name, 100);
  if (!name) return { error: '提供商名称不能为空' };
  const fullUrl = Number(body.full_url) === 1 ? 1 : 0;
  const rawUrl = typeof body.base_url === 'string' ? body.base_url.trim() : '';
  if (!validateBaseUrl(rawUrl)) return { error: fullUrl ? '请输入完整的 HTTP(S) 接口地址，例如 https://api.example.com/v1/responses' : 'Base URL 格式不正确（例如 https://api.example.com/v1）' };
  let endpoint;
  if (fullUrl) {
    try { endpoint = new URL(rawUrl); } catch { /* Invalid URL. */ }
    if (!endpoint || /\s|#/.test(rawUrl) || endpoint.username || endpoint.password || !trimEndpointPath(endpoint.pathname) || /\/v\d+$/i.test(trimEndpointPath(endpoint.pathname))) {
      return { error: '「完整 URL」须填到接口路径（如 /v1/responses），不要只填域名或版本前缀，也不要包含账号、密码或 # 片段' };
    }
  }
  if (typeof body.api_key !== 'string' || !body.api_key.trim() || body.api_key.length > 300) {
    return { error: 'API Key 不能为空' };
  }
  const homeUrl = validateHomeUrl(body.home_url);
  if (homeUrl === null) return { error: '官网 URL 格式不正确（需以 http(s):// 开头）' };
  const proxyEnabled = body.proxy_enabled ? 1 : 0;
  let proxyHost = '';
  let proxyPort = 0;
  if (proxyEnabled) {
    proxyHost = sanitizeText(body.proxy_host, 200);
    proxyPort = parseInt(body.proxy_port, 10);
    if (!proxyHost || !Number.isInteger(proxyPort) || proxyPort < 1 || proxyPort > 65535) {
      return { error: '启用代理时需填写正确的代理 IP 和端口（1-65535）' };
    }
  }
  const requestedStyle = protocols.styleOf(body);
  const apiStyle = requestedStyle === 'openai' && endpoint && /\/responses$/i.test(trimEndpointPath(endpoint.pathname)) ? 'responses' : requestedStyle;
  if (fullUrl && apiStyle === 'custom') return { error: '自定义协议请在 chat_url 中填写完整地址' };
  if (!fullUrl && apiStyle === 'responses') {
    try { endpoint = new URL(rawUrl); } catch { /* Invalid URL. */ }
    if (!endpoint || endpoint.search || endpoint.hash || /\/responses$/i.test(trimEndpointPath(endpoint.pathname))) {
      return { error: 'Responses 的 Base URL 应填到接口前缀；若已填到 /responses，请勾选「完整 URL」' };
    }
  }
  // max_tokens 仅对 anthropic 有意义：留空 = 8192（存 NULL），0 = 不发送该参数，其余最小 512
  let maxTokens = null;
  const mtRaw = body.max_tokens;
  if (mtRaw !== undefined && mtRaw !== null && String(mtRaw).trim() !== '') {
    const n = parseInt(mtRaw, 10);
    if (!Number.isInteger(n) || n < 0) return { error: 'max_tokens 需为不小于 0 的整数（0 表示不发送该参数）' };
    if (n > 0 && n < 512) return { error: 'max_tokens 至少 512（若想让上游用默认值请填 0）' };
    maxTokens = n;
  }
  let customJson = '';
  if (apiStyle === 'custom') {
    const c = validateCustomConfig(body.custom);
    if (c.error) return { error: c.error };
    customJson = JSON.stringify(c.value);
  }
  return {
    name,
    base_url: fullUrl ? rawUrl : normalizeBaseUrl(rawUrl),
    full_url: fullUrl,
    api_key: body.api_key.trim(),
    home_url: homeUrl || '',
    proxy_enabled: proxyEnabled,
    proxy_host: proxyHost,
    proxy_port: proxyPort,
    api_style: apiStyle,
    max_tokens: maxTokens,
    custom: customJson
  };
}

// ---------- 模型测试引擎 ----------

// 剥离思考过程：<think>...</think> 块、未闭合的 <think> 前缀，以及 delta.reasoning_content 字段（流式解析时已忽略）
function stripThinking(text) {
  let out = String(text || '');
  out = out.replace(/<think>[\s\S]*?<\/think>/gi, '');
  out = out.replace(/<think>[\s\S]*$/i, '');
  return out.trim();
}

// 对单个模型发起流式请求（按提供商协议），返回 { status, reply, error, latency_ms }
async function testModel(model, provider, dispatcher) {
  const started = Date.now();
  const normalize = protocols.createChunkNormalizer(provider);
  try {
    let res = null;
    for (let attempt = 0; ; attempt++) {
      const req = protocols.buildChatRequest(provider, {
        model: model.model_id,
        messages: [{ role: 'user', content: TEST_MESSAGE }],
        stream: true
      });
      try {
        res = await fetch(req.url, {
          method: req.method,
          headers: req.headers,
          body: JSON.stringify(req.body),
          dispatcher,
          signal: AbortSignal.timeout(TEST_TIMEOUT_MS)
        });
      } catch (e) {
        // 代理连不上 → 本次测试改走直连（跑分/批量测试最怕代理挂了整片红）
        if (dispatcher && proxylayer.isProxyConnectError(e)) {
          dispatcher = undefined;
          continue;
        }
        throw e;
      }
      if (res.status === 429 && attempt < RATE_LIMIT_RETRY) {
        await sleep(2000);
        continue;
      }
      break;
    }

    if (!res.ok) {
      let detail = '';
      try { detail = (await res.text()).substring(0, ERROR_MAX_LEN); } catch (e) { /* 忽略 */ }
      return { status: 'error', error: `HTTP ${res.status}: ${detail || res.statusText}`, latency_ms: null };
    }

    let firstLatency = null;
    let content = '';
    let streamErr = '';
    let rawHead = '';
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    // 逐块解析 SSE：首块到达即记录首字延迟；忽略 reasoning_content，仅累计可见 content
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (firstLatency === null) firstLatency = Date.now() - started;
      const chunk = decoder.decode(value, { stream: true });
      if (rawHead.length < 2000) rawHead += chunk;
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const payload = trimmed.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        try {
          const json = normalize(JSON.parse(payload), payload);
          if (!json) continue;
          // 网关把 404/429/配额等错误包在 200 的 SSE 里下发：必须判为失败
          if (json && json.error) {
            streamErr = String(json.error.message || json.error.code || JSON.stringify(json.error)).substring(0, ERROR_MAX_LEN);
            continue;
          }
          const delta = json.choices?.[0]?.delta;
          if (delta && typeof delta.content === 'string') content += delta.content;
          // delta.reasoning_content 为思考过程，按要求不展示、不计入回复
        } catch (e) { /* 非 JSON 行跳过 */ }
      }
      if (content.length > REPLY_MAX_LEN) break; // 足够判断可用性，提前结束
    }

    const reply = stripThinking(content).trim();
    // 流内错误（200 包裹的 404/429/配额等）优先判失败；失败不记录延迟
    if (streamErr) {
      return { status: 'error', error: `上游错误：${streamErr}`, latency_ms: null };
    }
    // 非 SSE 的 JSON 错误体（HTTP 200 但整包是 error 对象）
    if (!reply) {
      try {
        const asJson = JSON.parse(rawHead.trim());
        if (asJson && asJson.error) {
          return { status: 'error', error: `上游错误：${String(asJson.error.message || asJson.error.code || '').substring(0, ERROR_MAX_LEN)}`, latency_ms: null };
        }
      } catch (e) { /* 不是 JSON，按空回复处理 */ }
    }
    // 空回复（含只有思考没有正文）不算通过，也不记录延迟
    if (!reply) {
      return { status: 'error', error: '模型返回空回复（无可见正文），判定不可用', latency_ms: null };
    }
    return {
      status: 'ok',
      reply: reply.substring(0, REPLY_MAX_LEN),
      latency_ms: firstLatency,
      error: null
    };
  } catch (e) {
    let msg = errDetail(e);
    if (e.name === 'AbortError' || e.code === 'ABORT_ERR' || /timeout|abort/i.test(msg)) {
      msg = `请求超时（${TEST_TIMEOUT_MS / 1000}s）`;
    }
    return { status: 'error', error: msg.substring(0, ERROR_MAX_LEN), latency_ms: null };
  }
}

// 并发池：限制同时请求的模型数量
async function runWithConcurrency(tasks, limit) {
  const results = new Array(tasks.length);
  let next = 0;
  async function worker() {
    for (;;) {
      const i = next++;
      if (i >= tasks.length) return;
      results[i] = await tasks[i]();
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
  return results;
}

// 执行测试并覆盖写库；modelIds 为空则测试全部模型
async function runTests(modelIds) {
  const rows = db.prepare(`
    SELECT m.id, m.model_id, m.display_name, m.provider_id,
           p.name AS provider_name, p.base_url, p.api_key,
           p.proxy_enabled, p.proxy_host, p.proxy_port, p.api_style, p.full_url, p.max_tokens, p.custom
    FROM ai_models m JOIN ai_providers p ON m.provider_id = p.id
    WHERE COALESCE(m.disabled, 0) = 0
    ${modelIds ? `AND m.id IN (${modelIds.map(() => '?').join(',')})` : ''}
    ORDER BY m.id
  `).all(...(modelIds || []));

  if (rows.length === 0) return [];

  const dispatcherCache = new Map();
  const getDispatcher = (p) => {
    if (!p.proxy_enabled) return undefined;
    const key = `${p.proxy_host}:${p.proxy_port}`;
    if (!dispatcherCache.has(key)) {
      dispatcherCache.set(key, proxylayer.proxyFor(p));
    }
    return dispatcherCache.get(key);
  };

  const upsert = db.prepare(`
    INSERT INTO ai_model_results (model_row_id, status, reply, error, latency_ms, tested_at)
    VALUES (@id, @status, @reply, @error, @latency_ms, CURRENT_TIMESTAMP)
    ON CONFLICT(model_row_id) DO UPDATE SET
      status = excluded.status, reply = excluded.reply, error = excluded.error,
      latency_ms = excluded.latency_ms, tested_at = CURRENT_TIMESTAMP
  `);

  const tasks = rows.map(row => async () => {
    const result = await testModel(row, row, getDispatcher(row));
    upsert.run({
      id: row.id,
      status: result.status,
      reply: result.reply || null,
      error: result.error || null,
      latency_ms: result.latency_ms
    });
    console.log(`[ai-test] #${row.id} ${row.display_name}(${row.model_id}) -> ${result.status}${result.latency_ms ? ` ${result.latency_ms}ms` : ''}`);
    return { id: row.id, status: result.status, latency_ms: result.latency_ms, error: result.error };
  });

  return runWithConcurrency(tasks, TEST_CONCURRENCY);
}

// ---------- 管理端：提供商 CRUD ----------

/** 出站行脱敏：密钥不回传正文，只告诉前端是否已经保存。 */
function withoutApiKey(row) {
  if (!row || typeof row !== 'object') return row;
  const { api_key: key, ...rest } = row;
  return { ...rest, has_key: !!key };
}

router.get('/providers', wrap((req, res) => {
  const providers = db.prepare(`
    SELECT p.*, (SELECT COUNT(*) FROM ai_models m WHERE m.provider_id = p.id) AS model_count
    FROM ai_providers p ORDER BY p.name COLLATE NOCASE ASC, p.id ASC
  `).all();
  ok(res, providers.map(withoutApiKey));
}));

router.post('/providers', wrap((req, res) => {
  const v = validateProviderBody(req.body || {});
  if (v.error) return fail(res, 400, v.error);
  const result = db.prepare(
    'INSERT INTO ai_providers (name, base_url, api_key, home_url, proxy_enabled, proxy_host, proxy_port, api_style, full_url, max_tokens, custom) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(v.name, v.base_url, v.api_key, v.home_url, v.proxy_enabled, v.proxy_host, v.proxy_port, v.api_style, v.full_url, v.max_tokens, v.custom);
  ok(res, { id: result.lastInsertRowid }, '创建成功');
}));

// 复制提供商：整行参数照搬，名字排到「原名_2 / _3 …」
// 用来在同一家的多个入口/密钥之间快速复制（同一模型列表不必重配协议）。
router.post('/providers/:id/duplicate', wrap((req, res) => {
  const id = parseInt(req.params.id);
  if (!Number.isInteger(id) || id < 1) return fail(res, 400, '无效的提供商ID');
  const src = db.prepare('SELECT * FROM ai_providers WHERE id = ?').get(id);
  if (!src) return fail(res, 404, '提供商不存在');
  const baseName = String(src.name || 'provider').substring(0, 80);
  const nameExists = db.prepare('SELECT 1 FROM ai_providers WHERE name = ?');
  let name = `${baseName}_2`;
  for (let n = 2; n < 100; n++) {
    name = `${baseName}_${n}`;
    if (!nameExists.get(name)) break;
  }
  const result = db.prepare(
    'INSERT INTO ai_providers (name, base_url, api_key, home_url, proxy_enabled, proxy_host, proxy_port, api_style, full_url, max_tokens, custom) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(name, src.base_url, src.api_key, src.home_url, src.proxy_enabled, src.proxy_host, src.proxy_port, src.api_style, src.full_url, src.max_tokens, src.custom);
  // 只复制参数，不连带复制模型：模型列表用「批量添加」现拉，避免一堆重名行
  ok(res, { id: result.lastInsertRowid, name }, `已复制为 ${name}`);
}));

router.put('/providers/:id', wrap((req, res) => {
  const id = parseInt(req.params.id);
  if (!Number.isInteger(id) || id < 1) return fail(res, 400, '无效的提供商ID');
  const existing = db.prepare('SELECT * FROM ai_providers WHERE id = ?').get(id);
  if (!existing) return fail(res, 404, '提供商不存在');

  const incoming = req.body || {};
  const keepKey = !Object.prototype.hasOwnProperty.call(incoming, 'api_key') || String(incoming.api_key ?? '').trim() === '';
  const v = validateProviderBody({ ...existing, ...incoming, ...(keepKey ? { api_key: existing.api_key } : {}) });
  if (v.error) return fail(res, 400, v.error);
  db.prepare(
    'UPDATE ai_providers SET name = ?, base_url = ?, api_key = ?, home_url = ?, proxy_enabled = ?, proxy_host = ?, proxy_port = ?, api_style = ?, full_url = ?, max_tokens = ?, custom = ? WHERE id = ?'
  ).run(v.name, v.base_url, v.api_key, v.home_url, v.proxy_enabled, v.proxy_host, v.proxy_port, v.api_style, v.full_url, v.max_tokens, v.custom, id);
  ok(res, null, '更新成功');
}));

router.delete('/providers/:id', wrap((req, res) => {
  const id = parseInt(req.params.id);
  if (!Number.isInteger(id) || id < 1) return fail(res, 400, '无效的提供商ID');
  // 提供商 → 模型是级联删的，模型 → 会话现在是置空。先显式置空才报得出「影响几条会话」，
  // 删掉的那一层是它的模型，不是用户的对话。
  const modelIds = db.prepare('SELECT id FROM ai_models WHERE provider_id = ?').all(id).map((r) => r.id);
  const chats = modelIds.length ? nullifyChatModelRefs(modelIds) : 0;
  const result = db.prepare('DELETE FROM ai_providers WHERE id = ?').run(id);
  if (result.changes === 0) return fail(res, 404, '提供商不存在');
  ok(res, { chats_affected: chats }, chats
    ? `已删除（其下 ${modelIds.length} 个模型级联删除，${chats} 条用到它们的会话改为「未指定模型」，对话都还在）`
    : '删除成功（其下模型与测试结果已级联删除）');
}));

// ---------- 管理端：模型 CRUD ----------

function validateModelBody(body) {
  const providerId = parseInt(body.provider_id);
  if (!Number.isInteger(providerId) || providerId < 1) return { error: '请选择提供商' };
  const modelId = sanitizeText(body.model_id, 100);
  if (!modelId) return { error: '模型ID不能为空' };
  const displayName = sanitizeText(body.display_name, 100) || modelId;
  const remark = typeof body.remark === 'string' ? body.remark.substring(0, 500) : '';
  // 计价：$ / 1M tokens（输入/输出/缓存读分开计价；缓存命中按缓存价，不重复计费）
  const price = (v) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 10000) / 10000 : 0;
  };
  const maxContext = parseInt(body.max_context);
  const supportsSearch = body.supports_search ? 1 : 0;
  // 新增模型默认「支持思考」：不传这一列就当支持。只有显式取消勾选（false/0）才记为不支持，
  // 那个状态在请求侧是真的有用 —— 见 fetchUpstream 里对 row.supports_thinking 的判断。
  const supportsThinking = (body.supports_thinking === undefined || body.supports_thinking === null || body.supports_thinking === '')
    ? 1 : (body.supports_thinking ? 1 : 0);
  let thinkingLevels = '';
  if (body.thinking_levels) {
    if (Array.isArray(body.thinking_levels)) thinkingLevels = body.thinking_levels.join(',');
    else thinkingLevels = String(body.thinking_levels).substring(0, 200);
  }
  // 工具风格：新建模型默认走 native（只信原生 function calling，不自动降级成文本协议）。
  // 库里那一列的 DEFAULT 仍是 'auto' —— 那是给存量行留的，改默认只影响「以后新增」，
  // 所以必须在这里显式落值，否则老库上 INSERT 不带这列还是会拿到 'auto'。
  const toolStyle = ['auto', 'native', 'text'].includes(String(body.tool_style || '').trim())
    ? String(body.tool_style).trim()
    : 'native';
  return {
    provider_id: providerId, model_id: modelId, display_name: displayName, remark,
    price_in: price(body.price_in), price_out: price(body.price_out), price_cache: price(body.price_cache),
    max_context: Number.isInteger(maxContext) && maxContext > 0 ? maxContext : 0,
    supports_search: supportsSearch,
    supports_thinking: supportsThinking,
    thinking_levels: thinkingLevels,
    tool_style: toolStyle
  };
}

// 管理端模型列表（含提供商全量信息 + 最新测试结果）
router.get('/models', wrap((req, res) => {
  const models = db.prepare(`
    SELECT m.id, m.provider_id, m.model_id, m.display_name, m.remark, m.created_at,
           m.price_in, m.price_out, m.price_cache, m.disabled,
           m.max_context, m.supports_search, m.supports_thinking, m.thinking_levels,
           m.tool_style, m.tool_fail_count, m.thinking_style,
           p.name AS provider_name, p.base_url, p.home_url, p.api_key,
           p.proxy_enabled, p.proxy_host, p.proxy_port, p.api_style, p.full_url,
           p.max_tokens AS provider_max_tokens, p.custom AS provider_custom,
           r.status, r.reply, r.error, r.latency_ms, r.tested_at
    FROM ai_models m
    JOIN ai_providers p ON m.provider_id = p.id
    LEFT JOIN ai_model_results r ON r.model_row_id = m.id
    ORDER BY m.id ASC
  `).all().map(withoutApiKey);
  ok(res, models);
}));

router.post('/models', wrap((req, res) => {
  const v = validateModelBody(req.body || {});
  if (v.error) return fail(res, 400, v.error);
  const provider = db.prepare('SELECT id FROM ai_providers WHERE id = ?').get(v.provider_id);
  if (!provider) return fail(res, 404, '提供商不存在');
  try {
    const result = db.prepare(
      'INSERT INTO ai_models (provider_id, model_id, display_name, remark, price_in, price_out, price_cache, max_context, supports_search, supports_thinking, thinking_levels, tool_style) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(v.provider_id, v.model_id, v.display_name, v.remark, v.price_in, v.price_out, v.price_cache, v.max_context, v.supports_search, v.supports_thinking, v.thinking_levels, v.tool_style);
    ok(res, { id: result.lastInsertRowid }, '创建成功');
  } catch (e) {
    if (/UNIQUE/i.test(e.message)) return fail(res, 400, '该提供商下已存在相同的模型ID');
    throw e;
  }
}));

router.put('/models/:id', wrap((req, res) => {
  const id = parseInt(req.params.id);
  if (!Number.isInteger(id) || id < 1) return fail(res, 400, '无效的模型ID');
  const existing = db.prepare('SELECT * FROM ai_models WHERE id = ?').get(id);
  if (!existing) return fail(res, 404, '模型不存在');

  const v = validateModelBody({ ...existing, ...req.body });
  if (v.error) return fail(res, 400, v.error);
  const provider = db.prepare('SELECT id FROM ai_providers WHERE id = ?').get(v.provider_id);
  if (!provider) return fail(res, 404, '提供商不存在');
  try {
    db.prepare('UPDATE ai_models SET provider_id = ?, model_id = ?, display_name = ?, remark = ?, price_in = ?, price_out = ?, price_cache = ?, max_context = ?, supports_search = ?, supports_thinking = ?, thinking_levels = ? WHERE id = ?')
      .run(v.provider_id, v.model_id, v.display_name, v.remark, v.price_in, v.price_out, v.price_cache, v.max_context, v.supports_search, v.supports_thinking, v.thinking_levels, id);
    /* 思考能力被改动过 → 之前学到的「样式」和「全不支持」都作废，下次请求重新探测。
       不清的话：用户把「支持思考」从关改回开，thinking_style='unsupported' 还留着，
       于是永远不发思考参数。 */
    const thinkingChanged = Number(existing.supports_thinking) !== Number(v.supports_thinking)
      || String(existing.thinking_levels || '') !== String(v.thinking_levels || '');
    if (thinkingChanged) {
      db.prepare("UPDATE ai_models SET thinking_style = '' WHERE id = ?").run(id);
      for (const k of [...thinkingStyleCache.keys()]) if (String(k).startsWith(id + '|')) thinkingStyleCache.delete(k);
    }
    ok(res, null, '更新成功');
  } catch (e) {
    if (/UNIQUE/i.test(e.message)) return fail(res, 400, '该提供商下已存在相同的模型ID');
    throw e;
  }
}));

/**
 * 删模型前先数出「有哪些会话在用它的」，把它们置空再删。
 * 库里现在已经是 ON DELETE SET NULL，这一步看着重复，但只有显式做才拿得到条数报给界面；
 * 顺带保证「导入了旧库、迁移还没跑」的那种场合也不会一键连坐删掉对话。
 */
function nullifyChatModelRefs(ids) {
  const placeholders = ids.map(() => '?').join(',');
  const chats = db.prepare(`SELECT COUNT(*) c FROM ai_chats WHERE model_row_id IN (${placeholders})`).get(...ids).c;
  db.prepare(`UPDATE ai_chats SET model_row_id = NULL WHERE model_row_id IN (${placeholders})`).run(...ids);
  return chats;
}

router.delete('/models/:id', wrap((req, res) => {
  const id = parseInt(req.params.id);
  if (!Number.isInteger(id) || id < 1) return fail(res, 400, '无效的模型ID');
  const chats = nullifyChatModelRefs([id]);
  const result = db.prepare('DELETE FROM ai_models WHERE id = ?').run(id);
  if (result.changes === 0) return fail(res, 404, '模型不存在');
  ok(res, { chats_affected: chats }, chats ? `已删除（${chats} 条用到它的会话改为「未指定模型」，对话都还在）` : '删除成功');
}));

// 批量删除模型
router.post('/models/batch-delete', wrap((req, res) => {
  const ids = req.body?.ids;
  if (!Array.isArray(ids) || ids.length === 0) return fail(res, 400, '请选择要删除的模型');
  if (ids.length > 100) return fail(res, 400, '单次最多删除 100 个模型');
  const parsed = ids.map(v => parseInt(v)).filter(v => Number.isInteger(v) && v > 0);
  if (parsed.length === 0) return fail(res, 400, '无效的模型ID列表');
  const placeholders = parsed.map(() => '?').join(',');
  const chats = nullifyChatModelRefs(parsed);
  const result = db.prepare(`DELETE FROM ai_models WHERE id IN (${placeholders})`).run(...parsed);
  ok(res, { deleted: result.changes, chats_affected: chats },
    chats ? `已删除 ${result.changes} 个模型（${chats} 条用到它们的会话改为「未指定模型」，对话都还在）` : `已删除 ${result.changes} 个模型`);
}));

// 切换模型禁用状态
router.patch('/models/:id/disabled', wrap((req, res) => {
  const id = parseInt(req.params.id);
  if (!Number.isInteger(id) || id < 1) return fail(res, 400, '无效的模型ID');
  const disabled = req.body?.disabled ? 1 : 0;
  const result = db.prepare('UPDATE ai_models SET disabled = ? WHERE id = ?').run(disabled, id);
  if (result.changes === 0) return fail(res, 404, '模型不存在');
  ok(res, null, disabled ? '已禁用' : '已启用');
}));

// 手动指定模型的工具调用风格（auto 自动探测 / native 仅原生 function calling / text 强制文本 JSON 协议），
// 并可清掉自动学习结果（思考样式 + 文本调用计数），用于「某些模型死活不会用工具」时的纠偏
router.patch('/models/:id/tool-style', wrap((req, res) => {
  const id = parseInt(req.params.id);
  if (!Number.isInteger(id) || id < 1) return fail(res, 400, '无效的模型ID');
  const style = String(req.body?.tool_style || 'auto');
  if (!['auto', 'native', 'text'].includes(style)) return fail(res, 400, '无效的工具风格（auto/native/text）');
  const result = db.prepare('UPDATE ai_models SET tool_style = ?, tool_fail_count = 0 WHERE id = ?').run(style, id);
  if (result.changes === 0) return fail(res, 404, '模型不存在');
  if (req.body?.reset_thinking) {
    db.prepare("UPDATE ai_models SET thinking_style = '' WHERE id = ?").run(id);
    for (const k of [...thinkingStyleCache.keys()]) if (String(k).startsWith(id + '|')) thinkingStyleCache.delete(k);
  }
  ok(res, { tool_style: style }, style === 'text' ? '已设为文本协议：该模型将按 JSON 文本发起工具调用'
    : style === 'native' ? '已设为原生模式：只使用 function calling，不降级'
      : '已设为自动：先试原生，被拒或只写文本时自动降级');
}));

// 批量改工具风格：多选模型后集中定调（一次最多 200 个），语义与单个 PATCH 一致 ——
// 顺带清掉文本调用计数，并可选清掉自动学到的思考样式（换了调用协议，思考参数往往也要重探）
router.post('/models/batch-tool-style', wrap((req, res) => {
  const style = String(req.body?.tool_style || '');
  if (!['auto', 'native', 'text'].includes(style)) return fail(res, 400, '无效的工具风格（auto/native/text）');
  const ids = req.body?.ids;
  if (!Array.isArray(ids) || ids.length === 0) return fail(res, 400, '请选择要修改的模型');
  if (ids.length > 200) return fail(res, 400, '单次最多修改 200 个模型');
  const parsed = [...new Set(ids.map((v) => parseInt(v)).filter((v) => Number.isInteger(v) && v > 0))];
  if (!parsed.length) return fail(res, 400, '无效的模型ID列表');
  const ph = parsed.map(() => '?').join(',');
  const resetThinking = !!req.body?.reset_thinking;
  const r = db.prepare(`UPDATE ai_models SET tool_style = ?, tool_fail_count = 0${resetThinking ? ", thinking_style = ''" : ''} WHERE id IN (${ph})`).run(style, ...parsed);
  if (resetThinking) {
    const set = new Set(parsed.map(String));
    for (const k of [...thinkingStyleCache.keys()]) if (set.has(String(k).split('|')[0])) thinkingStyleCache.delete(k);
  }
  const named = db.prepare(`SELECT model_id FROM ai_models WHERE id IN (${ph}) LIMIT 5`).all(...parsed).map((x) => x.model_id);
  ok(res, { updated: r.changes, style }, `已把 ${r.changes} 个模型改为 ${style}${named.length ? `（如 ${named.slice(0, 3).join('、')}${named.length > 3 ? '…' : ''}）` : ''}`);
}));

// 批量添加模型
router.post('/models/batch', wrap((req, res) => {
  const providerId = parseInt(req.body?.provider_id);
  if (!Number.isInteger(providerId) || providerId < 1) return fail(res, 400, '请选择提供商');
  const provider = db.prepare('SELECT id FROM ai_providers WHERE id = ?').get(providerId);
  if (!provider) return fail(res, 404, '提供商不存在');
  const list = req.body?.models;
  if (!Array.isArray(list) || list.length === 0) return fail(res, 400, '请选择要添加的模型');
  if (list.length > 100) return fail(res, 400, '单次最多添加 100 个模型');
  const existed = new Set(db.prepare('SELECT model_id FROM ai_models WHERE provider_id = ?').all(providerId).map(r => r.model_id));
  let added = 0;
  let skipped = 0;
  const errors = [];
  const insertStmt = db.prepare('INSERT INTO ai_models (provider_id, model_id, display_name, remark, price_in, price_out, price_cache, max_context, supports_search, supports_thinking, thinking_levels, tool_style) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const tx = db.transaction((items) => {
    for (const item of items) {
      const v = validateModelBody({ provider_id: providerId, ...item });
      if (v.error) { errors.push(`${item.model_id || '(空)'}: ${v.error}`); skipped++; continue; }
      if (existed.has(v.model_id)) { errors.push(`${v.model_id}: 已存在`); skipped++; continue; }
      try {
        insertStmt.run(v.provider_id, v.model_id, v.display_name, v.remark, v.price_in, v.price_out, v.price_cache, v.max_context, v.supports_search, v.supports_thinking, v.thinking_levels, v.tool_style);
        existed.add(v.model_id);
        added++;
      } catch (e) {
        if (/UNIQUE/i.test(e.message)) { errors.push(`${v.model_id}: 已存在`); skipped++; }
        else { errors.push(`${v.model_id}: ${e.message}`); skipped++; }
      }
    }
  });
  tx(list);
  ok(res, { added, skipped, errors }, `批量添加完成：成功 ${added} 个，跳过 ${skipped} 个`);
}));

// 拉取提供商的远程模型列表（OpenAI 兼容 /v1/models）
router.get('/providers/:id/remote-models', wrap(async (req, res) => {
  const id = parseInt(req.params.id);
  if (!Number.isInteger(id) || id < 1) return fail(res, 400, '无效的提供商ID');
  const provider = db.prepare('SELECT * FROM ai_providers WHERE id = ?').get(id);
  if (!provider) return fail(res, 404, '提供商不存在');
  const listReq = protocols.listRequest(provider);
  if (!listReq) return fail(res, 400, '该对话地址无法推导模型列表，请手动填写模型 ID');
  const started = Date.now();
  try {
    const { resp } = await proxylayer.fetchViaProxy(provider, listReq.url, {
      method: 'GET',
      headers: listReq.headers,
      signal: AbortSignal.timeout(15000)
    });
    if (!resp.ok) {
      const text = await resp.text().catch(() => '').then(t => t.substring(0, 500));
      return fail(res, 502, `拉取失败 HTTP ${resp.status}: ${text || resp.statusText}`);
    }
    const data = await resp.json().catch(() => null);
    if (!data) return fail(res, 502, '返回内容不是有效 JSON');
    // 各协议的列表结构差异交给 protocols.parseModelList（custom 用配置的 list_path）
    const ids = [...new Set(protocols.parseModelList(provider, data))].sort();
    if (!ids.length) return fail(res, 502, `未从返回内容解析出模型列表（协议 ${protocols.styleOf(provider)}${protocols.styleOf(provider) === 'custom' ? '，检查 list_path 是否指对' : ''}）`);
    const latency = Date.now() - started;
    // 标记已存在的模型
    const existed = new Set(db.prepare('SELECT model_id FROM ai_models WHERE provider_id = ?').all(id).map(r => r.model_id));
    const list = ids.map(mid => ({ model_id: mid, existed: existed.has(mid) }));
    ok(res, { list, latency_ms: latency }, `获取到 ${ids.length} 个模型`);
  } catch (e) {
    let msg = errDetail(e);
    if (e.name === 'AbortError' || /timeout|abort/i.test(msg)) msg = '请求超时（15s）';
    return fail(res, 502, `拉取失败: ${msg.substring(0, 300)}`);
  }
}));

// 一键 Ping 所有提供商域名
router.post('/providers/ping', wrap(async (req, res) => {
  const timeoutMs = Math.min(30000, Math.max(1000, parseInt(req.body?.timeout) || 8000));
  const providers = db.prepare('SELECT id, name, base_url, proxy_enabled, proxy_host, proxy_port FROM ai_providers').all();
  if (providers.length === 0) return fail(res, 400, '暂无提供商');
  const results = await Promise.all(providers.map(async (p) => {
    const started = Date.now();
    let targetUrl;
    try {
      const u = new URL(p.base_url);
      targetUrl = u.origin;
    } catch (e) {
      return { id: p.id, name: p.name, base_url: p.base_url, status: 'error', latency_ms: null, error: 'BaseURL 格式错误' };
    }
    let dispatcher = proxylayer.proxyFor(p);
    // ping 要答的是「这台提供商通不通」：代理挂了不该让它误报提供商挂了，所以连不上代理就换直连再试一次
    const tryOnce = async (method) => {
      try {
        return await fetch(targetUrl, { method, dispatcher, signal: AbortSignal.timeout(timeoutMs) });
      } catch (e) {
        if (dispatcher && proxylayer.isProxyConnectError(e)) {
          dispatcher = undefined;
          return await fetch(targetUrl, { method, signal: AbortSignal.timeout(timeoutMs) });
        }
        throw e;
      }
    };
    try {
      const resp = await tryOnce('HEAD');
      const latency = Date.now() - started;
      // 只要能连通（即使 404/405）也算域名可达
      return { id: p.id, name: p.name, base_url: p.base_url, status: 'ok', latency_ms: latency, http_status: resp.status };
    } catch (e) {
      // HEAD 失败，尝试 GET
      try {
        const resp2 = await tryOnce('GET');
        const latency = Date.now() - started;
        return { id: p.id, name: p.name, base_url: p.base_url, status: 'ok', latency_ms: latency, http_status: resp2.status };
      } catch (e2) {
        let msg = e2.message || String(e2);
        if (e2.name === 'AbortError' || /timeout|abort/i.test(msg)) msg = `连接超时（${timeoutMs / 1000}s）`;
        return { id: p.id, name: p.name, base_url: p.base_url, status: 'error', latency_ms: null, error: msg.substring(0, 200) };
      }
    }
  }));
  const okCount = results.filter(r => r.status === 'ok').length;
  ok(res, results, `Ping 完成：${okCount}/${results.length} 可达`);
}));

// ---------- 管理端：可用性测试 ----------

// body: { model_id?: number, model_ids?: number[] } 都不传则测试全部模型
// 支持单测（model_id 或单元素 model_ids）与批量测试选中模型（model_ids）
router.post('/test', wrap(async (req, res) => {
  let modelIds = null;
  if (req.body && req.body.model_ids !== undefined) {
    if (!Array.isArray(req.body.model_ids)) return fail(res, 400, 'model_ids 应为数组');
    const parsed = req.body.model_ids.map(v => parseInt(v)).filter(v => Number.isInteger(v) && v >= 1);
    if (parsed.length === 0) return fail(res, 400, '请提供至少一个有效的模型ID');
    if (parsed.length > 100) return fail(res, 400, '单次最多测试 100 个模型');
    modelIds = parsed;
  } else if (req.body && req.body.model_id !== undefined) {
    const id = parseInt(req.body.model_id);
    if (!Number.isInteger(id) || id < 1) return fail(res, 400, '无效的模型ID');
    modelIds = [id];
  }
  const results = await runTests(modelIds);
  const okCount = results.filter(r => r.status === 'ok').length;
  ok(res, {
    total: results.length,
    available: okCount,
    unavailable: results.length - okCount,
    results
  }, `测试完成：${okCount}/${results.length} 可用`);
}));

// ---------- 公开：可用性状态（所有人可见） ----------
// 所有人可见：提供商名称/官网、模型ID、展示名、备注、可用性、回复、错误、首字延迟、时间
// 仅管理员额外可见：提供商ID、BaseURL、API Key（支持复制）
router.get('/status', wrap((req, res) => {
  const admin = true; // 桌面端 harness：一律管理员
  const models = db.prepare(`
    SELECT m.id, m.model_id, m.display_name, m.remark, m.created_at,
           m.max_context, m.supports_search, m.supports_thinking, m.thinking_levels,
           p.name AS provider_name, p.home_url
          ${admin ? ', m.provider_id, p.base_url, p.api_key' : ''}
          , r.status, r.reply, r.error, r.latency_ms, r.tested_at
    FROM ai_models m
    JOIN ai_providers p ON m.provider_id = p.id
    LEFT JOIN ai_model_results r ON r.model_row_id = m.id
    WHERE COALESCE(m.disabled, 0) = 0
    ORDER BY m.id ASC
  `).all().map(withoutApiKey);
  const testedAt = db.prepare('SELECT MAX(tested_at) AS t FROM ai_model_results').get().t;
  // default_cwd：手机端建项目时要知道「不填目录的话会落到哪儿」，别让它在手机上硬编码路径
  ok(res, { is_admin: admin, last_tested_at: testedAt, list: models, default_cwd: AGENT_DEFAULT_CWD });
}));

// ---------- 管理端：Playground 快速聊天（流式转发 + 对话持久化） ----------

// 把库中的消息内容（可能含 [[img:token]] 标记）转为 OpenAI 协议格式；
// 含图消息转为 vision content 数组，token 失效则用占位文本，保证上下文始终可用
function stripImageTokens(content) {
  return String(content || '').replace(/\[\[img:[a-f0-9]+\]\]/g, '[图片]');
}

// body: { model_row_id, chat_id?: number|null, content: string, agent?: bool, cwd?: string }
// SSE 返回：{t:'chat',chat_id,title} / {t:'delta',text} / {t:'tool',name,args} /
//          {t:'tool_result',name,output,error} / {t:'note',message} / {t:'done',latency_ms} / {t:'error',message}
// body: { model_row_id?, pool?: [id], chat_id?, content, agent?, cwd?, bypass? }
// SSE 返回：{t:'chat',chat_id,title,user_message_id} / {t:'model',name} / {t:'delta',text} / {t:'reason',text} /
//          {t:'tool',name,args} / {t:'tool_result',name,output,error,open} / {t:'approval',id,level,tool,args} /
//          {t:'note',message} / {t:'done',latency_ms,context_used,context_limit} / {t:'error',message}
router.post('/chat', (req, res) => {
  const rawContent = typeof req.body?.content === 'string' ? req.body.content : '';
  // 继续生成模式：不落新用户消息，把完整上文（含未完成回复）+ 继续指令交给模型，从中断处接着写
  const continueMode = !!(req.body?.continue && req.body?.chat_id);
  const MAX_USER_CHARS = 200000;
  // /prompt-bypass（/pb）：本轮不发送任何系统提示词，也不进 Agent 工具循环（避免工具提示词夹带系统指令）
  const promptBypass = !continueMode && req.body?.prompt_bypass === true;
  const agent = !promptBypass && !!req.body?.agent;
  const autoDocument = !continueMode && rawContent.length > MAX_USER_CHARS;
  if (autoDocument && /(?:^|[\s(（\[{【「『，。；：、!?！？])@\S/u.test(rawContent)) {
    return fail(res, 400, '带 @ 引用的长消息请拆分发送，避免转为临时文档时丢失引用。');
  }
  let docs = req.body?.paste_documents ?? [];
  if (!paste.validateDocuments(docs)) return fail(res, 400, '临时文档每轮最多 5 个，合计最多 2 MiB。');
  if (autoDocument) docs = [rawContent, ...docs];
  if (!paste.validateDocuments(docs)) return fail(res, 400, '消息或附件太长，请拆分发送。');
  if (docs.length && (!agent || continueMode)) return fail(res, 400, '粘贴文档需在 Agent 模式下作为新消息发送。');
  if (!continueMode && !rawContent.trim() && !docs.length) return fail(res, 400, '消息内容不能为空');
  let content = autoDocument ? '' : redactSecrets(rawContent);
  const userSpeaker = req.body?.speaker === 'supervisor' ? 'supervisor' : '';
  const bypass = !!req.body?.bypass;
  // 前端传入本次会话的审批模式（严格/默认/免除）：落到会话行持久化，供审批判定与前端一致
  const requestedApprovalMode = APPROVAL_MODES.includes(req.body?.approval_mode) ? req.body.approval_mode : '';
  // 思考档位同理随每次请求带上（界面下拉显示什么就发什么）。以前只认会话行的 thinking_level，
  // 而行只在用户点过下拉时才被 PATCH 写入 → 新会话首轮、以及从没碰过下拉的会话拿到的是空串
  // → normalizeThinkingLevel 判成 mode='default' → 一个思考参数都不发 → 该模型不思考，界面上也就没有思考可展示。
  const requestedThinkingLevel = sanitizeText(req.body?.thinking_level, 20);
  const readonlyMode = !!req.body?.readonly; // 只读模式：AI 仅可查看，不可修改文件/执行命令
  // 实验室开关（前端设置页的开关随请求带上，只影响本次回合，不落库）
  const labs = {
    uncommittedTip: !!(req.body?.labs && req.body.labs.uncommittedTip),
    gitPreview: !!(req.body?.labs && req.body.labs.gitPreview),
  };

  // 只用一个模型（多模型池「先点优先」已于 2026-11-30 整条删掉：失败就报错，不再偷偷换下一个）。
  // pool 字段仍然读一下但只取第一个，避免老客户端/手机端带上来时直接 400。
  const singleId = parseInt(req.body?.model_row_id)
    || (Array.isArray(req.body?.pool) ? req.body.pool.map((x) => parseInt(x)).find((x) => Number.isInteger(x) && x > 0) : 0)
    || 0;
  if (!singleId) return fail(res, 400, '未指定模型');
  const poolIds = [singleId];

  const poolRows = poolIds.map(id => db.prepare(`
    SELECT m.id, m.model_id, m.display_name, m.max_context, m.supports_search, m.supports_thinking, m.thinking_levels,
           m.tool_style, m.tool_fail_count, m.thinking_style,
           p.base_url, p.api_key, p.proxy_enabled, p.proxy_host, p.proxy_port,
           p.api_style, p.full_url, p.max_tokens, p.custom
    FROM ai_models m JOIN ai_providers p ON m.provider_id = p.id WHERE m.id = ?
  `).get(id)).filter(Boolean);
  if (!poolRows.length) return fail(res, 404, '模型不存在');

  // 对话归属校验 / 新建对话（新建时可携带 project_id 绑定项目）
  const chatKey = req.body?.chat_uuid ?? req.body?.chat_id;
  let chatId = entityId(db, 'ai_chats', chatKey);
  if (chatKey && !chatId) return fail(res, 404, '对话不存在');
  let chatTitle = null;
  let offerSessionTitle = false;
  let chatRow = null;
  let project = null;
  let planMode = false;
  if (Number.isInteger(chatId) && chatId > 0) {
    chatRow = db.prepare(`
      SELECT c.id, c.cwd, c.project_id, c.remote_id, c.plan_mode, c.temperature, c.frequency_penalty, c.presence_penalty, c.search_enabled, c.search_strategy, c.thinking_level, c.censored_words, c.context_limit,
        p.root_path AS project_root, p.remote_id AS project_remote_id
      FROM ai_chats c LEFT JOIN projects p ON p.id = c.project_id
      WHERE c.id = ? AND c.user_id = ?
    `).get(chatId, 1);
    if (!chatRow) return fail(res, 404, '对话不存在');
    // 这条会话正在压缩：先别发。压缩那十几秒里发出去的一轮，攥的是压缩前的整包、
    // 记的账却是压缩后的锚点，两边都对不上（前端会把这句排进队列，压完自动补发）。
    if (pressingChats.has(chatId)) return fail(res, 409, '这条会话正在压缩上下文，等这一压完成再发');
    // 同一条会话不允许两条流并行：两边各按自己那份基底发请求、各自往里追加消息，
    // 出来的就是「模型把两句互不相干的话接在一起」的污染（他这轮报的「正常使用时也有上下文污染」）。
    // 前端忙时会把输入排进队列，这条是兜底：连点两下、多窗口、撤回后立刻重发都走这里。
    // 「继续生成」放行：那是用户明说"接着刚才那条写"，上一轮已按停止中止；它不落新的用户消息，
    // 也不会把两段不同的任务搅在一起。
    if (!continueMode && liveTurnChats.has(Number(chatId))) {
      return fail(res, 409, '这条会话的上一轮还在生成，等它跑完再发（输入框里的话会自动排队）');
    }
    planMode = !!chatRow.plan_mode;
  } else {
    chatId = null;
    const pid = parseInt(req.body?.project_id);
    if (Number.isInteger(pid) && pid > 0) {
      project = db.prepare('SELECT id, root_path, remote_id FROM projects WHERE id = ?').get(pid);
      if (!project) return fail(res, 404, '项目不存在，无法创建会话');
    }
    planMode = !!req.body?.plan_mode;
  }

  // 会话工作目录（不修改进程 CWD，仅作为工具执行的基准目录）：
  // 优先级：body.cwd（agent 模式）> 会话存量 cwd > 项目根 > 默认目录
  // 项目会话强制限制：cwd 必须位于项目根内，否则回落到项目根
  let cwd = null;
  const bodyCwd = typeof req.body?.cwd === 'string' ? req.body.cwd.trim() : '';
  // 远程会话的 cwd 是「远端路径」，上面那套本机 fs.statSync / path.resolve 校验一条都不能用：
  // Windows 上 '/home/user' 会被看成 'D:\home\user' → 判不存在 → 掉回本机默认目录（装机版里就是
  // resources/server），于是每条远端命令前置的 cd 都失败，整轮工具调用全废（真机踩过）。
  const turnRemoteId = chatRow?.remote_id || chatRow?.project_remote_id || project?.remote_id || null;
  if (turnRemoteId) {
    const turnHost = db.prepare('SELECT * FROM ai_remote_hosts WHERE id = ?').get(turnRemoteId);
    if (!turnHost) return fail(res, 400, `这个会话属于远程连接（id=${turnRemoteId}），但连接已被删除。请先删掉这条会话，或重新建连接。`);
    cwd = remoteexec.resolveCwd({
      agent, bodyCwd, chatCwd: chatRow?.cwd, host: turnHost,
      // 已有会话的项目根在 join 出来的 project_root 上，新建时才在 project 里
      projectRoot: project?.root_path || chatRow?.project_root || '',
    });
  } else {
    // 会话行优先（唯一事实源）：库里存过目录就照它跑，请求体那份只是前端当下的显示。
    // 以前的顺序是「请求体 > 库里」，加上发消息时那条回写，等于前端一过期就能把会话目录改掉。
    if (chatRow?.cwd) {
      let alive = false;
      try { alive = fs.statSync(chatRow.cwd).isDirectory(); } catch (e) { alive = false; }
      if (alive) cwd = chatRow.cwd;
      else if (!project) {
        // 目录被移走/删掉了：自由会话不能静默掉回桌面 —— 那会把「没找到目录」变成「在别的目录上跑」，
        // 文件写到谁都不知道的地方，而且用户下次看到的就是那个被偷偷改回去的值。
        return fail(res, 400, `会话的工作目录不存在或不可访问：${chatRow.cwd}。用 /dir <路径> 或左栏会话右键「设置工作目录」换一个。`);
      }
    }
    if (!cwd && agent && bodyCwd) {
      const p = path.resolve(bodyCwd);
      try { if (fs.statSync(p).isDirectory()) cwd = p; } catch (e) { /* 库里没存、请求体这个又不可用，往下走默认 */ }
    }
    if (project) {
      const root = path.resolve(project.root_path);
      if (!cwd || !insideRoot(cwd, root)) cwd = root;
    } else if (!cwd) {
      cwd = AGENT_DEFAULT_CWD;
    }
  }

  // 自动化运行和监工消息不跟随引用：只有直接发送的用户消息可以捕获其他会话。
  const mentions = !continueMode && !userSpeaker && req.headers['x-kh-client'] !== 'scheduler'
    ? sessionRefs.readSessionMentions(rawContent) : [];
  let references = [];
  if (mentions.length) {
    const declared = Number(poolRows[0].max_context);
    const configured = chatId ? resolveContextWindow(chatId).configured : 0;
    const capacity = Math.min(configured || Infinity, declared > 0 ? declared : Infinity);
    const patterns = readSecretPatterns();
    try {
      references = sessionRefs.prepareSessionReferences(db, mentions, { chatId,
        capacity: Number.isFinite(capacity) ? capacity : 32000, redact: text => redactSecrets(text, patterns) });
    } catch (e) {
      if (!sessionRefs.isReferenceError(e)) throw e;
      return fail(res, 400, e.message);
    }
    const words = String(chatRow?.censored_words || '').toLowerCase().split(/[,，\n;；]+/).map(x => x.trim()).filter(Boolean);
    if (words.length && references.some(ref => [ref.label, ref.summary, ...ref.messages.map(m => m.text)]
      .some(text => words.some(word => text.toLowerCase().includes(word))))) {
      return fail(res, 400, '引用内容含当前会话的审查词，未发送。');
    }
  }
  const makeDispatcher = (row) => proxylayer.proxyFor(row);

  // 用量到窗口 80% 就自动压缩。回合开头查一次，工具循环里每个安全边界再查一次
  // ——真正让上下文爆掉的往往是一轮里连开几十个工具，而不是回合之间。
  // 每回合最多压 2 次，避免压缩收益不足时反复触发。返回 true 表示确实压过了，
  // 调用方需要据此重建上游上下文，否则摘要虽然生成了、发出去的还是原始全文。
  let autoCompressCount = 0;
  // 本轮的压缩卡片：一次压缩一张卡（start → done/skipped/failed 就地改同一张），回合结束时随消息落库，
  // 刷新后消息流里仍看得到。别按阶段各推一条 —— 那样重载后会并排出现「进行中」和「已压缩」两张卡。
  const turnCompressSteps = [];
  const maybeAutoCompress = async (modelRow, opts = {}) => {
    if (!chatId) return false;
    /* force：上游刚刚以「输入超长」拒了这一包（opencode 的 overflow trigger）。
     * 这时跳过百分比闸门直接压缩 —— 窗口是你设的（可能比模型真实容量大），
     * 光等百分比到线永远等不到，只能靠这次拒收把历史压下去，然后重发。
     * 这是 opencode / DSH 的共同做法：**不改窗口，溢出即压缩重试**。 */
    const force = !!(opts && opts.force);
    const manual = !!opts?.manual;
    const { limit, configured, source } = resolveContextWindow(chatId);
    if (!limit) return false;
    // 用量就是「下一发那一包」：工具结果入库之后，界面显示的、这里判定的、真正发出去的是同一个量，
    // 不再需要「生成期整包 vs 下一发」两套数字互相取大。
    const usage = chatContextUsage(chatId);
    let liveUsed = usage.used;
    const thr = compressThresholdPct();
    // 触发线独立算（见 resolveCompressLine）：窗口可能被设成 100 万，而真包装不下那么多。
    const line = resolveCompressLine(chatId, limit, thr);

    /* ① 到线就**直接压缩会话**，不再走「先削工具结果、削够了就不压」那条老路。
     *
     * 老设计（118 轮）的理由是「无损优先」：工具结果能重读，摘要不能。听着对，实际是他
     * 设了 60% 之后看到的现象 —— 一过 60% 就只把旧工具结果换成占位符，压缩卡片一次都不弹，
     * 等于用「偷偷删历史」顶替了「压缩」。他要的是到边界压缩自己动起来。
     *
     * 单条工具结果的裁剪不受影响，仍然在读入那一刻做（appendToolResultPart →
     * ctxparts.pruneToolOutput）：那是单条 50KiB / 2000 行的物理上限，与历史总量无关。
     *
     * force 分支（上游报输入超长）本来就是直接压缩，两者现在统一。
     */
    if (!force && autoCompressCount >= 2) return false;
    if (!force && liveUsed < line) return false;
    const effThr = Math.max(1, Math.min(100, Math.round(line / limit * 100)));
    const pct = Math.round(liveUsed / limit * 100);
    if (!modelRow) {
      send({ t: 'note', message: `上下文已达 ${liveUsed}/${limit} tok，但本机没有可用模型来生成摘要，未自动压缩。` });
      return false;
    }
    const from = { chat: '会话设定', model: '模型上限', default: '全局默认' }[source] || source;
    autoCompressCount++;
    // 「先压缩、再回答」要在消息流里看得见（他点名要的）：t:'compress' 走实时渲染，卡片同时进
    // turnCompressSteps 落库，两边是同一张卡的不同阶段。
    // threshold 一起带上：卡片那句「已达 X%」要说的是当时生效的阈值，前端自己写死 80 就是假话，
    // 而且这张卡会落库，重载后还得说得出当时那个数。
    const card = { type: 'compress', phase: 'start', manual, used: liveUsed, limit, configured, percent: pct, from, threshold: effThr };
    turnCompressSteps.push(card);
    send({ t: 'compress', phase: 'start', manual, used: liveUsed, limit, configured, percent: pct, basis: usage.basis, from, threshold: effThr });
    // 自动压缩也要能取消、也要看得见进度：以前这里直接 await 一只 controller.signal，
    // 界面上只有一张写着「已达 X%」的静态卡，几十秒里不知道它是在跑还是卡死了。
    const sig = openCompressSignal(chatId, controller.signal, false);
    const beat = setInterval(() => send({ t: 'compress', phase: 'running', elapsed_ms: sig.elapsed() }), 2000);
    if (beat.unref) beat.unref();
    try {
      const r = await compressChat(chatId, modelRow, makeDispatcher(modelRow), sig.signal, send);
      if (r.skipped) {
        const m = r.message || '最近交互保留中，没有可压缩的内容';
        Object.assign(card, { phase: 'skipped', message: m });
        send({ t: 'compress', phase: 'skipped', used: liveUsed, limit, percent: pct, message: m });
        return false;
      }
      const after = chatContextUsage(chatId);
      Object.assign(card, { phase: 'done', after: after.used, after_basis: after.basis, chars: r.length, archived: r.archived, summary: r.summary });
      send({ t: 'compress', phase: 'done', used: liveUsed, limit, percent: pct, after: after.used, after_basis: after.basis, chars: r.length, archived: r.archived, summary: r.summary });
      return true;
    } catch (e) {
      // 「用户按了取消」和「压缩真失败」是两件事：前者的历史原样保留、不该报红。
      const aborted = e && (e.name === 'AbortError' || e.code === 'ABORT_ERR' || /abort/i.test(String(e.message || '')));
      if (aborted) {
        // 回合本身被中止（用户点停止 / 撤回消息）→ 整条流都要结束了，别再补一张红卡说「压缩失败」
        if (controller.signal.aborted) return false;
        Object.assign(card, { phase: 'cancelled', message: '已取消压缩，历史保持原样' });
        send({ t: 'compress', phase: 'cancelled', used: liveUsed, limit, percent: pct, message: '已取消压缩，历史保持原样' });
        return false;
      }
      const msg = String(e.message || e).substring(0, 160);
      Object.assign(card, { phase: 'failed', message: msg });
      send({ t: 'compress', phase: 'failed', used: liveUsed, limit, percent: pct, message: msg });
      send({ t: 'note', message: `${manual ? 'Agent 请求的' : '自动'}压缩失败：${msg}（继续使用原上下文）` });
      return false;
    } finally {
      clearInterval(beat);
      sig.cleanup();
    }
  };

  const controller = new AbortController();
  // 软中断只停当前这次上游流，不结束整回合；用于消息队列的「立刻插话」。
  let interjectPending = false;
  let softFetch = null;
  // 注意：不能监听 req 'close'（请求体读完即触发会误杀上游请求）；
  // res 'close' 且响应未正常结束时 = 客户端断开 → 终止上游与正在运行的命令，并拒绝待审批
  const onAbort = () => {
    controller.abort();
    // 「停止」也要收整棵进程树：只 kill 直接子进程会留下 node/npm 之类的孤儿（procguard 只认本服务登记的 PID）
    if (toolHolder.child) { procguard.killTree(toolHolder.child.pid).catch(() => {}); }
    for (const deny of onAbort.deniedList.splice(0)) deny();
    // 主会话停了，它派出去还在跑的子智能体也必须停（他第七十五轮点的那条）：
    // 以前父回合断了只管上游流与子进程，分身还在替它跑、还在烧额度
    const sa = subagent.killChat(chatId);
    if (sa.killed.length) logbus.push({ tag: 'op', text: `会话 ${chatId} 停止，连带中止 ${sa.killed.length} 个子智能体：${sa.killed.join(', ')}` });
  };
  onAbort.deniedList = [];
  res.on('close', () => { if (!res.writableEnded) onAbort(); });
  const toolHolder = { child: null, pid: null, command: '', manualTimeout: null };
  // 工具执行心跳：长命令运行期间 SSE 完全静默，前端会误判「无输出」；此处定期发送活动信号
  const heartbeatTimer = setInterval(() => {
    if (toolHolder.child) send({ t: 'heartbeat', pid: toolHolder.pid, command: String(toolHolder.command || '').substring(0, 120), elapsed_ms: toolHolder.startedAt ? Date.now() - toolHolder.startedAt : null });
  }, 15000);
  if (typeof heartbeatTimer.unref === 'function') heartbeatTimer.unref();
  controller.signal.addEventListener('abort', () => {
    if (toolHolder.child) { procguard.killTree(toolHolder.child.pid).catch(() => {}); }
  });
  const interjectTurn = () => {
    if (controller.signal.aborted) return false;
    interjectPending = true;
    try { softFetch?.abort(); } catch (e) { /* 当前没有上游流 */ }
    // 正卡在长命令上时先停命令，工具结果回喂后立即注入；不杀整回合。
    if (toolHolder.child) procguard.killTree(toolHolder.child.pid).catch(() => {});
    return true;
  };

  // 这一轮的编号：广播帧带上它，发起方据此把「自己这轮的回声」丢掉。
  // 只靠 x-kh-client 头不够 —— 经过任何一层会吞自定义头的代理，发起方就会把自己这轮
  // 再渲染一遍（界面里叠出好几份相同回复就是这么来的）。
  const runId = require('crypto').randomUUID();

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
    'X-KH-Run-Id': runId
  });
  // 手机端在别处（电脑上）跑会话时，也要能实时看到流。
  // 做法：这一轮的每一帧同时推一份给手机（lanbridge 的 event 通道），手机上就能同步显示。
  // 手机自己发起的请求不再镜像 —— 它已经通过这条 SSE 收到同一份了，再推一遍会重复。
  const clientTag = String(req.headers['x-kh-client'] || '');
  const mirrored = new Set();
  const mirrorToPhone = (obj) => {
    try {
      if (clientTag === 'phone') return;
      if (!lanbridge || typeof lanbridge.enabled !== 'function' || !lanbridge.enabled()) return;
      const cid = Number(obj.chat_id || req.body?.chat_id || 0);
      if (!cid) return;
      // 每个会话只记第一帧，否则 delta 会把日志刷满
      if (!mirrored.has(cid)) { mirrored.add(cid); console.log('[lanbridge] 镜像开始推送 chat=' + cid + ' 首帧=' + obj.t); }
      lanbridge.push({ kind: 'stream', chat_id: cid, evt: obj });
    } catch (e) { /* 手机不在也不影响电脑端 */ }
  };
  const send = (obj) => {
    try {
      res.write(`data: ${JSON.stringify(obj)}

`);
      if (typeof res.flush === 'function') res.flush();
    } catch (e) { /* 客户端已断开 */ }
    mirrorToPhone(obj);
    // 广播给订阅了 /api/ai/events 的其它端：电脑端靠它看到手机发起的那一轮
    try {
      // delta / tool / note 这些帧本身不带 chat_id，得退回这条请求自己的 chatId（闭包变量，
      // 新建会话时它会在 chid 确定后被赋值）—— 只用 obj.chat_id 的话，除了第一帧全被丢掉。
      const bcId = Number(obj.chat_id || chatId || req.body?.chat_id || 0);
      if (bcId) aibroadcast.emit({ chat_id: bcId, evt: obj, from: clientTag, run_id: runId });
    } catch (e) { /* 广播失败不影响本轮 */ }
  };

  const insertUserMsg = db.prepare(`INSERT INTO ai_chat_messages
    (chat_id, role, content, speaker, prompt_bypass, session_refs_json) VALUES (?, 'user', ?, ?, ?, ?)`);
  // usage_json：这一回合的 token 明细（上游回执汇总），落库后右栏那四格刷新还看得到
  const insertAssistantMsg = db.prepare('INSERT INTO ai_chat_messages (chat_id, role, content, model_row_id, reasoning, steps_json, unfinished, usage_json, turn_context_json, work_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const { describeTurnContext } = require('../utils/turn-context');
  let turnContext = null;
  let turnContextEmitted = false;
  const setTurnContext = (options) => {
    if (turnContextEmitted) return;
    const patterns = readSecretPatterns();
    turnContext = describeTurnContext({ text: content, docs: docs.length, bypass: promptBypass, sessionReferences: references,
      redactor: text => redactSecrets(text, patterns), ...options });
  };

  (async () => {
    const started = Date.now();
    let fullReply = '';
    let fullReasoning = '';
    let errSent = false;
    let userMsgId = null;
    const documentIds = [];
    let turnThinkingLevel = ''; // 本轮生效的思考档位（会话行建好后算出，fetchUpstream 用它而非再读库）
    let continueSynthetic = null; // 继续生成模式：合成继续指令（assistant 半截 + user 继续要求）
    // 真实对话也要回写模型可用性与首字延迟（他点名要的那条）：
    //   turnTtftMs —— 请求发出到第一个 SSE 数据块的间隔，不是整回合时长、不含工具执行与 429 重试；
    //   lastReqSentAt —— 每个 fetchUpstream 前赋的新值，consumeStream 收到第一块时和它作差；
    //   turnErrText / turnAbortedByUser —— 用来区分「模型真的不行」和「用户自己按了停止」（后者不冤枉模型）。
    let turnTtftMs = 0;
    let lastReqSentAt = 0;
    let turnErrText = '';
    let turnAbortedByUser = false;
    // 本轮上游回执的 token（声明在 try 外面）：回合被异常打断时，外层 catch 也要拿它去记上下文锚点，
    // 否则「报错中止的那一轮」在用量里完全不留痕迹，下一次开局又从小数字算起。
    let turnUsage = null;
    const noteTurnError = (msg, exhausted) => {
      turnErrText = String(msg || '').substring(0, 400);
      // retry_exhausted：这一轮是「自动重试打光之后」断的，前端据此标未完成并留按钮
      send({ t: 'error', message: msg, ...(exhausted ? { retry_exhausted: true } : {}) });
    };
    // 这两个必须在 try 外面声明：catch 那条路（异常打断的回合）也要读它们来补轨迹清单与 unfinished 标记
    let agentSteps = [];
    let turnUnfinished = false; // 中断/停止的本轮 → 入库标记未完成（前端显示「继续生成」按钮）
    try {
      if (!chatId) {
        // 超长粘贴时 content 只是「路径 + 读法」的说明，用它当标题就成了一段机器话；
        // 改用原文首行前 30 字，标题才读得出来这轮在讲什么。
        const titleSource = content || (docs.length ? '粘贴文档' : '');
        chatTitle = stripImageTokens(titleSource).trim().substring(0, 30) || '新对话';
        // 新会话默认上下文窗口（设置页 default_context_limit，0=不限）
        // 新会话的 context_limit 存 0（= 跟随全局默认），**不再把默认值抄进会话行**。
        // 抄进去的后果：resolveContextWindow 永远走「会话自己设的」那条分支，
        // 「按实测峰值给手填的假窗口封顶」永远走不到 —— 于是窗口永远是 100 万，
        // 压缩线落在 60 万，真实整包一路涨到上游拒收才停（他这轮报的「上下文自己变小 / 忘记工具」）。
        const r = db.prepare('INSERT INTO ai_chats (user_id, model_row_id, title, project_id, cwd, plan_mode, context_limit, remote_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .run(1, poolRows[0].id, chatTitle, project ? project.id : null, cwd, planMode ? 1 : 0, 0, turnRemoteId || null);
        chatId = Number(r.lastInsertRowid);
      } else {
        // 已有会话：只跟随本次发送的模型。
        // **cwd 不再回写**（第六十七轮）：以前这条 UPDATE 每轮都把请求体里的目录盖回会话行，
        // 而请求体那份是前端当时的状态 —— 切会话/刷新后的过期值、或者别处的默认值，
        // 都会把用户用 /dir 认真改过的目录冲掉（他报的「自由会话改完工作目录又自己变回去」）。
        // 会话行是工作目录的唯一事实源，只有 /chat/cwd（/dir 与左栏右键）能改它。
        db.prepare('UPDATE ai_chats SET model_row_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
          .run(poolRows[0].id, chatId);
        // 老的远程项目会话可能漏了 remote_id（早期自动新建会话没写这一列）：本轮既然已判定为远程，顺手补上
        if (chatRow && !chatRow.remote_id && turnRemoteId) {
          try { db.prepare('UPDATE ai_chats SET remote_id = ? WHERE id = ? AND remote_id IS NULL').run(turnRemoteId, chatId); } catch (e) { /* 外键/锁失败不影响本轮 */ }
        }
      }
      liveTurnChats.add(Number(chatId));   // 这一回合占住这条会话（与「压缩」互斥，见 liveTurnChats 注释）
      // 同时登记「怎么中止它、什么时候算真结束」：撤回消息要靠这份句柄先停下这一轮再删，
      // 否则删完它还在跑，跑完照旧重写锚点与高水位（他这轮报的「撤回后百分比不对、上下文被污染」）。
      {
        let finish;
        const done = new Promise((r) => { finish = r; });
        liveTurns.set(Number(chatId), { abort: onAbort, done, finish, interject: interjectTurn, runId });
      }
      touchChatStmt.run(chatId);
      if (requestedApprovalMode) setChatApprovalMode(chatId, requestedApprovalMode);
      // 本轮实际生效的思考档位：请求体优先（界面下拉当前显示的），其次会话存量值；
      // 生效值回写会话行，保证「库里存的 = 这轮用的 = 界面显示的」。
      // 新建会话时 chatRow 为 null，所以回写不能挂在 chatRow 上判断。
      const chatThinkLv = chatRow ? String(chatRow.thinking_level || '') : '';
      turnThinkingLevel = requestedThinkingLevel || chatThinkLv;
      if (turnThinkingLevel && turnThinkingLevel !== chatThinkLv) {
        try { db.prepare('UPDATE ai_chats SET thinking_level = ? WHERE id = ?').run(turnThinkingLevel, chatId); } catch (e) { /* 旧库无该列时忽略 */ }
        if (chatRow) chatRow.thinking_level = turnThinkingLevel;
      }
      if (continueMode) {
        // 继续生成：定位最后一条未完成回复（意外中断/手动停止）；找不到则拒绝
        const lastUnfinished = db.prepare(
          "SELECT id, content, reasoning FROM ai_chat_messages WHERE chat_id = ? AND role = 'assistant' AND unfinished = 1 ORDER BY id DESC LIMIT 1"
        ).get(chatId);
        if (!lastUnfinished) {
          send({ t: 'error', message: '没有可继续的未完成回复' });
          errSent = true;
          return;
        }
        // 撤回定位：以该未完成回复前最近的用户消息为准（撤回它将级联删除其后的所有回复）
        const originUser = db.prepare(
          "SELECT id, session_refs_json FROM ai_chat_messages WHERE chat_id = ? AND role = 'user' AND id < ? ORDER BY id DESC LIMIT 1"
        ).get(chatId, lastUnfinished.id);
        userMsgId = originUser ? originUser.id : null;
        references = sessionRefs.readSessionSnapshot(originUser?.session_refs_json);
        // 继续指令（不落库）：history 已含未完成回复正文，若它带思考则一并附给模型
        const seenNote = lastUnfinished.reasoning
          ? `\n\n另外，你在生成上面这条回复时的思考过程如下（可能未完成），请一并参考并衔接：\n${lastUnfinished.reasoning}`
          : '';
        continueSynthetic = [
          { role: 'user', content: `你上一次的回复被中断了（上文最后一条 assistant 消息是你已生成的部分${lastUnfinished.reasoning ? '，其思考过程也附在下方' : ''}）。请把全部上文看作你自己的连续输出，从中断处继续：不要重新思考，不要重复已输出的内容，接着写完剩余部分即可。${seenNote}` }
        ];
        db.prepare('UPDATE ai_chat_messages SET unfinished = 0 WHERE id = ?').run(lastUnfinished.id); // 立刻清除标记（再次中断会重新标记）
      } else {
        // 托管：监工替用户下发的命令也是一条 user 消息，打上 speaker 让界面标出「监工」，
        // 用户一眼能分清哪句是自己说的、哪句是监工替自己说的
        const marks = [];
        for (const [index, text] of docs.entries()) {
          const document = pasteDocs.add(chatId, redactSecrets(text), index + 1);
          attachmentRevision++;
          documentIds.push(document.id);
          marks.push(document.marker);
        }
        if (marks.length) content = [content, ...marks].filter(Boolean).join('\n');
        offerSessionTitle = !!(agent && db.prepare('SELECT 1 FROM ai_chats WHERE id = ? AND title_named = 0').get(chatId)
          && !db.prepare("SELECT 1 FROM ai_chat_messages WHERE chat_id = ? AND role = 'user' LIMIT 1").get(chatId));
        const userInsert = insertUserMsg.run(chatId, content, userSpeaker, promptBypass ? 1 : 0, references.length ? JSON.stringify(references) : null);
        userMsgId = Number(userInsert.lastInsertRowid);
        // approval_effective 带回去：新建会话时前端只在内存里选了模式，落库后要以库里算出的生效值为准
        // user_content 一起带上：手机端在看「电脑上跑的那一轮」时，光有 user_message_id 是不够的 ——
        // 它拿不到这句话的正文，界面上就只出现 AI 的回答、没有提问。这里顺手把正文也推过去。
        send({ t: 'chat', chat_id: chatId, title: chatTitle, user_message_id: Number(userInsert.lastInsertRowid), user_content: String(content || ''), user_speaker: userSpeaker || undefined, user_prompt_bypass: promptBypass ? 1 : 0, approval_effective: effectiveApprovalMode(chatId) });
      }

      // 从库里重建「上游正文基底」。**必须走 assembleHistoryBase** —— 那是全仓唯一一份
      // 「什么进上下文」的定义（摘要对 + 未归档历史），用量显示量的也是它。
      // 单独抽出来是因为回合中间自动压缩后要用它换掉 upstreamMsgs 里那段旧基底，
      // 否则摘要虽然生成了、发出去的却还是原始全文，压缩等于白做。
      const buildBaseMsgs = (skipTurnId) => {
        const out = assembleHistoryBase(chatId, { skipPartsTurnId: skipTurnId }).msgs;
        // 继续生成模式：未完成回复之后追加合成指令（history 已包含到未完成回复为止的全部上文）
        if (continueSynthetic) out.push(...continueSynthetic);
        /* 子智能体的交回在这里进上文 —— 形状是一条 assistant 文本（模型读作「我上一轮拿到的返回」），
           不写 ai_chat_messages。以前是插一条 role:'user' + speaker:'subagent' 的消息：
           上下文里凭空多出一句「用户说的」话，界面上还是个没头的气泡（他第七十七轮要求去掉）。 */
        const saDeliver = subagent.takeDeliveries(chatId);
        if (saDeliver) out.push({ role: 'assistant', content: saDeliver });
        return out;
      };

      // 言论审查：命中列表中的词汇时终止
      const censoredList = String(chatRow?.censored_words || '').split(/[,，\n;；]+/).map(s => s.trim()).filter(Boolean);
      const hitCensored = (text) => {
        if (!censoredList.length || !text) return null;
        const lower = String(text).toLowerCase();
        for (const w of censoredList) {
          if (lower.includes(String(w).toLowerCase())) return w;
        }
        return null;
      };
      // 用户消息预检
      const userHit = hitCensored(content) || docs.map(hitCensored).find(Boolean)
        || references.map(ref => hitCensored([ref.label, ref.summary, ...ref.messages.map(m => m.text)].join('\n'))).find(Boolean);
      if (userHit) {
        send({ t: 'error', message: `本轮对话因包含审查词汇“${userHit}”已自动终止` });
        errSent = true;
        fullReply = `[已终止：包含审查词汇“${userHit}”]`;
        insertAssistantMsg.run(chatId, 'assistant', fullReply, poolRows[0].id, '', null, null, null, null, Math.max(0, Date.now() - started));
        touchChatStmt.run(chatId);
        return;
      }
      // 上下文窗口：用量达 80% 自动压缩（窗口取自会话设定 / 模型上限 / 全局默认）
      await maybeAutoCompress(poolRows[0]);

      // 上下文：历史摘要前缀 + 未归档消息（取最新 60 条再正序；超长对话旧消息被截断，新消息永远在场）
      const baseMsgs = buildBaseMsgs();

      // 上游请求：429 自动重试；include_usage 设置开启时带 stream_options（用量统计需要）
      const includeUsage = (db.prepare("SELECT value FROM settings WHERE key = 'include_usage'").get()?.value ?? '1') !== '0';
      let thinkOffRequested = false; // 会话设置 off：请求关闭思考；若模型仍输出思考则把思考作为正文（入库进上下文）
      const fetchUpstream = async (row, body) => {
        let resp = null;
        const soft = new AbortController();
        softFetch = soft;
        const payload = { ...body, stream: true };
        if (includeUsage) payload.stream_options = { include_usage: true };
        // 模型配置透传（不传任何联网搜索相关参数：统一不允许）
        const temp = chatRow ? chatRow.temperature : 0.7;
        if (Number.isFinite(temp)) payload.temperature = Number(temp);
        if (chatRow) {
          if (Number.isFinite(chatRow.frequency_penalty)) payload.frequency_penalty = Number(chatRow.frequency_penalty);
          if (Number.isFinite(chatRow.presence_penalty)) payload.presence_penalty = Number(chatRow.presence_penalty);
        }
        // 思考分级：档位取本轮生效值 turnThinkingLevel（请求体 > 会话行；档位词 auto/on/off/minimal/low/medium/high/xhigh，
        // 界面另给 max，归到最高档）。
        // 各家上游参数样式不同（reasoning_effort / thinking{type} / thinking{budget_tokens} /
        // reasoning{effort} / enable_thinking / chat_template_kwargs），按序尝试；
        // 仅当 400 错误体确实点到该参数时才换下一种样式（无关 400 不得误轮转，否则会连累正确参数被剥离），
        // 样式用尽则不带思考参数按模型默认继续。命中后记住该样式，下次直接命中不再轮转。
        let norm = thinking.normalizeThinkingLevel(turnThinkingLevel, row.thinking_levels);
        // 模型在「模型管理」里被显式取消勾选「支持思考」时，一个思考参数都不发：
        // 既不尝试开启，也不尝试关闭（这类上游常把不认识 reasoning_effort 之类的字段直接 400）。
        // 判据是 supports_thinking===0 —— 新增模型现在默认 1，存量的 0 由 database.js 的一次性回填补齐，
        // 所以这里不会把用户从没动过的模型误当成「声明不支持」。
        if (Number(row.supports_thinking) === 0 && norm.mode !== 'default') {
          norm = { mode: 'default', effort: null };
        }
        const eff = norm.effort;
        // Anthropic 只有 thinking:{type,budget_tokens} 一种形状，不参与 OpenAI 系的多样式轮转
        const apiStyle = protocols.styleOf(row);
        const thinkingVariants = apiStyle === 'anthropic' ? protocols.anthropicVariants(norm)
          : apiStyle === 'responses' ? protocols.responsesVariants(norm) : thinking.variantsFor(norm);
        const variantKey = `${row.id}|${apiStyle}|${norm.mode}|${eff || ''}`;
        /* 记住的结论有三种：undefined = 没试过；-1 = 已证实「全都不支持」；n = 第 n 种可用。
         *
         * 第一百一十八轮修的 bug：原来读 cache 写的是 `remembered >= 0`，于是 -1（全不支持）
         * 永远不生效 —— 每次请求都从第一种开始把七种样式挨个试一遍，开头刷一屏
         * 「思考参数样式 X 不受支持，尝试 Y…」。而且 cache 只在内存里，进程重启又归零。
         * 现在 -1 直接命中「不发思考参数」，并把结论持久化到 thinking_style='unsupported'；
         * 成功的样式也从持久化字段读回来（'<mode>:<label>'），重启后不用再试错。 */
        const remembered = resolveThinkingVariant(row, norm, thinkingVariants, variantKey);
        // off：主动发送各家的「关闭思考」参数（逐样式尝试）；全被拒则不带参数（个别默认思考模型关不掉，
        // 由 consumeStream 侧把 reasoning 当正文输出）
        if (norm.mode === 'off') thinkOffRequested = true;
        let variantIdx = thinkingVariants.length ? 0 : -1;
        if (remembered === -1) variantIdx = -1;
        else if (remembered !== undefined && remembered >= 0 && remembered < thinkingVariants.length) variantIdx = remembered;
        if (variantIdx >= 0) Object.assign(payload, thinkingVariants[variantIdx].fields(eff));
        const variantFieldRx = (v) => {
          const keys = Object.keys(v.fields(eff));
          return new RegExp(keys.map(k => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'i');
        };
        let rlRetry = 0;   // 429 限流重试计数（独立于变体切换，互不挤占）
        let gwRetry = 0;   // 上游不可用（500/502/503/504/524）重试计数（同参数重试，不切变体）
        let timeoutRetry = 0;   // 上游请求超时重试计数（设置在 常规 → 上游请求超时最大重试次数，默认 8）
        const timeoutMax = upstreamTimeoutRetryMax();
        let samplingStripped = false; // 已剥离 penalty/temperature（部分模型要求 presence_penalty 恒为 0）
        let directOnly = false;       // 代理连不上后本轮改走直连（见下面的 catch）
        // 429 最大重试次数可在设置页自定义（rl_retry_max，默认 8）
        const rlMax = (() => { const n = parseInt(db.prepare("SELECT value FROM settings WHERE key = 'rl_retry_max'").get()?.value); return Number.isInteger(n) && n >= 0 ? n : 8; })();
        // 网关/服务不可用的重试次数同样可调（gw_retry_max，默认 8）：和 429 各算各的，互不挤占
        const gwMax = gwRetryMax();
        for (let attempt = 0; attempt < rlMax + gwMax + 8; attempt++) {
          // 按提供商协议构造真实请求（openai 直通；anthropic/custom 由 protocols 翻译）
          noteLivePackage(chatId, payload.messages, payload.tools);
          const req = protocols.buildChatRequest(row, payload, { sessionId: opencodeSessionFor(chatId) });
          const dispatcher = directOnly ? undefined : makeDispatcher(row);
          const tAttempt = Date.now();
          if (!turnContextEmitted && turnContext && !controller.signal.aborted) {
            turnContextEmitted = true;
            send({ t: 'turn_context', chat_id: chatId, entries: turnContext });
          }
          try {
            resp = await fetch(req.url, {
              method: req.method,
              headers: req.headers,
              body: JSON.stringify(req.body),
              dispatcher,
              signal: AbortSignal.any([controller.signal, soft.signal])
            });
            // 每一趟都记，重试的那些也记：他要看的是「429 试了几次、每次都几点」
            logbus.upstream({ model: row.display_name, url: req.url, status: resp.status, ms: Date.now() - tAttempt });
          } catch (e) {
            if (soft.signal.aborted && interjectPending && !controller.signal.aborted) {
              const handoff = new Error('用户插话');
              handoff.__khInterject = true;
              throw handoff;
            }
            /* 上游请求超时：对面一直不回。按设置重试（默认 8 次），每次退避递增。
               用户点停止（controller.signal.aborted）绝不算超时、也不重试 —— 那是他自己的意图。 */
            if (!controller.signal.aborted && isUpstreamTimeout(e) && timeoutRetry < timeoutMax) {
              timeoutRetry += 1;
              const waitMs = Math.min(timeoutRetry * 1500, 8000);
              send({ t: 'note', message: `[${row.display_name}] 上游请求超时，${(waitMs / 1000).toFixed(1)} 秒后重试（${timeoutRetry}/${timeoutMax}）…` });
              await sleep(waitMs);
              continue;
            }
            // 代理软件没开 / 端口不对：退回直连再发一次，并在本次请求内保持直连
            // （否则后面每次工具往返都先撞一遍代理，白等）。只认连接级错误 ——
            // 用户点「停止」（AbortError）、超时、目标站 DNS 失败，退直连也救不了。
            if (dispatcher && !directOnly && proxylayer.isProxyConnectError(e)) {
              directOnly = true;
              send({ t: 'note', message: `[${row.display_name}] 模型代理 ${row.proxy_host}:${row.proxy_port || 7890} 连不上，本次改用全局网络设置重试…` });
              continue;
            }
            // 连接级失败（复用的 keep-alive socket 被对面掐了、半死连接、ECONNRESET）：
            // 请求根本没发出去、一个字都没消费，整发重发零成本 —— 这就是他说的
            // 「不是上游服务问题，刷新一下又能继续」，不重发就等于把 kh 自己的连接问题算成模型坏了。
            // 按 gw_retry_max 退避（和 502/503 同一口径），AbortError 不在识别范围里，用户按停止照旧生效。
            if (isHalfDeadSocket(e) && gwRetry < gwMax) {
              gwRetry++;
              const waitMs = Math.min(gwRetry * 3000, 15000);
              send({ t: 'note', message: `[${row.display_name}] 连接被掐断（${oneLine(errDetail(e), 90)}），${Math.round(waitMs / 1000)} 秒后整发重发（${gwRetry}/${gwMax}）…` });
              await sleep(waitMs);
              continue;
            }
            // 这条路是「试完了还是没发出去」：界面上只留一句概括，全量原因进日志总线
            logbus.upstream({ model: row.display_name, url: req.url, ms: Date.now() - tAttempt, error: oneLine(errDetail(e), 200) });
            throw e;
          }
          if (resp.status === 429 && rlRetry < rlMax) {
            rlRetry++;
            send({ t: 'note', message: `[${row.display_name}] 上游限流(429)，${rlRetry * 2} 秒后自动重试（${rlRetry}/${rlMax}）…` });
            await sleep(rlRetry * 2000);
            continue;
          }
          // 网关/服务不可用：524/504（Cloudflare 那一类）加上 500/502/503（他自己撞的
          // `503 no_available_workers` 就是这种）。以前只有 524/504 重试、502/503 一撞就断；
          // 按他定的口径改成和 429 一样「先重试再中断」：独立计数、退避 3s/6s/9s（封顶 15s）。
          if ((resp.status === 500 || resp.status === 502 || resp.status === 503
               || resp.status === 504 || resp.status === 524) && gwRetry < gwMax) {
            gwRetry++;
            const waitMs = Math.min(gwRetry * 3000, 15000);
            send({ t: 'note', message: `[${row.display_name}] 上游不可用(HTTP ${resp.status})，${Math.round(waitMs / 1000)} 秒后自动重试（${gwRetry}/${gwMax}）…` });
            await sleep(waitMs);
            continue;
          }
          if (resp.status === 400) {
            // 读取错误体一次并缓存（供调用方报告；避免二次读取拿到空串）
            if (!resp._errBody) { try { resp._errBody = await resp.text(); } catch (e) { resp._errBody = ''; } }
            const bt = resp._errBody;
            // 1) 采样参数被拒（如 kimi 系 presence_penalty 恒为 0 / temperature 不可用）：剥离后重试
            if (!samplingStripped && /penalt|temperature|sampling/i.test(bt)) {
              samplingStripped = true;
              delete payload.frequency_penalty;
              delete payload.presence_penalty;
              delete payload.temperature;
              send({ t: 'note', message: `[${row.display_name}] 采样参数不受支持（penalty/temperature），已移除后重试…` });
              continue;
            }
            // 2) 思考参数被拒（错误体确实提到该参数名）：换下一种样式；样式用尽后回退为不带思考参数
            if (variantIdx >= 0 && variantIdx < thinkingVariants.length && thinking.isThinkingParamError(bt)) {
              const bad = thinkingVariants[variantIdx];
              for (const k of Object.keys(bad.fields(eff))) delete payload[k];
              variantIdx++;
              if (variantIdx < thinkingVariants.length) {
                // 不再每换一种就推一条 note：七种全不支持时开头会连刷八条（他报的那屏）。
                // 这里在 connectStream 的作用域里，**没有** step()（那是外面 maybeAutoCompress 的局部函数，
                // 118 轮在这里写了 step → ReferenceError 把整轮流式输出打断），所以只写日志。
                logbus.upstream({ model: row.display_name, note: `thinking style ${bad.label} rejected, try ${thinkingVariants[variantIdx].label}` });
                Object.assign(payload, thinkingVariants[variantIdx].fields(eff));
              } else {
                thinkingStyleCache.set(variantKey, -1);
                /* 只记内存，**不落库**（2026-12-10 用户要求：调用模型时不要改它的状态）。
                   落库的代价是：一次上游抽风就把模型配置钉成「不支持思考」，
                   等上游修好也不会自己回到可用样式，用户只能在模型页手动重置。
                   内存 cache 重启即忘，最多下次启动多试几种样式 —— 相比擅自改配置可以接受。 */
                send({ t: 'note', message: norm.mode === 'off'
                  ? `[${row.display_name}] 关闭思考的参数均不受支持，若模型仍输出思考将把思考内容作为正文处理（以后不再逐个尝试）…`
                  : `[${row.display_name}] 该模型不支持任何思考参数样式，已按默认模式继续（以后不再逐个尝试）…` });
              }
              continue;
            }
          }
          if (!resp.ok && !resp._errBody) { try { resp._errBody = await resp.text(); } catch (e) { resp._errBody = ''; } }
          break;
        }
        // 记住本模型可用的思考样式（下次直接命中，不再逐个试错）
        if (resp.ok && variantIdx >= 0 && variantIdx !== remembered) {
          // 同样只记内存：命中样式是本进程的观察结果，不该写回用户的模型配置
          thinkingStyleCache.set(variantKey, variantIdx);
        }
        // 重试打光了才把响应交回调用方：调用方要在报错里说清「不是没试，是试完了」，
        // 前端也据此决定留「重试」按钮（他点名的口径：像 429 一样先重试，耗尽再中断）。
        resp._exhaustNote = '';
        if (resp.status === 429 && rlRetry >= rlMax) resp._exhaustNote = `（429 已自动重试 ${rlRetry} 次仍限流）`;
        else if (resp.status >= 500 && gwRetry >= gwMax) resp._exhaustNote = `（HTTP ${resp.status} 已自动重试 ${gwRetry} 次仍不可用）`;
        resp._exhausted = !!resp._exhaustNote;
        return resp;
      };

      // 解析一条 SSE 流：content 增量转发、reasoning 转发、tool_calls 分片累积、usage 提取
      // providerRow：用于按提供商协议把非 OpenAI 形状的增量归一化（openai 直通，anthropic/custom 由 protocols 翻译）
      // 中断（网络断/流内错误 chunk）时把已生成的 content 与本轮思考挂到 error.partial 上抛出，供上层续接/入库
      const consumeStream = async (resp, providerRow = null) => {
        const normalizeChunk = protocols.createChunkNormalizer(providerRow || { api_style: 'openai' });
        let content = '';
        let usage = null;
        const tcAcc = new Map();
        const reader = resp.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let firstDeltaTs = 0;
        let lastDeltaTs = 0;
        let roundReasoning = ''; // 本轮思考（区别于跨轮累积的 fullReasoning，续接时携带）
        // 内联思考拆分器：部分模型不走 reasoning_content 字段，而把思考混在正文里（think 类标签或原生特殊 token）
        const splitter = thinking.createReasoningSplitter();
        // 卡带检测（文字层死循环）：watcher 每轮新建，游标只在本轮内单调 ——
        // 同类项目写了 reset() 却没人调用，第二轮之后检测直接被节流跳过，这个结构性能避开的坑别留。
        let stall = stallGuardOn() ? new stallwatch.StallWatch({ minRun: stallMinChars() }) : null;
        let stallStop = false;
        /* 思考也有卡带检测（2026-12-01）：思考模型在 reasoning 里原地复读时原来没有任何闸 ——
         * 用户实测会一路空转到手动停止（截图里「号。/做。」一行行重复就是它）。
         * 给思考单独一只 watcher：触发即截掉重复尾巴、停止接收后续思考增量；
         * 正文与工具调用照常接收，模型若接着给结论不受影响。 */
        let rstall = stallGuardOn() ? new stallwatch.StallWatch({ minRun: stallMinChars() }) : null;
        let reasonStallStop = false;
        const stallCheck = (text) => {
          if (!stall) return;
          let hit = null;
          try { hit = stall.feed(text); } catch (e) { stall = null; return; }   // 检测自己出问题就停用，绝不拖累正常回复
          if (!hit) return;
          stallStop = true;
          content = content.slice(0, Math.max(0, content.length - hit.repeatLen));
          send({ t: 'note', text: `模型在原地复读（尾部 ${hit.repeatLen} 字是重复内容），已自动打断本轮并裁掉重复部分；要我接着说请回复一句。（阈值可在 设置 → 常规 调或关掉）` });
        };
        // 生成中实时报用量（节流 400ms）：主数字要随输出往上走。
        // 以前只在「上游请求完成」时才发一帧，纯文本回合从头到尾零帧 —— 界面就是焊死的，
        // 只有工具轮的 live 在动（他报的「中间无论怎么输出都不涨，就本轮整包涨」）。
        let lastUsagePushTs = 0;
        const pushLiveUsage = () => {
          if (!chatId) return;
          const now = Date.now();
          if (now - lastUsagePushTs < 400) return;
          lastUsagePushTs = now;
          try {
            const u = chatContextUsage(chatId);
            send({ t: 'usage', used: u.used, next: u.next_request, live: u.live, peak: u.peak, limit: u.limit, basis: u.basis });
          } catch (e) { /* 报用量失败不能拖垮回合 */ }
        };
        // 归一化一条增量：kind='reason' 走思考通道，kind='content' 走正文通道
        const emitPiece = (text, isReasoning) => {
          if (!text) return;
          addLiveOut(chatId, text);
          pushLiveUsage();
          if (isReasoning) {
            if (thinkOffRequested) {
              // 用户要求关闭思考但模型仍输出：思考内容按正文处理（前端直接显示 + 入库进上下文）
              if (stallStop) return;   // 已经判定卡带：同一个 SSE 包里后面的增量也别再累积
              content += text;
              stallCheck(text);
              if (!stallStop) send({ t: 'delta', text });
              return;
            }
            const hit = hitCensored(text);
            if (hit) {
              try { controller.abort(); } catch(e) {}
              const cErr = new Error(`审查终止：包含词汇“${hit}”`);
              cErr.__khCensored = true;
              throw cErr;
            }
            if (reasonStallStop) return;   // 思考已判定复读：后续增量直接丢弃，不再刷屏
            roundReasoning += text;
            fullReasoning += text;
            if (rstall) {
              let hit = null;
              try { hit = rstall.feed(text); } catch (e) { rstall = null; }   // 检测出错就停用，别拖累正常思考
              if (hit) {
                reasonStallStop = true;
                roundReasoning = roundReasoning.slice(0, Math.max(0, roundReasoning.length - hit.repeatLen));
                fullReasoning = fullReasoning.slice(0, Math.max(0, fullReasoning.length - hit.repeatLen));
                // text 与 message 都带：前端历史上一度只读 message（#2200），别再让这条提示变成空卡
                send({ t: 'note', text: '思考在原地复读（同一句反复出现），已掐断重复部分并停止接收思考；请基于已有思考直接给结论或发起工具调用。', message: '思考在原地复读（同一句反复出现），已掐断重复部分并停止接收思考；请基于已有思考直接给结论或发起工具调用。' });
                return;
              }
            }
            send({ t: 'reason', text });
            return;
          }
          const hit = hitCensored(text);
          if (hit) {
            try { controller.abort(); } catch(e) {}
            const cErr = new Error(`审查终止：包含词汇“${hit}”`);
            cErr.__khCensored = true;
            throw cErr;
          }
          if (stallStop) return;   // 已经判定卡带：同一个 SSE 包里后面的增量别再累积进来
          content += text;
          stallCheck(text);
          if (!stallStop) send({ t: 'delta', text });
        };
        const emitContentDelta = (chunk) => {
          const part = splitter.push(chunk);
          /* 按**块内真实顺序**发：pieces 形如 [content 甲, reason 想, content 乙]。
             以前固定「正文先、思考后」，一个块里同时有思考和正文时顺序就被改写 ——
             界面上看到的是「一段连续正文被思考劈开」或反过来（他报的症状，见 #251）。 */
          for (const p of part.pieces || []) emitPiece(p.text, p.kind === 'reason');
        };
        const attachPartial = (e) => {
          if (e && typeof e === 'object') e.partial = { content, reasoning: roundReasoning, usage };
          return e;
        };
        for (;;) {
          let done, value;
          try {
            ({ done, value } = await reader.read());
          } catch (e) {
            // 用户手动停止（客户端断开）：把已生成的部分内容带回，由上层入库（保留在完整上下文中）
            // 插话软中断走同一形状，但标记 interjected 让上层继续这一回合。
            if (e && (e.name === 'AbortError' || e.code === 'ABORT_ERR')) return { content, tcAcc, usage, reasoning: roundReasoning, aborted: true, interjected: interjectPending && !controller.signal.aborted };
            throw attachPartial(e);
          }
          if (done) break;
          // 卡带已经判定：这一轮就此收（content 已裁掉重复部分），不再读后续增量。
          // 和「用户手动停止」同一个返回形状，上层按正常结束处理，不弹错误条。
          if (stallStop) return { content, tcAcc: [], usage, reasoning: roundReasoning, stalled: true };
          // 纯生成时长统计（首末 SSE 数据字节间隔，不含工具执行时间）
          {
            const now2 = Date.now();
            if (!firstDeltaTs) firstDeltaTs = now2;
            lastDeltaTs = now2;
            // 首字延迟只记第一次（同一回合里后续轮次是工具回喂后的续答，不该把冷启动时间冲掉）
            if (!turnTtftMs && lastReqSentAt) turnTtftMs = now2 - lastReqSentAt;
          }
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() || '';
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed.startsWith('data:')) continue;
            const payload = trimmed.slice(5).trim();
            if (!payload || payload === '[DONE]') continue;
            try {
              const json = normalizeChunk(JSON.parse(payload), payload);
              if (!json) continue;
              // 上游在流内下发错误 chunk（如输出长度上限被截断的 terminated 提示）：
              // 抛出中断错误，由上层把已生成内容入库保留上下文并向用户报错
              if (json.error) {
                const upErr = new Error(`上游错误：${json.error.message || JSON.stringify(json.error).substring(0, 200)}`);
                upErr.__khUpstream = true;
                upErr.partial = { content, reasoning: roundReasoning, usage };
                throw upErr;
              }
              const delta = json.choices?.[0]?.delta;
              // 独立思考字段先走：reasoning_content（DeepSeek/Qwen/vLLM 系）或 reasoning（OpenRouter 系）。
              // 以前是「正文先、思考后」，模型在同一帧里既给一点正文又给一点思考时，那段正文会被
              // 夹在前后的两段思考之间 —— 界面上就成了「一段正常思考被劈开，中间突然插进一句回复」。
              const rField = typeof delta?.reasoning_content === 'string' ? delta.reasoning_content
                : (typeof delta?.reasoning === 'string' ? delta.reasoning : '');
              if (rField) emitPiece(rField, true);
              // 正文：经思考拆分器（内联 think 标签 / 原生 token 会被切到思考通道）
              if (delta && typeof delta.content === 'string' && delta.content) emitContentDelta(delta.content);
              if (delta && Array.isArray(delta.tool_calls)) {
                for (const tc of delta.tool_calls) {
                  const idx = tc.index ?? 0;
                  const acc = tcAcc.get(idx) || { id: '', name: '', args: '' };
                  if (tc.id) acc.id = tc.id;
                  if (tc.function?.name) acc.name += tc.function.name;
                  if (tc.function?.arguments) acc.args += tc.function.arguments;
                  tcAcc.set(idx, acc);
                  const hit = hitCensored(acc.name + ' ' + acc.args);
                  if (hit) {
                    try { controller.abort(); } catch(e) {}
                    const cErr = new Error(`审查终止：工具调用包含词汇“${hit}”`);
                    cErr.__khCensored = true;
                    throw cErr;
                  }
                }
              }
              if (json.usage && typeof json.usage === 'object') {
                usage = {
                  prompt_tokens: Number(json.usage.prompt_tokens) || 0,
                  completion_tokens: Number(json.usage.completion_tokens) || 0,
                  cached_tokens: Number(json.usage.prompt_tokens_details?.cached_tokens) || 0,
                  reasoning_tokens: Number(json.usage.completion_tokens_details?.reasoning_tokens) || 0
                };
              }
            } catch (e) {
              // 审查终止/上游错误需向上传播（不能被「非 JSON 行跳过」吞掉）
              if (e && (e.__khCensored || e.__khUpstream)) throw e;
              /* 非 JSON 行跳过 */
            }
          }
        }
        // 流结束：把因等待标签完整性而暂存的尾巴落地（同样按块内顺序）
        const tail = splitter.flush();
        for (const p of tail.pieces || []) emitPiece(p.text, p.kind === 'reason');
        return { content, tcAcc, usage, genMs: lastDeltaTs > firstDeltaTs ? lastDeltaTs - firstDeltaTs : 0, reasoning: roundReasoning };
      };

      // 用量入库：缓存命中单独记（计费时 cached 按 price_cache，其余输入按 price_in）
      const logUsage = (row, usage) => {
        if (!usage || !row) return;
        // 锚点不在这里记：它要的是「这一发完整回执 + 当时的整包估算」，
        // 只有 recordContextAnchor 拿得到那份估算（见它的顺序约束说明）。
        try {
          db.prepare('INSERT INTO usage_log (chat_id, project_id, model_row_id, prompt_tokens, completion_tokens, cached_tokens, reasoning_tokens) VALUES (?, ?, ?, ?, ?, ?, ?)')
            .run(chatId, chatRow?.project_id ?? project?.id ?? null, row.id, usage.prompt_tokens, usage.completion_tokens, usage.cached_tokens, usage.reasoning_tokens);
        } catch (e) { /* 统计失败不影响主流程 */ }
      };

      // 续接指令：向上游模型解释清楚（长度上限截断 + 已附思考/正文 + 从中断处继续）
      const continuePrompt = '你上一次回复因达到单次输出长度上限被中断。上方附上了你已完成的思考过程与已输出的正文。请直接从中断处继续完成回复：不要重新从头思考，不要重复已输出的内容，接着写完剩余部分即可。';
      // 断流续接：连接中途被掐断（ECONNRESET / terminated）后的续写，措辞和长度上限那条分开写
      const continuePromptDrop = '你上一次回复因网络连接中断而被截断。上方附上了你已完成的思考过程与已输出的正文。请直接从中断处继续完成回复：不要重新从头思考，不要重复已输出的内容，接着写完剩余部分即可。';

      // 普通流式（单模型，支持池内 failover）
      // 任何中断（手动停止/输出长度上限/网络断开/上游错误 chunk）都带上已生成内容返回，
      // 由主流程入库保留上下文（撤回除外——撤回会删除本轮用户消息，入库前有存在性检查）
      /**
       * 不开 Agent 时该带的那段 AGENTS.md。
       * 修一个老洞：以前只有 Agent 模式会拼系统提示词，纯聊天一条 system 都不发 ——
       * 同一份 AGENTS.md 在 Agent 开 / 关时效果不一样，主人写的「始终中文回答」「不许硬编码密钥」
       * 在关 Agent 时直接消失，看起来就像「这文件没生效」。
       */
      const plainAgentsBlock = async () => {
        if (promptBypass) { setTurnContext({}); return ''; }
        const rh = remoteHostFor(chatId);
        const files = rh
          ? await collectAgentsMdRemote(rh, project ? project.root_path : null, cwd)
          : collectAgentsMd(project ? project.root_path : null, cwd);
        // {cwd}/{time}/{date}/{os} 在这一刻展开（见 utils/agentsmd.js 的占位符说明）
        const block = agentsMd.promptBlock(files, agentsMd.promptVars(cwd));
        setTurnContext({ instructions: files, instructionText: block });
        return block;
      };

      const streamPlain = async (msgs, rows) => {
        let lastText = '';
        let lastUsage = null;
        let genMsSum = 0;
        let curRow = null;   // catch 里要说清楚是哪个模型断的（row 是 for 里的 const，外面拿不到）
        let plainSheds = 0;  // 超长自救次数（见下面 !resp.ok 分支）
        let plainStreamRetries = 0;  // 流断/流内临时错误的整发重发次数（见 consumeStream 的 catch）
        const block = await plainAgentsBlock().catch(() => '');
        const outMsgs = block ? [{ role: 'system', content: block }, ...msgs] : [...msgs];
        const injectPlain = () => {
          interjectPending = false;
          if (!chatId) return;
          const lines = takeInsertBuffer(chatId);
          if (!lines.length) return;
          const injectedText = insertedPromptText(lines);
          outMsgs.push({ role: 'user', content: injectedText });
          noteInsertedTokens(chatId, injectedText);
          send({ t: 'insert_injected', count: lines.length, items: lines });
        };
        try {
          for (let mi = 0; mi < rows.length; mi++) {
            const row = rows[mi];
            curRow = row;
            if (mi > 0) send({ t: 'model', id: row.id, name: row.display_name });
            noteLivePackage(chatId, outMsgs, null);
            lastReqSentAt = Date.now();
            let resp;
            try {
              resp = await fetchUpstream(row, { model: row.model_id, messages: outMsgs });
            } catch (e) {
              if (e && e.__khInterject) { injectPlain(); mi--; continue; }
              throw e;
            }
            if (!resp.ok) {
              const detail = (resp._errBody || await resp.text().catch(() => '')).substring(0, ERROR_MAX_LEN);
              // 上游判输入超长（各家免费层的单请求 prompt 上限也算，比如 orcarouter 那句
              // "prompt is longer than the free tier allows"）：普通对话以前一撞就直接罢工，
              // 现在按 Agent 那套口径自救 —— 就地裁尾巴、压一次、按新摘要重建基底，最多三次。
              if (isContextLengthError(resp.status, detail) && plainSheds < 3) {
                plainSheds++;
                // 这一发被上游判超长 —— 记一笔诊断值（ctx_ceiling_tokens），**不再用它改分母**：
                // 窗口只认你设的那个数（118 轮按 opencode/DSH 的口径改），溢出靠下面的 force 压缩治。
                noteCeilingFromLive(chatId);
                const ratio = [0.2, 0.4, 0.6][plainSheds - 1];
                let s = shedTailForOverflow(outMsgs, null, ratio);
                await maybeAutoCompress(row, { force: true });
                const keepHead = outMsgs.length - msgs.length;   // 开头那段 system（AGENTS.md）原地留着
                outMsgs.length = keepHead;
                outMsgs.push(...buildBaseMsgs());
                s = shedTailForOverflow(outMsgs, null, ratio);
                send({ t: 'note', message: `[${row.display_name}] 输入超长，已裁切重试（第 ${plainSheds} 次，省略 ${s.touched} 段约 ${s.shed} tok，本地记录未删）…` });
                // 这里的 continue 走的是「模型池」那个 for：不退一格就会跳到下一个模型，
                // 单模型池直接跑出循环 —— 表现为「说了要重试却一发也没重发」。退一格才是同一个模型重发。
                mi--;
                continue;
              }
              if (mi < rows.length - 1) {
                send({ t: 'note', message: `[${row.display_name}] 请求失败(HTTP ${resp.status}${oneLine(detail, 200) ? '：' + oneLine(detail, 200) : ''})，切换下一个模型…` });
                continue;
              }
              noteTurnError(`${resp._exhaustNote ? resp._exhaustNote + ' ' : ''}HTTP ${resp.status}: ${detail || resp.statusText}`, resp._exhausted);
              errSent = true;
              return { text: lastText, used: null, usage: lastUsage, genMs: genMsSum };
            }
            let r0;
            try {
              r0 = await consumeStream(resp, row);
              // 流正常结束但只有思考、没有正文也没有工具调用（部分思考模型的行为）：
              // 自动携带思考追问一轮，让模型基于思考直接产出
              if (!r0.aborted && !String(r0.content || '').trim() && r0.tcAcc.size === 0 && String(r0.reasoning || '').trim()) {
                send({ t: 'note', message: `[${row.display_name}] 本轮只输出了思考没有正文，自动携带思考继续产出…` });
                const nudgeMsgs = [...msgs,
                  { role: 'assistant', content: `[思考过程（已完成）]\n${r0.reasoning}` },
                  { role: 'user', content: '你刚才只完成了思考过程，还没有输出任何正文或发起任何工具调用。上面附有你完整的思考。请基于这些思考直接继续完成任务：该输出正文就输出正文，该调用工具就调用工具，不要再重复思考。' }
                ];
                lastReqSentAt = Date.now();
                const respNudge = await fetchUpstream(row, { model: row.model_id, messages: nudgeMsgs });
                if (respNudge.ok) {
                  const rN = await consumeStream(respNudge, row);
                  r0 = {
                    content: rN.content || '',
                    tcAcc: rN.tcAcc,
                    usage: rN.usage || r0.usage,
                    genMs: (r0.genMs || 0) + (rN.genMs || 0),
                    reasoning: ((r0.reasoning || '') + '\n' + (rN.reasoning || '')) || null,
                    aborted: rN.aborted || false,
                    interjected: rN.interjected || false
                  };
                }
              }
            } catch (e) {
              // 与 Agent 分支同一口径：连接被掐断 / 流内临时错误，且一个字都没吐出来 → 整发重发。
              // 这里的 `continue` 走的是模型池那个 for，不退一格就会跳到下一个模型（mi-- 才是重发同一个）
              const noOutput = !(e && e.partial
                && (String(e.partial.content || '').trim() || String(e.partial.reasoning || '').trim()));
              const drop = noOutput && isStreamDropError(e);
              const flaky = noOutput && !drop && isTransientUpstreamChunk(e);
              const cap = drop ? gwRetryMax() : 5;
              if ((drop || flaky) && plainStreamRetries < cap) {
                plainStreamRetries++;
                const waitMs = Math.min(plainStreamRetries * 3000, 15000);
                const whyTxt = drop ? '连接被掐断' : '上游临时错误';
                send({ t: 'note', message: `[${row.display_name}] ${whyTxt}（${oneLine(e.message, 90)}），${Math.round(waitMs / 1000)} 秒后整发重发（${plainStreamRetries}/${cap}）…` });
                await sleep(waitMs);
                mi--;
                continue;
              }
              // 单次输出长度上限（terminated）：携带已思考/已输出内容自动续写一次
              if (e && e.__khUpstream && /terminated|length|token/i.test(String(e.message)) && e.partial) {
                send({ t: 'note', message: `[${row.display_name}] 单次输出达长度上限，携带已思考内容自动续写…` });
                const carry = [];
                if (e.partial.reasoning) carry.push({ role: 'assistant', content: `[上轮思考过程（达到单次输出长度上限被截断，未完成）]\n${e.partial.reasoning}` });
                if (e.partial.content) carry.push({ role: 'assistant', content: `[上轮已输出正文（被截断）]\n${e.partial.content}` });
                const contMsgs = [...msgs, ...carry, { role: 'user', content: continuePrompt }];
                lastReqSentAt = Date.now();
                const resp2 = await fetchUpstream(row, { model: row.model_id, messages: contMsgs });
                if (!resp2.ok) throw e;
                r0 = await consumeStream(resp2, row);
                r0.content = (e.partial.content || '') + (r0.content || '');
              } else if (e && e.partial && isStreamDropError(e)) {
                // 已吐字后的中途断流（ECONNRESET / terminated）：一个字都没出时走上面的整发重发；
                // 吐过字的不能整发重发（会重复刷屏），改走续写 —— 和「单次输出长度上限」同一套手法。
                send({ t: 'note', message: `[${row.display_name}] 连接中断（${oneLine(e.message, 90)}），携带已输出内容自动续写…` });
                const carry2 = [];
                if (e.partial.reasoning) carry2.push({ role: 'assistant', content: `[上轮思考过程（被连接中断截断，未完成）]\n${e.partial.reasoning}` });
                if (e.partial.content) carry2.push({ role: 'assistant', content: `[上轮已输出正文（被截断）]\n${e.partial.content}` });
                const contMsgs2 = [...msgs, ...carry2, { role: 'user', content: continuePromptDrop }];
                lastReqSentAt = Date.now();
                const resp3 = await fetchUpstream(row, { model: row.model_id, messages: contMsgs2 });
                if (!resp3.ok) throw e;
                r0 = await consumeStream(resp3, row);
                r0.content = (e.partial.content || '') + (r0.content || '');
              } else {
                throw e;
              }
            }
            logUsage(row, r0.usage);
            if (r0.usage) lastUsage = r0.usage;
            // 普通模式同样要落锚点：显示口径只有一套（锚点 + 增量）。
            // 这里的 localEst 必须是**这一发实际发出去的整包**（outMsgs，普通模式不带 tools）。
            if (chatId && r0.usage) {
              try {
                recordContextAnchor(chatId, r0.usage, packageTokens(outMsgs, null));
                clearLiveOut(chatId);
              } catch (e) { /* 记锚点失败不能拖垮回合 */ }
            }
            genMsSum += r0.genMs || 0;
            if ((r0.aborted && r0.interjected && !controller.signal.aborted)
              || (interjectPending && !controller.signal.aborted)) {
              // 插话：保留已经输出的正文，把用户插话追加进本轮上下文，继续同一回合。
              if (r0.content) {
                lastText += r0.content;
                outMsgs.push({ role: 'assistant', content: r0.content });
              }
              injectPlain();
              mi--;
              continue;
            }
            if (r0.aborted) {
              // 手动停止：已生成正文入库；正文为空时把已思考内容并入正文（思考保留进上下文）
              let stopped = lastText + (r0.content || '');
              if (!stopped.trim() && r0.reasoning) stopped = `[思考过程（本轮回复被手动停止，以下为已完成的思考）]\n${r0.reasoning}`;
              return { text: stopped, used: row, usage: lastUsage, genMs: genMsSum, aborted: true };
            }
            if (r0.tcAcc.size === 0) return { text: lastText + (r0.content || ''), used: row, usage: lastUsage, genMs: genMsSum };
            // 罕见：普通模式收到工具调用，追加提示后按文本处理
            lastText = r0.content;
          }
        } catch (e) {
          if (e && (e.name === 'AbortError' || e.code === 'ABORT_ERR')) {
            return { text: lastText, used: null, usage: lastUsage, genMs: genMsSum, aborted: true };
          }
          // 意外中断（单次输出长度上限/网络断开等）：已生成内容照常入库，同时向用户报错
          errSent = true;
          const why = errDetail(e);
          console.error(`[stream] 普通流中断 · ${curRow ? curRow.display_name : '未知模型'} · ${why}`);
          noteTurnError(`流式输出中断 · ${curRow ? curRow.display_name + ' · ' : ''}${why}`.substring(0, ERROR_MAX_LEN + 120));
          // 中断瞬间的部分正文并入；正文为空时把已思考内容并入正文入库（思考因此保留进上下文）
          let rescued = lastText;
          if (e && e.partial) {
            if (e.partial.content) rescued += (rescued ? '\n' : '') + e.partial.content;
            if (!rescued.trim() && e.partial.reasoning) rescued = `[思考过程（回复因单次输出长度上限中断，以下为本轮已完成的思考）]\n${e.partial.reasoning}`;
          }
          return { text: rescued, used: null, usage: lastUsage, genMs: genMsSum, interrupted: true };
        }
        return { text: lastText, used: rows[rows.length - 1], usage: lastUsage, genMs: genMsSum };
      };

      // Agent 工具循环（模型池 failover + 审批门 + 参数校验 + 脱敏 + 任务联动 + 全文本累积）
const runAgent = async (msgs, rows) => {
        const steps = [];
        /* 新回合开始：把上一回合里「已经交回且已经终止」的子智能体记录清掉。
           不这么做它们会一直堆在库和右栏里（用户点名的「没用的历史」）。
           还在跑、或结论还没送回会话的，purgeFinished 不会碰。 */
        try { subagent.purgeFinished(); } catch (e) { /* 清理失败不影响本轮 */ }
        // 让外层 catch 也看得见这份数组（同一个引用，不是复制）：异常从 runAgent 里抛出来时，
        // 已经执行过的那几步工具正是「中断回合轨迹清单」唯一的数据来源（#267）。
        agentSteps = steps;
        let allText = '';
        // 远程会话：AGENTS.md 要从远端读、系统提示词要讲清「你在别人的机器上」
        const remoteHost = remoteHostFor(chatId);
        const agentsFiles = remoteHost
          ? await collectAgentsMdRemote(remoteHost, project ? project.root_path : null, cwd)
          : collectAgentsMd(project ? project.root_path : null, cwd);
        // /skills-load 勾选的技能：正文常驻本次会话的系统提示词
        const loadedSkillObjs = (chatId ? getLoadedSkills(chatId) : [])
          .map(n => listSkills().find(s => s.name === n)).filter(Boolean);
        // @技能名：只活在**这一轮**的那份（库里的消息原样不动，下一轮上文里就没它了）
        const onceSkillObjs = await skillMentionsIn(sessionRefs.replaceSessionMentions(content, () => ' '), listSkills(), name => cwdEntryExists(name, cwd, remoteHost));
        const promptOpts = { projectRoot: project ? project.root_path : null, planMode, agentsFiles, readonlyMode, loadedSkills: loadedSkillObjs, onceSkills: onceSkillObjs, remote: remoteHost,
          sessionReferences: chatId ? sessionRefs.authorizedSessionReferences(db, chatId) : [] };
        setTurnContext({ agent: true, instructions: agentsFiles, instructionText: agentsMd.promptBlock(agentsFiles, agentsMd.promptVars(cwd)),
          sessionSkills: loadedSkillObjs, turnSkills: onceSkillObjs, skillLimit: SKILL_INJECT_MAX });
        const upstreamMsgs = [{ role: 'system', content: agentSystemPrompt(cwd, promptOpts) }, ...msgs];
        // 上游消息里「上文基底」占 1..baseLen（0 是 system），其后才是本轮新增的问答与工具往返。
        // 回合中间压缩时要按这个区间整段替换，所以长度得跟着变。
        let baseLen = msgs.length;
        // 基底刚从库里建好，先前那枚「手动压缩」的脏标记对这一轮没有意义（它已经反映在 msgs 里）
        consumeBaseDirty(chatId);
        let usedModel = null;
        const step = (st) => steps.push(st);
        // 多轮 usage 汇总：completion/reasoning 累加；prompt/cached 取最大轮（代表最终上下文）
        const usageAcc = { prompt_tokens: 0, completion_tokens: 0, cached_tokens: 0, reasoning_tokens: 0, rounds: 0 };
        const accUsage = (u) => {
          if (!u) return;
          usageAcc.rounds++;
          usageAcc.completion_tokens += Number(u.completion_tokens) || 0;
          usageAcc.reasoning_tokens += Number(u.reasoning_tokens) || 0;
          if ((Number(u.prompt_tokens) || 0) >= usageAcc.prompt_tokens) {
            usageAcc.prompt_tokens = Number(u.prompt_tokens) || 0;
            usageAcc.cached_tokens = Number(u.cached_tokens) || 0;
          }
        };
        let genMsSum = 0;
        // 参数校验失败连续计数（防无限重试浪费 token）：同工具连续 3 次校验失败后强制要求换方案
        let invalidStreak = 0;
        const INVALID_STREAK_MAX = 3;
        // terminated 续接只做一次（再断则按 interrupted 落地，保留已生成内容）
        let continuedOnce = false;
        // 思考空转追问只做一次（防思考模型反复只思考不产出）
        let nudgedOnce = false;
        // 上游因非法 tool_call 参数拒包时，自愈重试只做一次
        let toolArgsHealedOnce = false;
        // 上游因「带 tool_calls 的 assistant 缺 reasoning_content」拒包时，补齐后重试。
        // 两级：第 1 次只补带 tool_calls 的（最典型漏点），第 2 次连纯文本 assistant 一起补
        // （少数网关对所有 assistant 都要这个字段）。两次都不行才把 400 交出去。
        let reasoningHeals = 0;
        // 上游判输入超长时的自救次数（最多 3 次，每次裁得更狠：20% → 40% → 60%）。
        // 以前只裁一次，第二次还是超长就直接把错误丢给用户 —— 他的口径是「宁多不少，别因为超长罢工」。
        let overflowSheds = 0;
        // 连接被掐断 / 流里下发临时错误：整发重发的次数（只在「一个字还没吐出来」时才重发）
        let streamRetries = 0;
        // 无进展保护：同一 (工具+参数) 连续重复次数，达到阈值即打断循环。
        // 阈值在 设置 → 常规 调（repeat_break_threshold，默认 3）；一轮开始时应一次，
        // 免得每个工具调用都查一次库、也防止中途改值让这一轮的计数口径前后不一。
        // 无进展保护 v2：同一 (工具+参数) 在**本回合内**的累计次数（原来只数"连续"，
        // 模型把重复调用和别的调用交替着发就能永远洗掉计数 —— 用户实测的 sleep 循环正是这种）。
        const callCounts = new Map();
        let lastCallKey = '';
        let repeatStreak = 0;
        const repeatBreak = numSetting('repeat_break_threshold', 3, 2, 20);
        // 开关（设置 → 常规）：默认关，关掉时不打断（模型可能在合法地反复探测同一操作）。
        const repeatBreakOn = (() => {
          try {
            const v = db.prepare("SELECT value FROM settings WHERE key = 'repeat_break_enabled'").get()?.value;
            return v === '1';
          } catch (e) { return false; }
        })();
        const sysIdx = 0; // upstreamMsgs[0] 恒为 system
        // 用户 /insert 预埋的提示词：取出即清空，一条只注入一次。
        // 主注入点是一批工具结果回喂完之后（feedResultsDone），这里的调用留作兜底：
        // 下一次请求模型前再查一次，覆盖「上一批被中断/没有回喂机会」的情况。
        const injectAtBoundary = () => {
          interjectPending = false;
          if (!chatId) return 0;
          let n = 0;
          const lines = takeInsertBuffer(chatId);
          if (lines.length) {
            const injectedText = insertedPromptText(lines);
            upstreamMsgs.push({
              role: 'user',
              content: injectedText
            });
            // 这段只在内存里，库里查不到 —— 记一笔，否则用量面板会漏算它
            noteInsertedTokens(chatId, injectedText);
            send({ t: 'insert_injected', count: lines.length, items: lines });
            step({ type: 'insert', items: lines });
            n = lines.length;
          }
          /* 子智能体在这条安全边界上交回：形状是「工具返回」那样的一条 assistant 文本，
             不落消息表，所以消息流里不会凭空长出一个「子智能体」气泡（第七十七轮他要求的口径）。
             本轮没跑到边界也不要紧 —— 构建跨轮上文时（buildBaseMsgs）还会捞一次，取走即标记，不会重复。 */
          const sa = subagent.takeDeliveries(chatId);
          if (sa) {
            upstreamMsgs.push({ role: 'assistant', content: sa });
            step({ type: 'note', message: '子智能体已把结论交回（见右栏那一行的详情）' });
            n += 1;
          }
          return n;
        };
        /* 本轮工具结果不再在内存里折叠。
         *
         * 旧机制：同轮累计超 24000 tok 就把最早的几条折成「220 字摘要 + 落盘路径」——
         * 它是在「工具结果压根不进上下文」的年代补的窟窿：既然回合结束就蒸发，中途折掉不心疼。
         * 现在工具结果**入库并参与下一发**（见 assembleHistoryBase），折掉就是真的丢了上下文，
         * 而模型只能重读，重读回来又把后脚读的挤掉（设置页那条「部分模型反复读取」说的就是它）。
         * 现在由一道 pruner 接管（保留头尾、可用 read_file offset/limit 重新取）：
         *   · 写入时：ctxparts.pruneToolOutput（单条 50KiB/2000 行触发，头 800 行 + 尾 200 行）。
         * 历史总量不再在到线时被剪：到压缩线就是压缩会话本身（见 maybeAutoCompress ①）。
         */
        // 实验室「未提交变更提醒」：回合开始时若工作区脏，往上下文里塞一条界面提醒（不入库，不冒充用户输入）
        let uncommittedChecked = false;
        const remindUncommitted = async () => {
          if (!labs.uncommittedTip || uncommittedChecked) return;
          uncommittedChecked = true;
          // 远程会话要去那台机器上问 git（本机对 /home/user 跑 git 只会静默失败，等于这个开关对远程无效）
          const tipHost = remoteHostFor(chatId);
          const st = tipHost ? await gitRunRemote(tipHost, cwd, ['status', '--porcelain']) : await gitRun(cwd || process.cwd(), ['status', '--porcelain']);
          if (!st.ok) return;   // 不是仓库或 git 不可用：不打扰
          const lines = String(st.stdout || '').split('\n').map(s => s.trim()).filter(Boolean);
          if (!lines.length) return;
          upstreamMsgs.push({
            role: 'user',
            content: '[未提交变更提醒_界面自动注入]\n工作区 ' + (cwd || process.cwd()) + ' 有 ' + lines.length + ' 项未提交变更：\n'
              + lines.slice(0, 20).map(l => '  ' + l).join('\n')
              + (lines.length > 20 ? `\n  …（另有 ${lines.length - 20} 项未列出）` : '')
              + '\n（这不是用户说的话。若这些变更与本次任务无关，忽略即可；若像是你上一轮留下的半成品或被中断的改动，请主动向用户说明并询问要不要提交/继续，禁止自作主张 git commit。）'
          });
          send({ t: 'note', message: `实验室：检测到 ${lines.length} 项未提交变更，已提醒 Agent 评估` });
          step({ type: 'note', message: `未提交变更 ${lines.length} 项，已注入提醒` });
        };
        // ask_user：把问题推给前端横幅，挂起等待用户点选/输入（与审批同一套通道）
        // cuMainLoop：Computer Use 用它认「这条调用来自带审批卡的主对话循环」。
        //   侧栏/托管/子智能体各自传自己的 ctx（且 approvalMode 写死 exempt、chatId 为 null），
        //   拿不到这个标记就拒绝执行 cu_* —— 详见 utils/cuse.js 里 NEED_MAIN_LOOP 的说明。
        const askCtx = {
          cuMainLoop: true,
          ask: ({ question, options, progress }) => {
            const qid = crypto.randomBytes(8).toString('hex');
            // 多题时把序号带给横幅（「第 2/3 题」），单题不带 —— 前端对缺字段是安全的
            const idx = progress && progress.total > 1 ? { q_index: progress.index, q_total: progress.total } : {};
            // 不带 timeout_ms：提问没有超时，用户没答就一直挂着（前端横幅因此不再显示倒计时）
            send({ t: 'question', id: qid, question, options: options || [], chat_id: chatId, ...idx });
            step({ type: 'question', question, options: options || [], ...idx });
            // 局域网手机桥：把提问推给手机（只推送，不等回复 —— 手机随时回，靠 onReply 分发 resolve）。
            // 第二个参数是 seq 上下文：手机 reply 只有 { answered, answer }，不带 kind/id，
            // 后端只能靠 push 时登记的 seq 认领「这条回复答的是哪个问题」。
            if (lanbridge.enabled()) {
              lanbridge.push({
                kind: 'question', id: qid, chat_id: chatId, question, options: options || [], ...idx,
              }, { kind: 'question', id: qid, chatId });
            }
            return waitQuestion(qid, chatId, onAbort.deniedList, () => {
              send({ t: 'question_expired', id: qid });
              notifyMobileResolved('question', qid, { expired: true });
            });
          }
        };
        if (chatId) {
          activeHolders.set(chatId, toolHolder);
          // 子智能体的进度要顺着父会话这条流出来，这里把 send 交给宿主注册表
          subagentSenders.set(chatId, send);
          // 手机裁决后要主动推「已裁决」事件让电脑端那张卡/横幅退场，也把 send 登记一份
          chatSenders.set(chatId, send);
          releaseQuestionsForChat(chatId);
        }
        let requestedCompression = false;
        let manualCompressionUsed = false;
        const managedTurn = {
          title: (title) => send({ t: 'session_title', chat_id: chatId, title }),
          compress: () => {
            if (requestedCompression) return { output: '本批工具已请求压缩。' };
            if (manualCompressionUsed) return { error: '本回合已手动触发过一次压缩。' };
            requestedCompression = true;
            return { output: '已排入本批工具结果之后执行，压缩结果会随后返回。' };
          },
        };
        const withTextProtocol = (on) => {
          const base = agentSystemPrompt(cwd, promptOpts) + (offerSessionTitle
            ? '\n此会话尚未命名。你可以调用 session-title，按用户的请求设置一个简短标题。' : '');
          upstreamMsgs[sysIdx] = { role: 'system', content: on ? base + '\n\n' + texttool.textToolPrompt(allToolSchemas(planMode)) : base };
        };
        // 模型池逐个失败时，最后那句「所有模型均请求失败」不能只甩一句概括——
        // 记下最后一次失败的原因，让用户在错误条上直接看到是上游 401 / 超时 / 不支持工具哪种。
        let poolFail = '';
        // 任何中断（手动停止/输出长度上限/网络断开/审查终止）都带上已生成内容返回，
        // 由主流程入库保留上下文（撤回除外——撤回删除本轮用户消息，入库前有存在性检查）
        try {
        for (let mi = 0; mi < rows.length; mi++) {
          const row = rows[mi];
          if (mi > 0) send({ t: 'model', id: row.id, name: row.display_name });
          usedModel = row;
          // 工具调用风格：native 仅原生 function calling；text 强制文本 JSON 协议；
          // auto 先原生，上游拒绝 tools 参数时自动降级为文本协议（多数便宜/新模型走这条路）
          let textMode = effectiveToolStyle(row) === 'text';
          withTextProtocol(textMode);
          let failed = false;
          for (let iter = 0; !failed; iter++) {
            // 安全边界：本轮不是第一次请求模型（说明上一轮的工具有结果要回喂），先交付用户预埋提示词
            if (iter > 0) {
              injectAtBoundary();
              // 用户在这轮跑到一半按了 /press / 改了窗口：库里已经压好，但这个循环手里还攥着压缩前
              // 那份整包。不换基底就是「界面显示 3%、发出去的还是全文」——他报的那条正是这个。
              if (consumeBaseDirty(chatId)) {
                const rebuilt = buildBaseMsgs(userMsgId);
                upstreamMsgs.splice(1, baseLen, ...rebuilt);   // 重建基底跳过本轮部件（尾部 live 那份就是它们）
                baseLen = rebuilt.length;
                send({ t: 'note', message: `手动压缩已生效：本轮上文按新摘要重建（基底 ${rebuilt.length} 条，压缩前那份整包不再发出去）` });
                step({ type: 'note', message: `手动压缩生效：重建上游基底（${rebuilt.length} 条）` });
              }
              // 一轮里连开几十个工具时，上下文是在回合中间爆掉的，这里补一道
              if (await maybeAutoCompress(row)) {
                const rebuilt = buildBaseMsgs(userMsgId);
                upstreamMsgs.splice(1, baseLen, ...rebuilt);   // 重建基底跳过本轮部件（尾部 live 那份就是它们）
                baseLen = rebuilt.length;
                step({ type: 'note', message: `已按新摘要重建上游上下文（基底 ${rebuilt.length} 条）` });
              }
            } else await remindUncommitted();   // 实验室：回合开头提醒一次未提交变更
            const body = { model: row.model_id, messages: upstreamMsgs };
            if (!textMode) body.tools = activeAgentTools(planMode);
            // 每次真的发请求前记一次整包（含这一轮新读进来的工具结果），右侧用量与 80% 判定才跟得上
            noteLivePackage(chatId, body.messages, body.tools);
            lastReqSentAt = Date.now();
            let resp;
            try {
              resp = await fetchUpstream(row, body);
            } catch (e) {
              if (e && e.__khInterject) continue;   // 下一轮顶部 injectAtBoundary 会注入插话
              throw e;
            }
            if (!resp.ok) {
              const errBody = resp._errBody || await resp.text().catch(() => '');
              // 上游判「输入太长」：先按他定的口径自救 —— 裁掉本次请求尾巴里的肥内容（第一次 20%），
              // 再触发一次压缩（压缩会把基底换成摘要 + 保留消息）。库里一条消息都没删。
              // 还超长就接着裁（40%、60%），最多三次；三次救不回来才把错误抛给用户。
              // 放在其它 400 分支**之前**：这类错误正文里常带 "tools"/"tokens" 字样，
              // 晚判一步就会被下面那条「不接受 tools 参数 → 降级文本协议」误当成协议问题去治。
              if (isContextLengthError(resp.status, errBody) && overflowSheds < 3) {
                overflowSheds++;
                // 同普通对话那条：记一笔诊断值，不再改分母（窗口只认你设的数）。
                noteCeilingFromLive(chatId);
                const ratio = [0.2, 0.4, 0.6][overflowSheds - 1];
                let s = shedTailForOverflow(upstreamMsgs, textMode ? null : activeAgentTools(planMode), ratio);
                if (await maybeAutoCompress(row, { force: true })) {
                  // 重建基底会把基底里裁掉的占位换回原文（基底来自库），所以重建后再裁一次尾巴
                  const rebuilt = buildBaseMsgs(userMsgId);
                  upstreamMsgs.splice(1, baseLen, ...rebuilt);   // 重建基底跳过本轮部件（尾部 live 那份就是它们）
                  baseLen = rebuilt.length;
                  s = shedTailForOverflow(upstreamMsgs, textMode ? null : activeAgentTools(planMode), ratio);
                  step({ type: 'note', message: `超长自救：已压缩并按新摘要重建基底（${rebuilt.length} 条）` });
                }
                send({ t: 'note', message: `[${row.display_name}] 输入超长，已裁切重试（省略 ${s.touched} 段约 ${s.shed} tok，本地记录未删；上游原话：${oneLine(errBody, 100)}）` });
                step({ type: 'note', message: `输入超长，已裁切重试（第 ${overflowSheds} 次，省略约 ${s.shed} tok）` });
                continue;
              }
              // 上游因为「assistant 的 tool_call 参数不是合法 JSON」拒绝整包：
              // 这类错误光靠降级/换模型治不好（毒消息还在 upstreamMsgs 里），
              // 所以上次旧版能重试、新版直接中断。这里就地修参数再发一次，同一模型同一协议。
              if (isToolArgsError(resp.status, errBody) && !toolArgsHealedOnce) {
                toolArgsHealedOnce = true;
                const fixed = sanitizeUpstreamToolCalls(upstreamMsgs);
                send({ t: 'note', message: `[${row.display_name}] 上游拒绝了一处非法的工具调用参数（不是合法 JSON），已就地修复 ${fixed} 处后重试…` });
                step({ type: 'note', message: `上游拒绝工具调用参数，修复 ${fixed} 处后重试` });
                continue;
              }
              // 上游因「思考模式下带 tool_calls 的 assistant 必须回传 reasoning_content」拒包。
              // 正常路径已经带了（protocols.assistantToolCallMessage），这条是兜底：万一还有哪条
              // 拼接漏了字段，当场补齐再发一次，不要把 400 丢给用户（他报的那次就是这个错误）。
              if (protocols.isReasoningBackError(resp.status, errBody) && reasoningHeals < 2) {
                reasoningHeals++;
                /* 一次补到位：网关的两种形态（只要求带 tool_calls 的 / 要求所有 assistant）
                   都补上。以前第一次只补带 tool_calls 的，补完 0 处也照样 continue ——
                   等于把同一包原样再发一次，白等一轮、还多刷一屏思考参数 note。
                   补无可补就说明这条 400 不是「缺字段」，重发不会有不同结果。 */
                const fixed = protocols.ensureReasoningBack(upstreamMsgs, { all: true });
                if (fixed > 0) {
                  send({ t: 'note', message: `[${row.display_name}] 上游要求回传思考字段，已补齐 ${fixed} 处后重试…` });
                  step({ type: 'note', message: `补齐 reasoning_content ${fixed} 处后重试（含纯文本 assistant）` });
                  continue;
                }
              }
              // 上游拒绝 tools 参数 → 降级为文本工具协议，同一模型重试（不换模型、不报错）
              if (!textMode && effectiveToolStyle(row) !== 'native' && resp.status === 400 && /tool/i.test(errBody)) {
                textMode = true;
                withTextProtocol(true);
                persistToolStyle(row, 'text');
                send({ t: 'note', message: `[${row.display_name}] 不接受原生工具参数，改用文本工具调用协议继续…` });
                step({ type: 'note', message: `[${row.display_name}] 不接受原生工具参数，改用文本工具调用协议继续` });
                continue;
              }
              if (iter === 0 && resp.status === 400 && /tool/i.test(errBody)) {
                send({ t: 'note', message: `[${row.display_name}] 不支持工具调用 · ${oneLine(errBody, 160)}` });
                step({ type: 'note', message: `[${row.display_name}] 不支持工具调用：${oneLine(errBody, 160)}` });
              }
              if (mi < rows.length - 1) {
                const why = `[${row.display_name}] Agent 请求失败(HTTP ${resp.status}${oneLine(errBody, 200) ? '：' + oneLine(errBody, 200) : ''})，切换下一个模型…`;
                poolFail = `[${row.display_name}] HTTP ${resp.status}：${oneLine(errBody, 200) || '上游无错误正文'}`;
                console.error(`[agent] 模型池换人 · ${why}`.substring(0, 1200));
                send({ t: 'note', message: why });
                step({ type: 'note', message: why });
                failed = true;
                break;
              }
              noteTurnError(`${resp._exhaustNote ? resp._exhaustNote + ' ' : ''}HTTP ${resp.status}: ${oneLine(errBody, ERROR_MAX_LEN) || resp.statusText}`, resp._exhausted);
              errSent = true;
              return { reply: allText, steps, used: row, usage: usageAcc.rounds ? usageAcc : null, genMs: genMsSum, errorSent: true };
            }
            let r0;
            try {
              r0 = await consumeStream(resp, row);
            } catch (e) {
              // 连接被掐断 / 上游在流里下发临时错误，且**一个字都还没吐出来** → 整发重发同一请求。
              // 不重发就等于把「我们复用了一条半死的 keep-alive 连接」算成模型坏了：他说的
              // 「不是上游服务问题，刷新一下又能继续」正是这种。吐过字的不走这条路（那是续写的活）。
              // 只有「一个字节都没落下」才整发重发：吐过正文或吐过思考的，走下面那条续写的路，
              // 否则会把「模型达到单次输出上限」也当成掉线，白白重烧 16 次同一发请求。
              const noOutput = !(e && e.partial
                && (String(e.partial.content || '').trim() || String(e.partial.reasoning || '').trim()));
              const drop = noOutput && isStreamDropError(e);
              const flaky = noOutput && !drop && isTransientUpstreamChunk(e);
              const cap = drop ? gwRetryMax() : 5;
              if ((drop || flaky) && streamRetries < cap) {
                streamRetries++;
                const waitMs = Math.min(streamRetries * 3000, 15000);
                const whyTxt = drop ? '连接被掐断' : '上游临时错误';
                send({ t: 'note', message: `[${row.display_name}] ${whyTxt}（${oneLine(e.message, 90)}），${Math.round(waitMs / 1000)} 秒后整发重发（${streamRetries}/${cap}）…` });
                step({ type: 'note', message: `${whyTxt}，已自动整发重发（第 ${streamRetries}/${cap} 次）` });
                await sleep(waitMs);
                continue;
              }
              // 单次输出长度上限（terminated）：把截断的思考/正文作为上文塞进 upstreamMsgs，
              // 向模型解释清楚后续接（continue 本轮循环重新请求）；只续接一次
              if (e && e.__khUpstream && /terminated|length|token/i.test(String(e.message)) && e.partial && !continuedOnce) {
                continuedOnce = true;
                send({ t: 'note', message: `[${row.display_name}] 单次输出达长度上限，携带已思考内容自动续写…` });
                step({ type: 'note', message: `[${row.display_name}] 单次输出达长度上限，携带已思考内容自动续写` });
                if (e.partial.reasoning) upstreamMsgs.push({ role: 'assistant', content: `[上轮思考过程（达到单次输出长度上限被截断，未完成）]\n${e.partial.reasoning}` });
                if (e.partial.content) {
                  allText += (allText ? '\n' : '') + e.partial.content;
                  upstreamMsgs.push({ role: 'assistant', content: `[上轮已输出正文（被截断）]\n${e.partial.content}` });
                }
                upstreamMsgs.push({ role: 'user', content: continuePrompt });
                continue;
              }
              // 已吐字后的中途断流（ECONNRESET / terminated）：吐过字不能再整发重发，改走续写
              if (e && e.partial && isStreamDropError(e) && !continuedOnce) {
                continuedOnce = true;
                send({ t: 'note', message: `[${row.display_name}] 连接中断（${oneLine(e.message, 90)}），携带已输出内容自动续写…` });
                step({ type: 'note', message: `${row.display_name} 连接中断，已自动续写` });
                if (e.partial.reasoning) upstreamMsgs.push({ role: 'assistant', content: `[上轮思考过程（被连接中断截断，未完成）]\n${e.partial.reasoning}` });
                if (e.partial.content) {
                  allText += (allText ? '\n' : '') + e.partial.content;
                  upstreamMsgs.push({ role: 'assistant', content: `[上轮已输出正文（被截断）]\n${e.partial.content}` });
                }
                upstreamMsgs.push({ role: 'user', content: continuePromptDrop });
                continue;
              }
              throw e;
            }
            logUsage(row, r0.usage);
            accUsage(r0.usage);
            // 每一发真实回执都是新锚点（opencode / deepseek-harness 都是这么定的：
            // 用量以「最近一次真实请求」起算，只估它之后新增的部分）。
            // 工具轮的 prompt 里躺着这一轮读进来的几十万 token 工具结果 —— 那正是「这一发真吃了多少」，
            // 显示必须当场跟上；以前只在回合结束才校准，长工具回合里界面一动不动。
            // 同时把已经算进锚点的输出清零：那段输出已经包含在锚点里了，不清就会算两遍。
            if (chatId && r0.usage) {
              try {
                recordContextAnchor(chatId, r0.usage, packageTokens(upstreamMsgs, textMode ? null : activeAgentTools(planMode)));
                clearLiveOut(chatId);
              } catch (e) { /* 记锚点失败不能拖垮回合 */ }
            }
            // 每完成一次上游请求就报一次用量：此刻的整包（含刚读进来的这批工具结果）就是真实大小，
            // 右侧百分比与 80% 判定都要靠它往上走。以前只在**回合结束**才校准锚点，于是连读几十个文件的
            // 长回合里界面一动不动 —— 他报的「个位数占用却撞上下文超长」就是这一段。
            if (chatId) {
              try {
                const u = chatContextUsage(chatId);
                send({ t: 'usage', used: u.used, next: u.next_request, live: u.live, peak: u.peak, limit: u.limit, basis: u.basis });
              } catch (e) { /* 报用量失败不能拖垮回合 */ }
            }
            genMsSum += r0.genMs || 0;
            if (r0.aborted && r0.interjected && !controller.signal.aborted) {
              // 插话：保留已经吐出的半段正文作为 assistant 上文，下一轮顶部会注入用户插话。
              if (r0.content) {
                allText += (allText ? '\n\n' : '') + r0.content;
                step({ type: 'text', text: r0.content });
                upstreamMsgs.push({ role: 'assistant', content: r0.content });
              }
              continue;
            }
            if (r0.aborted) {
              // 用户手动停止：把本轮已生成的部分内容累积后返回，由上层入库（保留在完整上下文中）
              // 正文为空时把已思考内容并入正文（思考保留进上下文）
              if (r0.content) {
                allText += (allText ? '\n' : '') + r0.content;
              } else if (!allText.trim() && r0.reasoning) {
                allText = `[思考过程（本轮回复被手动停止，以下为已完成的思考）]\n${r0.reasoning}`;
              }
              return { reply: allText, steps, used: row, usage: usageAcc.rounds ? usageAcc : null, genMs: genMsSum, aborted: true };
            }
            // 旧版计划标签仅从正文剥离；任务变更必须由 Plan 工具调用。
            // 文本协议模式：抽取正文里的 JSON 调用块并剔除；
            // 原生模式下也抽取一次——弱模型常把调用"写"成正文而没发起 tool_call（此时仅接受已知工具名，避免误执行示例代码）
            let textCalls = [];
            {
              const known = textMode ? null : Object.keys(allToolSchemas(planMode));
              const ex = texttool.extractTextCalls(r0.content || '', known);
              if (ex.calls.length) {
                textCalls = ex.calls;
                r0.content = texttool.stripExtractedCalls(r0.content || '', ex.ranges);
                if (!textMode) {
                  // 该模型倾向用文本表达调用：累计两次后记为文本协议模型，下次直接走文本通道
                  if (noteTextAttempt(row)) {
                    send({ t: 'note', message: `[${row.display_name}] 已记录为文本协议模型，后续 Agent 调用将直接按文本协议发起` });
                  }
                }
              }
            }
            /* 思考也落一条有位置的 step。
               以前 reasoning 只整块写库、steps 里一条 reason 段都没有 —— 重进会话时
               「这段思考出现在哪两段正文之间」这个信息已经不存在了，界面只能把整段思考
               顶到整条消息最前面，看着就是「思考把前后两段连续的正文强行分开」。
               只存本轮、且与 reasoning 列同口径截断，避免长会话把 steps 撑爆。 */
            if (r0.reasoning && String(r0.reasoning).trim()) {
              step({ type: 'reason', text: String(r0.reasoning).substring(0, 20000) });
            }
            let assistantForUpstream = '';
            if (r0.content) {
              const cleaned = stripTaskTags(r0.content);
              assistantForUpstream = cleaned;
              // 段间空一行：单换行会被 marked 当成同一段的续行，重进会话整段一起渲染时才会粘连。
              // （流式时每一段是独立渲染的 —— timeline 里一条 text 条目一次 marked，所以以前看不出问题。）
              allText += (allText ? '\n\n' : '') + cleaned;
              // 把「这段正文出现在哪些工具调用之间」也存进 steps：库里原来只有 content/reasoning/steps
              // 三份，交错顺序全丢了 → 重进会话只能「全部工具卡 + 尾部整段正文」，看着就是
              // 工具堆在顶上、尾部的 markdown 还因为粘连而渲染不出来。所有读 steps 的地方都按
              // type 过滤（tool/result/undo_id），多一种 type:'text' 不会影响它们。
              step({ type: 'text', text: cleaned });
            }

            // 原生 tool_calls 优先；原生为空但正文里写出了调用块（弱模型常见）→ 照样执行
            let calls = [...r0.tcAcc.values()].map((tc, i) => ({
              id: tc.id || `call_${iter}_${i}`,
              name: tc.name,
              rawArgs: tc.args || '{}'
            }));
            const fromText = textCalls.length > 0 && calls.length === 0;
            if (fromText) calls = textCalls.map((c, i) => ({ id: `text_${iter}_${i}`, name: c.name, rawArgs: JSON.stringify(c.args || {}) }));

            // 插话到达时宁可丢掉尚未执行的工具调用，也不让用户再等一轮工具。
            if (interjectPending && !controller.signal.aborted) {
              if (assistantForUpstream) upstreamMsgs.push({ role: 'assistant', content: assistantForUpstream });
              continue;
            }

            if (calls.length === 0) {
              // 只有思考、没有正文也没有工具调用（部分思考模型的行为）：
              // 把思考塞进 upstreamMsgs 追问一轮（只一次），让模型基于思考直接产出
              if (!String(r0.content || '').trim() && !allText.trim() && String(r0.reasoning || '').trim() && !nudgedOnce) {
                nudgedOnce = true;
                send({ t: 'note', message: `[${row.display_name}] 本轮只输出了思考没有正文，自动携带思考继续产出…` });
                step({ type: 'note', message: `[${row.display_name}] 本轮只输出了思考没有正文，自动携带思考继续产出` });
                upstreamMsgs.push({ role: 'assistant', content: `[思考过程（已完成）]\n${r0.reasoning}` });
                upstreamMsgs.push({ role: 'user', content: '你刚才只完成了思考过程，还没有输出任何正文或发起任何工具调用。上面附有你完整的思考。请基于这些思考直接继续完成任务：该输出正文就输出正文，该调用工具就调用工具，不要再重复思考。' });
                continue;
              }
              // 本轮没有工具调用就按当前正文收尾：不再根据「说了要做」再追问一次，
              // 也不据此切换文本协议。上游 400 拒 tools 的降级和正文里的真实调用块仍照常处理。
              return { reply: allText, steps, used: row, usage: usageAcc.rounds ? usageAcc : null, genMs: genMsSum };
            }
            // 他定的时机：模型这一轮要开工具了，先过一次压缩线再执行（ai.js 里原来只在
            // 回合开头和「结果回喂完之后」判，工具一批批执行途中涨上去的那段没人管）。
            // 放在这里还有一个硬好处：此刻 upstreamMsgs 尾巴上还没有「带 tool_calls 的 assistant 消息」
            // （下一条语句才 push），压缩换基底不会把待配对的工具调用切掉 —— 那会被上游 400 拒包。
            if (await maybeAutoCompress(row)) {
              const rebuilt = buildBaseMsgs(userMsgId);
              upstreamMsgs.splice(1, baseLen, ...rebuilt);   // 重建基底跳过本轮部件（尾部 live 那份就是它们）
              baseLen = rebuilt.length;
              // 现场要当场看得见：只 step() 的话要等回合结束入库重载才知道压过（#157 定的「先压缩要可见」）
              send({ t: 'note', message: '上下文已过线：先压缩一轮，再执行这批工具调用' });
              step({ type: 'note', message: `执行工具调用前先压缩（基底 ${rebuilt.length} 条）` });
            }
            if (fromText) {
              send({ t: 'note', message: `[${row.display_name}] 从正文中识别到文本形式的工具调用，已代为执行` });
              step({ type: 'note', message: `[${row.display_name}] 从正文中识别到文本形式的工具调用，已代为执行` });
            }
            const cleanText = stripTaskTags(r0.content);
            // 这一轮的 assistant 内容与工具调用先**入库**（回合结束不会蒸发，下一发按序重放）。
            // 顺序与实时 upstreamMsgs 严格一致：text(可空，携带 reasoning) → tool_call… → tool_result…
            if (userMsgId) {
              appendChatPart(chatId, userMsgId, {
                kind: 'text',
                payload: textMode ? (thinking.scrubNativeTokens(cleanText) || '(发起工具调用)') : cleanText,
                meta: { reasoning: r0.reasoning || '' },
              });
              if (!textMode) {
                for (const c of calls) {
                  appendChatPart(chatId, userMsgId, {
                    kind: 'tool_call',
                    call_id: c.id,
                    name: c.name,
                    payload: safeArgsJson(c.rawArgs),
                    meta: { reasoning: r0.reasoning || '' },
                  });
                }
              }
            }
            if (textMode) {
              upstreamMsgs.push({ role: 'assistant', content: thinking.scrubNativeTokens(cleanText) || '(发起工具调用)' });
            } else {
              // 必须走 assistantToolCallMessage：带 tool_calls 的 assistant 一定要回传 reasoning_content，
              // 缺了整包会被上游 400 拒（DeepSeek 思考模式的硬校验，见 utils/protocols.js 的注释）。
              // 这一轮的思考正是上游要的那一段，直接捎回去；这一轮没思考也会自动给空串。
              upstreamMsgs.push(protocols.assistantToolCallMessage(
                cleanText,
                calls.map(c => ({ id: c.id, type: 'function', function: { name: c.name, arguments: safeArgsJson(c.rawArgs) } })),
                r0.reasoning
              ));
            }
            // 结果回喂：原生模式走 role:'tool'；文本模式没有该通道，用用户消息承载
            const feedResult = (call, text) => {
              /* 先入库（并在库里裁剪），再拿**同一段文本**回喂上游。
               *
               * 顺序不能反：如果先回喂原文、再入库裁剪，那么「这一发实际发出去的」和
               * 「下一发从库里重放出来的」就是两份不同的内容，界面数字也就对不上发送的包。
               * 这是「工具结果进入上下文」最要紧的一致性约束。 */
              const partText = appendToolResultPart(chatId, userMsgId, call, text, textMode);
              // tool 消息也过一遍标记展开：截图类工具回喂的是 [[img:token]]，原生协议要的是
              // content 数组（text + image_url）。没有标记时 buildUpstreamContent 原样回字符串。
              if (textMode) {
                // 文本协议没有 tool 通道，结果靠 user 消息承载；同样展开，
                // 否则多模态模型在这种协议下只会收到一串它看不懂的 token 标记
                const wrapped = texttool.textToolResultMessage(call.name, { output: partText });
                upstreamMsgs.push({ role: 'user', content: buildUpstreamContent('user', wrapped).content });
              } else {
                upstreamMsgs.push({ role: 'tool', tool_call_id: call.id, content: buildUpstreamContent('tool', partText).content });
              }
            };
            // 一批工具结果回喂完，立刻把用户 /insert 预埋的提示词塞进上下文（第三十九轮定的时机）。
            // 为什么是「一整批之后」而不是「每一条结果之后」：原生协议要求 assistant 的每个 tool_call
            // 都要有对应的 tool 消息回应完，才能出现别的角色 —— 夹在两条 tool 中间会被上游 400 拒包。
            const feedResultsDone = () => { injectAtBoundary(); };
            // 并发快道：同一批调用全是无副作用的只读工具时并行执行（read/list/grep/glob/web_fetch 与
            // 后台任务、记忆的只读查询），结果按原顺序回喂。有任何一项不满足（含参数不合法）就回落到
            // 下面的串行路径，让既有的校验/审批/打断逻辑原样处理。
            // 外部 API 接口不参与并发：它们按次扣分且有 QPS 限制。
            const CONCURRENT_SAFE = new Set(['read_file', 'list_dir', 'grep', 'glob', 'web_fetch', 'load_skill', 'use_skill',
              'background_status', 'background_list', 'memory_read', 'memory_list']);
            if (calls.length > 1 && effectiveApprovalMode(chatId) !== 'auto') {
              const pre = [];
              let allSafe = true;
              for (const call of calls) {
                const nm = call.name || '';
                let ar = null;
                try { ar = JSON.parse(call.rawArgs || '{}'); } catch (e) { allSafe = false; break; }
                if (!CONCURRENT_SAFE.has(nm) || !ar || typeof ar !== 'object' || Array.isArray(ar) || validateToolArgs(nm, ar)) { allSafe = false; break; }
                pre.push({ call, nm, ar });
              }
              if (allSafe) {
                invalidStreak = 0;
                for (const p of pre) { send({ t: 'tool', name: p.nm, args: p.ar }); step({ type: 'tool', name: p.nm, args: p.ar }); }
                send({ t: 'note', message: `${pre.length} 个只读调用并发执行中…` });
                const results = await Promise.all(pre.map(p => execTool(p.nm, p.ar, cwd, toolHolder,
                  project ? project.root_path : null, readonlyMode, effectiveApprovalMode(chatId), chatId, { ...askCtx, approveSoftSelfKill: true })));
                for (let i = 0; i < pre.length; i++) {
                  const result = results[i] && typeof results[i] === 'object' ? results[i] : { error: '并发执行未返回结果' };
                  if (result.output) result.output = redactSecrets(result.output);
                  if (result.error) result.error = redactSecrets(result.error);
                  send({ t: 'tool_result', name: pre[i].nm, output: result.output || null, error: result.error || null, open: false, diff: null, path: result.path || null, new_file: false, undo_id: null });
                  step({ type: 'result', name: pre[i].nm, output: result.output || null, error: result.error || null, open: false });
                  feedResult(pre[i].call, ((result.output || '') + (result.error ? '\n[错误] ' + result.error : '')) || '(无输出)');
                }
                feedResultsDone();
                await sleep(250);
                continue;
              }
            }
            for (const call of calls) {
              const name = call.name || '';
              // 1) 非法 JSON：先自动修复，仍失败则把错误作为 tool_result 交给 AI 反思重试
              let args = null;
              let parseErr = null;
              try { args = JSON.parse(call.rawArgs || '{}'); } catch (e) {
                try { args = JSON.parse(repairJson(call.rawArgs || '{}')); }
                catch (e2) { parseErr = `工具调用参数不是合法 JSON（${String(e2.message).substring(0, 80)}）。请重新发起调用，确保 arguments 是标准 JSON 对象。`; }
              }
              if (args === null || typeof args !== 'object' || Array.isArray(args)) {
                parseErr = parseErr || '工具调用参数必须是一个 JSON 对象。请重新发起调用。';
              }
              // 2) 严格参数校验（捏造参数名/缺参/类型错误 → 明确提示正确 schema）
              const invalid = parseErr || validateToolArgs(name, args || {});
              if (invalid) {
                invalidStreak++;
                const stopNote = invalidStreak >= INVALID_STREAK_MAX ? `（已连续 ${invalidStreak} 次校验失败，不要再重试此调用，请改用其他方案或向用户说明）` : '';
                const msgText = invalid + stopNote;
                send({ t: 'tool', name, args: { _raw: String(call.rawArgs || '').substring(0, 200) } });
                step({ type: 'tool', name, args: { _raw: String(call.rawArgs || '').substring(0, 200) } });
                send({ t: 'tool_result', name, output: null, error: msgText, open: true });
                step({ type: 'result', name, output: null, error: msgText, open: true });
                feedResult(call, msgText);
                continue;
              }
              invalidStreak = 0;
              // 无进展保护：同一调用连续重复到设定次数（默认 3）直接打断（模型陷入自循环）
              const callKey = name + '|' + JSON.stringify(args);
              repeatStreak = callKey === lastCallKey ? repeatStreak + 1 : 1;
              lastCallKey = callKey;
              const callTotal = (callCounts.get(callKey) || 0) + 1;
              callCounts.set(callKey, callTotal);
              if (repeatBreakOn && (callTotal >= repeatBreak || repeatStreak >= repeatBreak)) {
                const msgText = `检测到重复调用同一操作（${name}）本回合已 ${callTotal} 次（连续 ${repeatStreak} 次），系统已打断本次任务以避免无意义循环。`;
                send({ t: 'tool', name, args });
                send({ t: 'tool_result', name, output: null, error: msgText, open: true });
                step({ type: 'tool', name, args });
                step({ type: 'result', name, output: null, error: msgText, open: true });
                allText += (allText ? '\n' : '') + `\n[已打断：${name} 重复调用 ${repeatStreak} 次]`;
                return { reply: allText, steps, used: row, usage: usageAcc.rounds ? usageAcc : null, genMs: genMsSum };
              }
              send({ t: 'tool', name, args });
              step({ type: 'tool', name, args });

              if (readonlyMode && (isManagementWrite(name, args) || isScheduledWrite(name, args))) {
                const error = '只读模式下不能执行此修改。';
                send({ t: 'tool_result', name, output: null, error, open: true });
                step({ type: 'result', name, output: null, error, open: true });
                feedResult(call, error);
                continue;
              }
              // 审批门:越界/敏感/危险操作需要用户裁决(bypass 自动放行；「始终允许」过的目标直接放行)
              let approvalTarget = (() => {
                if (name === 'run_command') return { kind: 'cmd', value: String(args.command || '') };
                if (args && typeof args.path === 'string') return { kind: 'path', value: resolveInCwd(cwd, args.path) };
                return null;
              })();
              const alwaysOk = approvalTarget && isAlwaysAllowed(chatId, approvalTarget.kind === 'path' ? 'path' : 'cmd', approvalTarget.value);
              // Computer Use：授权判定要用守护进程解析 hwnd→pid/exe（异步），所以在这里先算好，
              // 把结论传给同步的 decideApproval2。黑名单仍在它之前生效。
              const cuPre = cuse.isCuTool(name) ? await cuse.resolveGate(chatId, name, args) : null;
              // 权限规则与审批模式判定：黑名单永远优先于「始终允许」（否则被禁的命令一旦点过始终允许就永久放行）
              let dec = decideApproval2(chatId, name, args, cwd, project ? project.root_path : null, bypass || alwaysOk, cuPre);
              const reviewMode = effectiveApprovalMode(chatId) === 'auto';
              const autoLevel = reviewMode ? getAutoApprovalLevel() : '';
              // 自动免除审批：普通自动审批仍把进程终止留给人工；只有「自动免除审批」等级才交给审批模型裁决。
              const autoFull = reviewMode && autoLevel === 'fullsend';
              const shellKill = name === 'run_command' || name === 'run_background';
              const sk = !dec.denied && selfguard.inspectSelfKill(args?.command, { includeOther: reviewMode && shellKill });
              const killReview = reviewMode && shellKill && (sk?.level === 'other' || sk?.level === 'soft');
              if (sk?.level === 'hard') {
                dec = { denied: '已拒绝：' + sk.why + '。KHarness 正在为当前对话服务。' };
              } else if (killReview) {
                dec = autoFull
                  ? { need: true, level: 'red', isHigh: true, onceOnly: true, autoReview: true, reason: `${sk.why}。交由审批模型自动裁决` }
                  : { need: true, level: 'red', isHigh: true, onceOnly: true, autoReview: false, reason: `${sk.why}。请核对目标并逐次确认` };
              } else if (sk?.level === 'soft') {
                dec = { need: true, level: 'red', isHigh: true, reason: '高危：' + sk.why };
              }
              // 黑名单命中：不执行、不审批，直接把拒绝原因回给 AI 换方案
              if (dec.denied) {
                send({ t: 'tool_result', name, output: null, error: dec.denied, open: true, path: null, new_file: false });
                step({ type: 'result', name, output: null, error: dec.denied, open: true });
                feedResult(call, dec.denied);
                continue;
              }
              const adviceInput = reviewMode && dec.need && !dec.directory && !readonlyMode && !killReview
                && !dec.isHigh && dec.level !== 'red' && name !== 'kh_db_read' && name !== 'scheduled_task'
                ? reviewMetadata(name, args, dec.level, !!remoteHost, dec.outsideCwd) : null;
              const canVeto = killReview && !autoFull && !remoteHost && !readonlyMode;
              const reviewer = reviewMode && !readonlyMode ? selectedReviewModel() : null;
              const sameReviewPolicy = () => {
                if (effectiveApprovalMode(chatId) !== 'auto' || getAutoApprovalLevel() !== autoLevel) return false;
                const current = selectedReviewModel();
                return !!current && current.review_model_id === reviewer?.review_model_id && current.review_prompt === reviewer.review_prompt;
              };
              if (canVeto && reviewer) {
                const command = String(args.command || '');
                // A redacted command could hide the actual target. Leave it for manual review instead.
                if (command.length <= 4000 && redactSecrets(command, readSecretPatterns()) === command) {
                  send({ t: 'note', message: '正在检查命令是否明确要终止 KHarness。未被否决的请求仍需人工确认。' });
                  const veto = await vetoKHarnessKill(reviewer, command, controller.signal);
                  if (controller.signal.aborted) return { reply: allText, steps, used: row, usage: usageAcc.rounds ? usageAcc : null, genMs: genMsSum };
                  if (veto && effectiveApprovalMode(chatId) === 'auto') {
                    const error = '审批模型判定命令指向 KHarness 自身，已否决。命令未执行。';
                    send({ t: 'tool_result', name, output: null, error, open: true });
                    step({ type: 'result', name, output: null, error, open: true });
                    feedResult(call, error);
                    continue;
                  }
                }
              }
              let reviewedDirectory = null;
              let autoApprovedDbRead = false;
              if (reviewMode && dec.need && !readonlyMode) {
                const patterns = readSecretPatterns();
                const requestText = !continueMode && !autoDocument && !userSpeaker && rawContent.length <= 3000
                  ? redactSecrets(rawContent, patterns).trim() : '';
                if (dec.directory) {
                  const directory = redactSecrets(dec.directory.name, patterns);
                  if (reviewer && requestText && directory === dec.directory.name) {
                    send({ t: 'note', message: '正在审核创建空目录的请求…' });
                    const verdict = await requestReview(reviewer, {
                      request: requestText,
                      directory,
                      tool: name,
                      args: { path: dec.directory.name },
                      ...approvalCallTime(),
                      level: dec.level || null,
                      high: !!dec.isHigh,
                    }, controller.signal);
                    if (controller.signal.aborted) return { reply: allText, steps, used: row, usage: usageAcc.rounds ? usageAcc : null, genMs: genMsSum };
                    if (!sameReviewPolicy()) dec.reason = '审批设置已更改，本次由你确认';
                    else if (verdict === 'reject') {
                      const error = '审批模型拒绝创建该目录，请勿重复请求。';
                      send({ t: 'tool_result', name, output: null, error, open: true });
                      step({ type: 'result', name, output: null, error, open: true });
                      feedResult(call, error);
                      continue;
                    } else if (verdict === 'approve') {
                      reviewedDirectory = dec.directory;
                      dec.need = false;
                      const note = '审批模型已批准创建此空目录（仅本次）。';
                      send({ t: 'note', message: note });
                      step({ type: 'note', name: '自动审批', output: note });
                    } else dec.reason = '审批模型未给出明确结论，本次由你确认';
                  } else dec.reason = '未配置可用的审批模型，或本次没有可审核的用户指令，需要你确认';
                } else if (dec.autoReview !== false) {
                  if (reviewer && requestText) {
                    send({ t: 'note', message: '正在由审批模型审核本次操作…' });
                    const payload = autoReviewPayload(name, args, dec, requestText, patterns, autoLevel);
                    const verdict = await requestOperationReview(reviewer, payload, controller.signal);
                    if (controller.signal.aborted) return { reply: allText, steps, used: row, usage: usageAcc.rounds ? usageAcc : null, genMs: genMsSum };
                    if (!sameReviewPolicy()) dec.reason = '审批设置已更改，本次由你确认';
                    else if (verdict === 'reject') {
                      const error = name === 'kh_db_read'
                        ? '审批模型拒绝本次数据库查询，请勿重复请求。'
                        : '审批模型拒绝执行此操作，请勿重复请求。';
                      send({ t: 'tool_result', name, output: null, error, open: true });
                      step({ type: 'result', name, output: null, error, open: true });
                      feedResult(call, error);
                      continue;
                    } else if (verdict === 'approve') {
                      dec.need = false;
                      if (name === 'kh_db_read') autoApprovedDbRead = true;
                      const note = name === 'kh_db_read'
                        ? '审批模型已自动批准本次数据库只读查询（仅本次）。'
                        : '审批模型已自动批准本次操作（仅本次）。';
                      send({ t: 'note', message: note });
                      step({ type: 'note', name: '自动审批', output: note });
                      if (dec.cuGrant) { try { await cuse.recordApproval(chatId, name, args); } catch (e) { /* 登记失败不挡本次执行 */ } }
                    } else dec.reason = '审批模型未给出明确结论，本次由你确认';
                  } else dec.reason = reviewer ? '本次没有可审核的用户指令，需要你确认' : '未配置可用的审批模型，本次由你确认';
                }
              }
              let result;
              let approvedDbRead = autoApprovedDbRead;
              if (dec.need) {
                if (reviewMode) dec.onceOnly = true;
                let advice = '';
                if (reviewer && adviceInput) {
                  send({ t: 'note', message: '正在生成审批参考建议，不会自动放行。' });
                  advice = await requestAdvice(reviewer, adviceInput, controller.signal);
                  if (controller.signal.aborted) return { reply: allText, steps, used: row, usage: usageAcc.rounds ? usageAcc : null, genMs: genMsSum };
                  if (effectiveApprovalMode(chatId) !== 'auto') advice = '';
                }
                if (dec.onceOnly) approvalTarget = null;
                const approvalId = crypto.randomBytes(8).toString('hex');
                // 「审阅」要的数据：现在参数已经完整，能算真 diff。预览失败绝不拦住审批本身。
                let preview = null;
                try { preview = await buildApprovalPreview(name, args, cwd); } catch (e) { preview = null; }
                const reason = advice ? `${dec.reason}。审核参考：${advice}` : dec.reason;
                send({ t: 'approval', id: approvalId, level: dec.level, tool: name, args, reason, target: approvalTarget, chat_id: chatId, is_high: dec.isHigh, mode: effectiveApprovalMode(chatId), preview });
                // 先注册 waitApproval：pendingApprovals 立刻拿到 id —— 电脑端能点，手机回复也能经 resolver 生效。
                // （原来把 waitApproval 放在 pushAndWait 之后：手机回复时 resolver 还没注册，
                //  `pendingApprovals.get(approvalId)` 返回 undefined，`if (resolver)` 为假 → 手机的决定被静默吞掉，
                //  于是「手机点了、手机端通知消失，电脑端那张卡却一直挂着」。）
                const decisionPromise = waitApproval(approvalId, onAbort.deniedList, () => {
                  send({ t: 'approval_expired', id: approvalId });
                  notifyMobileResolved('approval', approvalId, { expired: true });
                }, { onceOnly: dec.onceOnly });
                // 局域网手机桥：把审批推给手机。手机回复时经 pendingApprovals 的 resolver 写入决定，
                // 与电脑端竞争、先到先得（手机批准/拒绝后，电脑端那张卡自动退场，不会 404）。
                if (lanbridge.enabled()) {
                  const timeoutSec = numSetting('approval_timeout_seconds', 180, 30, 3600);
                  lanbridge.pushAndWait({
                    kind: 'approval', id: approvalId, chat_id: chatId,
                    level: dec.level, tool: name, args, reason, target: approvalTarget,
                    is_high: dec.isHigh, mode: effectiveApprovalMode(chatId), preview,
                  }, timeoutSec * 1000).then((mobile) => {
                    if (mobile && mobile.ok !== undefined) {
                      const resolver = pendingApprovals.get(approvalId);
                      if (resolver) resolver(!!mobile.ok);
                      // 手机已裁决：主动推给电脑端，让那张审批卡立刻退场。
                      // 以前只 resolve 内部 Promise（AI 继续跑），但电脑端那张卡没有收到任何事件，
                      // 前端 handleEvent 只认 approval/approval_expired，于是卡一直挂着点一下就是 404。
                      const sendIt = chatSenders.get(chatId);
                      if (sendIt) {
                        try { sendIt({ t: 'approval_resolved', id: approvalId, allow: !!mobile.ok }); } catch (e) { /* 流已关，卡留着等超时 */ }
                      }
                    }
                  }).catch(() => {});
                }
                const decision = await decisionPromise;
                if (!decision.allow) {
                  const msgText = decision.timeout ? '审批超时,用户未响应,操作被拒绝' : '用户拒绝执行该操作。请尊重用户决定,不要重复尝试。';
                  const deniedPath = (name === 'write_file' || name === 'edit_file') ? resolveInCwd(cwd, args.path || '') : null;
                  send({ t: 'tool_result', name, output: null, error: msgText, open: true, diff: null, path: deniedPath, new_file: false });
                  step({ type: 'result', name, output: null, error: msgText, open: true, diff: null, path: deniedPath, new_file: false });
                  feedResult(call, msgText);
                  continue;
                }
                approvedDbRead = name === 'kh_db_read' && dec.onceOnly === true;
                // 审批恢复后不在这里插提示词：这批 tool_call 还没全部回喂完，插进去就是「两条 tool 消息之间
                // 夹一条 user」，原生协议会直接 400 拒包。统一交给本批结束时的 feedResultsDone()。
                // Computer Use：用户批准了「首次接触该目标」= 登记该进程/窗口的授权，
                // 之后同一目标内的动作全部免审批（这正是「放行一次窗口，后续不再拦」的落地处）。
                if (dec.cuGrant) { try { await cuse.recordApproval(chatId, name, args); } catch (e) { /* 登记失败不挡本次执行 */ } }
              }
              // 前台命令开始执行：通知前端点亮「判定超时」按钮（结束时置 null）
              if (name === 'run_command') send({ t: 'cmd_running', command: String(args.command || '').substring(0, 200) });
              result = await execTool(name, args, cwd, toolHolder, project ? project.root_path : null, readonlyMode, effectiveApprovalMode(chatId), chatId, { ...askCtx, approveSoftSelfKill: true,
                [AUTO_REVIEWED_DIRECTORY]: reviewedDirectory,
                [APPROVED_DB_READ]: approvedDbRead, [MANAGED_TURN]: managedTurn });
              if (name === 'run_command') send({ t: 'cmd_running', command: null });
              // 计划工具改完表立刻推给右侧「计划」面板。
              if (plantools.PLAN_NAMES.has(name) && !result.error) send({ t: 'tasks', tasks: getTasks(chatId) });
              // 敏感数据脱敏：工具输出进入 AI 上下文（前端展示/入库/上游）前统一处理（AI 生成的代码不脱敏）
              if (result.output) result.output = redactSecrets(result.output);
              if (result.error) result.error = redactSecrets(result.error);
              // 言论审查：工具输出命中则终止
              const hitTool = hitCensored((result.output || '') + ' ' + (result.error || ''));
              if (hitTool) {
                send({ t: 'error', message: `本轮对话因工具输出包含审查词汇“${hitTool}”已自动终止` });
                try { controller.abort(); } catch(e) {}
                throw new Error(`审查终止：${hitTool}`);
              }
              // ReAct 反思提示：失败时引导 AI 自查；无能为力的错误（权限/不存在）禁止反复重试
              if (result.error) {
                result.error += isFatalToolError(name, args, result.error)
                  ? '\n[系统提示] 该错误为环境/资源问题，重试无法解决。请调整方案（换路径/换方法），或如实向用户说明并继续其余任务。'
                  : '\n[系统提示] 请先反思失败原因（参数是否正确、路径是否存在），修正后重试；若连续失败请更换方案。';

              }
              // 回传给 AI 的工具结果不截断：完整上下文（自动压缩兜底）。
              // 截图类工具带 image_file：这里把它转成 [[img:token]] 引用，同一条 token 也回给前端，
              // 于是用户消息流里看到的图和模型拿到的图是同一张。
              // 先按会话归置（挪进 screen-shots/<chat_id>/），路径出现在正文里之前就得是真的那个，
              // 否则模型拿着旧路径去 read_file，只会收到一句「不存在」。
              if (result.image_file) {
                const claimed = shotfeed.claimForChat(result.image_file, chatId);
                if (claimed !== result.image_file) {
                  if (result.output) result.output = String(result.output).split(result.image_file).join(claimed);
                  result.image_file = claimed;
                }
              }
              const echoText = ((result.output || '') + (result.error ? '\n[错误] ' + result.error : '')) || '(无输出)';
              const shot = feedTextWithShot(result, echoText, chatId);
              send({
                t: 'tool_result',
                name,
                output: result.output || null,
                error: result.error || null,
                open: false,
                diff: (result.diff && result.diff.length) ? result.diff : null,
                path: result.path || null,
                new_file: result.new_file || false,
                undo_id: result.undo_id || null,
                image_token: shot.token
              });
              step({
                type: 'result',
                name,
                output: result.output || null,
                error: result.error || null,
                open: false,
                diff: (result.diff && result.diff.length) ? result.diff : null,
                path: result.path || null,
                new_file: result.new_file || false,
                undo_id: result.undo_id || null,
                image_token: shot.token
              });
              feedResult(call, shot.text);
            }
            feedResultsDone();
            if (requestedCompression && !controller.signal.aborted) {
              requestedCompression = false;
              manualCompressionUsed = true;
              const compressed = await maybeAutoCompress(row, { force: true, manual: true });
              if (compressed) {
                const rebuilt = buildBaseMsgs(userMsgId);
                upstreamMsgs.splice(1, baseLen, ...rebuilt);
                baseLen = rebuilt.length;
              }
              const message = compressed ? 'Agent 请求的上下文压缩已完成。' : '本次 Agent 压缩未完成，历史保持原样。';
              upstreamMsgs.push({ role: 'user', content: `[上下文压缩状态] ${message}` });
              step({ type: 'note', message });
              send({ t: 'note', message });
            }
            await sleep(250);
          }
          if (failed) continue;
          return { reply: allText, steps, used: row };
        }
        // 这个模型这一轮最终失败（不再有「换下一个模型」）
        noteTurnError(`模型请求失败${poolFail ? '：' + poolFail : ''}`.substring(0, ERROR_MAX_LEN + 100));
        errSent = true;
        return { reply: allText, steps, used: null, usage: usageAcc.rounds ? usageAcc : null, genMs: genMsSum, errorSent: true };
        } catch (e) {
          if (e && (e.name === 'AbortError' || e.code === 'ABORT_ERR')) {
            return { reply: allText, steps, used: usedModel, usage: usageAcc.rounds ? usageAcc : null, genMs: genMsSum, aborted: true };
          }
          // 意外中断（单次输出长度上限“terminated”/网络断开/审查终止等）：
          // 已生成的全部文本与步骤照常入库保留上下文，同时向用户报错
          errSent = true;
          const why = errDetail(e);
          console.error(`[stream] Agent 流中断 · ${usedModel ? usedModel.display_name : '未知模型'} · ${why}`);
          send({ t: 'error', message: `流式输出中断 · ${usedModel ? usedModel.display_name + ' · ' : ''}${why}`.substring(0, ERROR_MAX_LEN + 120) });
          // 中断瞬间的部分正文并入；正文为空时把已思考内容并入正文入库（思考因此保留进上下文）
          if (e && e.partial && e.partial.content) allText += (allText ? '\n' : '') + e.partial.content;
          if (!allText.trim() && e && e.partial && e.partial.reasoning) {
            allText = `[思考过程（回复因单次输出长度上限中断，以下为本轮已完成的思考）]\n${e.partial.reasoning}`;
          }
          return { reply: allText, steps, used: usedModel, usage: usageAcc.rounds ? usageAcc : null, genMs: genMsSum, interrupted: true };
        }
      };

      let usedModelRow = poolRows[0].id;
      let turnGenMs = 0;
      if (agent) {
        const r = await runAgent(baseMsgs, poolRows);
        agentSteps = r.steps || [];
        if (r.used) usedModelRow = r.used.id;
        turnUsage = r.usage || null;
        turnGenMs = r.genMs || 0;
        if (r.aborted) turnAbortedByUser = true;
        if (r.aborted || r.interrupted) turnUnfinished = true;
        if (r.fallback) {
          const pr = await streamPlain(baseMsgs, poolRows);
          fullReply = pr.text;
          fullReasoning = pr.reasoning || fullReasoning;
          if (pr.used) usedModelRow = pr.used.id;
          if (pr.failed) errSent = true;
          if (pr.usage) turnUsage = pr.usage;
          turnGenMs += pr.genMs || 0;
          if (pr.aborted) turnAbortedByUser = true;
          if (pr.aborted || pr.interrupted) turnUnfinished = true;
        } else if (r.errorSent) {
          errSent = true;
          fullReply = r.reply || '';
        } else {
          fullReply = r.reply || '';
        }
      } else {
        const pr = await streamPlain(baseMsgs, poolRows);
        fullReply = pr.text;
        fullReasoning = pr.reasoning || fullReasoning;
        if (pr.used) usedModelRow = pr.used.id;
        if (pr.failed) errSent = true;
        if (pr.usage) turnUsage = pr.usage;
        turnGenMs = pr.genMs || 0;
        if (pr.aborted) turnAbortedByUser = true;
        if (pr.aborted || pr.interrupted) turnUnfinished = true;
      }

      // 上游错误导致的中断（不是用户自己按停止）也算「本轮未完成」：入库标 unfinished，
      // 消息流里就留得住那颗按钮 —— 他要的是 429/5xx 重试打光之后还能一键接着跑。
      if (errSent && !turnAbortedByUser) turnUnfinished = true;

      // 本轮用户消息仍存在才入库：撤回会删除本轮用户消息（含其后的停止消息），避免孤儿回复残留进上下文
      const userMsgExists = !!(userMsgId && db.prepare('SELECT 1 FROM ai_chat_messages WHERE id = ? AND chat_id = ?').get(userMsgId, chatId));
      const allSteps = [...turnCompressSteps, ...agentSteps];
      // 中断的回合（上游报错 / 手动停止 / 断流）把已执行的工具轨迹接在正文后面（#267）：
      // 跨轮只 replay role+content，steps_json 没有第二个读者，而以前整条又被 `fullReply.trim()` 卡住不写
      // —— 于是"跑了十几步工具然后 502"的那一轮在库里根本不存在，下一轮完全不知道刚才读过哪个文件、改过哪张表。
      // 一个字都没吐也照写（整条就是这份清单）；正常回合不写，模型自己那段回复已经说了它做了什么。
      const digest = turnUnfinished ? turntrace.traceDigest(allSteps) : '';
      if (userMsgExists && (fullReply.trim() || digest)) {
        const fin = stripTaskTags(stripLegacyToolLog(fullReply));
        const bodyText = digest ? `${fin ? `${fin}\n\n` : ''}${digest}` : fin;
        insertAssistantMsg.run(chatId, 'assistant', bodyText.substring(0, 50000), usedModelRow, (fullReasoning || '').substring(0, 20000) || null, allSteps.length ? JSON.stringify(allSteps) : null, turnUnfinished ? 1 : 0, turnUsage ? JSON.stringify(turnUsage) : null, turnContextEmitted ? JSON.stringify(turnContext) : null, Math.max(0, Date.now() - started));
        touchChatStmt.run(chatId);
      }
      // 校准上下文锚点：本轮上游实测的 prompt+completion 就是「下一轮整包」的底数，
      // 之后新增的正文才按估算补 —— 没有这一步，用量与压缩判定永远停在正文口径（低估一个数量级）。
      // 正常跑完的回合（settled）连带把高水位按真实值落定，别让生成期那份估算永久钉住显示。
      // 先清实时输出：这条回复马上就要入库，base 从库里就量得到它 —— 不清就会算两遍。
      // 刻意**不**把生成中的峰值抬进高水位：那样会在下一轮把主数字压死（实测「全程 2471 一动不动」），
      // 比 done 那一帧收敛几个百分点糟得多。轮次之间的单调由 recordContextAnchor 的只涨不落保证。
      clearLiveOut(chatId);
      // 刻意**不**在这里再 recordContextAnchor(turnUsage)：turnUsage 是整回合的汇总
      // （prompt 取各轮最大、completion 累加），拿它当锚点会把中间几轮的输出重复计一遍。
      // 锚点在每一发真实回执处就已经落好了（见请求循环里那段），这里只把「还没入库的输出」
      // 和「生成期整包」清掉 —— 此刻回复已经落库，两者都不该再算。
      if (chatId) clearLivePackage(chatId);
      /* 真实对话**不再**回写模型可用状态（2026-11-30 按用户要求去掉）。
       * 以前这里会：出了字 → 标可用；一个字没出就失败/断流 → 标异常（连原来「可用」的也改判）。
       * 结果很烦：上游抽风一次、网络抖一下，模型列表里就多一条「失效」，而它其实好好的；
       * 反过来一次侥幸成功又会把真测出问题的模型洗白。
       * 现在**只有手动测速**（POST /ai/test）会写 ai_model_results。
       */
      if (!errSent) {
        const usage = chatContextUsage(chatId);
        // usage 为上游返回的真实 token 数（agent 多轮已汇总：completion 累加、prompt/cached 取最大轮）
        // gen_ms 为纯生成时长（首末 SSE 数据间隔之和，不含工具执行时间），前端据此算精确 tok/s
        // ttft_ms 是**上游侧**的首包延迟：后端把请求发出去 → 收到第一个 SSE 数据块（思考或正文，谁先到算谁），
        // 同一轮里只记第一次，后续工具回喂的续答不会冲掉它。
        // 界面上那格「首字」现在以客户端为准（按下发送 → 第一个包，第七十七轮他重新拍的口径，比这里多一段本机开销），
        // 这个值只在前端没锚点时兜底 + 给模型表「首字延迟」那一列用。
        send({ t: 'done', cancelled: turnAbortedByUser, latency_ms: Date.now() - started, context_used: usage.used, context_limit: usage.limit, tasks: getTasks(chatId), usage: turnUsage, gen_ms: turnGenMs, ttft_ms: turnTtftMs });
        // 「显示的这个数到底怎么来的」要能当场查：调试板块（LogOutput）里这行就是全部底账。
        // 口径与 opencode / DSH 一致：锚点（真实整发）+ 整包增量，不乘任何缩放系数。
        const sum = usage.anchored
          ? `= 锚点 ${usage.anchor_real}（上发真 token：prompt+completion）+ 增量 ${usage.overhead + usage.body - usage.anchor_body}（当前整包 ${usage.overhead + usage.body} − 锚点整包 ${usage.anchor_body}）［${usage.history_count} 条］`
          : `= 开销 ${usage.overhead} + 正文 ${usage.body}［${usage.history_count} 条］（本地估算，本条会话还没有真实回执）`;
        logbus.push({ tag: '上下文', text: `会话 ${chatId} 用量 ${usage.used}/${usage.limit}（口径 ${usage.basis}；窗口来自 ${usage.limit_source || '未设'}${usage.ceiling ? '，实测天花板 ' + usage.ceiling : ''}）｜${sum}${turnUsage && turnUsage.prompt_tokens ? `｜上发真实 prompt ${turnUsage.prompt_tokens}` : ''}` });
      } else {
        // 报错的这一轮不发 done，右侧用量就冻在断之前的数字上：单独补一次 usage，界面才知道这轮真吃过上下文
        try {
          const u = chatContextUsage(chatId);
          send({ t: 'usage', used: u.used, next: u.next_request, live: u.live, peak: u.peak, limit: u.limit, basis: u.basis });
        } catch (e2) { /* 报用量失败不能吃掉报错本身 */ }
      }
    } catch (e) {
      const userMsgExists2 = !!(userMsgId && db.prepare('SELECT 1 FROM ai_chat_messages WHERE id = ? AND chat_id = ?').get(userMsgId, chatId));
      // 异常打断的回合同样补一份工具轨迹清单（#267）：半截回复一个字没有时也照入库，
      // 否则「跑到一半崩了」这一轮在库里彻底不存在，下一轮什么都不知道。以前 steps_json 硬写 null。
      const catchSteps = [...turnCompressSteps, ...agentSteps];
      const catchDigest = turntrace.traceDigest(catchSteps);
      const catchText = stripLegacyToolLog(fullReply).trim();
      if (userMsgExists2 && (catchText || catchDigest)) {
        try {
          const body = catchDigest ? (catchText ? `${catchText}\n\n${catchDigest}` : catchDigest) : catchText;
          // 走到这里就是「这轮被异常打断」，半截回复入库时一律标未完成 → 消息流里留得住那颗按钮
          insertAssistantMsg.run(chatId, 'assistant', body.substring(0, 50000), poolRows[0].id, (fullReasoning || '').substring(0, 20000) || null, catchSteps.length ? JSON.stringify(catchSteps) : null, 1, turnUsage ? JSON.stringify(turnUsage) : null, turnContextEmitted ? JSON.stringify(turnContext) : null, Math.max(0, Date.now() - started));
          touchChatStmt.run(chatId);
        } catch (e2) { /* 忽略 */ }
      }
      let msg = errDetail(e);
      if (e.name === 'AbortError' || e.code === 'ABORT_ERR') {
        msg = req.destroyed ? '已取消' : '请求超时';
      } else if (/timeout|timed out|ETIMEDOUT/i.test(msg)) {
        // 超时也把底层原因留着（UND_ERR_BODY_TIMEOUT 之类），只加个能一眼看懂的头
        msg = `请求超时：${msg}`;
      }
      // 报错中止的这一轮同样吃掉过上下文：有真实回执就拿它记锚点。
      // 那一发（含工具结果）在这条路上也不会再发了，所以先把生成期估算清掉再报用量 ——
      // 否则界面会带着一句「本轮整包 X%」停在报错页面上。
      if (chatId) {
        try {
          clearLiveOut(chatId);
          // 同上：锚点由每一发真实回执维护，这里不拿整回合汇总值覆盖
          clearLivePackage(chatId);
          const u = chatContextUsage(chatId);
          send({ t: 'usage', used: u.used, next: u.next_request, live: u.live, peak: u.peak, limit: u.limit, basis: u.basis });
        } catch (e3) { /* 记用量失败不能把报错本身吃掉 */ }
      }
      send({ t: 'error', message: String(msg).substring(0, ERROR_MAX_LEN) });
    } finally {
      for (const id of documentIds) pasteDocs.drop(id);
      if (documentIds.length) attachmentRevision++;
      clearInterval(heartbeatTimer);
      if (chatId) clearLiveOut(chatId);   // 兜住 aborted / 提前 return 的路径：实时输出计数不该活出这一回合
      // /insert 注入的那段提示词也只活在这一回合：下一轮重建 base 时它已经不在了，
      // 留着会让用量凭空多出一截（而且永远不消失）。
      if (chatId) clearInsertedTokens(chatId);
      if (chatId) liveTurnChats.delete(Number(chatId));
      // 放行等在这一轮结束上的调用方（撤回）：必须先 finish 再删记录，
      // 否则竞态里后来者拿不到句柄、也就等不到 signal。
      if (chatId) {
        const t = liveTurns.get(Number(chatId));
        if (t) { liveTurns.delete(Number(chatId)); try { t.finish(); } catch (e) { /* 已经 resolve 过 */ } }
      }
      if (chatId && activeHolders.get(chatId) === toolHolder) activeHolders.delete(chatId);
      if (chatId && subagentSenders.get(chatId) === send) subagentSenders.delete(chatId);
      if (chatId && chatSenders.get(chatId) === send) chatSenders.delete(chatId);
      // 本轮结束：本会话仍挂着的提问一律按「未回答」放行，不留孤儿 Promise
      for (const [, q] of [...pendingQuestions.entries()]) {
        if (q.chatId === chatId) q.resolve({ answered: false, cancelled: true });
      }
      res.end();
    }
  })();
});

// ---------- 管理端：对话管理（仅本人） ----------

// 历史消息搜索（聊天页 Ctrl+F）：跨全部会话检索用户与 AI 的可见正文，返回带上下文的短片段。
router.get('/search/messages', wrap((req, res) => {
  const q = String(req.query.q ?? '').trim();
  if (!q) return ok(res, { query: '', items: [] });
  if (q.length > 200) return fail(res, 400, '搜索内容最多 200 字');
  const rawLimit = parseInt(req.query.limit, 10);
  const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 80) : 40;
  const rows = db.prepare(`
    SELECT m.id AS message_id, m.chat_id, m.role, m.content, m.created_at,
           c.title AS chat_title, c.project_id
    FROM ai_chat_messages m
    JOIN ai_chats c ON c.id = m.chat_id
    WHERE c.user_id = ? AND m.role IN ('user', 'assistant')
      AND COALESCE(m.speaker, '') <> 'subagent'
      AND instr(lower(m.content), lower(?)) > 0
    ORDER BY m.id DESC
    LIMIT ?
  `).all(1, q, limit);
  const ql = q.toLowerCase();
  const items = rows.map((r) => {
    const text = String(r.content || '').replace(/\s+/g, ' ').trim();
    const idx = text.toLowerCase().indexOf(ql);
    let snippet = text;
    if (text.length > 190) {
      const start = Math.max(0, (idx >= 0 ? idx : 0) - 55);
      const end = Math.min(text.length, start + 190);
      snippet = `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
    }
    return {
      id: Number(r.message_id),
      message_id: Number(r.message_id),
      chat_id: Number(r.chat_id),
      role: r.role,
      snippet,
      chat_title: r.chat_title || '新会话',
      project_id: r.project_id ?? null,
      created_at: r.created_at || '',
    };
  });
  ok(res, { query: q, items });
}));

// 当前用户的全部对话（模型已解耦：一个对话可跨多个模型；可选按模型过滤）
// 返回含 project_id（NULL = 顶层自由会话），前端按项目分组展示
router.get('/chats', wrap((req, res) => {
  const modelRowId = parseInt(req.query.model_row_id);
  const lean = req.query.lean === '1';
  const hasFilter = Number.isInteger(modelRowId) && modelRowId > 0;
  const chats = db.prepare(`
    SELECT c.id, c.uuid, c.title, c.created_at, c.updated_at, c.context_limit, c.project_id, c.cwd, c.plan_mode, c.approval_mode, c.sort_order, c.remote_id, c.pinned
           ${lean ? '' : `, LENGTH(c.summary) AS summary_length,
           (SELECT COUNT(*) FROM ai_chat_messages msg WHERE msg.chat_id = c.id) AS message_count,
           (SELECT GROUP_CONCAT(DISTINCT am.display_name) FROM ai_chat_messages msg
              LEFT JOIN ai_models am ON msg.model_row_id = am.id
              WHERE msg.chat_id = c.id AND msg.model_row_id IS NOT NULL) AS models_used`}
    FROM ai_chats c
    WHERE c.user_id = ? ${hasFilter ? 'AND c.model_row_id = ?' : ''}
    ORDER BY c.sort_order ASC, c.updated_at DESC, c.id DESC
    LIMIT 500
  `).all(...(hasFilter ? [1, modelRowId] : [1]));
  ok(res, chats);
}));

// 会话/项目拖动排序：{ ids: [按新顺序的 id 列表] }
router.post('/chats/reorder', wrap((req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(x => parseInt(x)).filter(Number.isInteger) : [];
  if (!ids.length) return fail(res, 400, '无效的排序列表');
  const upd = db.prepare('UPDATE ai_chats SET sort_order = ? WHERE id = ?');
  const tx = db.transaction(() => { for (let i = 0; i < ids.length; i++) upd.run(i, ids[i]); });
  tx();
  ok(res, null, '会话顺序已保存');
}));

router.post('/projects/reorder', wrap((req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(x => parseInt(x)).filter(Number.isInteger) : [];
  if (!ids.length) return fail(res, 400, '无效的排序列表');
  const upd = db.prepare('UPDATE projects SET sort_order = ? WHERE id = ?');
  const tx = db.transaction(() => { for (let i = 0; i < ids.length; i++) upd.run(i, ids[i]); });
  tx();
  ok(res, null, '项目顺序已保存');
}));

// 更新会话配置（会话级模型 / 上下文窗口）body: { model_row_id?, context_limit?, temperature?, frequency_penalty?, presence_penalty?, thinking_level?, censored_words? }
router.patch('/chats/:id/settings', wrap((req, res) => {
  const id = entityId(db, 'ai_chats', req.params.id);
  if (!Number.isInteger(id) || id < 1) return fail(res, 400, '无效的对话ID');
  const chat = db.prepare('SELECT id FROM ai_chats WHERE id = ?').get(id);
  if (!chat) return fail(res, 404, '对话不存在');
  const updates = [];
  const params = [];
  if (req.body?.model_row_id !== undefined) {
    const mid = parseInt(req.body.model_row_id);
    if (Number.isInteger(mid) && mid > 0) {
      if (!db.prepare('SELECT id FROM ai_models WHERE id = ?').get(mid)) return fail(res, 404, '模型不存在');
      updates.push('model_row_id = ?');
      params.push(mid);
    }
  }
  if (req.body?.context_limit !== undefined) {
    const lim = parseInt(req.body.context_limit, 10);
    // 非法值以前是「静默跳过」：界面写着自己填的那个数、库里还是旧的，看着就是「改了没生效，
    // 刷新一下才显示真值」。现在直接 400 说清楚，别让用户对着一个没写进去的输入框猜。
    if (!Number.isInteger(lim) || lim < 0 || lim > 2147483647) {
      return fail(res, 400, '上下文窗口要 0（不限）到 2147483647 之间的整数；0 表示不限制');
    }
    updates.push('context_limit = ?');
    params.push(lim);
  }
  if (req.body?.temperature !== undefined) {
    const t = Number(req.body.temperature);
    if (Number.isFinite(t) && t >= 0 && t <= 2) {
      updates.push('temperature = ?');
      params.push(t);
    }
  }
  if (req.body?.frequency_penalty !== undefined) {
    const v = Number(req.body.frequency_penalty);
    if (Number.isFinite(v) && v >= -2 && v <= 2) {
      updates.push('frequency_penalty = ?');
      params.push(v);
    }
  }
  if (req.body?.presence_penalty !== undefined) {
    const v = Number(req.body.presence_penalty);
    if (Number.isFinite(v) && v >= -2 && v <= 2) {
      updates.push('presence_penalty = ?');
      params.push(v);
    }
  }
  if (req.body?.thinking_level !== undefined) {
    const lv = sanitizeText(req.body.thinking_level, 20);
    updates.push('thinking_level = ?');
    params.push(lv);
  }
  if (req.body?.censored_words !== undefined) {
    const cw = typeof req.body.censored_words === 'string' ? req.body.censored_words.substring(0, 2000) : '';
    updates.push('censored_words = ?');
    params.push(cw);
  }
  if (req.body?.pinned !== undefined) {
    updates.push('pinned = ?');
    params.push(req.body.pinned ? 1 : 0);
  }
  if (req.body?.plan_mode !== undefined) {
    updates.push('plan_mode = ?');
    params.push(req.body?.plan_mode ? 1 : 0);
  }
  // Agent / 只读 的会话级开关：只收 -1/0/1（-1 = 取消显式选择，回到跟随全局默认）。
  // 前端 setModeFlag 在用户真的按下开关时才写 0/1，所以「这条会话选过没选过」这件事不会丢。
  for (const col of ['agent_mode', 'readonly']) {
    if (req.body?.[col] === undefined) continue;
    const v = Number(req.body[col]);
    if (![-1, 0, 1].includes(v)) return fail(res, 400, `${col} 只能是 -1（跟随全局）、0 或 1`);
    updates.push(`${col} = ?`);
    params.push(v);
  }
  if (req.body?.title !== undefined) {
    const t = String(req.body.title || '').replace(/[\u0000-\u001f<>]/g, '').trim().substring(0, 60);
    if (!t) return fail(res, 400, '会话名称不能为空');
    updates.push('title = ?', 'title_named = 1');
    params.push(t);
  }
  if (!updates.length) {
    const w0 = resolveContextWindow(id);
    return ok(res, { context_effective: w0.configured, context_window: w0.limit });
  }
  params.push(id);
  db.prepare(`UPDATE ai_chats SET ${updates.join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(...params);
  // 把**你设的那个值**回读给前端（会话设定 → 模型上限 → 全局默认）。
  // 不回读的话界面显示的是「我刚输入的那个数」，和服务端算出的生效值可能不是一回事 ——
  // 他报的「改完要刷新才生效」就是这么来的。
  //
  // 注意两个字段的语义不能混：context_effective 是**你设的原值**（输入框该显示它），
  // context_window 才是拿来算百分比的分母。以前只回一个「生效值」，而那个值在撞过墙之后
  // 已经被实测天花板封顶 —— 你敲 100 万、输入框回头显示 478,320，等于把你的设置改小了。
  const w = resolveContextWindow(id);
  // 配置变更也要广播：手机端 / 另一台电脑改了模型、审批、上下文之后，
  // 这一端不该等「重进会话」才看到（主人报的「改完不实时」就是这条缺的）。
  try {
    const after = db.prepare(`SELECT c.id, c.title, c.model_row_id, c.context_limit, c.approval_mode, c.plan_mode, c.agent_mode, c.readonly, c.thinking_level, c.cwd, m.display_name AS model_name
      FROM ai_chats c LEFT JOIN ai_models m ON c.model_row_id = m.id WHERE c.id = ?`).get(id);
    if (after) {
      aibroadcast.emit({
        chat_id: id,
        evt: { t: 'config', chat_id: id, chat: after, approval_effective: effectiveApprovalMode(id) },
        from: String(req.headers['x-kh-client'] || ''),
      });
      console.log('[config-bc] 已广播 chat=' + id + ' from=' + String(req.headers['x-kh-client'] || ''));
    }
  } catch (e) { console.warn('[config-bc] 失败', e && e.message); }
  ok(res, { context_effective: w.configured, context_window: w.limit, context_source: w.source }, '会话配置已保存');
}));

// 自动获取当前模型最大上下文并填入
router.post('/chats/:id/fetch-max-context', wrap(async (req, res) => {
  const id = entityId(db, 'ai_chats', req.params.id);
  if (!Number.isInteger(id) || id < 1) return fail(res, 400, '无效的对话ID');
  const row = db.prepare(`
    SELECT c.id, c.model_row_id, m.model_id, m.max_context, p.base_url, p.api_key, p.proxy_enabled, p.proxy_host, p.proxy_port,
           p.api_style, p.full_url, p.max_tokens, p.custom
    FROM ai_chats c JOIN ai_models m ON m.id = c.model_row_id JOIN ai_providers p ON p.id = m.provider_id
    WHERE c.id = ?
  `).get(id);
  if (!row) return fail(res, 404, '对话或模型不存在');
  // 若库中已有 max_context，直接使用
  if (row.max_context && row.max_context > 0) {
    db.prepare('UPDATE ai_chats SET context_limit = ? WHERE id = ?').run(row.max_context, id);
    return ok(res, { max_context: row.max_context }, `已填入最大上下文 ${row.max_context}`);
  }
  // 尝试从上游模型列表拉（openai/anthropic/custom 各自的端点与鉴权由 protocols 决定）
  const listReq = protocols.listRequest(row);
  if (!listReq) return fail(res, 400, '该对话地址无法推导模型列表，请手动填入最大上下文');
  try {
    const { resp } = await proxylayer.fetchViaProxy(row, listReq.url, {
      method: 'GET',
      headers: listReq.headers,
      signal: AbortSignal.timeout(10000)
    });
    if (!resp.ok) {
      const t = await resp.text().catch(() => '').then(s => s.substring(0, 300));
      return fail(res, 502, `上游返回 HTTP ${resp.status}: ${t}`);
    }
    const data = await resp.json().catch(() => null);
    if (!data) return fail(res, 502, '上游返回非 JSON');
    let list = [];
    if (Array.isArray(data.data)) list = data.data;
    else if (Array.isArray(data)) list = data;
    else if (Array.isArray(data.models)) list = data.models;
    const found = list.find(x => (x.id || x.name) === row.model_id);
    const mc = found ? (found.context_length || found.max_context || found.context_window || found.max_input_tokens || found.max_tokens || found.contextLength) : null;
    const maxCtx = parseInt(mc);
    if (Number.isInteger(maxCtx) && maxCtx > 0) {
      db.prepare('UPDATE ai_models SET max_context = ? WHERE id = ?').run(maxCtx, row.model_row_id);
      db.prepare('UPDATE ai_chats SET context_limit = ? WHERE id = ?').run(maxCtx, id);
      return ok(res, { max_context: maxCtx }, `已获取并填入最大上下文 ${maxCtx}`);
    }
    return fail(res, 404, '上游未返回该模型的最大上下文，请手动填入');
  } catch (e) {
    let msg = errDetail(e);
    if (e.name === 'AbortError' || /timeout|abort/i.test(msg)) msg = '请求超时';
    return fail(res, 502, `获取失败: ${msg.substring(0, 200)}`);
  }
}));

// 任务列表只读；计划状态只能由本会话的 Plan 工具修改。
router.get('/tasks', wrap((req, res) => {
  const chatId = parseInt(req.query.chat_id);
  if (!Number.isInteger(chatId) || chatId < 1) return fail(res, 400, '无效的对话ID');
  ok(res, getTasks(chatId));
}));

router.patch('/tasks/:id', (_req, res) => fail(res, 405, '计划任务状态只能由 Agent 工具修改'));

// 显式创建空会话（前端可命名；创建后即出现在左栏，首条消息发送时复用该会话）
router.post('/chats', wrap(async (req, res) => {
  const title = String(req.body?.title || '').trim().substring(0, 60) || '新会话';
  let projectId = null;
  let remoteId = null;
  let cwd = AGENT_DEFAULT_CWD;
  const pid = parseInt(req.body?.project_id);
  if (Number.isInteger(pid) && pid > 0) {
    const project = db.prepare('SELECT id, root_path, remote_id FROM projects WHERE id = ?').get(pid);
    if (!project) return fail(res, 404, '项目不存在');
    projectId = project.id;
    if (project.remote_id) {
      // 远程项目：会话直接继承主机归属，cwd 就是远端路径（不能过 path.resolve）
      remoteId = project.remote_id;
      cwd = project.root_path;
    } else {
      cwd = path.resolve(project.root_path); // 项目会话初始 cwd = 项目根
    }
  }
  let modelRowId = parseInt(req.body?.model_row_id);
  // 手机端在项目下/自由新建会话时拿不到「当前模型」（列表页没有会话上下文），原来这里硬要一个
  // model_row_id 就直接 400 —— 表现就是「手机上新建会话点了没反应 / 弹个未指定模型」。
  // 兜底顺序：最近一条会话用的模型 → 库里第一个模型。电脑端照旧传自己的选择，行为不变。
  if (!(Number.isInteger(modelRowId) && modelRowId > 0)) {
    const recent = db.prepare('SELECT model_row_id FROM ai_chats WHERE model_row_id IS NOT NULL AND model_row_id > 0 ORDER BY updated_at DESC LIMIT 1').get();
    modelRowId = Number(recent?.model_row_id)
      || Number(db.prepare('SELECT id FROM ai_models ORDER BY id ASC LIMIT 1').get()?.id)
      || 0;
  }
  if (!(Number.isInteger(modelRowId) && modelRowId > 0)) return fail(res, 400, '未指定模型（库里还没有任何可用模型）');
  if (!db.prepare('SELECT id FROM ai_models WHERE id = ?').get(modelRowId)) return fail(res, 404, '模型不存在');
  // 不挂项目的「远端自由会话」：直接指定 remote_id，cwd 用那台机器的起始目录（没填就用家目录）
  if (!remoteId && Number.isInteger(parseInt(req.body?.remote_id)) && parseInt(req.body.remote_id) > 0) {
    const host = db.prepare('SELECT * FROM ai_remote_hosts WHERE id = ?').get(parseInt(req.body.remote_id));
    if (!host) return fail(res, 404, '远程连接不存在');
    remoteId = host.id;
    cwd = remoteUtil.posixPath(host.default_cwd || host.home || '/');
  }
  // 新会话的上下文窗口留 0 = 跟随全局默认（理由见 /chat 里那段：抄进会话行会让「按实测峰值封顶」失效）
  // plan_mode 照前端给的来（他报的「弹窗新建的会话永远不是 Plan」就是这里以前写死 0）
  const initPlan = req.body?.plan_mode ? 1 : 0;
  const r = db.prepare('INSERT INTO ai_chats (user_id, model_row_id, title, project_id, cwd, plan_mode, context_limit, remote_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(1, modelRowId, title, projectId, cwd, initPlan, 0, remoteId);
  const newId = Number(r.lastInsertRowid);
  if (String(req.body?.title || '').trim() && !['新会话', '新对话', '未命名会话'].includes(title)) {
    db.prepare('UPDATE ai_chats SET title_named = 1 WHERE id = ?').run(newId);
  }
  const chat = db.prepare('SELECT id, uuid, title, project_id, model_row_id, remote_id FROM ai_chats WHERE id = ?').get(newId);
  // 新建会话也要广播：另一端（手机/另一台电脑）的列表应该立刻多出一条
  try {
    aibroadcast.emit({
      chat_id: chat.id,
      evt: { t: 'chat_created', chat_id: chat.id, chat },
      from: String(req.headers['x-kh-client'] || ''),
    });
  } catch (e) { /* 广播失败不影响创建 */ }
  ok(res, chat);
}));

// 从此分支：只复制会话本身（到最近一轮已完成为止），不复制项目文件，
// 分支与原会话共享同一个项目/工作目录，但之后的消息、设置与撤销互不影响。
router.post('/chats/:id/branch', wrap((req, res) => {
  const id = entityId(db, 'ai_chats', req.params.id);
  if (!Number.isInteger(id) || id < 1) return fail(res, 400, '无效的对话ID');
  let r;
  try {
    r = branchChat(db, id);
  } catch (e) {
    if (e && e.status) return fail(res, e.status, e.message);
    throw e;
  }
  try {
    aibroadcast.emit({
      chat_id: r.chat.id,
      evt: { t: 'chat_created', chat_id: r.chat.id, chat: r.chat },
      from: String(req.headers['x-kh-client'] || ''),
    });
  } catch (e) { /* 广播失败不影响分支创建 */ }
  ok(res, {
    ...r.chat,
    source_chat_id: id,
    message_count: r.messages,
    parts_count: r.parts,
    task_count: r.tasks,
  }, `已创建分支「${r.chat.title}」`);
}));

/* 会话配置单读（第七十二轮）：切换会话时前端只要这一小份。
   下面 GET /chats/:id 那一坨（整段消息 + steps_json 解析）是「打开会话」用的；
   「上一条会话还在生成、切回来」那条快路径以前干脆什么都不读，于是界面留着**别条会话**的模型与开关 ——
   他报的「a 在跑，切去 _b 再切回 a，a 的模型名变成 _b 那个，下一次请求真发给它」就是这条。 */
router.get('/chats/:id/settings', wrap((req, res) => {
  const id = entityId(db, 'ai_chats', req.params.id);
  if (!Number.isInteger(id) || id < 1) return fail(res, 400, '无效的对话ID');
  const chat = db.prepare(`
    SELECT c.id, c.model_row_id, c.context_limit, c.cwd, c.plan_mode, c.approval_mode,
           c.agent_mode, c.readonly,
           c.temperature, c.frequency_penalty, c.presence_penalty, c.thinking_level, c.censored_words
    FROM ai_chats c WHERE c.id = ? AND c.user_id = ?
  `).get(id, 1);
  if (!chat) return fail(res, 404, '对话不存在');
  // 与 GET /chats/:id 同一个算法：界面显示的那份必须就是判定真正生效的那份（口径见 #225）
  chat.approval_mode = String(chat.approval_mode || '');
  chat.approval_effective = effectiveApprovalMode(id);
  // 用量也一起给：切回一条**正在生成**的会话走的是这条快路径，它不拉整段历史，
  // 右侧百分比就只能靠这里现算的那一份 —— 少给就等于让屏幕留着上一条会话的数（第七十三轮 ②）。
  if (req.query.defer_usage !== '1') chat.usage = chatContextUsage(id);
  ok(res, chat);
}));

// 载入对话（含全部消息；用户消息中的图片标记由前端渲染）
// 界面点「加载轨迹」时取单条消息的步骤：折叠掉的老消息靠它补回来（出口同样过瘦身）
// 界面那颗「上下文用量环」点开后的明细：各部分占多少、各占百分之几。
// 口径与用量环一致（下一发真正发出去的那一包），只是这里按来源拆开给用户看。
// 没有数据的那一项返回 null，界面显示「--%」，不写 0%（0 和「不知道」是两回事）。
// 界面那颗「上下文用量环」点开后的明细。
//
// 口径（2026-12-10 修）：**必须与用量环同源**。
// 之前的实现对库里所有 messages/parts 各算一遍 token —— 那里面包含已经压缩归档的回合、
// 也包含 pruner 之前的原始大输出，跟「下一发真正发出去的那一包」根本不是一件事，
// 于是出现了「工具调用 1,603,270 tok / 506%」这种单项比总量还大的账。
//
// 现在：直接取 assembleHistoryBase 的装配结果（它和用量环用的是同一份），
// 装配时按来源累加；再按「used / 估算总和」等比缩放一次，
// 保证分项加起来正好等于环上那个数字，单项百分比永远 ≤ 100%。
router.get('/chat/context/breakdown', wrap((req, res) => {
  const chatId = parseInt(req.query.chat_id);
  if (!Number.isInteger(chatId) || chatId < 1) return fail(res, 400, '无效的对话ID');
  const usage = chatContextUsage(chatId);

  let by = {};
  try { by = measureHistory(chatId).by || {}; } catch (e) { by = {}; }
  const oh = Math.max(0, Number(usage.overhead) || 0);
  const bodySum = Object.keys(by).reduce((n, k) => n + (Number(by[k]) || 0), 0);
  const est = bodySum + oh;
  const total = Number(usage.used) || 0;
  // 等比缩放到环上那个数字；两边都是估算/实测混合，比例只是让分项自洽
  const scale = est > 0 && total > 0 ? total / est : 1;
  const pick = (v) => (Number(v) > 0 ? Math.round(Number(v) * scale) : null);

  ok(res, {
    total,
    limit: usage.limit,
    basis: usage.basis,
    history_count: usage.history_count,
    parts: {
      user: pick(by.user),
      assistant: pick(by.assistant),
      tools: pick(by.tool),
      subagents: pick(by.subagent),
      summary: pick(by.summary),
      system: pick(oh),
    },
  });
}));

router.get('/chats/:id/context-usage', wrap(async (req, res) => {
  const id = entityId(db, 'ai_chats', req.params.id);
  if (!id || !db.prepare('SELECT 1 FROM ai_chats WHERE id = ? AND user_id = 1').get(id)) return fail(res, 404, '对话不存在');
  try {
    const history = await measureHistoryInBackground(id);
    ok(res, { usage: history ? chatContextUsage(id, { history }) : null });
  } catch { ok(res, { usage: null }); }
}));

router.get('/chats/:id/messages/:mid/steps', wrap((req, res) => {
  const chatId = entityId(db, 'ai_chats', req.params.id);
  const mid = parseInt(req.params.mid);
  if (!Number.isInteger(chatId) || chatId < 1 || !Number.isInteger(mid) || mid < 1) return fail(res, 400, '无效的 ID');
  const row = db.prepare('SELECT steps_json FROM ai_chat_messages WHERE id = ? AND chat_id = ?').get(mid, chatId);
  if (!row) return fail(res, 404, '消息不存在');
  let steps = [];
  try { steps = JSON.parse(row.steps_json || '[]'); } catch (e) { steps = []; }
  ok(res, { steps: Array.isArray(steps) ? steps : [] });
}));

// 快速定位条的全量轮次索引：只回每条用户消息的 id 和极短的问答片段，
// 让定位条覆盖整条历史（首屏消息只加载最近 32 条，不能只按已加载消息算）。
router.get('/chats/:id/turns', wrap((req, res) => {
  const id = entityId(db, 'ai_chats', req.params.id);
  if (!Number.isInteger(id) || id < 1) return fail(res, 400, '无效的对话ID');
  const chat = db.prepare('SELECT id FROM ai_chats WHERE id = ? AND user_id = ?').get(id, 1);
  if (!chat) return fail(res, 404, '对话不存在');
  const clip = (s, n) => {
    const t = String(s || '').replace(/\s+/g, ' ').trim();
    return t.length > n ? t.slice(0, n) + '…' : t;
  };
  const rows = db.prepare(`
    SELECT id, role, substr(COALESCE(content, ''), 1, 400) AS content
    FROM ai_chat_messages
    WHERE chat_id = ? AND role IN ('user', 'assistant') AND COALESCE(speaker, '') <> 'subagent'
    ORDER BY id ASC
  `).all(id);
  const turns = [];
  let open = null;
  for (const row of rows) {
    if (row.role === 'user') {
      if (open) turns.push({ ...open, a: '…' });
      open = { id: row.id, q: clip(row.content, 48), a: '' };
    } else if (open) {
      open.a = clip(row.content || '…', 64);
      turns.push(open);
      open = null;
    }
  }
  if (open) turns.push({ ...open, a: '…' });
  ok(res, { turns });
}));

router.get('/chats/:id', wrap((req, res) => {
  const id = entityId(db, 'ai_chats', req.params.id);
  if (!Number.isInteger(id) || id < 1) return fail(res, 400, '无效的对话ID');
  const chat = db.prepare(`
    SELECT c.id, c.uuid, c.title, c.model_row_id, c.created_at, c.updated_at, c.context_limit,
           c.project_id, c.cwd, c.plan_mode, c.remote_id, c.approval_mode, c.pinned,
           c.agent_mode, c.readonly,
           c.temperature, c.frequency_penalty, c.presence_penalty, c.search_enabled, c.search_strategy, c.thinking_level, c.censored_words,
           LENGTH(c.summary) AS summary_length, m.display_name AS model_name
    -- LEFT JOIN：模型被删掉（或「管理模型」里被取消勾选删除）后 model_row_id 会是空引用，
    -- 用内连接的话这条会话直接 404 打不开 —— 会话是用户的东西，不能因为参照表少了一行就消失。
    FROM ai_chats c LEFT JOIN ai_models m ON c.model_row_id = m.id
    WHERE c.id = ? AND c.user_id = ?
  `).get(id, 1);
  if (!chat) return fail(res, 404, '对话不存在');
  // 界面那颗开关要显示**判定真正用的**那个值（会话覆盖 || 全局），不是前端自己存的一份。
  // 之前这条 SELECT 压根没带 approval_mode，前端只能退回 localStorage → 「显示一个值、按另一个值判」就是这么来的。
  chat.approval_mode = String(chat.approval_mode || '');
  chat.approval_effective = effectiveApprovalMode(id);
  // 分页：长会话一次全量返回会让手机端解析到转圈（几百条消息 + steps_json 解出来更重）。
  //   ?limit=N        只要最近 N 条（仍按时间正序返回，界面不用自己反转）
  //   ?before=<msgId> 往前翻，取比它更早的 N 条
  // 不带 limit 时保持原样全量返回，电脑端那些调用方一行都不用改。
  const limitRaw = parseInt(req.query.limit);
  const limit = Number.isInteger(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 500) : 0;
  const before = parseInt(req.query.before) || 0;
  const historyOnly = before > 0 && limit > 0 && req.query.history_only === '1';
  const deferUsage = req.query.defer_usage === '1';
  const { messages, hasMore } = readHistoryPage(db, id, { limit, before, deferSteps: req.query.defer_steps === '1' });
  if (historyOnly) return ok(res, { messages, has_more: hasMore });
  const sig = deferUsage && historyKey(id);
  const measured = sig && histMeasureCache.get(sig);
  const usage = deferUsage ? (measured ? chatContextUsage(id, { history: measured }) : null) : chatContextUsage(id);
  ok(res, { chat, messages, has_more: hasMore, usage, tasks: getTasks(id) });
}));

// 删除对话（连同消息与任务先快照进回收站，再真删 —— 这样「恢复」才有东西可恢复）
router.delete('/chats/:id', wrap((req, res) => {
  const id = entityId(db, 'ai_chats', req.params.id);
  if (!Number.isInteger(id) || id < 1) return fail(res, 400, '无效的对话ID');
  const trashId = db.transaction(() => trashStore.trashChat(id))();
  if (!trashId) return fail(res, 404, '对话不存在');
  // 删除要广播：另一端正开着这条会话时，不通知它就还能继续往里发（然后 404）
  try {
    aibroadcast.emit({
      chat_id: id,
      evt: { t: 'chat_deleted', chat_id: id, trash_id: trashId },
      from: String(req.headers['x-kh-client'] || ''),
    });
  } catch (e) { /* 广播失败不影响删除 */ }
  ok(res, { trash_id: trashId }, '删除成功，可在回收站恢复');
}));

/* ---------- 回收站（会话 / 项目） ---------- */
router.get('/trash', wrap((req, res) => ok(res, { items: trashStore.list(), stats: trashStore.stats() })));

router.post('/trash/:id/restore', wrap((req, res) => {
  try {
    const r = trashStore.restore(req.params.id);
    if (r.already) return ok(res, r, '这一条之前已经恢复过了');
    const bits = [];
    if (r.kind === 'project') bits.push(`项目「${r.title}」及其 ${r.chats.length} 个会话`);
    else bits.push(`会话「${r.title}」`);
    if (r.messages) bits.push(`${r.messages} 条消息`);
    const tail = [
      r.modelChanged ? '原模型已被删除，已改用现存的模型' : '',
      r.remoteDropped ? '原远程连接已删除，已改为普通会话' : '',
    ].filter(Boolean);
    ok(res, r, `已恢复 ${bits.join('、')}${tail.length ? `（${tail.join('；')}）` : ''}`);
  } catch (e) {
    failErr(res, 500, '恢复失败', e);
  }
}));

router.delete('/trash/:id', wrap((req, res) => {
  try {
    trashStore.remove(req.params.id);
    ok(res, null, '已永久删除');
  } catch (e) {
    failErr(res, 404, '永久删除失败', e);
  }
}));

router.delete('/trash', wrap((req, res) => ok(res, { removed: trashStore.clear() }, '回收站已清空')));

// ---------- 敏感数据表管理 ----------
router.get('/secrets', wrap((req, res) => {
  ok(res, db.prepare('SELECT id, pattern, label, created_at FROM secrets ORDER BY id ASC').all());
}));

router.post('/secrets', wrap((req, res) => {
  const pattern = String(req.body?.pattern || '').trim();
  if (!pattern || pattern.length > 500) return fail(res, 400, '匹配规则不能为空且不超过 500 字符');
  try { new RegExp(pattern); } catch (e) { return fail(res, 400, `无效的正则表达式：${e.message}`); }
  const r = db.prepare('INSERT INTO secrets (pattern, label) VALUES (?, ?)').run(pattern, sanitizeText(req.body?.label, 100));
  secretsCache.revision = null;
  ok(res, { id: Number(r.lastInsertRowid) }, '脱敏规则已添加（对工具输出即时生效）');
}));

router.delete('/secrets/:id', wrap((req, res) => {
  const id = parseInt(req.params.id);
  if (!Number.isInteger(id) || id < 1) return fail(res, 400, '无效的ID');
  const r = db.prepare('DELETE FROM secrets WHERE id = ?').run(id);
  if (r.changes === 0) return fail(res, 404, '规则不存在');
  secretsCache.revision = null;
  ok(res, null, '已删除');
}));

// ---------- AGENTS.md 预检（新建会话/切换项目时前端调用） ----------
router.get('/agents-md', wrap((req, res) => {
  const pid = parseInt(req.query.project_id);
  let projectRoot = null;
  if (Number.isInteger(pid) && pid > 0) {
    projectRoot = db.prepare('SELECT root_path FROM projects WHERE id = ?').get(pid)?.root_path || null;
  }
  const files = collectAgentsMd(projectRoot, typeof req.query.cwd === 'string' ? req.query.cwd : '');
  ok(res, {
    files: files.map(f => ({ scope: f.scope, path: f.path, tokens: f.tokens, chars: (f.content || '').length, skipped: f.skipped || null })),
    total_tokens: files.reduce((s, f) => s + (f.tokens || 0), 0)
  });
}));

// ---------- 编辑 AGENTS.md（设置页的「全局提示词」+ 项目右键的「编辑系统提示词」） ----------
// 只认两种目标：scope=global（固定 ~/.kharness）或 project_id（库里的 root_path）。
// **绝不接受前端传目录** —— 这台服务没有鉴权，能指目录就等于能往任意路径写文件。
// 远程项目走 SFTP 读写那台机器上的那一份（与注入时读的是同一个文件）。
function agentsTargetOf(req) {
  const pid = parseInt(req.query?.project_id ?? req.body?.project_id);
  const scope = String(req.query?.scope ?? req.body?.scope ?? '').trim();
  if (Number.isInteger(pid) && pid > 0) {
    const p = db.prepare('SELECT id, name, root_path, remote_id FROM projects WHERE id = ?').get(pid);
    if (!p) return { error: '项目不存在' };
    if (!p.root_path) return { error: '这个项目还没设工作目录，没有可编辑的提示词文件' };
    const hostRow = p.remote_id ? db.prepare('SELECT * FROM ai_remote_hosts WHERE id = ?').get(p.remote_id) : null;
    if (p.remote_id && !hostRow) return { error: '这个项目挂那台连接已经不在了，先重新绑定目录' };
    return { project: p, host: hostRow || null, dir: p.root_path };
  }
  if (scope === 'global') return { global: true, dir: agentsMd.globalDir() };
  return { error: '要说清楚改哪一份：scope=global 或 project_id' };
}

function agentsShape(file, content, host) {
  return {
    path: file,
    name: path.basename(file),
    host: host ? `${host.username}@${host.host}:${host.port}` : '',
    exists: content !== null,
    content: content || '',
    bytes: Buffer.byteLength(content || '', 'utf8'),
    tokens: agentsMd.estimateTokens(content || ''),
  };
}

router.get('/agents-file', wrap(async (req, res) => {
  const t = agentsTargetOf(req);
  if (t.error) return fail(res, 400, t.error);
  if (!t.dir) return fail(res, 400, '目标目录是空的');
  if (t.host) {
    // 远程：两种名字都探一遍，取先存在的那个；都没有就按 AGENTS.md 新建
    for (const name of agentsMd.NAMES) {
      const p = remoteUtil.posixPath(`${String(t.dir).replace(/\/+$/, '')}/${name}`);
      try {
        const buf = await remoteUtil.sftp.readFile(t.host, p);
        return ok(res, agentsShape(p, buf.toString('utf8').substring(0, agentsMd.AGENTS_MD_MAX_BYTES), t.host));
      } catch (e) { /* 这份没有，试下一个名字 */ }
    }
    return ok(res, agentsShape(remoteUtil.posixPath(`${String(t.dir).replace(/\/+$/, '')}/${agentsMd.NAMES[0]}`), null, t.host));
  }
  const file = agentsMd.resolveAgentsFile(t.dir, { create: !!t.global });
  if (!file) return fail(res, 400, `概括：项目目录不在了；详情：${t.dir}`);
  const r = agentsMd.read(file);
  return ok(res, agentsShape(file, r.exists ? r.content : null, null));
}));

router.put('/agents-file', wrap(async (req, res) => {
  const t = agentsTargetOf(req);
  if (t.error) return fail(res, 400, t.error);
  const content = String(req.body?.content ?? '');
  if (Buffer.byteLength(content, 'utf8') > agentsMd.AGENTS_MD_MAX_BYTES) {
    return fail(res, 400, `概括：内容太大；详情：${Math.round(Buffer.byteLength(content, 'utf8') / 1024)}KB，上限 200KB`);
  }
  if (t.host) {
    let file = '';
    for (const name of agentsMd.NAMES) {
      const p = remoteUtil.posixPath(`${String(t.dir).replace(/\/+$/, '')}/${name}`);
      try { await remoteUtil.sftp.stat(t.host, p); file = p; break; } catch (e) { /* 不存在 */ }
    }
    if (!file) file = remoteUtil.posixPath(`${String(t.dir).replace(/\/+$/, '')}/${agentsMd.NAMES[0]}`);
    try {
      await remoteUtil.sftp.writeFile(t.host, file, content);
    } catch (e) {
      return failErr(res, 500, `远端写入失败：${file}`, e);
    }
    return ok(res, agentsShape(file, content, t.host), '已保存到远端');
  }
  const file = agentsMd.resolveAgentsFile(t.dir, { create: !!t.global });
  if (!file) return fail(res, 400, `概括：项目目录不在了；详情：${t.dir}`);
  try {
    agentsMd.write(file, content);
  } catch (e) {
    return failErr(res, 500, `写入失败：${file}`, e);
  }
  return ok(res, agentsShape(file, content, null), '已保存');
}));

// ---------- 用量统计 ----------
// 汇总：每日 token/费用 + 按模型聚合 + 总计；费用 = (prompt-cached)/1M*price_in + cached/1M*price_cache + completion/1M*price_out
router.get('/usage/summary', wrap((req, res) => {
  const days = Math.min(Math.max(parseInt(req.query.days) || 30, 1), 365);
  const prices = db.prepare('SELECT id, display_name, price_in, price_out, price_cache FROM ai_models').all();
  const priceMap = new Map(prices.map(p => [p.id, p]));
  const rows = db.prepare(`
    SELECT DATE(created_at) AS day, model_row_id,
           SUM(prompt_tokens) AS prompt, SUM(completion_tokens) AS completion,
           SUM(cached_tokens) AS cached
    FROM usage_log
    WHERE created_at >= DATETIME('now', 'localtime', ?)
    GROUP BY DATE(created_at), model_row_id
    ORDER BY day ASC
  `).all(`-${days} days`);

  const costOf = (r) => {
    const p = priceMap.get(r.model_row_id);
    if (!p) return 0;
    const cin = Number(p.price_in) || 0, cout = Number(p.price_out) || 0, cch = Number(p.price_cache) || 0;
    const cached = Math.min(r.cached, r.prompt);
    return ((r.prompt - cached) / 1e6) * cin + (cached / 1e6) * cch + (r.completion / 1e6) * cout;
  };

  const daily = new Map();
  const byModel = new Map();
  let total = { prompt: 0, completion: 0, cached: 0, cost: 0 };
  for (const r of rows) {
    const cost = costOf(r);
    const d = daily.get(r.day) || { day: r.day, prompt: 0, completion: 0, cached: 0, cost: 0 };
    d.prompt += r.prompt; d.completion += r.completion; d.cached += r.cached; d.cost += cost;
    daily.set(r.day, d);
    const m = byModel.get(r.model_row_id) || { model_row_id: r.model_row_id, name: priceMap.get(r.model_row_id)?.display_name || '(已删除模型)', prompt: 0, completion: 0, cached: 0, cost: 0, calls: 0 };
    m.prompt += r.prompt; m.completion += r.completion; m.cached += r.cached; m.cost += cost; m.calls++;
    byModel.set(r.model_row_id, m);
    total.prompt += r.prompt; total.completion += r.completion; total.cached += r.cached; total.cost += cost;
  }
  ok(res, {
    days,
    daily: [...daily.values()],
    models: [...byModel.values()].sort((a, b) => b.cost - a.cost),
    total: { ...total, cost: Math.round(total.cost * 10000) / 10000 },
    has_prices: prices.some(p => (Number(p.price_in) || 0) + (Number(p.price_out) || 0) > 0)
  });
}));

// ---------- 技能管理（自定义技能导入/删除） ----------
router.get('/skills', wrap((req, res) => {
  ok(res, listSkills().map(s => ({
    name: s.name,
    description: s.description,
    custom: !!s.custom,
    // 来源：内置 / 自定义（<数据目录>/skills）/ 外部（~/.agents/skills 等主流目录）
    source: s.source || '内置',
    source_dir: s.source_dir || '',
    entry_path: s.entry_path || s.source_dir || '',
    // 目录形态（SKILL.md + references/*.md）才有；前端据此显示「附件数」并可展开
    has_dir: !!s.dir,
    // 「包 + 子技能」结构：parent 是入口技能名，children 是它带的子技能
    parent: s.parent || '',
    children: s.children || [],
    key: s.key,
    standard: s.standard,
    diagnostics: s.diagnostics,
    body_len: s.body.length,
    body: s.body,
  })));
}));

function respondSkill(res, result, message) {
  if (result.exists) return res.status(409).json({ code: 409, message: result.error, data: { exists: true } });
  if (result.error) return fail(res, result.status || 400, result.error);
  return ok(res, result, message);
}

router.post('/skills', wrap((req, res) => {
  const args = req.body || {};
  const prepared = require('../utils/agent-skills').prepareSkillImport(args);
  if (prepared.error) return fail(res, 400, prepared.error);
  const key = prepared.name;
  const found = skillStore.execute({ action: 'get', key });
  const action = !found.error && args.overwrite === true ? 'update' : 'create';
  respondSkill(res, skillStore.execute({ ...args, action, key }), '技能已保存。');
}));
router.get('/skills/recycle', wrap((req, res) => ok(res, skillStore.recycleList())));
router.get('/skills/:name/history', wrap((req, res) => respondSkill(res,
  skillStore.execute({ action: 'history', key: req.params.name }))));
router.post('/skills/:name/rollback', wrap((req, res) => respondSkill(res,
  skillStore.execute({ action: 'rollback', key: req.params.name, revision_id: req.body?.revision_id }), '技能已恢复。')));
router.delete('/skills/:name', wrap((req, res) => respondSkill(res,
  skillStore.execute({ action: 'delete', key: req.params.name }), '技能已移入回收站。')));

// ---------- 轨迹检索（Tracing 搜索） ----------
// GET /trace/search?q=&type=all|user|assistant|tool|skill&model=&regex=0|1
// q 可空：只按分类/模型筛选；有关键词时做文本匹配（关键词或正则）
router.get('/trace/search', wrap((req, res) => {
  const q = String(req.query.q || '').trim();
  const type = String(req.query.type || 'all');
  const useRegex = req.query.regex === '1';
  const modelFilter = String(req.query.model || '').trim().toLowerCase();
  let matcher = null;
  if (q) {
    if (useRegex) {
      try { matcher = new RegExp(q, 'i'); } catch (e) { return fail(res, 400, `无效的正则表达式：${e.message}`); }
    } else {
      matcher = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    }
  }
  if (!q && type === 'all' && !modelFilter) return fail(res, 400, '请输入关键词，或选择分类/模型进行筛选');
  const rows = db.prepare(`
    SELECT msg.id, msg.chat_id, msg.role, msg.content, msg.reasoning, msg.steps_json,
           msg.model_row_id, msg.created_at, c.title, c.project_id,
           am.display_name AS model_name
    FROM ai_chat_messages msg
    JOIN ai_chats c ON c.id = msg.chat_id
    LEFT JOIN ai_models am ON msg.model_row_id = am.id
    ORDER BY msg.id DESC
    LIMIT 2000
  `).all();
  const results = [];
  const snippet = (text, m) => {
    const s = String(text || '').replace(/\s+/g, ' ');
    if (!m) return s.substring(0, 180) + (s.length > 180 ? '…' : '');
    const start = Math.max(0, (m.index || 0) - 40);
    return (start > 0 ? '…' : '') + s.substring(start, start + 180) + (start + 180 < s.length ? '…' : '');
  };
  for (const r of rows) {
    if (modelFilter && !fuzzyMatchServer(String(r.model_name || ''), modelFilter)) continue;
    let hit = null;
    if ((type === 'all' || type === 'user') && r.role === 'user') {
      const plain = r.content.replace(/\[\[img:[a-f0-9]+\]\]/g, '[图片]');
      let m = matcher ? matcher.exec(plain) : true;
      if (!m && matcher && !useRegex) {
        // 模糊回退：原查询作为普通文本做模糊匹配
        const qPlain = String(q).replace(/[.*+?^${}()|[\]\\]/g, '');
        if (qPlain && fuzzyMatchServer(plain, qPlain)) m = { index: plain.toLowerCase().indexOf(qPlain.toLowerCase().slice(0, 3)) >= 0 ? plain.toLowerCase().indexOf(qPlain.toLowerCase().slice(0, 3)) : 0 } ;
      }
      if (m) hit = { field: '用户消息', snippet: snippet(plain, m === true ? null : m) };
    }
    if (!hit && (type === 'all' || type === 'assistant') && r.role === 'assistant') {
      let m = matcher ? matcher.exec(r.content || '') : true;
      if (!m && matcher && !useRegex) {
        const qPlain = String(q).replace(/[.*+?^${}()|[\]\\]/g, '');
        if (qPlain && fuzzyMatchServer(r.content || '', qPlain)) m = { index: 0 };
      }
      if (m) hit = { field: 'AI 回复', snippet: snippet(r.content, m === true ? null : m) };
    }
    if (!hit && r.reasoning && type === 'all') {
      let m = matcher ? matcher.exec(r.reasoning) : true;
      if (!m && matcher && !useRegex) {
        const qPlain = String(q).replace(/[.*+?^${}()|[\]\\]/g, '');
        if (qPlain && fuzzyMatchServer(r.reasoning, qPlain)) m = { index: 0 };
      }
      if (m) hit = { field: '思维链', snippet: snippet(r.reasoning, m === true ? null : m) };
    }
    if (!hit && (type === 'all' || type === 'tool' || type === 'skill') && r.steps_json) {
      let steps = null;
      try { steps = JSON.parse(r.steps_json); } catch (e) { steps = null; }
      if (Array.isArray(steps)) {
        for (const st of steps) {
          if (st.type !== 'tool' && st.type !== 'result') continue;
          if (type === 'skill' && !/skill/i.test(st.name || '')) continue;
          const blob = `${st.name || ''} ${JSON.stringify(st.args || '')} ${st.output || ''} ${st.error || ''} ${st.path || ''} ${st.undone ? '[已撤销] ' + (st.undo_note || '') : ''}`;
          const m = matcher ? matcher.exec(blob) : true;
          if (m) {
            hit = { field: `工具 ${st.name || ''}`.trim(), snippet: snippet(blob, m === true ? null : m) };
            break;
          }
        }
      }
    }
    if (hit) {
      results.push({
        chat_id: r.chat_id, msg_id: r.id, title: r.title || '未命名会话', project_id: r.project_id,
        role: r.role, model_name: r.model_name || '', created_at: r.created_at,
        field: hit.field, snippet: hit.snippet
      });
      if (results.length >= 60) break;
    }
  }
  ok(res, results);
}));

// ---------- 小鲸鱼挂件（自 DSH 插件移植；纯互动挂件：无余额/计费功能，仅保存外观与互动配置） ----------

const WHALE_CONFIG_SETTING = 'whale_widget'; // 挂件配置 JSON（大小/音效/音量/气泡/避让滚动条）

function readWhaleConfig() {
  try {
    const cfg = JSON.parse((db.prepare('SELECT value FROM settings WHERE key = ?').get(WHALE_CONFIG_SETTING)?.value || '').trim() || '{}');
    return (cfg && typeof cfg === 'object' && !Array.isArray(cfg)) ? cfg : {};
  } catch (e) { return {}; }
}

// 挂件配置读取
router.get('/whale/config', wrap(async (req, res) => {
  ok(res, readWhaleConfig());
}));

// 挂件配置写入（白名单字段；大小 0.6–2.5 / 音量 0–1 / enabled 总开关在「设置 → 外观」里）
router.put('/whale/config', wrap(async (req, res) => {
  const b = req.body || {};
  const next = { ...readWhaleConfig() };
  if (typeof b.scale === 'number' && isFinite(b.scale)) next.scale = Math.min(2.5, Math.max(0.6, b.scale));
  if (typeof b.enabled === 'boolean') next.enabled = b.enabled;
  if (typeof b.sound === 'boolean') next.sound = b.sound;
  if (typeof b.vol === 'number' && isFinite(b.vol)) next.vol = Math.min(1, Math.max(0, b.vol));
  if (b.soundSet === 'duck' || b.soundSet === 'fx1') next.soundSet = b.soundSet;
  if (typeof b.bubbleOn === 'boolean') next.bubbleOn = b.bubbleOn;
  if (typeof b.scrollGapOn === 'boolean') next.scrollGapOn = b.scrollGapOn;
  if (typeof b.scrollGapPx === 'number' && isFinite(b.scrollGapPx)) next.scrollGapPx = Math.max(0, Math.round(b.scrollGapPx));
  next.updatedAt = new Date().toISOString();
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP")
    .run(WHALE_CONFIG_SETTING, JSON.stringify(next));
  ok(res, next);
}));

// ---------- 可视化 Git（工作区） ----------
function gitRun(cwd, args) {
  return new Promise((resolve) => {
    execFile('git', args, { cwd: cwd || process.cwd(), timeout: 60000, windowsHide: true }, (err, stdout, stderr) => {
      if (err) resolve({ ok: false, error: (stderr || err.message || '').trim() });
      else resolve({ ok: true, stdout: String(stdout || '').trim() });
    });
  });
}

// 远程会话的 Git 必须在那台机器上跑：本机拿 /srv/app 去 execFile('git') 只会误报「不是仓库」，
// 更糟的情况是本机恰好有个同名相对路径，把提交/推送做错了地方。
async function gitRunRemote(host, cwd, args) {
  const cmd = `git ${args.map((a) => remoteUtil.shellQuote(String(a))).join(' ')}`;
  const r = await remoteUtil.runRemoteCommand(host, cwd ? `cd ${remoteUtil.shellQuote(cwd)} && (${cmd})` : cmd, { timeoutMs: 60000 });
  if (r.error) return { ok: false, error: r.error };
  const out = String(r.output || '');
  const m = /\n?\[退出码 -?\d+\]\s*$/.exec(out);
  let body = (m ? out.slice(0, m.index) : out).trim();
  if (body === '(无输出)') body = '';
  return m ? { ok: false, error: body || m[0].trim() } : { ok: true, stdout: body };
}

/** 这一枪打在哪台机器上：请求带 chat_id 且那条会话属于远程连接 → 远端；否则维持本机行为 */
function gitAt(req, args) {
  const body = req.body || {};
  const host = body.chat_id ? remoteUtil.hostForChat(body.chat_id) : null;
  return host ? gitRunRemote(host, body.path, args) : gitRun(body.path, args);
}

router.post('/git/status', wrap(async (req, res) => {
  const st = await gitAt(req, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (!st.ok) {
    // 非 git 仓库：静默返回，前端据此隐藏 Git 功能
    return ok(res, { branch: null, branches: [], remote_branches: [], dirty: [], is_repo: false });
  }
  const br = await gitAt(req, ['branch', '--format=%(refname:short)']);
  // 远端分支单独一份：以前只列本地分支，想切到别人刚推上来的分支根本看不到，
  // 也没法「从远端建一条本地跟踪分支」—— 那是「没法用」的一大半。
  const rbr = await gitAt(req, ['branch', '-r', '--format=%(refname:short)']);
  const porcelain = await gitAt(req, ['status', '--porcelain']);
  const dirty = porcelain.stdout ? porcelain.stdout.split('\n').filter(Boolean) : [];
  // 上游与领先/落后：有 upstream 才能直接 push；没有的话 push 要带 -u，
  // 而「领先 2 落后 1」这种话不给出来，用户只能靠一次失败的 push 去猜。
  const up = await gitAt(req, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
  let ahead = 0; let behind = 0;
  if (up.ok && up.stdout) {
    const lr = await gitAt(req, ['rev-list', '--left-right', '--count', `${up.stdout}...HEAD`]);
    if (lr.ok) {
      const m = /^(\d+)\s+(\d+)$/.exec(lr.stdout);
      if (m) { behind = Number(m[1]); ahead = Number(m[2]); }
    }
  }
  ok(res, {
    is_repo: true,
    branch: st.stdout,
    branches: br.stdout ? br.stdout.split('\n').filter(Boolean) : [],
    remote_branches: (rbr.stdout ? rbr.stdout.split('\n').filter(Boolean) : [])
      .filter((b) => !/\/HEAD$/.test(b)),
    upstream: up.ok ? up.stdout : '',
    ahead,
    behind,
    dirty_count: dirty.length,
    dirty: dirty.slice(0, 200),
  });
}));

router.post('/git/checkout', wrap(async (req, res) => {
  const branch = String(req.body?.branch || '').trim();
  const create = !!req.body?.create;               // 新建分支
  const from = String(req.body?.from || '').trim(); // 远端起点（origin/xxx → 自动建跟踪分支）
  if (!branch) return fail(res, 400, '缺少分支名');
  // 切分支前先看工作区：有未提交改动时 git 会直接拒绝并抛一句英文原文，
  // 用户看到的就是「Git 操作失败」—— 这正是他说的「可能没法用」。
  // 这里先把原因说清楚，并告诉他两条出路。
  const dirty = await gitAt(req, ['status', '--porcelain']);
  const dirtyCount = dirty.ok && dirty.stdout ? dirty.stdout.split('\n').filter(Boolean).length : 0;
  if (dirtyCount) {
    return fail(res, 400, `工作区有 ${dirtyCount} 处未提交改动，切换分支会被 git 拒绝。请先「提交」，或手动 stash 后再切。`);
  }
  let args;
  if (from) args = ['checkout', '-b', branch, from];   // 从远端建本地跟踪分支
  else if (create) args = ['checkout', '-b', branch];
  else args = ['checkout', branch];
  const r = await gitAt(req, args);
  if (!r.ok) return fail(res, 400, r.error || '切换失败');
  ok(res, { branch }, from ? `已从 ${from} 建出并切到 ${branch}` : (create ? `已新建并切到 ${branch}` : `已切到 ${branch}`));
}));

// 拉取：提交并推送之前不拉一下，很容易被 non-fast-forward 拒掉（也是「没法用」的一种）
router.post('/git/pull', wrap(async (req, res) => {
  const r = await gitAt(req, ['pull', '--ff-only']);
  if (!r.ok) {
    // 本地有分叉时 --ff-only 会失败，把两条出路一并说清楚，别只丢英文原文
    return fail(res, 400, (r.error || '拉取失败') + '（若是本地已分叉，请先提交后手动 merge/rebase）');
  }
  ok(res, { output: r.stdout }, '已拉取');
}));

router.post('/git/commit', wrap(async (req, res) => {
  const message = String(req.body?.message || '').trim() || 'update';
  const add = await gitAt(req, ['add', '-A']);
  if (!add.ok) return fail(res, 400, add.error || 'git add 失败');
  // 一键提交最容易把本地数据带出去：暂存区里出现密钥库 / 日志 / 撤销快照就中止，交回用户决定
  const staged = await gitAt(req, ['diff', '--cached', '--name-only']);
  const risky = String(staged.stdout || '').split('\n').map(s => s.trim()).filter(p =>
    /(^|\/)kh\.db(-wal|-shm)?$/.test(p) || /(^|\/)\.kh-undo\//.test(p) || /\.log$/i.test(p) || /(^|\/)\.env$/.test(p)
  );
  if (risky.length) {
    await gitAt(req, ['reset', '--quiet']);
    return fail(res, 400, `已中止提交：暂存区含本地数据（${risky.slice(0, 5).join('、')}${risky.length > 5 ? ' 等' : ''}）。请先加入 .gitignore 再提交。`);
  }
  const r = await gitAt(req, ['commit', '-m', message]);
  if (!r.ok && !/nothing to commit/i.test(r.error || '')) return fail(res, 400, r.error || '提交失败');
  ok(res, { message }, r.ok ? '已提交' : '无变更可提交');
}));

router.post('/git/push', wrap(async (req, res) => {
  // 没有 upstream 的第一次推送必须带 -u，否则 git 只回一句
  // "fatal: The current branch X has no upstream branch"（英文原文，看不出该干什么）——
  // 新建分支后第一次点「推送」在这里是最常见的失败点。
  const up = await gitAt(req, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
  if (!up.ok || !up.stdout) {
    const br = await gitAt(req, ['rev-parse', '--abbrev-ref', 'HEAD']);
    const branch = br.ok ? br.stdout : '';
    if (!branch || branch === 'HEAD') return fail(res, 400, '当前不在任何分支上（detached HEAD），没法推送');
    const rem = await gitAt(req, ['remote']);
    const remote = (rem.stdout || '').split('\n').map((s) => s.trim()).filter(Boolean)[0] || 'origin';
    const r0 = await gitAt(req, ['push', '-u', remote, branch]);
    if (!r0.ok) return fail(res, 400, r0.error || '推送失败');
    return ok(res, { output: r0.stdout }, `已推送并设为跟踪 ${remote}/${branch}`);
  }
  const r = await gitAt(req, ['push']);
  if (!r.ok) return fail(res, 400, r.error || '推送失败');
  ok(res, { output: r.stdout }, '已推送');
}));

// 工作区变更预览（实验室「Git 版本预览」用）：只读，不代为提交
router.post('/git/changes', wrap(async (req, res) => {
  const st = await gitAt(req, ['status', '--porcelain=v1', '--untracked-files=all']);
  if (!st.ok) return ok(res, { is_repo: false, branch: null, files: [], stat: '' });
  const br = await gitAt(req, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const stat = await gitAt(req, ['diff', '--stat', '--', '.']);
  // 注意：gitRun 会对 stdout 整体 trim，首行行首那个「未暂存」空格会被吃掉，
  // 所以不能按固定列切，得用正则解析「状态 + 空格 + 路径」
  const files = String(st.stdout || '').split('\n').map((l) => l.replace(/\s+$/g, '')).filter(Boolean).slice(0, 300).map((l) => {
    const m = /^\s*(\S{1,2})\s+(.*)$/.exec(l);
    return m ? { status: m[1], path: m[2] } : { status: '?', path: l };
  });
  ok(res, {
    is_repo: true,
    branch: br.ok ? br.stdout : null,
    files,
    stat: stat.ok ? stat.stdout : '',
    truncated: files.length >= 300,
  });
}));

// 在资源管理器中定位（前端「在资源管理器中打开」菜单用）：只接受本机已存在的路径，不写任何东西
router.post('/reveal', wrap((req, res) => {
  const raw = String(req.body?.path || '').trim();
  if (!raw) return fail(res, 400, '请提供路径');
  const abs = path.resolve(raw);
  if (!fs.existsSync(abs)) return fail(res, 404, '路径不存在');
  const { spawn } = require('child_process');
  // 各平台的「在文件管理器里打开」不是同一句话：Windows 能选中那个文件，
  // Linux 的 xdg-open 只能开到目录（没有选中某项的通用接口），macOS 是 open -R。
  // 返回值里把「到底选中没有」说清楚，别让前端以为一律选中了。
  let file = null; let args = null; let selected = true; let note = '';
  if (process.platform === 'win32') { file = 'explorer.exe'; args = ['/select,' + abs]; }
  else if (process.platform === 'darwin') { file = 'open'; args = ['-R', abs]; }
  else {
    const dir = fs.statSync(abs).isDirectory() ? abs : path.dirname(abs);
    file = 'xdg-open'; args = [dir]; selected = false;
    note = `已打开所在目录 ${dir}（这个平台没法帮你选中文件本身）`;
  }
  try {
    spawn(file, args, { detached: true, stdio: 'ignore' }).unref();
  } catch (e) {
    return failErr(res, 500, '在文件管理器中打开失败', e);
  }
  ok(res, { path: abs, selected, note }, selected ? '已在资源管理器中选中' : '已打开所在目录');
}));

// ---------- 后台任务面板（右栏「后台」页；与 background_list 工具同一数据源、同一套会话归属） ----------
router.get('/background', wrap((req, res) => {
  const bg = require('../utils/bg');
  // chat_id 决定看哪一份：整张表所有会话共用时，A 起的 dev server 会出现在 B 的页面上（还能被 B 杀掉）
  const chatId = parseInt(req.query.chat_id) || null;
  const rows = bg.visibleFor(chatId)
    .sort((a, b) => b.startedAt - a.startedAt)
    .map((t) => ({
      id: t.id,
      pid: t.pid,
      command: t.command,
      cwd: t.cwd,
      log: t.log,
      state: t.state,
      exit: t.exitCode,
      bytes: t.bytes,
      runtime_ms: Date.now() - t.startedAt,
      tail: (t.tail || []).slice(-20).join('\n'),
    }));
  ok(res, { tasks: rows, hidden: chatId ? bg.tasks.size - rows.length : 0 });
}));

router.post('/background/kill', wrap(async (req, res) => {
  const bg = require('../utils/bg');
  const id = String(req.body?.id || '').trim();
  if (!id) return fail(res, 400, '缺少任务 id');
  const r = await bg.kill(id, parseInt(req.body?.chat_id) || null);
  if (r.error) return fail(res, 404, r.error);
  ok(res, null, r.output || '已请求终止');
}));

module.exports = router;

/* 只给测试用的内部句柄（与 routes/remote.js 的 _internal 同一惯例）。
   放出来的是这次改动里最容易被后来者无意改坏、而且全是纯逻辑（不必起真服务就能量）的几件事：
   「什么进上下文」的装配（含工具部件重放）、用量口径、窗口与压缩线、pruner、摘要输入的双端裁剪。 */
module.exports._internal = {
  assembleHistoryBase, measureHistory, chatContextUsage,
  noteLivePackage, clearLivePackage, livePackageTokens,
  buildSummaryTranscript, clipForSummary,
  resolveContextWindow, resolveCompressLine, noteCeiling, ceilingTokens, setGlobalOverhead, globalOverhead,
  addLiveOut, clearLiveOut, liveOutTokens,
  noteCeilingFromLive,
  settleContextAfterRetract, settleContextAfterShrink,
  compressThresholdPct, markBaseDirty, consumeBaseDirty, recordContextAnchor,
  anchorRealTokens, anchorBodyTokens, setContextAnchor, clearContextAnchor, outputReserveTokens,
  // 工具往返入库 + pruner（第一百一十五轮）
  appendChatPart, appendToolResultPart, loadChatParts, pruneToolParts, replayTurnParts,
  readFileWindow, READ_FILE_MAX_LINES, execTool, skillMentionsIn, cwdEntryExists, decideApproval2,
  COMPRESS_KEEP_FLOOR, COMPRESS_KEEP_TOKENS, compressKeepCount, compressChat, IMAGE_TOKEN_ESTIMATE,
  upstreamTimeoutRetryMax, isUpstreamTimeout,
  resolveThinkingVariant,
  HISTORY_MAX_MESSAGES, SUMMARY_TRANSCRIPT_CHARS, SUMMARY_PER_MSG_CHARS, SUMMARY_HEADINGS,
};
