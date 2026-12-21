// MCP 客户端层：把外部 MCP server 的能力并进 toolgate，让 Agent 像用内置工具一样用它们。
//
// 为什么这么切：MCP.md 讲的是一个通用 Client + Registry + 权限中间件；KHarness 已经有
// toolgate 这条工具总线（注册表 / 开关 / schema / 提示词 / 分发），所以这里只做「协议 + 连接」，
// 工具一旦 discover 出来就 register 进 toolgate，其余链路（原生 function calling、文本协议回退、
// 审批、用量统计、设置页卡片）全部白拿，不另起一套。
//
// 两种 transport：
//   stdio —— 换行分帧的 JSON-RPC 2.0（MCP 标准），子进程随 server 起，退出时杀整棵进程树
//   http  —— Streamable HTTP：POST 到 url，响应可能是 application/json 也可能是 SSE，都要吃下
// 老的 HTTP+SSE 双端点 transport（2024-11-05）暂未实现；要用就走 stdio 或 npx 的 mcp-proxy。
const { spawn, execFile } = require('child_process');
const readline = require('readline');
const { URL } = require('url');
const { db } = require('../database');
const toolgate = require('./toolgate');
const { inlineImage } = require('./shotfeed');
const { MAX_IMAGES_PER_REQUEST } = require('./protocols');

const PROTOCOL_VERSION = '2025-06-18';
const CLIENT_INFO = { name: 'KHarness', version: '1.0.0' };
/* 超时：20 秒对 npx 起步的 server 太短。
 * chrome-devtools-mcp 这类第一次跑要 `npx -y` 现场拉包（几十 MB），
 * 冷启动动辄 60~120 秒 —— 20 秒一到就报「连接失败」，用户看到的就是「重连发现 0 个工具」。
 * 现在分两段给：握手（要等包下载完并起进程）给 120 秒，列工具给 30 秒。 */
const INIT_TIMEOUT_MS = 120000;
const LIST_TIMEOUT_MS = 30000;
const CALL_TIMEOUT_MS = 120000;
const RESULT_CAP = 24000;          // 单个工具结果回喂模型的字符上限
const ERR_CAP = 400;

/** id -> 连接实例：{ row, child, rl, pending, nextId, tools, status, error, sessionId } */
const live = new Map();

function ensureTable() {
  db.prepare(`CREATE TABLE IF NOT EXISTS ai_mcp_servers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    transport TEXT NOT NULL DEFAULT 'stdio',
    command TEXT DEFAULT '',
    args TEXT DEFAULT '[]',
    url TEXT DEFAULT '',
    env TEXT DEFAULT '{}',
    cwd TEXT DEFAULT '',
    headers TEXT DEFAULT '{}',
    enabled INTEGER NOT NULL DEFAULT 0,
    status TEXT DEFAULT 'off',
    last_error TEXT DEFAULT '',
    tools TEXT DEFAULT '[]',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`).run();
}

function rows() {
  ensureTable();
  return db.prepare('SELECT * FROM ai_mcp_servers ORDER BY id ASC').all();
}

function rowOf(id) {
  ensureTable();
  return db.prepare('SELECT * FROM ai_mcp_servers WHERE id = ?').get(Number(id)) || null;
}

function parseJson(text, fallback) {
  try { const v = JSON.parse(String(text ?? '')); return v ?? fallback; } catch (e) { return fallback; }
}

/* ---------------- JSON-RPC ---------------- */

function send(s, msg) {
  if (s.transport === 'http') return httpPost(s, msg);
  if (!s.child || !s.child.stdin || s.child.stdin.destroyed) return Promise.reject(new Error('MCP 子进程已退出'));
  return new Promise((res, rej) => {
    try { s.child.stdin.write(JSON.stringify(msg) + '\n', () => res()); } catch (e) { rej(e); }
  });
}

