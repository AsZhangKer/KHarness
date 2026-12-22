/**
 * 读取 AGENTS.md 和 AGENT.md，作为系统提示词中的静态项目约定。
 * 主聊天、侧栏提问、托管工作者和子智能体共用这里的路径解析与注入逻辑，
 * 设置页和项目右键菜单也通过同一组函数编辑对应文件。
 *
 * 注入顺序为先全局、后项目或当前目录，较近的文件排在后面：
 *   1. 全局：~/.kharness/AGENTS.md 或 AGENT.md，适用于本机会话；
 *   2. 项目：<项目根>/AGENTS.md 或 AGENT.md；
 *   3. 自由会话：<当前工作目录>/AGENTS.md 或 AGENT.md。
 * 远程会话只读取远端目录中的文件。
 *
 * AGENTS.md 优先于 AGENT.md，新建时使用 AGENTS.md。
 * 每次模型请求前重新读取并校验 SHA-256，修改后立即生效。单文件上限 200KB，超限时跳过并提示。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const userdir = require('./userdir');
const remoteUtil = require('./remote');

const AGENTS_MD_MAX_BYTES = 200 * 1024;
const NAMES = ['AGENTS.md', 'AGENT.md'];
const agentsMdCache = new Map(); // file -> { hash, content }

function globalDir() {
  return path.join(os.homedir(), '.kharness');
}

/** 自由会话未提供 cwd 时使用用户桌面目录，与聊天路径保持一致。 */
function defaultCwd() {
  return userdir.desktop();
}

function loadAgentsMd(file) {
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return null;
    if (st.size > AGENTS_MD_MAX_BYTES) return { content: '', skipped: `文件过大（${Math.round(st.size / 1024)}KB，上限 200KB，已跳过）` };
    const content = fs.readFileSync(file, 'utf8');
    const hash = crypto.createHash('sha256').update(content).digest('hex');
    const cached = agentsMdCache.get(file);
    if (cached && cached.hash === hash) return { ...cached, fresh: true };
    const entry = { hash, content };
    agentsMdCache.set(file, entry);
    return entry;
  } catch (e) {
    return null;
  }
}

function loadAgentsMdWithFallback(dir) {
  for (const name of NAMES) {
    const p = path.join(dir, name);
    const r = loadAgentsMd(p);
    if (r) return { file: p, data: r };
  }
  return null;
}

/** 返回目录中应编辑的 AGENTS.md 或 AGENT.md。已存在的文件优先；都不存在时返回 AGENTS.md。
 * opts.create 为 true 时允许创建目录，适用于全局配置首次初始化。项目目录缺失应作为错误报告，不自动创建。
 */
function resolveAgentsFile(dir, opts = {}) {
  const d = String(dir || '').trim();
  if (!d) return null;
  let isDir = false;
  try { isDir = fs.existsSync(d) && fs.statSync(d).isDirectory(); } catch (e) { isDir = false; }
  if (!isDir) {
    if (!opts.create) return null;
    try { fs.mkdirSync(d, { recursive: true }); } catch (e) { return null; }
  }
  for (const name of NAMES) {
    const p = path.join(d, name);
    try { if (fs.existsSync(p) && fs.statSync(p).isFile()) return p; } catch (e) { /* 当不存在 */ }
  }
  return path.join(d, NAMES[0]);
}

// 保守估算 token：中文字符按 1，其余字符按 0.3。常见 tokenizer 对中文的估算落在 0.6 到 1.2 之间，
// 这里取上限，避免低估上下文占用后触发上游超限。
function estimateTokens(text) {
  const s = String(text || '');
  const cjk = (s.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) || []).length;
  return Math.ceil(cjk * 1 + (s.length - cjk) * 0.3);
}

/** 返回本机会话适用的 AGENTS.md：全局配置，加上项目根或当前工作目录中的配置。
 * 两份都存在时一起注入，较近的文件排在后面。
 */
