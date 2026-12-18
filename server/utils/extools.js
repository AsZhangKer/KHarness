// 内置增强工具（走 toolgate 开关，与外部 API 接口同一张设置卡；默认全部关闭）
// 后台任务 4 个 + 长期记忆 3 个 + ask_user 1 个。
// 与 run_command 的区别：后台任务异步于 AI 主循环，不阻塞对话；记忆跨会话跨项目。
// ask_user 的挂起通道由调用方通过 ctx.ask 注入（见 routes/ai.js 的 runAgent）；
// 拿不到通道时（如设置页试跑）返回明确说明，而不是静默卡住。
const bg = require('./bg');
const bgremote = require('./bgremote');
const remote = require('./remote');
const memory = require('./memory');
const subagent = require('./subagent');
const toolgate = require('./toolgate');
const optlist = require('./optlist');
const mcp = require('./mcp');

function parseOptions(raw) { return optlist.parseOptions(raw); }
function splitQuestions(raw) { return optlist.splitQuestions(raw); }

/**
 * ask_user 的入参整形：统一成「一题一条 {question, options[]}」。
 * 三种来源按优先级：questions 数组（原生 function calling 直接给结构）→ 它的 JSON 串
 * （文本协议模型只会写字符串）→ 单个 question。单题那条还得防一种老毛病：模型把三行问句
 * 塞进一个 question —— 拆得开就按顺序问，拆不开就整条当一题，绝不硬切正文。
 */
function normalizeQuestions(args) {
  const out = [];
  let raw = args?.questions;
  if (typeof raw === 'string' && raw.trim()) {
    try { raw = JSON.parse(raw); } catch (e) { raw = null; }
  }
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (out.length >= 6) break;
      if (typeof item === 'string') {
        const q = item.trim();
        if (q) out.push({ question: q, options: [] });
        continue;
      }
      const q = String(item?.question || '').trim();
      if (!q) continue;
      out.push({ question: q, options: parseOptions(item?.options) });
    }
  }
  if (out.length) return out;
  const single = String(args?.question || '').trim();
  if (!single) return [];
  return splitQuestions(single).map((q, i) => ({
    // 只在单题写法上才拆：拆出来的话，那份 options 属于第一题（模型就是顺着第一题写的），
    // 后面的题留成开放问答，比配错选项好
    question: q,
    options: i === 0 ? parseOptions(args?.options) : [],
  }));
}

/**
 * 后台任务落在哪台机器上跑：远程会话 → 那台远端主机；本机会话 → 本机。
 * 三种返回：{local:true} / {host:row} / {error} —— 会话挂在已删除的连接上时要说清楚，
 * 不能悄悄退化成在本机跑（那样端口、产物、环境全在错的地方）。
 */
function bgTarget(ctx) {
  const id = Number(ctx && ctx.chatId);
  if (!Number.isInteger(id) || id < 1) return { local: true };
  let rid;
  try {
    const { db } = require('../database');
    rid = db.prepare('SELECT remote_id FROM ai_chats WHERE id = ?').get(id)?.remote_id;
    if (!rid) return { local: true };
    const host = db.prepare('SELECT * FROM ai_remote_hosts WHERE id = ?').get(rid);
    return host ? { host } : { error: `这个会话属于远程连接（id=${rid}），但连接已被删除，无法执行后台任务。` };
  } catch (e) {
    return { local: true };   // 表还没迁移的老库：当本机
  }
}