function request(s, method, params, timeoutMs) {
  const id = s.nextId++;
  const msg = { jsonrpc: '2.0', id, method, params };
  // HTTP 是请求-响应成对的，不需要 pending 表；stdio 才要按 id 等异帧回来
  if (s.transport === 'http') {
    return Promise.race([
      httpPost(s, msg).then((env) => {
        if (!env) return null;
        if (env.error) throw new Error(`${method}: ${env.error.message || JSON.stringify(env.error).slice(0, ERR_CAP)}`);
        return env.result;
      }),
      new Promise((_, rej) => setTimeout(() => rej(new Error(`${method} 超时 ${Math.round(timeoutMs / 1000)}s`)), timeoutMs)),
    ]);
  }
  const p = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      s.pending.delete(id);
      reject(new Error(`${method} 超时 ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);
    s.pending.set(id, { resolve, reject, timer, method });
  });
  send(s, msg).catch((e) => {
    const w = s.pending.get(id);
    if (w) { clearTimeout(w.timer); s.pending.delete(id); w.reject(e); }
  });
  return p;
}

function notify(s, method, params) {
  return send(s, { jsonrpc: '2.0', method, params }).catch(() => {});
}

/** 子进程吐出的一行：按 id 找回挂起的请求；通知和未知 id 直接丢 */
function onMessage(s, raw) {
  const line = String(raw || '').trim();
  if (!line) return;
  let msg;
  try { msg = JSON.parse(line); } catch (e) { return; }        // 有些 server 会往 stdout 打日志，忽略
  if (msg.id === undefined || msg.id === null) return;
  const w = s.pending.get(msg.id);
  if (!w) return;
  clearTimeout(w.timer);
  s.pending.delete(msg.id);
  if (msg.error) w.reject(new Error(`${w.method}: ${msg.error.message || JSON.stringify(msg.error).slice(0, ERR_CAP)}`));
  else w.resolve(msg.result);
}

/* ---------------- transport ---------------- */

/** Windows 上 npx / *.cmd 不能直接 spawn（ENOENT），得套一层 cmd */
function resolveSpawn(command, args) {
  const cmd = String(command || '').trim();
  const needsShell = /\b(npx|npm|yarn|pnpm|node\.cmd)$/i.test(cmd) || /\.cmd$/i.test(cmd) || /\.bat$/i.test(cmd);
  if (process.platform === 'win32' && needsShell) {
    return { file: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', cmd, ...args] };
  }
  return { file: cmd, args };
}

function spawnStdio(row) {
  const args = parseJson(row.args, []);
  const env = parseJson(row.env, {});
  const { file, args: argv } = resolveSpawn(row.command, Array.isArray(args) ? args.map(String) : []);
  const child = spawn(file, argv, {
    cwd: row.cwd || undefined,
    env: { ...process.env, ...(env && typeof env === 'object' ? env : {}) },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  return child;
}

async function httpPost(s, msg) {
  const { fetch } = require('undici');
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    ...(s.headers || {}),
  };
  if (s.sessionId) headers['mcp-session-id'] = s.sessionId;
  const isNotification = msg.id === undefined;
  const res = await fetch(s.row.url, {
    method: 'POST',
    headers,
    body: JSON.stringify(msg),
    signal: isNotification ? undefined : AbortSignal.timeout(CALL_TIMEOUT_MS),
  });
  const sid = res.headers.get('mcp-session-id');
  if (sid) s.sessionId = sid;
  if (!res.ok) throw new Error(`HTTP ${res.status} ${String(res.statusText || '').slice(0, 120)}`);
  if (isNotification) return null;
  const ctype = String(res.headers.get('content-type') || '');
  if (!ctype.includes('text/event-stream')) return (await res.json());
  // SSE：把所有 data: 行收下来，找带本请求 id 的那条
  const text = await res.text();
  for (const block of text.split(/\r?\n\r?\n/)) {
    const dataLine = block.split(/\r?\n/).find((l) => l.startsWith('data:'));
    if (!dataLine) continue;
    let payload;
    try { payload = JSON.parse(dataLine.slice(5).trim()); } catch (e) { continue; }
    if (payload && String(payload.id) === String(msg.id)) return payload;
  }
  throw new Error('SSE 响应里没有匹配的响应帧');
}

/* ---------------- 命名与注册 ---------------- */

/** MCP server 名 → 工具名前缀。上游 function calling 只收 [A-Za-z0-9_-]，且总长 ≤64 */
function slug(text, fallback) {
  const s = String(text || fallback || 'server').trim()
    .replace(/[^A-Za-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return (s || fallback || 'server').slice(0, 20);
}

function toolNameFor(prefix, mcpToolName, taken) {
  const tail = String(mcpToolName || 'tool').replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 40);
  let name = `mcp__${prefix}__${tail}`;
  // 与别的 server 撞名时补 id，保证注册表里的键唯一
  for (let i = 2; taken.has(name) && i < 50; i++) name = `mcp__${prefix}__${tail}_${i}`;
  if (name.length > 64) name = name.slice(0, 64);
  return name;
}

/**
 * 把 MCP 的 inputSchema 整理成能直接塞给上游的 parameters。
 * 只去 `$schema`：不少实现会带 draft-07 的地址，而 OpenAI/Anthropic 的参数校验器对未知关键字
 * 宽严不一（实测有直接报 400 的），去掉不影响语义。
 */
function cleanSchema(raw) {
  const s = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
  const out = {};
  for (const [k, v] of Object.entries(s)) if (k !== '$schema') out[k] = v;
  if (out.type !== 'object') {
    // 少数 server 给的是无类型/联合类型；上游要求 object，包一层
    return { type: 'object', properties: out.properties && typeof out.properties === 'object' ? out.properties : {}, required: Array.isArray(out.required) ? out.required : [] };
  }
  return out;
}

/** 把 tools/list 的结果并进 toolgate；先摘掉该 server 上一次注册的工具 */
function syncTools(s, list) {
  toolgate.unregister(s.toolNames || []);
  const prefix = slug(s.row.name, `s${s.row.id}`);
  const taken = new Set(toolgate.order);
  const names = [];
  const defs = {};
  for (const t of list || []) {
    if (!t || !t.name) continue;
    const name = toolNameFor(prefix, t.name, taken);
    taken.add(name);
    names.push(name);
    defs[name] = {
      kind: 'mcp',
      provider: s.row.name,
      category: 'MCP',
      label: (t.annotations && t.annotations.title) || t.name,
      source: `MCP server「${s.row.name}」`,
      doc: '—',
      cost: '取决于该 MCP server',
      description: String(t.description || `${t.name}（MCP 工具，无描述）`),
      // MCP 的 inputSchema 本来就是 JSON Schema，原样交给上游（只剔掉 $schema）
      nativeSchema: cleanSchema(t.inputSchema),
      rawInputSchema: t.inputSchema || null,
      params: {},
      annotations: t.annotations || null,
      mcp: true,
      mcpServerId: s.row.id,
      mcpToolName: t.name,
      testArg: Object.keys(((t.inputSchema || {}).properties) || {})[0] || '',
      // 第三方能力默认关，要用户在设置里显开；只读工具也一样，别偷偷挂上去
      defaultOn: false,
      run: (args, ctx) => callTool(s.row.id, t.name, args, ctx),
    };
  }
  if (Object.keys(defs).length) toolgate.register(defs);
  s.toolNames = names;
  return names;
}

/* ---------------- 结果整形 ---------------- */

function capText(s) {
  const t = String(s ?? '');
  return t.length > RESULT_CAP ? t.slice(0, RESULT_CAP) + `\n…（已截断，共 ${t.length} 字符）` : t;
}

/** 文本和内嵌图片分开走，二进制数据不拼进工具正文或错误日志。 */
function flattenResult(result, images) {
  const parts = Array.isArray(result && result.content) ? result.content : [];
  const lines = [];
  for (const p of parts) {
    if (!p || typeof p !== 'object') { lines.push(String(p)); continue; }
    if (p.type === 'text') { lines.push(String(p.text ?? '')); continue; }
    const resource = p.type === 'resource' ? p.resource || {} : null;
    if (p.type === 'image' || (resource && /^image\//i.test(String(resource.mimeType || '')))) {
      // EmbeddedResource can carry bytes too; never open or fetch its URI.
      if (!images) lines.push('[图片未回喂] 当前调用仅显示文本');
      else if (images.length >= MAX_IMAGES_PER_REQUEST) lines.push(`[图片未回喂] 一次工具结果最多带 ${MAX_IMAGES_PER_REQUEST} 张图`);
      else {
        const image = inlineImage(resource ? resource.blob : p.data, resource ? resource.mimeType : p.mimeType);
        if (image.dataUrl) images.push(image.dataUrl);
        else lines.push(`[图片未回喂] ${image.note}`);
      }
      continue;
    }
    if (p.type === 'audio') { lines.push('[音频未回喂]'); continue; }
    if (resource) {
      lines.push(String(resource.text ?? `[资源 ${resource.uri || ''} 非文本]`));
      continue;
    }
    if (p.type === 'resource_link') { lines.push(`[资源 ${p.uri || p.name || ''}]`); continue; }
    lines.push(JSON.stringify(p));
  }
  // 很多 server 会同时回 text 和 structuredContent（同一份内容两种表示），
  // 两份都给模型就是白烧 token —— 有文本就只给文本。
  if (!lines.length && !images?.length && result && result.structuredContent !== undefined) lines.push(JSON.stringify(result.structuredContent));
  if (!lines.length && !images?.length && result && result.output !== undefined) lines.push(typeof result.output === 'string' ? result.output : JSON.stringify(result.output));
  return capText(lines.join('\n').trim());
}

/* ---------------- 连接生命周期 ---------------- */

function setStatus(row, status, error) {
  ensureTable();
  db.prepare("UPDATE ai_mcp_servers SET status = ?, last_error = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?")
    .run(status, String(error || '').slice(0, 800), row.id);
}

async function connect(row, { spawnProcess = spawnStdio } = {}) {
  // 校验先于替换：配置信息不全时不要拆掉一条还在工作的连接。
  const transport = String(row.transport || 'stdio');
  if (transport === 'stdio' && !String(row.command || '').trim()) throw new Error('stdio 方式必须填 command');
  if (transport === 'http' && !/^https?:\/\//i.test(String(row.url || ''))) throw new Error('http 方式必须填 http(s) 地址');
  if (!['stdio', 'http'].includes(transport)) throw new Error(`不支持的 transport：${transport}（可选 stdio / http）`);
  disconnect(row.id, { keepTools: false });
  const s = {
    row, transport, pending: new Map(), nextId: 1, toolNames: [],
    status: 'connecting', error: '', sessionId: '', headers: parseJson(row.headers, {}) || {},
    child: null, rl: null, stderrTail: '',
  };
  if (transport === 'stdio') {
    try { s.child = spawnProcess(row); }
    catch (e) {
      if (db.open) setStatus(row, 'error', e.message);
      throw e;
    }
    s.rl = readline.createInterface({ input: s.child.stdout });
    s.rl.on('line', (line) => onMessage(s, line));
    s.child.stderr.on('data', (b) => { s.stderrTail = (s.stderrTail + String(b)).slice(-2000); });
    const childStopped = (status, why) => {
      // 删除、重连或退出后，旧进程的迟到事件不能再修改库或移除新连接。
      if (live.get(row.id) !== s) return;
      for (const w of s.pending.values()) { clearTimeout(w.timer); w.reject(new Error(why)); }
      s.pending.clear();
      disconnect(row.id);
      if (db.open) setStatus(row, status, why);
    };
    s.child.on('exit', (code, sig) => childStopped('dead',
      `MCP 子进程退出 code=${code} signal=${sig}${s.stderrTail ? ' | ' + s.stderrTail.slice(-260) : ''}`));
    s.child.on('error', (e) => childStopped('error', e.message));
  }

  let listed;
  let info;
  // 先挂进 live，握手失败时 disconnect 才找得到它、能把子进程收干净
  live.set(row.id, s);
  try {
    info = await request(s, 'initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: CLIENT_INFO,
    }, INIT_TIMEOUT_MS);
    if (live.get(row.id) !== s) throw new Error('连接已关闭或替换');
    await notify(s, 'notifications/initialized', {});
    if (live.get(row.id) !== s) throw new Error('连接已关闭或替换');
    listed = await request(s, 'tools/list', {}, LIST_TIMEOUT_MS);
  } catch (e) {
    // 握手失败：先把原因落到库里（设置页要靠 status + last_error 显示红字），再断开收子进程。
    // 一定要把子进程的 stderr 尾巴带上 —— 「0 个工具」最常见的原因是 npx 拉包失败/版本不存在/
    // 端口被占，而这些只会打在 stderr 里，只报一句「超时」等于让用户自己猜。
    const base = String((e && e.message) || e).slice(0, 300);
    const tail = s.stderrTail ? ` | stderr: ${s.stderrTail.replace(/\s+/g, ' ').slice(-400)}` : '';
    const why = (base + tail).slice(0, 700);
    if (live.get(row.id) === s) {
      disconnect(row.id);
      try { if (db.open) setStatus(row, 'error', why); } catch { /* 保留原始握手错误 */ }
    }
    throw new Error(why);
  }
  if (live.get(row.id) !== s || !db.open) throw new Error('MCP 连接已关闭或替换');
  s.serverInfo = info && info.serverInfo ? info.serverInfo : null;
  const rawTools = (listed && listed.tools) || [];
  const names = syncTools(s, rawTools);
  // live.set 已在握手前做过（见上），这里只把状态改成可用
  s.status = 'live';
  ensureTable();
  /* 连上了但一个工具都没有：这是「发现 0 个工具」的另一半原因（握手是成功的）。
   * 把 server 自报的名字/版本、原始返回的键都记下来，否则设置页只会显示一个 0，
   * 用户无从判断是对面没注册工具、还是我们把结果丢了。 */
  const zeroHint = rawTools.length ? '' : `连上了（${s.serverInfo ? `${s.serverInfo.name || '?'} ${s.serverInfo.version || ''}`.trim() : '未自报名称'}），但 tools/list 返回 0 个工具；原始返回键：${listed && typeof listed === 'object' ? (Object.keys(listed).join(',') || '空对象') : String(listed).slice(0, 80)}`;
  db.prepare("UPDATE ai_mcp_servers SET status = 'live', last_error = ?, tools = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?")
    .run(zeroHint, JSON.stringify(rawTools.map(t => ({ name: t.name, title: (t.annotations || {}).title || '', desc: String(t.description || '').slice(0, 200), read_only: !!(t.annotations && t.annotations.readOnlyHint), destructive: !!(t.annotations && t.annotations.destructiveHint) }))), row.id);
  return { tools: names, serverInfo: s.serverInfo };
}

function disconnect(id, opts = {}) {
  const s = live.get(Number(id));
  if (!s) return;
  live.delete(Number(id));
  if (!opts.keepTools) { toolgate.unregister(s.toolNames); s.toolNames = []; }
  if (s.rl) { try { s.rl.close(); } catch (e) { /* 忽略 */ } s.rl = null; }
  if (s.child && !s.child.killed) {
    const pid = s.child.pid;
    // 先收整棵树，不能先杀 npx 根进程再查它的子进程。
    if (process.platform === 'win32' && pid && s.child.exitCode == null && s.child.signalCode == null) {
      const args = ['/PID', String(pid), '/T', '/F'];
      const settings = { windowsHide: true, timeout: 8000 };
      if (opts.shutdown) {
        try { require('node:child_process').execFileSync('taskkill', args, { ...settings, stdio: 'ignore' }); }
        catch { try { s.child.kill(); } catch { /* 已退出 */ } }
      } else {
        const child = s.child;
        execFile('taskkill', args, settings, (error) => { if (error) { try { child.kill(); } catch { /* 已退出 */ } } });
      }
    } else { try { s.child.kill(); } catch { /* 已退出 */ } }
    s.child = null;
  }
  for (const w of s.pending.values()) { clearTimeout(w.timer); w.reject(new Error('MCP 连接已关闭')); }
  s.pending.clear();
}

async function callTool(id, mcpToolName, args, ctx = {}) {
  let s = live.get(Number(id));
  if (!s || s.status !== 'live') {
    /* 掉线先自愈一次：MCP server 是独立子进程，它会因为 npx 更新、内存、自己崩而退出，
     * 那时用户看到的永远是「当前没连上，去设置里重连」—— 每次都要人工点一下。
     * 这里先按库里的配置重连一次，成功了就继续执行；失败才把真实原因报出去。 */
    const row = rowOf(id);
    if (row && row.enabled) {
      try {
        await connect(row);
        s = live.get(Number(id));
      } catch (e) {
        return { error: `MCP server「${row.name}」重连失败：${String((e && e.message) || e).slice(0, 400)}` };
      }
    } else {
      return { error: `MCP server「${row ? row.name : id}」当前没连上。到设置 → MCP 服务器里重连，或让它在启动时自动连接。` };
    }
  }
  if (!s || s.status !== 'live') {
    return { error: `MCP server「${rowOf(id)?.name || id}」重连后仍不可用，请到设置 → MCP 服务器里查看状态与错误。` };
  }
  try {
    const result = await request(s, 'tools/call', { name: mcpToolName, arguments: args && typeof args === 'object' ? args : {} }, CALL_TIMEOUT_MS);
    if (result && result.isError) {
      return { error: `MCP 工具 ${mcpToolName} 执行失败：${flattenResult(result) || '未给出原因'}` };
    }
    const images = ctx.testRun ? undefined : [];
    const text = flattenResult(result, images);
    if (images?.length) return { output: text || `工具返回 ${images.length} 张图片`, image_data_urls: images };
    return { output: text || '(该工具没有返回内容)' };
  } catch (e) {
    return { error: `调用 MCP 工具 ${mcpToolName} 失败：${String((e && e.message) || e).slice(0, 400)}` };
  }
}

/** 服务启动时把所有 enabled 的 server 拉起来；单个失败不影响其它，也不阻塞启动 */
async function connectAll() {
  ensureTable();
  const list = rows().filter((r) => r.enabled);
  const out = [];
  for (const r of list) {
    try { out.push({ id: r.id, name: r.name, ...(await connect(r)) }); } catch (e) {
      // connect 自己处理状态；这里的旧错误不能覆写用户刚建立的新连接。
      out.push({ id: r.id, name: r.name, error: String((e && e.message) || e).slice(0, 300) });
    }
  }
  return out;
}

/**
 * 解析用户粘贴的 MCP 配置 JSON，返回 [{ name, body }]（body 直接喂 create/update）。
 *
 * 兼容这几种写法（用户从各客户端复制过来的都该能用）：
 *   {"mcpServers": {"argus": {"command": "...", "args": ["--mcp"]}}}
 *   {"argus": {"command": "..."}}                       // 没有外层包装
 *   [{"name": "argus", "command": "..."}]               // 数组 + name 字段
 * 每条支持 command/args/env/cwd（stdio）或 url/headers/type|transport（http）。
 * 名字非法（空、重复、超长）一律明确报错，不静默改名。
 */
function parseImportJson(text) {
  const src = String(text || '').trim();
  if (!src) return { error: '内容为空：请粘贴 {\"mcpServers\": { ... }} 形式的 JSON' };
  let obj;
  try { obj = JSON.parse(src); } catch (e) {
    return { error: 'JSON 解析失败：' + String((e && e.message) || e) };
  }
  let entries = [];
  if (Array.isArray(obj)) {
    for (const it of obj) {
      if (!it || typeof it !== 'object') continue;
      const name = String(it.name || it.id || '').trim();
      if (!name) return { error: '数组写法里每一项都要有 name 字段' };
      entries.push([name, it]);
    }
  } else if (obj && typeof obj === 'object') {
    const inner = obj.mcpServers || obj.servers;
    const map = (inner && typeof inner === 'object' && !Array.isArray(inner)) ? inner : obj;
    for (const [name, it] of Object.entries(map)) {
      if (name === 'mcpServers' || name === 'servers') continue;
      if (!it || typeof it !== 'object' || Array.isArray(it)) continue;
      entries.push([String(name).trim(), it]);
    }
  }
  if (!entries.length) return { error: '里面没有找到任何 server 条目（应为 {"mcpServers": {"名字": {...}}}）' };

  const seen = new Set();
  const out = [];
  for (const [name, it] of entries) {
    if (!name) return { error: '有一个条目没写名字' };
    if (seen.has(name)) return { error: `名字「${name}」重复出现` };
    seen.add(name);
    const type = String(it.type || it.transport || '').toLowerCase();
    const isHttp = type === 'http' || type === 'sse' || (!it.command && it.url);
    const body = {
      name,
      transport: isHttp ? 'http' : 'stdio',
      command: it.command || '',
      args: it.args === undefined ? [] : it.args,
      cwd: it.cwd || '',
      env: it.env || {},
      url: it.url || it.serverUrl || '',
      headers: it.headers || {},
      enabled: it.enabled === undefined ? true : !!it.enabled,
    };
    const check = normalizeBody(body);
    if (check.error) return { error: `「${name}」：${check.error}` };
    out.push({ name, body: check });
  }
  return { servers: out };
}

function shutdownAll() {
  for (const id of [...live.keys()]) disconnect(id, { shutdown: true });
}

/* ---------------- 给设置页 / REST 用 ---------------- */

function listForUi() {
  ensureTable();
  return rows().map((r) => ({
    ...r,
    args: parseJson(r.args, []),
    env: parseJson(r.env, {}),
    headers: parseJson(r.headers, {}),
    tools: parseJson(r.tools, []),
    // 握手期间也占用 live；持久化的 live 可能属于上一次启动。
    status: live.get(r.id)?.status || (!r.enabled ? 'off' : r.status === 'live' ? 'offline' : r.status),
    connected: live.get(r.id)?.status === 'live',
    last_error: live.get(r.id)?.status === 'connecting' ? '' : r.last_error,
    server_info: (live.get(r.id) || {}).serverInfo || null,
  }));
}

/* ---------------- 输入解析：宽松输入、明确报错 ----------------
   这里是**全仓唯一一份** MCP 表单解析 —— 前端只把 textarea 原文提交过来，不再自己 parse。
   以前有三套规则并存、而且一律静默改写，「格式不规范」就是这么来的：
     · 前端 args 按行拆（SettingsPage.parseArgsText）
     · 后端字符串形态按空白拆（旧 split(/\s+/)）—— 会把 `C:\Program Files\x` 这类参数拆碎
     · 官方/VS Code 的 mcp.json 是「JSON 数组 或 空格分隔」（文档原话）
   现在三种写法都当合法，解析不了就报错说清原因，绝不悄悄变成 [] / {}。 */

/** 单行按空格切参数；"a b" / 'a b' 把含空格的参数括起来（Windows 路径常用） */
function splitArgsLine(line) {
  const out = [];
  let cur = '';
  let quote = '';
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === quote) quote = '';
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (/\s/.test(ch)) { if (cur) { out.push(cur); cur = ''; } continue; }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * args 输入 → 字符串数组。三种写法都收：
 *   1) JSON 数组：["-y", "@modelcontextprotocol/server-filesystem", "C:\\dir"]
 *   2) 一行一个参数（**推荐**：参数里的空格不会被拆坏）
 *   3) 单行空格分隔：-y @modelcontextprotocol/server-filesystem "C:\Program Files\x"
 */
function parseArgsInput(input) {
  if (Array.isArray(input)) return input.map((x) => String(x));
  const text = String(input == null ? '' : input).trim();
  if (!text) return [];
  if (text.startsWith('[')) {
    let v;
    try { v = JSON.parse(text); } catch (e) {
      /* 以 [ 开头但不是合法 JSON，分两种情况：
         · `["a", ]` 这种明显是在写数组却没写对 → 报错（附原文位置），别把坏配置存进去
         · `[abc]*.txt` 这种单行 glob 参数 → 按普通参数走，不报错
         判据：数组里第一项必然以引号/花括号/方括号开头，glob 不会。 */
      const looksLikeArray = /^\[\s*["'[{]/.test(text);
      if (!looksLikeArray && !/\r?\n/.test(text)) return splitArgsLine(text);
      throw new Error(`args 看着像 JSON 数组，但写法有误：${e.message}`);
    }
    if (!Array.isArray(v)) throw new Error('args 以 [ 开头，却不是 JSON 数组（想写单个含 [ 的参数请改用单行原样写）');
    return v.map((x) => String(x));
  }
  if (/\r?\n/.test(text)) return text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return splitArgsLine(text);
}

/**
 * env / headers 输入 → 对象。JSON 对象，或每行一条 `KEY=VALUE` 都收
 * （很多人按 .env 的习惯写，以前这样写会被静默吃成 {}）。值统一转字符串。
 */
function parseObjInput(input, label) {
  if (Array.isArray(input)) throw new Error(`${label} 要的是「键=值」，不是数组`);
  if (input && typeof input === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(input)) out[String(k).trim()] = v == null ? '' : String(v);
    return out;
  }
  const text = String(input == null ? '' : input).trim();
  if (!text) return {};
  if (text.startsWith('{')) {
    let v;
    try { v = JSON.parse(text); } catch (e) { throw new Error(`${label} 看着像 JSON 对象，但写法有误：${e.message}`); }
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`${label} 必须是 JSON 对象，例如 {"API_KEY":"..."}，或每行一条 KEY=VALUE`);
    return parseObjInput(v, label);
  }
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const s = line.trim();
    if (!s || s.startsWith('#')) continue;
    const i = s.indexOf('=');
    if (i === -1) throw new Error(`${label} 里这一行既不是 KEY=VALUE，也不是 JSON 对象：${s}`);
    out[s.slice(0, i).trim()] = s.slice(i + 1).trim().replace(/^"(.*)"$/, '$1');
  }
  return out;
}

/**
 * transport 归一：认官方 mcp.json 里的 `type` 字段，也认几个常见写法。
 * 非法值**报错**（以前静默回落成 stdio，于是 type:"http" 粘过来会变成
 * 「stdio 方式必须填 command」—— 完全看不出真正的原因）。
 */
function normalizeTransport(body) {
  const raw = String(body.transport || body.type || '').trim().toLowerCase();
  if (!raw) return 'stdio';
  if (raw === 'stdio') return 'stdio';
  if (['http', 'streamable-http', 'streamablehttp', 'streamable_http'].includes(raw)) return 'http';
  return { error: `不支持的 transport：${raw}（可选 stdio / http；老的 HTTP+SSE 双端点请先用 mcp-proxy 转成 streamable http）` };
}

function normalizeBody(body = {}) {
  const name = String(body.name || '').trim().slice(0, 40);
  if (!name) return { error: '名称不能为空' };
  const transport = normalizeTransport(body);
  if (transport && transport.error) return transport;
  let args; let env; let headers;
  try {
    args = parseArgsInput(body.args);
    env = parseObjInput(body.env, 'env');
    headers = parseObjInput(body.headers, 'headers');
  } catch (e) {
    return { error: String((e && e.message) || e) };
  }
  // 以前是 slice(0,24) 静默砍掉多余项 —— 少几个参数会表现成「工具起不来但看不出为什么」
  if (args.length > 24) return { error: `args 最多 24 项，现在填了 ${args.length} 项` };
  return {
    name,
    transport,
    command: String(body.command || '').trim().slice(0, 300),
    args: JSON.stringify(args),
    url: String(body.url || '').trim().slice(0, 400),
    env: JSON.stringify(env),
    cwd: String(body.cwd || '').trim().slice(0, 300),
    headers: JSON.stringify(headers),
    enabled: body.enabled === undefined ? 0 : (body.enabled ? 1 : 0),
  };
}

function create(body) {
  const v = normalizeBody(body);
  if (v.error) return v;
  ensureTable();
  try {
    const r = db.prepare(`INSERT INTO ai_mcp_servers (name, transport, command, args, url, env, cwd, headers, enabled)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(v.name, v.transport, v.command, v.args, v.url, v.env, v.cwd, v.headers, v.enabled);
    return { id: Number(r.lastInsertRowid), row: rowOf(r.lastInsertRowid) };
  } catch (e) {
    if (/UNIQUE/i.test(String(e && e.message))) return { error: `名称「${v.name}」已存在` };
    return { error: String((e && e.message) || e) };
  }
}

function update(id, body) {
  const cur = rowOf(id);
  if (!cur) return { error: '没有这个 MCP server' };
  const v = normalizeBody({ ...cur, args: parseJson(cur.args, []), env: parseJson(cur.env, {}), headers: parseJson(cur.headers, {}), ...body });
  if (v.error) return v;
  db.prepare(`UPDATE ai_mcp_servers SET name=?, transport=?, command=?, args=?, url=?, env=?, cwd=?, headers=?, enabled=?, updated_at=CURRENT_TIMESTAMP WHERE id=?`)
    .run(v.name, v.transport, v.command, v.args, v.url, v.env, v.cwd, v.headers, v.enabled, cur.id);
  return { row: rowOf(cur.id) };
}

function remove(id) {
  const cur = rowOf(id);
  if (!cur) return { error: '没有这个 MCP server' };
  disconnect(cur.id);
  toolgate.unregister(namesOfServer(cur.id));
  db.prepare('DELETE FROM ai_mcp_servers WHERE id = ?').run(cur.id);
  // 开关行留着无害（ai_tools 以工具名为键），但已从注册表摘掉，不会再挂给模型
  return { message: `已删除 MCP server「${cur.name}」` };
}

/** 该 server 目前注册在 toolgate 里的工具名（重连/删除时要用） */
function namesOfServer(id) {
  const s = live.get(Number(id));
  if (s) return s.toolNames.slice();
  return toolgate.order.filter((n) => (toolgate.registry.get(n) || {}).mcpServerId === Number(id));
}

module.exports = {
  ensureTable, rows, rowOf, listForUi, create, update, remove,
  connect, disconnect, connectAll, shutdownAll, callTool, namesOfServer,
  live, slug, toolNameFor, cleanSchema, flattenResult,
  // 输入解析（前端不再自己 parse，只把原文提交过来；这几个导出给单测用）
  parseArgsInput, parseObjInput, normalizeTransport, normalizeBody, parseImportJson,
};