function collect(projectRoot, cwd) {
  const gDir = globalDir();
  const scopedDir = projectRoot ? projectRoot : (cwd || defaultCwd());
  const files = [];
  const g = loadAgentsMdWithFallback(gDir);
  if (g) files.push({ scope: '全局', path: g.file, ...g.data, tokens: estimateTokens(g.data.content) });
  const s = loadAgentsMdWithFallback(scopedDir);
  if (s && s.file !== (g ? g.file : null)) {
    files.push({ scope: projectRoot ? '项目' : '目录', path: s.file, ...s.data, tokens: estimateTokens(s.data.content) });
  }
  return files;
}

/** 读取远程会话目录中的配置，不注入本机全局配置。 */
async function collectRemote(hostRow, projectRoot, cwd) {
  const base = projectRoot || cwd;
  if (!base) return [];
  const out = [];
  for (const name of NAMES) {
    const p = remoteUtil.posixPath(`${String(base).replace(/\/+$/, '')}/${name}`);
    try {
      const buf = await remoteUtil.sftp.readFile(hostRow, p);
      const content = buf.toString('utf8').substring(0, AGENTS_MD_MAX_BYTES);
      out.push({
        scope: projectRoot ? '远端项目' : '远端目录', path: p, content,
        hash: crypto.createHash('sha256').update(content).digest('hex'),
        tokens: estimateTokens(content),
      });
      break;   // AGENTS.md 优先，命中就不看别名
    } catch (e) { /* 远端没有这份文件，试下一个名字 */ }
  }
  return out;
}

/* 提示词占位符。注入系统提示词时替换为当前值：
     {cwd}   完整绝对工作目录
     {time}  hh:mm:ss
     {date}  yyyy/mm/dd
     {os}    当前系统（平台、架构和内核版本）
   替换只发生在注入阶段，磁盘文件保持原文。不要在 read/write 阶段改写，否则原文会被固定为当时的路径和时间。
   支持以上四个键，不实现通用模板语法。需要字面量 {cwd} 时写成 {{cwd}}。 */
const VAR_KEYS = ['cwd', 'time', 'date', 'os'];

const pad2 = (n) => String(n).padStart(2, '0');

/** 返回用于 {os} 的平台名称。未知平台直接使用 process.platform。 */
function osLabel() {
  const p = process.platform;
  const arch = process.arch;
  const base = p === 'win32' ? 'Windows' : p === 'darwin' ? 'macOS' : p === 'linux' ? 'Linux' : p;
  // Windows 和 Linux 都附带内核版本，便于模型判断可用命令和系统特性。
  let rel = '';
  try { rel = String(os.release() || '').trim(); } catch (e) { rel = ''; }
  return `${base}（${p}${rel ? ' · ' + rel : ''} · ${arch}）`;
}

/** 这一次注入的变量快照（时间取调用当刻，所以每一轮都是新的） */
function promptVars(cwd, now = new Date()) {
  return {
    cwd: String(cwd || ''),
    time: `${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}`,
    date: `${now.getFullYear()}/${pad2(now.getMonth() + 1)}/${pad2(now.getDate())}`,
    os: osLabel(),
  };
}

/** 展开 AGENTS.md 中的 cwd、time、date、os 占位符。
 * 先保护双层花括号转义，再替换白名单键。未知键保持原样；值缺失时也保留占位符，避免写入空路径。
 */
function renderVars(text, vars) {
  const s = String(text == null ? '' : text);
  if (!s || s.indexOf('{') === -1) return s;
  const v = vars || {};
  const sentinel = '\u0000KHESC';
  let out = s.replace(/\{\{(cwd|time|date|os)\}\}/g, (_m, k) => `${sentinel}${k}\u0000`);
  out = out.replace(/\{(cwd|time|date|os)\}/g, (m, k) => {
    const val = v[k];
    return (val === undefined || val === null || val === '') ? m : String(val);
  });
  return out.replace(new RegExp(`${sentinel}(cwd|time|date|os)\u0000`, 'g'), (_m, k) => `{${k}}`);
}

/** 将收集到的文件拼成系统提示词片段，没有可用文件时返回空串。
 * vars 需包含当前会话的 cwd，否则 {cwd} 不会被展开。
 */
function promptBlock(files, vars) {
  const usable = (files || []).filter((f) => f && f.content);
  if (!usable.length) return '';
  const v = vars || {};
  const lines = ['[长期记忆：以下内容来自 AGENTS.md 文件（全局配置 + 项目/目录配置，就近覆盖），是项目背景、编码规范与业务约定，必须遵守]'];
  for (const f of usable) lines.push(`<<AGENTS.md：${f.scope}（${f.path}）>>\n${renderVars(f.content, v)}`);
  return lines.join('\n');
}