const TOOLS = {
  run_background: {
    kind: 'builtin', provider: '内置增强', category: '后台任务',
    label: '启动后台任务',
    source: '本机 child_process（异步 spawn）/ 远程会话起在远端',
    doc: '—',
    cost: '不消耗积分',
    testArg: 'command',
    testHint: 'node -e "setInterval(()=>console.log(Date.now()),5000)"',
    description: [
      '启动不需要等它跑完的长任务（dev server、watch、定时脚本、大仓构建）。立刻返回 handle，不阻塞你继续干活。',
      '需要拿到命令结果再往下走时用 run_command；只是「让它跑起来」时用本工具。',
      '用 background_status(handle) 查输出，background_kill(handle) 停掉。',
      '远程会话里这个任务起在远端机器上（不是本机）：日志在远端 ~/.kh-bg/，端口也占在远端。'
    ].join(' '),
    params: {
      command: { type: 'string', required: true, desc: '要后台运行的完整命令（按设置里选定的 Shell 解释）' },
      cwd: { type: 'string', required: false, desc: '工作目录，默认当前会话目录' }
    },
    configFields: [],
    run: async (args, ctx = {}) => {
      const target = bgTarget(ctx);
      if (target.error) return { error: target.error };
      if (target.host) {
        const r = await bgremote.start(target.host, String(args?.command || ''), args?.cwd ? String(args.cwd) : ctx.cwd);
        if (r.error) return { error: r.error };
        return {
          output: `远端后台任务已启动（跑在 ${target.host.username}@${target.host.host}，不是本机）。\nhandle：${r.id}\n远端 PID：${r.pid}\n工作目录：${r.cwd}\nShell：${r.shell}\n远端日志：${r.log}\n` +
            '命令在远端异步运行，不会阻塞你；需要看输出用 background_status("' + r.id + '")，停止用 background_kill("' + r.id + '")。\n' +
            '注意：远端没有本机的进程树回收器，kill 只对这个 PID 发 TERM/KILL，它 fork 出来的子进程可能要另外收尾。'
        };
      }
      const r = bg.start(String(args?.command || ''), args?.cwd ? String(args.cwd) : undefined, Number(ctx.chatId) || null);
      if (r.error) return { error: r.error };
      return {
        output: `后台任务已启动。\nhandle：${r.id}\nPID：${r.pid}\nShell：${r.shell}\n日志：${r.log}\n` +
          '命令在后台异步运行，不会阻塞你；需要看输出用 background_status("' + r.id + '")，停止用 background_kill("' + r.id + '")。'
      };
    }
  },

  wait_background: {
    kind: 'builtin', provider: '内置增强', category: '后台任务',
    label: '等待后台任务结束',
    source: '本机进程表（进程状态轮询）',
    doc: '—',
    cost: '不消耗积分',
    testArg: 'handles',
    testHint: 'bg-xxxx（多个用逗号分隔）',
    description: [
      '等一批后台任务**全部**结束（成功退出或失败都可以），返回每一个的状态、退出码与日志尾部。',
      'handles 至少给一个，多个用逗号或空格分隔（也认 JSON 数组）。',
      'timeout_sec 选填：不填 = 一直等到它们都终止，不设上限；填了就等到超时并返回当前进度。',
      '用它代替「反复 background_status 轮询」：一次调用就等到位，不浪费回合。'
    ].join(''),
    params: {
      handles: { type: 'string', required: true, desc: '后台任务 handle 列表：逗号/空格分隔，或 JSON 数组 ["bg-xxx","bg-yyy"]' },
      timeout_sec: { type: 'number', required: false, desc: '最多等多少秒；不填 = 无限等（直到全部终止）' }
    },
    configFields: [],
    run: async (args, ctx = {}) => {
      const r = await bg.waitAll(args?.handles, Number(args?.timeout_sec) > 0 ? Number(args.timeout_sec) * 1000 : 0, ctx?.chatId || null);
      if (r.error) return { error: r.error };
      const lines = r.items.map((it) => `- ${it.id}：${it.state}${it.exit != null ? `（退出码 ${it.exit}）` : ''} · 已运行 ${it.runtime}${it.tail ? `\n  日志尾部：\n${it.tail.split('\n').slice(-8).map((l) => '    ' + l).join('\n')}` : ''}`);
      const head = r.timedOut
        ? `等了 ${args.timeout_sec} 秒仍有任务没结束（下面是当前状态）：`
        : `全部 ${r.items.length} 个后台任务已结束：`;
      return { output: head + '\n' + lines.join('\n') };
    }
  },

  background_status: {
    kind: 'builtin', provider: '内置增强', category: '后台任务',
    label: '查后台任务状态',
    source: '本机后台任务注册表 / 远端 kill -0 + tail',
    doc: '—',
    cost: '不消耗积分',
    testArg: 'handle',
    testHint: '（先 run_background 起一个，再把它返回的 handle 填进来）',
    description: '查某个后台任务是否在跑、退出码、运行时长与输出尾部（只回最后 N 行，不给全量）。要知道具体某个任务时用这个；想知道全部任务用 background_list。',
    params: {
      handle: { type: 'string', required: true, desc: 'run_background 返回的 handle（形如 bg-xxxx）' },
      tail: { type: 'string', required: false, desc: '返回输出尾部行数，默认 100，最多 400' }
    },
    configFields: [{ key: 'tail_lines', label: '默认尾部行数', type: 'number', def: 100, min: 10, max: 400 }],
    run: async (args, ctx = {}) => {
      const cfg = toolgate.configOf('background_status');
      if (bgremote.owns(args?.handle)) {
        const host = bgremote.hostOf(args?.handle);
        if (!host) return { error: 'background_status:这个远端任务所属的连接已被删除，查不了了。' };
        return bgremote.status(host, args?.handle, args?.tail || cfg.tail_lines);
      }
      return bg.status(args?.handle, args?.tail || cfg.tail_lines, Number(ctx.chatId) || null);
    }
  },

  background_list: {
    kind: 'builtin', provider: '内置增强', category: '后台任务',
    label: '列出全部后台任务',
    source: '本机后台任务注册表 / 远端 ps',
    doc: '—',
    cost: '不消耗积分',
    testArg: '',
    testHint: '无需参数，直接点试跑',
    description: '列出当前所有后台任务及其状态（运行中/已退出/已终止）、PID、运行时长与命令。忘了 handle、或想知道还有哪些进程在跑时用这个，不要拿 status 挨个猜。远程会话下列的是那台机器上的远端任务。',
    params: {},
    configFields: [],
    run: async (args, ctx = {}) => {
      const target = bgTarget(ctx);
      if (target.error) return { error: target.error };
      if (target.host) {
        const r = await bgremote.list(target.host);
        const localN = bg.visibleFor(Number(ctx.chatId) || null).length;
        return localN ? { output: `${r.output}\n\n（另有 ${localN} 个本机后台任务，与本会话所在的远端机器无关；要管它们在本机会话里查）` } : r;
      }
      return bg.list(Number(ctx.chatId) || null)
    }
  },

  background_kill: {
    kind: 'builtin', provider: '内置增强', category: '后台任务',
    label: '终止后台任务',
    source: '本机 child_process（进程树回收）/ 远端 TERM+KILL',
    doc: '—',
    cost: '不消耗积分',
    testArg: 'handle',
    testHint: '（填 run_background 返回的 handle）',
    description: '终止指定后台任务并回收它派生的整棵进程树。只能终止本服务启动的任务（防误杀系统进程）。端口被自己起的 dev server 占住时用这个，别去 kill 陌生 PID。',
    params: { handle: { type: 'string', required: true, desc: '要终止的后台任务 handle' } },
    configFields: [],
    run: async (args, ctx = {}) => {
      if (bgremote.owns(args?.handle)) {
        const host = bgremote.hostOf(args?.handle);
        if (!host) return { error: 'background_kill:这个远端任务所属的连接已被删除，杀不了了。' };
        return bgremote.kill(host, args?.handle);
      }
      return bg.kill(args?.handle, Number(ctx.chatId) || null)
    }
  },

  ask_user: {
    kind: 'builtin', provider: '内置增强', category: '交互',
    label: '向用户提问',
    source: '本机（复用审批挂起通道）',
    doc: '—',
    cost: '不消耗积分',
    testArg: 'question',
    testHint: '你想先做哪一件：A 修 bug / B 加功能',
    description: [
      '遇到必须由用户决定、且不同选择会导致完全不同实现的问题时，用这个工具正式提问（会弹横幅让用户点选或自己输入）。',
      'options 一定给成数组（["A","B"]），不要把几个候选拼成一个字符串；有几个待拍板的问题就一次用 questions 传进来，我会按顺序一题一题问，别把它们塞进一句 question。',
      '不要用它问"你确定吗"这种确认句，也不要拿它代替在正文里说明；一轮里尽量少问，能合理默认就默认并写明假设。',
      '用户也可以取消不回答；取消或超时后你要自己选一条合理路径继续，并说明理由。'
    ].join(' '),
    params: {
      question: { type: 'string', required: false, desc: '只问一件事时用它：一句话问清（含必要背景）。有多个问题请改用 questions，别把它们拼进这一句。' },
      options: {
        type: 'array', required: false,
        jsonSchema: { type: 'array', items: { type: 'string' } },
        desc: '这一题的候选项，2~8 个，必须给成数组，如 ["先修 bug","先加功能"]；不要把多项拼成一个长字符串（那样界面只会渲染成一个按钮）。用户始终还能自己输入。'
      },
      questions: {
        type: 'array', required: false,
        jsonSchema: {
          type: 'array',
          items: {
            type: 'object',
            properties: { question: { type: 'string' }, options: { type: 'array', items: { type: 'string' } } },
            required: ['question'],
          },
        },
        desc: '一次要问多题时用：[{"question":"…","options":["A","B"]}, …]（最多 6 题）。界面会按顺序一题一题问（标着第 i/N 题），全部答完一次性回喂给你。'
      }
    },
    // 没有「等待超时」这一说：用户没回答就一直挂着（他 2026-10-10 点名要去掉超时机制）。
    // 放行只剩两种：用户自己点取消，或这一轮结束（切会话/按停止）时被 releaseQuestionsForChat 收走。
    configFields: [],
    run: async (args, ctx = {}) => {
      if (typeof ctx.ask !== 'function') {
        return { error: 'ask_user:当前调用通道不可用（该工具只在 Agent 会话流里有效）。请直接把问题写在回复正文里问用户。' };
      }
      const items = normalizeQuestions(args);
      if (!items.length) return { error: 'ask_user:question 不能为空（单题传 question，多题传 questions 数组）' };
      const asked = [];
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        const r = await ctx.ask({
          question: it.question,
          options: it.options,
          // 多题时给横幅报个序号，让人知道后面还有几题（单题不显示）
          progress: items.length > 1 ? { index: i + 1, total: items.length } : null,
        });
        if (!r || !r.answered) {
          const why = r && r.cancelled ? '用户点了「取消」，明确表示不回答'
            : r && r.superseded ? '用户没回答，直接发起了新一轮对话' : '用户未回答';
          asked.push({ question: it.question, answer: '', why, cancelled: !!(r && r.cancelled) });
          // 取消 / 被新一轮顶掉 = 这一轮不想再被打扰，后面的题别追着问
          if (r && (r.cancelled || r.superseded)) break;
          continue;
        }
        asked.push({ question: it.question, answer: r.answer });
      }
      if (asked.length === 1 && items.length === 1) {
        const only = asked[0];
        if (only.answer) return { output: `用户回答：${only.answer}` };
        return { output: `${only.why}。请基于现有信息选择最合理的一种做法继续，并在回复里说明你替他做了哪个假设。` };
      }
      const lines = asked.map((a, i) => `${i + 1}. 问：${a.question}\n   答：${a.answer || `（${a.why}）`}`);
      const skipped = items.length - asked.length;
      const tail = asked.some(a => !a.answer)
        ? '没答上的题请基于现有信息选最合理的一种做法继续，并在回复里说明你替他做了哪个假设。'
        : '以上答案都按用户原意执行。';
      return { output: `用户回答（共问了 ${asked.length}${skipped ? `／${items.length}` : ''} 题）：\n${lines.join('\n')}\n\n${tail}` };
    }
  },

  mcp_manage: {
    kind: 'builtin', provider: '内置增强', category: 'MCP',
    label: '管理 MCP Server',
    source: '本机 SQLite（ai_mcp_servers）+ 按需拉起子进程',
    doc: '—',
    cost: '不消耗积分',
    testArg: 'action',
    testHint: 'list',
    description: [
      '增删改查用户的 MCP Server 配置（设置 → MCP 那一页）。',
      'action：list 列出（含状态与工具数）／add 新增／update 修改／remove 删除／enable 启用／disable 停用／connect 连接／disconnect 断开／import 批量导入。',
      'stdio 方式填 command + args；http 方式填 url（可用 headers）。',
      'import 可以整段粘贴 {"mcpServers": {...}} 这种官方/各客户端通用的 JSON，一次导入多个；同名会更新而不是重建。',
      '连接是后台做的：调用后立刻返回，随后用 list 看 status（live / error / connecting）与 last_error。'
    ].join(''),
    params: {
      action: { type: 'string', required: true, desc: 'list | add | update | remove | enable | disable | connect | disconnect | import' },
      name: { type: 'string', required: false, desc: 'server 名称（除 list/import 外基本都要）' },
      transport: { type: 'string', required: false, desc: 'stdio 或 http；不填时按 command / url 自动判断' },
      command: { type: 'string', required: false, desc: 'stdio 方式的命令，例如 C:\\Program Files\\Argus\\argus.exe' },
      args: { type: 'string', required: false, desc: '参数：JSON 数组 ["--mcp"] 或空格分隔的字符串都行' },
      cwd: { type: 'string', required: false, desc: '子进程工作目录（可选）' },
      env: { type: 'string', required: false, desc: '环境变量，JSON 对象 {"KEY":"值"}（可选）' },
      url: { type: 'string', required: false, desc: 'http 方式的地址（可选）' },
      headers: { type: 'string', required: false, desc: 'http 方式的请求头，JSON 对象（可选）' },
      enabled: { type: 'string', required: false, desc: '"true" / "false"：是否启用（默认 true）' },
      json: { type: 'string', required: false, desc: 'import 用：整段 MCP 配置 JSON' }
    },
    configFields: [],
    run: async (args = {}) => {
      const action = String(args.action || '').trim().toLowerCase();
      const name = String(args.name || '').trim();
      const byName = (n) => mcp.rows().find((r) => r.name === n) || null;
      const toolCount = (r) => {
        try { const a = JSON.parse(r.tools || '[]'); return Array.isArray(a) ? a.length : 0; } catch (e) { return 0; }
      };
      const brief = (r) => `${r.name}｜${r.transport}${r.command ? '（' + r.command + '）' : r.url ? '（' + r.url + '）' : ''}｜${r.enabled ? '启用' : '停用'}｜状态 ${r.status || 'off'}｜工具 ${toolCount(r)}${r.last_error ? '｜错误：' + r.last_error : ''}`;
      const tf = (v) => (typeof v === 'string' ? /^(1|true|yes|on)$/i.test(v.trim()) : !!v);

      if (!action) return { error: 'action 必填：list / add / update / remove / enable / disable / connect / disconnect / import' };

      if (action === 'list') {
        const list = mcp.rows();
        if (!list.length) return { output: '当前没有任何 MCP Server。' };
        return { output: `共 ${list.length} 个 MCP Server：\n` + list.map((r) => '- ' + brief(r)).join('\n') };
      }

      if (action === 'import') {
        const parsed = mcp.parseImportJson(args.json);
        if (parsed.error) return { error: parsed.error };
        const lines = [];
        for (const { name: n, body } of parsed.servers) {
          const has = byName(n);
          const r = has ? mcp.update(has.id, body) : mcp.create(body);
          const id = has ? has.id : r.id;
          lines.push(`- ${n}：${r.error ? '失败（' + r.error + '）' : has ? '已更新' : '已新增'}`);
          if (!r.error && id) {
            const row = mcp.rowOf(id);
            if (row && row.enabled) mcp.connect(row).catch(() => { /* 状态已落库 */ });
          }
        }
        return { output: '导入完成：\n' + lines.join('\n') + '\n连接在后台进行，用 action=list 看状态。' };
      }

      const ACTIONS = ['add', 'update', 'remove', 'enable', 'disable', 'connect', 'disconnect'];
      if (!ACTIONS.includes(action)) return { error: `不认识的 action：${action}（可用：list / add / update / remove / enable / disable / connect / disconnect / import）` };
      if (!name) return { error: `action=${action} 需要 name` };
      const cur = byName(name);

      if (action === 'add' || action === 'update') {
        if (action === 'update' && !cur) return { error: `没有名为「${name}」的 MCP Server` };
        if (action === 'add' && cur) return { error: `「${name}」已存在；要改请用 update` };
        const body = {
          name,
          transport: args.transport || undefined,
          command: args.command,
          args: args.args,
          cwd: args.cwd,
          env: args.env,
          url: args.url,
          headers: args.headers,
          enabled: args.enabled === undefined ? true : tf(args.enabled),
        };
        Object.keys(body).forEach((k) => body[k] === undefined && delete body[k]);
        const r = cur ? mcp.update(cur.id, body) : mcp.create(body);
        if (r.error) return { error: r.error };
        const id = cur ? cur.id : r.id;
        const row = mcp.rowOf(id);
        if (row && row.enabled) mcp.connect(row).catch(() => { /* 状态已落库 */ });
        return { output: `${action === 'add' ? '已新增' : '已更新'}「${name}」。连接在后台进行，用 action=list 看状态与工具数。` };
      }

      if (action === 'remove') {
        if (!cur) return { error: `没有名为「${name}」的 MCP Server` };
        mcp.remove(cur.id);
        return { output: `已删除「${name}」，它的工具也已从本会话摘掉。` };
      }

      if (action === 'enable' || action === 'disable') {
        if (!cur) return { error: `没有名为「${name}」的 MCP Server` };
        mcp.update(cur.id, { enabled: action === 'enable' ? 1 : 0 });
        const row = mcp.rowOf(cur.id);
        if (action === 'enable') mcp.connect(row).catch(() => { /* 状态已落库 */ });
        else mcp.disconnect(cur.id);
        return { output: `「${name}」已${action === 'enable' ? '启用' : '停用'}。` };
      }

      if (action === 'connect') {
        if (!cur) return { error: `没有名为「${name}」的 MCP Server` };
        mcp.disconnect(cur.id);
        mcp.connect(cur).catch(() => { /* 状态已落库 */ });
        return { output: `正在连接「${name}」，稍后用 action=list 看状态。` };
      }

      if (action === 'disconnect') {
        if (!cur) return { error: `没有名为「${name}」的 MCP Server` };
        mcp.disconnect(cur.id);
        return { output: `已断开「${name}」。` };
      }

      return { error: `不认识的 action：${action}` };
    }
  },

  memory_write: {
    kind: 'builtin', provider: '内置增强', category: '长期记忆',
    label: '写长期记忆',
    source: '本机 SQLite（ai_memories，跨项目共享）',
    doc: '—',
    cost: '不消耗积分',
    testArg: 'name',
    testHint: 'coding-style',
    description: '把值得跨会话记住的事实写进长期记忆：用户偏好、沟通习惯、环境约束、踩过的坑与原因。name 用 kebab-case 短名（如 coding-style、preferred-lang、deploy-host），正文只写一条主题、别混装，同名会覆盖。不要记能从代码/git 直接看到的东西，也不要记只在本次任务里有效的临时状态。',
    params: {
      name: { type: 'string', required: true, desc: '检索名，kebab-case 短名，如 coding-style、preferred-lang' },
      content: { type: 'string', required: true, desc: `记忆正文，单条 ≤ ${memory.MAX_CONTENT} 字，一个主题` }
    },
    configFields: [],
    run: async (args) => memory.write(args?.name, args?.content)
  },

  memory_read: {
    kind: 'builtin', provider: '内置增强', category: '长期记忆',
    label: '读长期记忆',
    source: '本机 SQLite（ai_memories）',
    doc: '—',
    cost: '不消耗积分',
    testArg: 'name',
    testHint: 'coding-style',
    description: '按名字取回一条长期记忆的正文。名字不确定时先 memory_list，别凭印象猜；用户让你"按之前的约定来"而你不记得约定内容时，先查记忆再动手。',
    params: { name: { type: 'string', required: true, desc: '记忆名（kebab-case，与写入时一致，大小写与空格会被归一）' } },
    configFields: [],
    run: async (args) => memory.read(args?.name)
  },

  memory_list: {
    kind: 'builtin', provider: '内置增强', category: '长期记忆',
    label: '列出长期记忆',
    source: '本机 SQLite（ai_memories）',
    doc: '—',
    cost: '不消耗积分',
    testArg: '',
    testHint: '无需参数，直接点试跑',
    description: '列出所有长期记忆的名字、字数与更新时间（不含正文）。读记忆前先调用它确认名字。',
    params: {},
    configFields: [],
    run: async () => memory.list()
  },

  // ---------- 子智能体 ----------
  agent_run: {
    kind: 'builtin', provider: '内置增强', category: '子智能体',
    label: '派子智能体（不等结果）',
    source: '同进程嵌套 Agent 循环',
    doc: '—',
    cost: '消耗一次完整子会话的 token',
    testArg: 'task',
    testHint: '统计 client/src 下 .vue 文件的行数排名前 5，只给结论',
    description: [
      '把一个边界清楚的调查任务交给一个只读的子智能体去做，**派完立刻返回它的 id，你不用等它**。适合：读大目录/多文件找东西、通读一份长文档、交叉复核你刚写的代码——这些活会把你的上下文和步数吃光，交给分身更划算。',
      '可以连着派好几路（同一条会话同时在跑的上限默认 0 个 = 不限，可在「设置 → 常规 → 子智能体并发上限」改），派完继续读文件、跑命令、说话都不受影响。',
      '它结束时结论会自己回到本会话里（一条标了「子智能体」的消息），你下一轮自然看得见；急着要就用 agent_wait(id) 当场等。',
      '子智能体没有写文件、删文件、执行命令的能力；需要改动时它会把「改哪里、改成什么」写进结论，由你执行。',
      'task 要写清：查什么、产出什么格式、结论给谁看。它看不到本会话的历史，必要背景要在 task 里交代。'
    ].join('\n'),
    params: {
      task: { type: 'string', required: true, desc: '交给子智能体的任务描述（自包含，含必要背景与期望产出格式）' },
      // 必填：右栏卡片只显示名称（第七十六轮改版），没有它一路就只剩一串 id，几路并排时认不出谁是谁。
      // 服务端还有一层兜底（utils/subagent.js 的 deriveName：空名时从 task 第一行摘），库里的 name 永不为空。
      name: { type: 'string', required: true, desc: '给这个子智能体起的短名（如 survey-auth、摸认证流程），侧栏卡片就显示它' },
      model: { type: 'string', required: false, desc: '指定模型的 model_id；不填沿用本会话当前模型' },
      cwd: { type: 'string', required: false, desc: '子智能体的工作目录，默认本会话目录' }
    },
    configFields: [],
    run: async (args, ctx) => {
      const r = subagent.spawn({
        name: args?.name, task: args?.task, model: args?.model, cwd: args?.cwd, chatId: ctx?.chatId,
      });
      if (r.error) return { error: r.error };
      return { output: `子智能体已派出，现在不占你这一轮。\nid：${r.id}\n名称：${r.name}\n它跑完后结论会以一条「子智能体」消息回到本会话，你下一轮读得到；急着要用 agent_wait("${r.id}") 当场等，中途要停用 agent_kill("${r.id}")。` };
    }
  },

  agent_wait: {
    kind: 'builtin', provider: '内置增强', category: '子智能体',
    label: '收子智能体的结果',
    source: '本机子智能体注册表',
    doc: '—',
    cost: '不额外消耗',
    testArg: 'agent_id',
    testHint: '（先 agent_run 一个，把返回的 id 填进来）',
    description: '当场等一个已派出的子智能体结束并拿回它的结论。超时不会杀掉它，只返回「还在跑、已跑几步」。不急着要就别等：它结束时结论会自己回到本会话（一条「子智能体」消息），你派完继续干活就行。',
    params: {
      agent_id: { type: 'string', required: true, desc: 'agent_run 返回的 id（形如 sa-xxxx）' },
      timeout_seconds: { type: 'number', required: false, desc: '最多等多少秒，默认 120' }
    },
    configFields: [],
    run: async (args) => {
      const sec = Number(args?.timeout_seconds);
      const r = await subagent.wait(args?.agent_id, Number.isFinite(sec) && sec > 0 ? sec * 1000 : undefined);
      if (r.error) return { error: r.error };
      if (r.pending) return { output: r.message };
      if (r.status !== 'done') return { error: `子智能体 ${r.name || r.id} 以「${r.status}」结束：${r.error || '未给出原因'}` };
      return { output: `【子智能体 ${r.name || r.id} · 已完成】\n${r.result || '(无结论)'}` };
    }
  },

  wait_subagent: {
    kind: 'builtin', provider: '内置增强', category: '子智能体',
    label: '等待子智能体结束',
    source: '本机 SQLite（ai_subagents 状态轮询）',
    doc: '—',
    cost: '不消耗积分',
    testArg: 'agents',
    testHint: 'sa-xxx（多个用逗号分隔）',
    description: [
      '等一批子智能体**全部**终止（完成、失败或被停止都算终止），返回每一个的结论或错误。',
      'agents 至少给一个，多个用逗号或空格分隔（也认 JSON 数组）；id 用 agent_list 查。',
      'timeout_sec 选填：不填 = 一直等到它们都终止，不设上限；填了就等到超时并返回当前进度。',
      '结论由这次调用带走，结束后不会再往会话里重复汇报一条。'
    ].join(''),
    params: {
      agents: { type: 'string', required: true, desc: '子智能体 id 列表：逗号/空格分隔，或 JSON 数组 ["sa-xxx","sa-yyy"]' },
      timeout_sec: { type: 'number', required: false, desc: '最多等多少秒；不填 = 无限等（直到全部终止）' }
    },
    configFields: [],
    run: async (args) => {
      const r = await subagent.waitAll(args?.agents, Number(args?.timeout_sec) > 0 ? Number(args.timeout_sec) * 1000 : 0);
      if (r.error) return { error: r.error };
      const label = { done: '已完成', failed: '失败', killed: '被停止' };
      const lines = r.items.map((it) => {
        const body = it.status === 'done'
          ? (it.result || '(无结论)')
          : (it.error || '未产出结论');
        return `【${it.name || it.id}｜${label[it.status] || it.status}】(id=${it.id})\n${body}`;
      });
      const runLeft = r.items.filter((x) => !['done', 'failed', 'killed'].includes(x.status));
      const head = r.timedOut
        ? `等了 ${args.timeout_sec} 秒，还有 ${runLeft.length} 个没结束（下面是已结束的那些）：`
        : `全部 ${r.items.length} 个子智能体已终止：`;
      return { output: head + '\n\n' + lines.join('\n\n') };
    }
  },

  agent_list: {
    kind: 'builtin', provider: '内置增强', category: '子智能体',
    label: '列出子智能体',
    source: '本机子智能体注册表',
    doc: '—',
    cost: '不消耗积分',
    testArg: '',
    testHint: '无需参数，直接点试跑',
    description: '列出本会话派过哪些子智能体：名字、状态、已跑步数、结论摘要。忘了 id、或想知道哪路调查还在跑时用。',
    params: {},
    configFields: [],
    run: async (args, ctx) => {
      const rows = subagent.list(ctx?.chatId || null);
      if (!rows.length) return { output: '本会话还没有派过子智能体。要独立调查一段活就用 agent_run（派完不占这一轮）。' };
      const lines = rows.map(r => `- ${r.id}  ${r.name}  [${r.status}]  已 ${r.iter} 步 / ${r.steps} 条轨迹${r.result_preview ? `  → ${r.result_preview.slice(0, 60)}…` : ''}${r.error ? `  错误：${r.error.slice(0, 60)}` : ''}`);
      return { output: `共 ${rows.length} 个子智能体：\n${lines.join('\n')}\n\n收结果用 agent_wait(id)，停用 agent_kill(id)，删记录用 agent_delete(id)。` };
    }
  },

  agent_kill: {
    kind: 'builtin', provider: '内置增强', category: '子智能体',
    label: '停止子智能体',
    source: '本机子智能体注册表',
    doc: '—',
    cost: '不消耗积分',
    testArg: 'agent_id',
    testHint: 'sa-xxxx',
    description: '停掉一个还在跑的子智能体（中断它对模型的请求）。方向错了、任务发重了、或已经不需要这个结果时用。',
    params: { agent_id: { type: 'string', required: true, desc: '子智能体 id' } },
    configFields: [],
    run: async (args, ctx) => {
      const r = subagent.kill(args?.agent_id, ctx?.chatId);
      return r.error ? { error: r.error } : { output: r.message };
    }
  },

  agent_delete: {
    kind: 'builtin', provider: '内置增强', category: '子智能体',
    label: '删除子智能体记录',
    source: '本机 SQLite（ai_subagents）',
    doc: '—',
    cost: '不消耗积分',
    testArg: 'agent_id',
    testHint: 'sa-xxxx',
    description: '删掉一个子智能体的记录（会先停掉在跑的）。清理用；已结束的条目不会自己消失。',
    params: { agent_id: { type: 'string', required: true, desc: '子智能体 id' } },
    configFields: [],
    run: async (args, ctx) => {
      const r = subagent.remove(args?.agent_id, ctx?.chatId);
      return r.error ? { error: r.error } : { output: r.message };
    }
  }
};

const NAMES = Object.keys(TOOLS);

// 内置增强工具：后台任务 / 长期记忆 / ask_user —— 默认开启（可在设置关闭）
for (const k of Object.keys(TOOLS)) TOOLS[k].defaultOn = true;
// 子智能体那几个例外：每一次派发都是一整轮独立会话，会真金白银吃额度，默认关
for (const k of Object.keys(TOOLS)) if (k.startsWith('agent_')) TOOLS[k].defaultOn = false;
toolgate.register(TOOLS);

module.exports = { TOOLS, NAMES, parseOptions };