/** 读取提示词文件。文件不存在时返回空内容，供编辑器新建。 */
function read(file) {
  let exists = false;
  try { exists = fs.existsSync(file) && fs.statSync(file).isFile(); } catch (e) { exists = false; }
  if (!exists) return { exists: false, content: '', bytes: 0 };
  try {
    const content = fs.readFileSync(file, 'utf8');
    return { exists: true, content, bytes: Buffer.byteLength(content, 'utf8') };
  } catch (e) {
    return { exists: true, content: '', bytes: 0 };   // 存在但读不动：让界面开着，保存时会真报错
  }
}

/** 原子写入：先写临时文件，再重命名替换，避免读取到未完成的内容。 */
function write(file, content) {
  const text = String(content == null ? '' : content);
  if (Buffer.byteLength(text, 'utf8') > AGENTS_MD_MAX_BYTES) {
    throw new Error(`内容 ${Math.round(Buffer.byteLength(text, 'utf8') / 1024)}KB，超过 200KB 上限`);
  }
  const tmp = `${file}.kh-tmp`;
  fs.writeFileSync(tmp, text, 'utf8');
  try {
    fs.renameSync(tmp, file);
  } catch (e) {
    // 跨设备 rename 只会回一个笼统的 Failure：退化成覆盖写，别把整件事判死
    try { fs.copyFileSync(tmp, file); fs.unlinkSync(tmp); } catch (e2) { throw new Error(`写入失败：${e2.message || e2}`); }
  }
  agentsMdCache.delete(file);   // 缓存按哈希判新，删掉让下一次必读新内容
  return { bytes: Buffer.byteLength(text, 'utf8'), tokens: estimateTokens(text) };
}

/* 全局系统提示词的出厂模板：{date} / {time} / {os} / {cwd} 是注入时展开的占位符。
   只有文件不存在或内容为空白时才写入，已有内容一个字都不动。 */
const GLOBAL_DEFAULT_CONTENT = `使用用户的语言。
现在是 {date}, {time}, 你在{os}上, 工作目录为 {cwd} .

- 任何要安装的依赖/软件，先 ask_user 说明「装什么、为什么要、多大体积、装到哪」，等用户回答再动手。
- 搜索别只用 web_fetch：需要实时信息用搜索工具；需要看页面正文或手动操作，用内嵌浏览器。
- 任务失败要讲清原因；遇到不可抗力或需要用户亲手操作的地方，认真汇报步骤，别糊弄过去。
- 回答少用术语、多说白话，可以贴近用户的语言风格，但别失了助手身份与分寸。
- skills存放在 ~/.agents/skills/ 下
- 要搜东西时不要仅用 web_fetch，可用内嵌浏览器配合搜索工具一起用。
`;

/** 启动时调用：全局 AGENTS.md 不存在或为空就自动写入出厂模板 */
function ensureGlobalDefaultAt(dir) {
  try {
    const d = String(dir || '').trim();
    if (!d) return { written: false };
    fs.mkdirSync(d, { recursive: true });
    const file = resolveAgentsFile(d, { create: true });
    if (!file) return { written: false };
    const cur = read(file);
    if (cur.exists && String(cur.content || '').trim()) return { written: false, file };
    write(file, GLOBAL_DEFAULT_CONTENT);
    return { written: true, file };
  } catch (e) {
    return { written: false, error: String((e && e.message) || e) };
  }
}

function ensureGlobalDefault() {
  return ensureGlobalDefaultAt(globalDir());
}

module.exports = {
  AGENTS_MD_MAX_BYTES, NAMES, globalDir, defaultCwd,
  loadAgentsMd, loadAgentsMdWithFallback, resolveAgentsFile, estimateTokens,
  collect, collectRemote, promptBlock, read, write,
  VAR_KEYS, promptVars, renderVars, osLabel,
  GLOBAL_DEFAULT_CONTENT, ensureGlobalDefaultAt, ensureGlobalDefault,
};
