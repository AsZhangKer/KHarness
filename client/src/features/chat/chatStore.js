import { updateFloatingPhase } from './floating-phase';
// 会话工作台状态（从零实现，不复用旧 AiPlayground）
import { reactive, computed, watch, ref } from 'vue';
import { aiApi } from '../../api';
import { openChatStream, openPressStream } from './chatStream';
import { toast } from '../../stores/toast';
import { confirmDialog } from '../../stores/confirm';
import { APPROVAL_MODES, approvalLabels, exemptionWarning } from '../../utils/approval-modes';
import { recycleBin } from '../../stores/recycle';
import { running } from '../../stores/running';
import { soundDone, soundError, soundApproval, soundQuestion } from '../../utils/sound';
import { logErr } from '../../utils/errlog';
import { errReport, toastErr } from '../../utils/errText';
import { readMentions } from '../../utils/mentions';
import { sourceMarker } from '../../utils/dropped-files';
import { isCollapsed, setCollapsed } from '../../utils/collapse';

const recycle = recycleBin();

const state = reactive({
  loading: false,
  projects: [],
  chats: [],
  models: [],
  modelIdx: 0,
  /** 当前会话行里记着的那个模型（会话隔离的事实源；0 = 这条会话还没显式选过） */
  chatModelId: 0,
  pool: [],
  chatId: null,
  messages: [],
  tasks: [],
  draft: '',
  /** 各会话没发出去的草稿（chatId → 文本）。切走时存、切回来取，见 openChat */
  drafts: {},
  /**
   * 输入框里还没发出去的附件（图片/文件）。
   * 以前它是 ChatPage 的局部 ref：切到设置页再回来就没了（用户报的那条）。
   * 现在跟草稿一个口径：按会话存，切走存、切回来取，发送成功才清。
   */
  attachments: [],
  attachmentsByChat: {},
  cwd: '',
  agentMode: localStorage.getItem('nu_agent') !== '0', // 默认开 Agent，工具才可调用
  planMode: localStorage.getItem('nu_plan') === '1',
  readonlyMode: localStorage.getItem('nu_readonly') === '1',
  // 审批模式的事实源在服务端（全局 settings + 会话行），这里只缓存**生效值**用于显示。
  // 以前它由 localStorage.nu_approval 决定并每条请求都发上去，服务端顺手写进会话行 ——
  // 于是会话发过一句话就被钉死，之后在控制台改全局对该条会话永远无效（显示一个值、按另一个值判）。
  approvalMode: 'default',
  /** true = 用户为**这条会话**显式选过（才允许落进会话行）；false = 跟随全局，请求里发空串 */
  approvalExplicit: false,
  /** 全局那一份（控制台/设置页改的就是它），新建会话还没 id 时显示它 */
  approvalGlobal: 'default',
  thinkingLevel: localStorage.getItem('nu_think') || 'auto',
  temperature: 0.7,
  frequency_penalty: 0,
  presence_penalty: 0,
  contextLimit: 0,
  /**
   * 用户**亲手设**的那个窗口（服务端 usage 帧里的 configured_limit）。
   *
   * 为什么不和 contextLimit 共用一个字段：contextLimit 现在是**分母**（= min(你设的, 实测能力)），
   * 拿它算百分比。但设置对话框拿它回填的话，一保存就把「你设的 100 万」写成「实测的 34 万」——
   * 正是他两次报的「我设的窗口自己变了」。所以设置框只读这一个。
   */
  contextConfigured: 0,
  censoredWords: '',
  insertItems: [],
  loadedSkills: [],
  /** 审批队列：服务端可同时挂起多条（不同工具/不同会话） */
  approvals: [],
  /* ask_user 的提问按会话分桶（第七十三轮 ④）。
     以前只有一格 state.question：A 在后台跑到 ask_user，事件把那一格写成 A 的问题，
     人却正看着 B —— B 的输入框上方冒出一条别人的提问，而 B 自己那条（如果有）被顶掉了。
     键 = chatId（新会话还没 id 时是 'tmp'），界面只显示正在看的那条会话的。 */
  questions: {},
  usage: {},
  contextUsed: 0,
  // 「下一发真正要发的那一包」（不含本轮工具结果）。界面用它解释「峰值」与真实值的差，
  // 压缩判定也只看它 —— 见服务端 chatContextUsage 的 next_request。
  // 这一发（生成中）的真实整包，含本轮工具结果。**不进主数字**，只在它明显更大时标注一句：
  // 工具结果回合结束就不带了，所以「下一发有多满」不该算它们 —— 见服务端 chatContextUsage 函数头。
  contextLive: 0,
  contextNext: 0,
  // 手动压缩在跑（/press 或右栏按钮）：按钮禁用 + 转圈全靠它
  pressing: false,
  // 这一次压缩属于哪条会话：切走之后「压缩中不许发消息」只能对号，不能拿全局那份当本会话的占用
  pressingChatId: 0,
  latencyMs: 0,
  tokPerSec: 0,
  /** 本轮已产出的输出 token 估算（正文+思考），实时速度就按它的增量算 */
  streamTokens: 0,
  /** 首个正文字节的延迟（ms），用于运行状态条 */
  firstTokenMs: 0,
  /** 最后一次收到任何 SSE 事件的时刻，用于「无输出 > 2min」 */
  lastEventAt: 0,
  /** 当前正在前台运行的命令（run_command），用于「判定超时」按钮 */
  runningCmd: null,
  skillsPicker: false,
  modelPicker: false,
  /** 发送队列：一项是 { text, chatId }。带着归属才敢在「这条流跑完」时只倒自己那条会话的货 */
  queue: [],
  busyChats: {},
  /** 子智能体实时状态（只放**正在看的那条会话**的）：id -> { name, phase, model, iter, tool, result_preview, error } */
  subagents: {},
  /** chatId -> 本地消息数组（含 live），切会话/页面时保留 */
  msgBuf: {},
  /** 这条会话在服务端还有更早的消息没取回来（首屏只拉最近一段，见 openChat 里的 OPEN_LIMIT） */
  hasMoreEarlier: false,
  loadingEarlier: false,
  /** 流式每落地一批就 +1：ChatPage 跟着它滚到底。
      以前那边是对整个 messages 数组开 deep watch —— 每次批都要把每条消息的 steps/timeline 全走一遍，
      读数（_tmp_kh77/perf_probe.js）：一条会话流式 6.5 秒里样式重算 1641 次、主线程任务 3.0 秒。 */
  streamTick: 0,
  // busy 按「本会话是否有流在跑」派生：切到空闲会话仍能输入发送
  get busy() {
    return !!this.busyChats[this.chatId || 'tmp'];
  },
  // 兼容旧引用：审批横幅取队首
  get pendingApproval() {
    return this.approvals[0] || null;
  },
});

// 模式开关的落点：localStorage 是「全局默认」（新会话跟它），会话列是「这条会话显式选过」。
// 会话列为 -1 = 从没在这条会话上动过手 → openChat 读回时保持全局那份，不动。
// 以前这四个值只有 localStorage 一份，而且 openChat 读来的会话值会被 watch 倒灌回全局，
// 于是「切个会话把别的会话的开关也改了」；Plan 更惨：三条写库路全断（顶栏只改内存、
// body 里的 plan_mode 对已有会话被服务端忽略、弹窗新建会话写死 0）。
const MODE_FLAGS = {
  agentMode: { ls: 'nu_agent', col: 'agent_mode' },
  planMode: { ls: 'nu_plan', col: 'plan_mode' },
  readonlyMode: { ls: 'nu_readonly', col: 'readonly' },
};

// 只有思考档还留在这里：它有自己的 setThinkingLevel 写会话行，这里只维护全局默认那一份
watch(
  () => state.thinkingLevel,
  (think) => {
    try { localStorage.setItem('nu_think', think || 'auto'); } catch { /* ignore */ }
  }
);

// 按会话保存进行中的流：切换页面/会话不 abort
const streams = new Map();

/* ── 「本场流」状态的落点 ────────────────────────────────────────────────────
   界面里这些格子每个都只有一份（用量、任务清单、子智能体、运行中的命令、首字与速度），
   而后台那条会话的流一直在往里写 —— 谁最后写谁就是屏幕上那个数，跟正在看的会话无关。
   他报的「切项目再切回，自由会话的工作目录被同化」「压缩后上下文百分比一动不动」是同一族。
   现在事件只写**自己那条会话**的桶，人正在看的那条才镜像进 state 供界面显示。 */
const tasksByChat = {};      // chatId（新会话是 'tmp'）→ 侧栏 plan 任务清单
const subagentsByChat = {};  // chatId → { 子智能体 id → 状态 }
let usageRequest;
let openSeq = 0;             // openChat 的序号：几条切换同时在飞时只让最后那次的响应落地
const earlierByChat = new Map(); // 和各会话的消息缓冲对应，生成中切回时恢复游标状态

/* ── 输出速度与首字：0.2 秒一刷，读近 2 秒，**按会话分桶** ──────────────────────
   每个 tick（200ms）对**每一条在跑的会话**各算一次「近 2 秒内新增的输出估算 ÷ 这段时间」，
   屏幕上那格永远取当前会话那一桶。
   以前这一组是模块级单份（speedSamples / speedFinalized / genAccum…），_tmp_kh77/speed_crosschat_probe.js
   量出两条真的坏形状：
     · 后台那条会话的 done 把 speedFinalized 钉成 true → 屏幕上这条还在流，速度格却冻结（2.4 秒里只出 1 个值）；
     · 切会话把 firstTokenMs 清 0，切回来又拿「按下发送」那个锚点重记 → 首字成了整段墙钟（实测 2.6s，真值 38ms）。
   首字口径（第七十七轮拍的）：**按下发送 → 上游第一个包**（思考/正文/工具调用谁先到算谁），记一次就不再改。
   done 帧只在这一桶没量到首字时拿服务端 ttft_ms 兜底，不再覆盖客户端实测 —— 服务端那个起点是「本机后端
   把请求发出去」，不含按下发送到后端的排队与预处理，覆盖回来会偏小（实测 8ms 对 39ms）。
   手动停止没有 done 帧：收工时拿「本场产出 ÷ 本场生成时长」钉住那一桶（生成时段已跳过工具执行那些间隔）。 */
const SPEED_TICK_MS = 200;
const SPEED_WINDOW_MS = 2000;
// 两个产物之间隔这么久就算「这一段生成结束了」（中间在跑工具或在等审批）—— 别把那段墙钟算进速度
const GEN_GAP_MS = 1500;
let speedTimer = null;

const perfByChat = {};   // chatId（新会话是 'tmp'）→ 这一场的首字 / 速度 / 已产出估算 / 生成时段

function perfOf(key) {
  const k = key || 'tmp';
  if (!perfByChat[k]) {
    perfByChat[k] = {
      firstTokenMs: 0, tokPerSec: 0, streamTokens: 0,
      samples: [], segStart: 0, segLast: 0, segAccumMs: 0, finalized: false,
    };
  }
  return perfByChat[k];
}

/** 新一轮开始：这一桶整个换掉（旧的收尾值不许漏进新一轮） */
function resetPerf(key) {
  const p = perfOf(key);
  p.firstTokenMs = 0; p.tokPerSec = 0; p.streamTokens = 0;
  p.samples = []; p.segStart = 0; p.segLast = 0; p.segAccumMs = 0; p.finalized = false;
  return p;
}

function movePerf(from, to) {
  const k = from || 'tmp';
  if (!perfByChat[k]) return;
  perfByChat[to] = perfByChat[k];
  delete perfByChat[k];
}

/** 界面上那两格（首字 / tok/s）与已产出估算都来自屏幕上这条会话的桶 */
function mirrorPerf() {
  // 只看有没有这一桶：切到一个从没在本地流式过的会话时不凭空建桶（那会一路攒出几百个空对象）
  const p = perfByChat[state.chatId || 'tmp'];
  state.firstTokenMs = p ? p.firstTokenMs : 0;
  state.tokPerSec = p ? p.tokPerSec : 0;
  state.streamTokens = p ? p.streamTokens : 0;
}

/** 与服务端 agentsmd.estimateTokens 同一把尺：CJK 0.6 tok/字，其余 0.25 tok/字符 */
function estTok(s) {
  const str = String(s || '');
  const cjk = (str.match(/[一-鿿぀-ヿ]/g) || []).length;
  return cjk * 0.6 + (str.length - cjk) * 0.25;
}

/** 每来一个产物（正文 / 思考 / 工具调用）记一次：据此把「在生成」和「在等工具」分成两段 */
function markArtifact(p) {
  const now = Date.now();
  if (!p.segStart || now - p.segLast > GEN_GAP_MS) {
    if (p.segStart && p.segLast > p.segStart) p.segAccumMs += p.segLast - p.segStart;
    p.segStart = now;
  }
  p.segLast = now;
}

/** 本场累计的纯生成时长（秒），包含还开着的那一段 */
function genSeconds(p) {
  let ms = p.segAccumMs;
  if (p.segStart && p.segLast > p.segStart) ms += p.segLast - p.segStart;
  return ms / 1000;
}

/**
 * 首字：按下发送（reply._startedAt）→ 上游第一个包，**记一次就不再改**。
 * 没有锚点（_startedAt 丢了，例如换页后接回这趟流）时**什么都不写** ——
 * 以前写 0，屏幕上就是一个坏掉的「0.0s」。
 */
function markFirstToken(p, reply) {
  if (p.firstTokenMs) return;
  const at = reply && reply._startedAt;
  if (!at) return;
  p.firstTokenMs = Math.max(1, Date.now() - at);
}

function startSpeedTicker() {
  if (speedTimer) return;
  speedTimer = setInterval(() => {
    const now = Date.now();
    for (const key of Object.keys(perfByChat)) {
      const p = perfByChat[key];
      // 不在跑 / 已收尾的桶一律不动：否则「上一场的平均值」会被下一拍算成 0 刷掉
      if (p.finalized || !state.busyChats[key]) continue;
      p.samples.push({ t: now, tok: p.streamTokens });
      // 头那一个要留「比窗口老的那一个」，其余全留：这样 secs 稳定在 2 秒上下。
      // 条件以前写反成 `<= SPEED_WINDOW_MS`（把窗口内的都甩掉，只剩上一拍），secs 恒等于 0.2 秒，
      // 于是 `secs >= 0.4` 这道闸**从来没开过** —— 实时 tok/s 一个字都没刷过，屏幕上那个数一直是上一回合的收尾值
      // （他报的「tok 发生故障，不再按固定间隔刷新」真正的根因；用例见 client/__tests__/perf-per-chat-round77.test.js）。
      while (p.samples.length > 2 && now - p.samples[1].t > SPEED_WINDOW_MS) p.samples.shift();
      const head = p.samples[0];
      const secs = (now - head.t) / 1000;
      if (secs >= 0.4) p.tokPerSec = Math.max(0, p.streamTokens - head.tok) / secs;
    }
    mirrorPerf();
  }, SPEED_TICK_MS);
}
function stopSpeedTicker() {
  if (speedTimer) { clearInterval(speedTimer); speedTimer = null; }
}
/** 一条会话收工（done 或手动停止都走这里）：把那一桶钉成「本场产出 ÷ 本场生成时长」 */
function settlePerf(key) {
  const p = perfOf(key);
  if (p.finalized) return;
  const secs = genSeconds(p);
  if (secs > 0.2 && p.streamTokens > 0) p.tokPerSec = p.streamTokens / secs;
  p.finalized = true;
}
// 有**任何一条**会话在跑就开着表，全闲下来才停。
// 以前盯的是 state.busy（= 屏幕上这条在不在跑）：屏幕上开着一条空闲会话、后台那条在流时，
// 后台那一桶永远采不到样，切回去就看到速度停在 0。
watch(() => Object.keys(state.busyChats).length, (n) => {
  if (n > 0) startSpeedTicker(); else stopSpeedTicker();
});

// 顶栏那颗关闭键要问的「还有会话在回答中吗」：在跑的流 + 正在进行的压缩都算数
// （压缩也在改这条会话的上下文，中途关掉一样会把账打断）。计数只在这里写一处，见 stores/running.js。
watch([() => Object.keys(state.busyChats).length, () => state.pressing], ([n, pressing]) => {
  running.count = n + (pressing ? 1 : 0);
});


/** 服务端一条消息 → 界面用的形状（首屏与「加载更早」共用，别两份各写一遍） */
function normMessage(m) {
  return {
    id: m.id,
    role: m.role,
    content: m.content || '',
    reasoning: m.reasoning || '',
    steps: (Array.isArray(m.steps) ? m.steps : []).map((s) => ({
      ...s,
      output: s && s.output != null && typeof s.output !== 'string' ? safeJson(s.output) : s.output,
      diff: Array.isArray(s?.diff) ? s.diff : (s?.diff || null),
    })),
    timeline: null,
    // 老消息的轨迹在服务端被折叠了（打开会话时只回标记，省响应体积）：
    // 界面点「加载轨迹」时走 getMsgSteps 单独取。
    steps_folded: !!m.steps_folded,
    usage: m.usage || null,
    work_ms: Number(m.work_ms) || 0,
    turn_context: Array.isArray(m.turn_context) ? m.turn_context : null,
    model_name: m.model_name || '',
    // 托管模式：监工与工作者的话在同一条会话里，靠这个字段分气泡
    speaker: m.speaker || '',
    prompt_bypass: m.prompt_bypass ? 1 : 0,
  };
}
function safeJson(v) {
  try {
    return JSON.stringify(v, null, 2);
  } catch {
    return String(v);
  }
}

/** 实验室开关：存在 localStorage，随每次请求带上，只影响本次回合 */
function readLabs() {
  try {
    const o = JSON.parse(localStorage.getItem('nu_labs') || '{}');
    return { uncommittedTip: !!o.uncommittedTip, gitPreview: !!o.gitPreview, crossChat: !!o.crossChat };
  } catch {
    return {};
  }
}

/** 页面不在前台时才提醒：Web 通知优先，失败回落到系统通知接口 */
async function notifyHidden(title, body) {
  if (typeof window !== 'undefined' && window.khDesktop?.notify) {
    try { if ((await window.khDesktop.notify(title, body))?.handled) return; } catch { /* use web fallback */ }
  }
  try {
    if (document.visibilityState === 'visible') return;
  } catch { /* ignore */ }
  try {
    if ('Notification' in window) {
      if (Notification.permission === 'granted') {
        const n = new Notification(title, { body, tag: 'kharness' });
        n.onclick = () => { window.focus(); n.close(); };
        return;
      }
      if (Notification.permission !== 'denied') { try { Notification.requestPermission(); } catch { /* ignore */ } }
    }
  } catch { /* ignore */ }
  try { aiApi.systemNotify({ title, body }).catch(() => {}); } catch { /* ignore */ }
}

/** 固定（置顶）模型：只存本地，key 沿用旧版 nu_pin_models，读写都在这对函数里收口 */
const PIN_MODELS_KEY = 'nu_pin_models';

function readPinModels() {
  try {
    const raw = JSON.parse(localStorage.getItem(PIN_MODELS_KEY) || '[]');
    return new Set(Array.isArray(raw) ? raw.map(Number).filter(Boolean) : []);
  } catch {
    return new Set();
  }
}

function writePinModels(set) {
  try {
    localStorage.setItem(PIN_MODELS_KEY, JSON.stringify([...set]));
  } catch { /* ignore */ }
}

/**
 * 单例门闩。
 *
 * 以前这里每次都完整跑一遍 setup，而 ChatPage / ChatDock / TerminalDock / RemoteFiles
 * 四个组件各调一次 useChatStore() —— 于是各自建了一条 EventSource 订阅 /api/ai/events，
 * 同一帧被处理 3~4 遍：界面上一次提问冒出好几份一模一样的 AI 回复（他报的「三个 AI」「内容还是俩」）。
 * state 本来就是模块级 reactive，共享没问题；真正该只建一次的是这些闭包（peerStream / streams / peerLive）。
 */
let _storeInstance = null;

export function useChatStore() {
  if (_storeInstance) return _storeInstance;
  const activeChat = computed(() => state.chats.find((c) => c.id === state.chatId) || null);
  const activeProject = computed(
    () => state.projects.find((p) => p.id === activeChat.value?.project_id) || null
  );
  const freeChats = computed(() => state.chats.filter((c) => !c.project_id));
  const currentModel = computed(() => state.models[state.modelIdx] || null);
  const modelName = computed(
    () => currentModel.value?.display_name || currentModel.value?.model_id || ''
  );
  const chatTitle = computed(() => activeChat.value?.title || '未命名会话');
  // 审批横幅只针对当前会话；其它会话挂起的审批切回去才显示（服务端 180s 超时自动拒绝）
  const currentApprovals = computed(() =>
    state.approvals.filter((a) => !a.chat_id || a.chat_id === state.chatId)
  );
  /** 正在看的这条会话的提问（ask_user 按会话分桶，见 state.questions） */
  const currentQuestion = computed(() => state.questions[state.chatId || 'tmp'] || null);
  /** 队列里属于当前会话的那几条（横幅只该数自己这几条） */
  const queued = computed(() =>
    state.queue.filter((q) => (q.chatId || 'tmp') === (state.chatId || 'tmp'))
  );
  let nextQueueId = 1;
  const queueOwner = () => state.chatId || 'tmp';
  const findQueued = (id) => state.queue.findIndex((q) => q.id === id);
  function removeQueued(id) {
    const i = findQueued(id);
    if (i < 0) return null;
    return state.queue.splice(i, 1)[0] || null;
  }
  function updateQueued(id, text) {
    const item = state.queue[findQueued(id)];
    if (!item) return false;
    const value = String(text ?? '').trim();
    if (!value && !(item.attachments || []).length) return false;
    item.text = value;
    return true;
  }
  function moveQueued(id, delta) {
    const positions = [];
    state.queue.forEach((q, i) => { if ((q.chatId || 'tmp') === queueOwner()) positions.push(i); });
    const at = positions.findIndex((i) => state.queue[i].id === id);
    const target = at + (delta < 0 ? -1 : 1);
    if (at < 0 || target < 0 || target >= positions.length) return false;
    const a = positions[at];
    const b = positions[target];
    const [row] = state.queue.splice(a, 1);
    state.queue.splice(b, 0, row);
    return true;
  }
  /** 队列项 → 立刻插话。当前回合还在跑时由服务端软中断并注入；刚结束则立即作为下一条发送。 */
  async function interjectQueued(id) {
    const item = state.queue[findQueued(id)];
    if (!item) return false;
    if ((item.attachments || []).length) { toast('含附件的排队消息暂不支持插话，请等待自动发送或删除后重填。', 'warn', 4000); return false; }
    if (item.bypassSystem) { toast('忽略系统提示词的消息不能作为插话，请等待自动发送。', 'warn', 4000); return false; }
    const text = String(item.text || '').trim();
    if (!text) return false;
    if (readMentions(text).length) { toast('含 @ 引用的消息请等待队列自动发送，插话不会展开引用。', 'warn'); return false; }
    if (text.length > 20000) { toast('插话内容最多 20000 字，请缩短后再试。', 'warn', 4000); return false; }
    const key = item.chatId || 'tmp';
    if (!state.chatId || key !== queueOwner()) return false;
    try {
      const res = await aiApi.interject(state.chatId, text);
      if (res?.active) {
        removeQueued(id);
        if (Array.isArray(res.items)) state.insertItems = res.items;
        else if (!state.insertItems.includes(text)) state.insertItems = [...state.insertItems, text];
        toast('已作为插话发送，AI 会立即处理。', 'info', 2500);
        return true;
      }
      if (queueOwner() !== key) return false;
      removeQueued(id);
      if (Array.isArray(res?.items)) state.insertItems = res.items;
      toast('当前回复已结束，立即发送这条消息。', 'info', 2000);
      await send(item.text, { attachments: (item.attachments || []).slice(), bypassSystem: item.bypassSystem, fromQueue: true });
      return true;
    } catch (e) {
      toastErr(e, '插话失败');
      return false;
    }
  }

  /** 输入框 Ctrl + Enter：直接把草稿作为插话交给当前回合，不进入发送队列。
      注入前会留在待注入列表里，上方胶囊可继续编辑、排序、删除或新增。 */
  async function interjectDraft() {
    const chatId = state.chatId;
    if (!chatId) { toast('先选择会话', 'warn'); return false; }
    const text = String(state.draft ?? '').trim();
    const attachments = state.attachments || [];
    if (attachments.length) {
      toast('含附件的消息不能作为插话，请用 Enter 发送。', 'warn', 4000);
      return false;
    }
    if (!text) return false;
    if (text.length > 20000) { toast('插话内容最多 20000 字，请缩短后再试。', 'warn', 4000); return false; }
    if (readMentions(text).length) { toast('含 @ 引用的消息不能作为插话，请用 Enter 发送。', 'warn', 4000); return false; }
    const clearDraft = () => {
      state.draft = '';
      if (state.chatId) delete state.drafts[state.chatId];
    };
    try {
      const res = await aiApi.interject(chatId, text);
      if (state.chatId !== chatId) return false;
      if (res?.active) {
        if (Array.isArray(res.items)) state.insertItems = res.items;
        else if (!state.insertItems.includes(text)) state.insertItems = [...state.insertItems, text];
        clearDraft();
        toast('已作为插话发送，AI 会立即处理。', 'info', 2500);
        return true;
      }
      if (Array.isArray(res?.items)) state.insertItems = res.items;
      clearDraft();
      toast('当前回复已结束，立即发送这条消息。', 'info', 2000);
      await send(text, { fromInterject: true });
      return true;
    } catch (e) {
      toastErr(e, '插话失败');
      return false;
    }
  }

  async function refreshTree() {
    // 列表页也要订阅事件流：以前只有 openChat 才建，人停在列表页时
    // 另一端新建/删掉的会话根本推不过来（他报的「电脑上建了会话，手机/另一端要刷新才看见」）
    ensurePeerStream();
    const [ps, cs] = await Promise.all([aiApi.getProjects(), aiApi.getChats({ lean: 1 })]);
    let pinnedSet = new Set();
    let projectPinnedSet = new Set();
    try {
      pinnedSet = new Set(JSON.parse(localStorage.getItem('nu_pinned_chats') || '[]'));
      projectPinnedSet = new Set(JSON.parse(localStorage.getItem('nu_pinned_projects') || '[]'));
    } catch { /* ignore */ }
    // open 按折叠清单算，**不再写死 true**：以前每发一条消息（chat 帧 → refreshTree）
    // 就把用户折叠好的项目全展开回来（第七十四轮 ③）
    state.projects = (ps || []).map((p) => ({
      ...p,
      open: !isCollapsed('p', p.id),
      pinned: !!(Number(p.pinned) || projectPinnedSet.has(p.id)),
    }));
    state.chats = (cs || []).map((c) => ({
      ...c,
      pinned: !!(Number(c.pinned) || pinnedSet.has(c.id)),
    }));
    for (const p of state.projects) {
      p.chats = state.chats.filter((c) => c.project_id === p.id);
    }
  }

  /** 左栏点项目/远端项目的行头：内存翻一下，同时记进折叠清单（不记就活不到下一次刷新） */
  function toggleProjectOpen(id) {
    const p = state.projects.find((x) => x.id === id);
    if (!p) return;
    p.open = !p.open;
    setCollapsed('p', id, !p.open);
  }

  async function refreshModels() {
    const res = await aiApi.getModels();
    const list = Array.isArray(res) ? res : res?.list || [];
    const pins = readPinModels();
    state.models = list
      .filter((m) => !m.disabled)
      .map((m) => ({ ...m, pinned: pins.has(m.id) ? 1 : 0 }));
    // 固定的排在最前（下拉与弹窗共用这一顺序），其余保持服务端 id 顺序
    state.models.sort((a, b) => (b.pinned - a.pinned) || (a.id - b.id));
    // 当前会话显式用过的那个模型优先；没有（新会话/从没选过）才回落到全局那份默认
    try {
      const prefer = state.chatId && state.chatModelId ? state.chatModelId : Number(localStorage.getItem('nu_model_id') || 0);
      const idx = state.models.findIndex((m) => m.id === prefer);
      if (idx >= 0) state.modelIdx = idx;
      else if (state.modelIdx >= state.models.length) state.modelIdx = 0;
    } catch {
      if (state.modelIdx >= state.models.length) state.modelIdx = 0;
    }
  }

  function persistModel() {
    const m = state.models[state.modelIdx];
    if (m) {
      // 会话行的那份是「这条会话显式选过的模型」，openChat/refreshModels 都以它为先
      state.chatModelId = m.id;
      try { localStorage.setItem('nu_model_id', String(m.id)); } catch { /* ignore */ }
      if (state.chatId) {
        try { aiApi.updateChatSettings(state.chatId, { model_row_id: m.id }); } catch { /* ignore */ }
      }
    }
  }

  /**
   * 固定 / 取消固定模型。列表里被禁用的模型不在 state.models 中，
   * 所以持久化以 localStorage 现值为基准增删，避免一次保存把隐藏的固定项抹掉。
   */
  function toggleModelPin(id, on) {
    const row = state.models.find((m) => m.id === id);
    if (row) row.pinned = on ? 1 : 0;
    const set = readPinModels();
    if (on) set.add(id);
    else set.delete(id);
    writePinModels(set);
    state.models.sort((a, b) => (b.pinned - a.pinned) || (a.id - b.id));
    const cur = currentModel.value;
    if (cur) {
      const idx = state.models.findIndex((m) => m.id === cur.id);
      if (idx >= 0) state.modelIdx = idx;
    }
  }

  /**
   * 改一个模式开关。两处一起落：localStorage 当「全局默认」（新会话跟它），
   * 会话列当「这条会话显式选过」—— 他 2026-10-10 定的口径就是「会话留空=跟随全局」。
   */
  async function setModeFlag(key, on) {
    const spec = MODE_FLAGS[key];
    if (!spec) return;
    state[key] = !!on;
    try { localStorage.setItem(spec.ls, state[key] ? '1' : '0'); } catch { /* ignore */ }
    if (spec.col && state.chatId) {
      try { await aiApi.updateChatSettings(state.chatId, { [spec.col]: state[key] ? 1 : 0 }); } catch { /* 没写成也别卡住界面：下一条请求仍带当前值 */ }
    }
  }

  /**
   * 会话行那份配置应用到界面：模型、三个开关、审批档、思考档、温度、脱敏词、工作目录。
   * 「打开会话」和「这条会话还在生成、切回来」两条路都必须走它 —— 以前快路径整个跳过这一段，
   * 于是 a 在跑时切去 _b 再切回 a，界面留着 _b 的模型，下一次请求就把 a 真发给那个模型
   * （他 2026-10-11 报的那条；Ctrl+R 能变回来正因为库里那条行一直是对的）。
   */
  function applyChatMeta(chat) {
    if (!chat) return;
    state.planMode = !!chat.plan_mode;
    // Agent / 只读：会话列 -1 = 这条会话从没手动开关过，保持全局默认那份（localStorage 初始值）
    if (Number(chat.agent_mode) >= 0) state.agentMode = Number(chat.agent_mode) === 1;
    if (Number(chat.readonly) >= 0) state.readonlyMode = Number(chat.readonly) === 1;
    // 模型按会话隔离：会话行有值就以它为准（他 2026-10-10 的口径）。
    // 行里那个模型已被删/被禁用（不在 state.models 里）时不动，继续用全局那份，免得界面显示一个空模型。
    state.chatModelId = Number(chat.model_row_id) || 0;
    if (chat.model_row_id) {
      const mi = state.models.findIndex((m) => m.id === chat.model_row_id);
      if (mi >= 0) state.modelIdx = mi;
    }
    // 显示服务端算出的**生效值**；会话行非空才算「本会话显式覆盖」
    state.approvalExplicit = !!chat.approval_mode;
    state.approvalMode = chat.approval_effective || chat.approval_mode || state.approvalGlobal || 'default';
    state.thinkingLevel = chat.thinking_level || state.thinkingLevel || 'auto';
    state.temperature = chat.temperature ?? 0.7;
    state.frequency_penalty = chat.frequency_penalty ?? 0;
    state.presence_penalty = chat.presence_penalty ?? 0;
    state.censoredWords = chat.censored_words || '';
    state.cwd = chat.cwd || '';
    // 上下文窗口：行里 0 = 没单独设定（跟随模型上限，那个数由这一轮的 usage 帧带），
    // 所以只在有显式值时才盖，免得把界面已有的生效值清成 0。
    if (Number(chat.context_limit) > 0) {
      state.contextLimit = Number(chat.context_limit);
      state.contextConfigured = Number(chat.context_limit);
    }
    // 用量也一起回读（/chats/:id/settings 带这一份）：切回一条正在生成的会话时，
    // 那条快路径不拉整段历史，百分比就只能靠这里给的数 —— 不读的就是上一条会话留下的值。
    // 注意这只管「上下文占用」那一行；`state.usage` 是**回合 token 明细**（另一把尺），
    // 由 syncTurnUsage 从消息里倒查，别拿这份上下文口径的 {used,limit} 去覆盖它。
    if (chat.usage) {
      // 这里给的是**权威的生效值**（服务端按「会话设定 → 模型上限 → 全局默认 → 上游实测天花板」
      // 解析出来的窗口），0 也有意义 = 一个窗口都没配。所以无条件写 ——
      // 以前那两个 `> 0` 守卫会让「切到一条没配窗口的会话」继续显示上一条会话的百分比，
      // 看着像这条会话真的占了那么多。
      state.contextUsed = Number(chat.usage.used) || 0;
      state.contextNext = Number(chat.usage.next_request) || 0;
      state.contextLive = Number(chat.usage.live) || 0;
      state.contextLimit = Number(chat.usage.limit) || 0;
      // 你设的那个数（分母可能是 min(设定, 实测能力)，两者不同时以这一个为准回填设置框）
      state.contextConfigured = Number(chat.usage.configured_limit) || Number(chat.context_limit) || 0;
    }
  }

  /**
   * 右栏「本轮输入 / 输出 / 缓存 / 思考」那四格的数据源：倒查最后一条带 usage 的 assistant 消息。
   * 以前这四格只活在 done 帧写进来的内存里，一刷新就被上下文口径那份（used/limit）盖成 0，
   * 也没有「上一轮的结果」可看（他第七十四轮报的那条）。现在每回合随消息落库，切回来还在。
   */
  function syncTurnUsage() {
    for (let i = state.messages.length - 1; i >= 0; i--) {
      const m = state.messages[i];
      if (m.role === 'assistant' && m.usage) { state.usage = m.usage; return; }
    }
    state.usage = {};
  }

  /**
   * 快路径（这条会话还在生成）也回服务端读配置：只取那一小份，不拖整段消息。
   * 老后端没这条路由（404）就退回整份 GET —— 宁可多拉一次消息，也不能让界面留着别条会话的模型。
   */
  async function loadChatMeta(id, seq) {
    let chat = null;
    try {
      chat = await aiApi.getChatSettings(id, { defer_usage: 1 });
    } catch (e) {
      try { chat = (await aiApi.getChat(id, { limit: 1, defer_steps: 1, defer_usage: 1 }))?.chat || null; } catch { /* 读不到就保持现状，别把切换卡住 */ }
    }
    // 等回来时人可能已经切到别的会话了 —— 别把这条会话的配置写到别人身上
    if (seq === openSeq && state.chatId === id) applyChatMeta(chat);
  }

  /** 首屏取多少条：够铺满十几屏、也够「展开更早」翻几批；更早的走 loadEarlier 补 */
  const OPEN_LIMIT = 32;

  function refreshOpenContextUsage(id, seq) {
    if (typeof aiApi.getChatContextUsage !== 'function') return;
    const request = usageRequest = new AbortController();
    const tick = state.streamTick;
    const before = state.contextUsed;
    void aiApi.getChatContextUsage(id, request.signal).then(({ usage } = {}) => {
      if (!usage || request.signal.aborted || seq !== openSeq || id !== state.chatId
          || state.streamTick !== tick || state.contextUsed !== before) return;
      applyContextUsage(usage);
    }).catch(() => {}).finally(() => { if (usageRequest === request) usageRequest = null; });
  }

  function applyContextUsage(usage) {
    state.contextLimit = usage.limit || 0;
    state.contextConfigured = usage.configured_limit || 0;
    state.contextUsed = usage.used || 0;
    state.contextNext = usage.next_request || 0;
    state.contextLive = usage.live || 0;
  }

  /** 历史页只读消息；同一页在途时不重复请求，快速切走再切回也不接收旧结果。 */
  async function loadEarlier(n = 20) {
    const id = state.chatId;
    if (!id || !state.hasMoreEarlier || state.loading || state.loadingEarlier) return;
    const cursor = state.messages.find((m) => Number.isSafeInteger(m.id) && m.id > 0)?.id;
    if (!cursor) return;
    const seq = openSeq;
    state.loadingEarlier = true;
    try {
      const res = await aiApi.getChat(id, { limit: n, before: cursor, history_only: 1, defer_steps: 1 });
      if (seq !== openSeq || state.chatId !== id) return;
      const list = state.messages;
      if (list.find((m) => Number.isSafeInteger(m.id) && m.id > 0)?.id !== cursor) return;
      const older = (res?.messages || []).filter((m) => Number.isSafeInteger(m.id) && m.id > 0 && m.id < cursor).map(normMessage);
      state.hasMoreEarlier = older.length > 0 && !!res?.has_more;
      earlierByChat.set(id, state.hasMoreEarlier);
      if (!older.length) return 0;
      // 正在生成时，SSE 持有同一数组引用；在原数组前加，不换掉它。
      list.unshift(...older);
      state.msgBuf[id] = list;
      return older.length;
    } finally {
      if (seq === openSeq && state.chatId === id) state.loadingEarlier = false;
    }
  }

  async function openChat(id, { flush = true } = {}) {
    ensurePeerStream();   // 订阅别的端发起的那一轮（幂等）
    // 序号守卫：连着切两条会话时，两趟 GET 会在网上错身而过。
    // 谁后回来谁覆盖 —— 于是「自由会话切去某个项目再切回来，工作目录变成了那个项目的根」
    // 这种只在手快时才出现、Ctrl+R 又好回去的毛病（第七十三轮 ①，不稳定复现的正是竞态的形状）。
    const seq = ++openSeq;
    usageRequest?.abort();
    // 载入中：界面据此显示「正在载入会话…」，而不是先闪一下空态再突然冒出消息
    if (id) state.loading = true;
    try {
    if (state.chatId && state.chatId !== id) {
      state.msgBuf[state.chatId] = state.messages;
    }
    // 输入框草稿按会话各存一份：切走时把当前这条存进 drafts，切回来再取出来。
    // 以前是一个全局 draft，在会话 A 打了半句切到 B，那半句会原样带到 B 的输入框里
    // （既不丢也不算，纯属串台）；反过来切回 A 时应该还能看到自己没发出去的那半句。
    if (state.chatId && state.chatId !== id) {
      if (String(state.draft || '').trim()) state.drafts[state.chatId] = state.draft;
      else delete state.drafts[state.chatId];
    }
    if (state.chatId !== id) state.draft = id && state.drafts[id] ? state.drafts[id] : '';
    // 附件同草稿一个口径：切走时存进这条会话的桶，切回来原样取出来。
    if (state.chatId !== id) {
      const key = state.chatId || 'tmp';
      if (state.attachments.length) state.attachmentsByChat[key] = state.attachments.slice();
      else delete state.attachmentsByChat[key];
    }
    if (state.chatId !== id) state.attachments = (state.attachmentsByChat[id || 'tmp'] || []).slice();
    if (state.chatId !== id) {
      applyContextUsage({});
      state.usage = {};
      state.messages = [];
      state.cwd = '';
      state.insertItems = [];
      state.loadedSkills = [];
    }
    state.chatId = id;
    state.loadingEarlier = false;
    // 生成中快路径复用会话的消息缓冲，同时恢复这份缓冲对应的分页状态。
    state.hasMoreEarlier = earlierByChat.get(id) === true;
    // 切会话：命令运行态属于「本场流」，不带过去（心跳 15s 内会重新点亮）；
    // 首字与速度**不是**清掉，而是换成目标会话自己那一桶 —— 清掉会让切回正在生成的那条时
    // 拿「按下发送」的锚点重记一次，屏幕上就成了整段墙钟（第七十七轮实测 2.6s / 真值 38ms）
    state.runningCmd = null;
    mirrorPerf();
    state.lastEventAt = Date.now();
    // 子智能体与 plan 清单换成这条会话自己那份桶（还没写过就是空），流里的帧再补
    state.subagents = { ...(subagentsByChat[id] || {}) };
    state.tasks = tasksByChat[id] || [];

    const inflight = streams.get(id) || peerTurns.get(String(id));
    const cached = state.msgBuf[id];
    if (inflight?.live && cached) {
      // 生成中：用本地缓冲，live 同一引用继续被流写入
      state.messages = cached;
      if (!state.messages.includes(inflight.live)) state.messages.push(inflight.live);
      // 消息可以不重新拉，**配置与用量必须回服务端读一次** —— 以前这条快路径整段省了，
      // 于是模型/开关/工作目录/百分比全留着上一条会话的值
      await Promise.all([loadChatMeta(id, seq), refreshTasks(id, seq)]);
      if (seq !== openSeq) return;
    } else {
      // 只取最近一段：几百条消息一次性回传 + 解析 + 建响应式代理，就是「切会话卡一下」的主因。
      // 更早的在人点「加载更早」时再按 before 往前翻（服务端支持 limit/before，见 routes/ai.js）。
      const res = await aiApi.getChat(id, { limit: OPEN_LIMIT, defer_steps: 1, defer_usage: 1 });
      if (seq !== openSeq) return;   // 迟到的上一条会话的响应：一个字都不许再写
      const chat = res?.chat || {};
      state.messages = (res?.messages || []).map(normMessage);
      state.hasMoreEarlier = !!res?.has_more;
      earlierByChat.set(id, state.hasMoreEarlier);
      state.tasks = res?.tasks || [];
      tasksByChat[id] = state.tasks;
      if (seq === openSeq) state.loading = false;
      applyChatMeta(chat);
      if (res?.usage) applyContextUsage(res.usage);
      // 流式中的 live 回复挂回列表
      if (inflight?.live && !state.messages.includes(inflight.live)) {
        state.messages.push(inflight.live);
      }
      state.msgBuf[id] = state.messages;
    }
    // 右栏那四格换成这条会话自己的「上一轮明细」（两条路径都要，见 syncTurnUsage）
    syncTurnUsage();
    void refreshSidecar(id, seq);
    refreshOpenContextUsage(id, seq);
    // 切回来时这条会话空闲、队列里还攒着它自己的话：补发出去（切走时没发的那半）
    if (seq === openSeq) state.loading = false;
    if (flush) flushQueue(id);
    } finally {
      // 异常、seq 不符、正常结束都复位：否则一条读失败的会话会让界面永远停在「载入中」
      if (seq === openSeq) state.loading = false;
    }
  }

  /** 侧栏 plan 清单：按会话读，回来时人可能已经切走了 —— 只写给原来那条会话 */
  async function refreshTasks(chatId, seq = openSeq) {
    if (!chatId) return;
    try {
      const t = await aiApi.getTasks(chatId);
      const list = Array.isArray(t) ? t : (t?.tasks || []);
      if (seq !== openSeq) return;
      tasksByChat[chatId] = list;
      if (state.chatId === chatId) state.tasks = list;
    } catch { /* 读不到保持现状，别把切换卡住 */ }
  }

  async function refreshSidecar(chatId, seq = openSeq) {
    if (!chatId) return;
    try {
      const [ins, sk] = await Promise.all([
        aiApi.getInsert(chatId),
        aiApi.getChatSkills(chatId, { loaded_only: 1 }),
      ]);
      // 这两格也是「正在看的那条会话」的：等回来时人切走了就不写（否则侧栏显示别条会话的待注入项）
      if (seq === openSeq && state.chatId === chatId) {
        state.insertItems = ins?.items || [];
        state.loadedSkills = sk?.loaded || [];
      }
    } catch { /* optional */ }
  }

  async function newProject(name, root_path, remote_id) {
    // remote_id 非空 = 远端项目：root_path 是远端绝对路径，校验由后端走 SFTP 做
    await aiApi.createProject({ name, root_path, ...(remote_id ? { remote_id } : {}) });
    await refreshTree();
  }

  /**
   * 左栏右键「编辑项目」：改显示名与工作目录。
   * 两个字段都只是库里的值 —— 后端不会（也不许）去移动、重命名或创建磁盘上的任何文件/目录。
   * 目录改了以后落在新根之外的会话会被重置成新根，条数在返回里，交给调用方说清楚。
   */
  async function editProject(id, patch) {
    const res = await aiApi.updateProject(id, patch);
    await refreshTree();
    return res;
  }

  async function newChat(projectId, remoteId) {
    const model = currentModel.value;
    if (!model) {
      toast('请先在「模型管理」中添加模型', 'warn');
      return null;
    }
    // 挂哪个项目只由调用方给，这里不再悄悄兜底。
    // 以前这句是 `projectId || activeProject?.id`：新建弹窗里选了「不关联项目」（null）会被兜回当前活动项目，
    // 用户看到的就是「明明选了不关联，会话却出现在项目下面」。「默认=当前项目」这件事只该在弹窗预填那一次
    // （ChatPage.onNewChat），落到建会话这一步必须照实传。
    const pid = projectId ?? null;
    const res = await aiApi.createChat({
      model_row_id: model.id,
      project_id: pid,
      // 不挂项目也能开远端会话：直接告诉后端这条对话属于哪台机器
      remote_id: pid ? undefined : (remoteId || undefined),
      plan_mode: state.planMode,
      title: '未命名会话',
    });
    await refreshTree();
    return res;
  }

  async function removeChat(id) {
    await aiApi.deleteChat(id);
    // 这条会话的本地桶一起清：留着下次同一个 id 复用会把旧消息显示成新会话的
    delete state.msgBuf[id];
    earlierByChat.delete(id);
    delete tasksByChat[id];
    delete subagentsByChat[id];
    delete state.questions[id];
    if (state.chatId === id) {
      state.chatId = null;
      state.messages = [];
      state.tasks = [];
      state.subagents = {};
    }
    await refreshTree();
  }

  async function branchChat(id) {
    const res = await aiApi.branchChat(id);
    await refreshTree();
    return res;
  }

  async function renameChat(id, title) {
    await aiApi.updateChatSettings(id, { title });
    await refreshTree();
  }

  async function pinChat(id, pinned) {
    const on = !!pinned;
    let stored = true;
    try {
      await aiApi.updateChatSettings(id, { pinned: on ? 1 : 0 });
    } catch { stored = false; /* 后端无字段时用本地固定 */ }
    const c = state.chats.find((x) => x.id === id);
    if (c) c.pinned = on ? 1 : 0;
    try {
      const key = 'nu_pinned_chats';
      const set = new Set(JSON.parse(localStorage.getItem(key) || '[]'));
      if (!stored && on) set.add(id);
      else set.delete(id);
      localStorage.setItem(key, JSON.stringify([...set]));
    } catch { /* ignore */ }
    await refreshTree();
  }

  async function pinProject(id, pinned) {
    const on = !!pinned;
    const p = state.projects.find((x) => x.id === id);
    if (p) p.pinned = on ? 1 : 0;
    let stored = true;
    try {
      await aiApi.pinProject(id, on ? 1 : 0);
    } catch { stored = false; /* 后端无字段时退到本地固定，refreshTree 合并本地清单 */ }
    try {
      const key = 'nu_pinned_projects';
      const set = new Set(JSON.parse(localStorage.getItem(key) || '[]'));
      if (!stored && on) set.add(id);
      else set.delete(id);
      localStorage.setItem(key, JSON.stringify([...set]));
    } catch { /* ignore */ }
    await refreshTree();
  }

  async function openInExplorer(path) {
    if (!path) return false;
    try {
      await aiApi.revealPath(path);
      toast('已在资源管理器中打开', 'info');
      return true;
    } catch {
      toast('打开失败', 'error');
      return false;
    }
  }

  function pushMessage(msg) {
    state.messages.push({
      id: msg.id ?? null,
      role: msg.role,
      content: msg.content || '',
      reasoning: msg.reasoning || '',
      steps: msg.steps || [],
      timeline: msg.timeline || null,
      usage: msg.usage || null,
      model_name: msg.model_name || '',
      speaker: msg.speaker || '',
      prompt_bypass: msg.prompt_bypass ? 1 : 0,
    });
  }

  function lastAssistant() {
    for (let i = state.messages.length - 1; i >= 0; i--) {
      if (state.messages[i].role === 'assistant') return state.messages[i];
    }
    return null;
  }

  function tlPush(reply, item) {
    if (!reply.timeline) reply.timeline = [];
    reply.timeline.push(item);
    state.streamTick++;
  }
  function tlAppendText(reply, text) {
    if (!text) return;
    if (!reply.timeline) reply.timeline = [];
    const last = reply.timeline[reply.timeline.length - 1];
    if (last && last.kind === 'text') {
      last.text += text;
    } else {
      reply.timeline.push({ kind: 'text', text });
    }
    reply.content += text;
    // streamTick 由 flushStream 统一 +1（一批一次），这里不再动 —— 见 flushStream 的注释
  }
  /* 同一段思考不许被过程提示切成两张卡（#243）。
     任何非 delta/reason 的事件都会先封口缓冲区，于是服务端每遇 429 限流 / 超时 / 参数重试发的那条
     note 一插进来，后面的思考就只能新开一条 reason —— 用户看到的是「一段思考被截成两段」。
     note 不是模型在动手，往回找段时越过它；碰到正文或工具卡才算真的换段了。 */
  function tailReason(tl) {
    for (let i = tl.length - 1; i >= 0; i--) {
      const it = tl[i];
      if (it.kind === 'reason') return it;
      if (!(it.kind === 'step' && it.type === 'note')) return null;
    }
    return null;
  }
  function tlAppendReason(reply, text) {
    if (!text) return;
    if (!reply.timeline) reply.timeline = [];
    const r = tailReason(reply.timeline);
    if (r) r.text += text;
    else reply.timeline.push({ kind: 'reason', text });
    reply.reasoning += text;
    // streamTick 同样交给 flushStream 统一 +1
  }

  /* 流式合并刷新（#231）：SSE 每来一块就改一次响应式数据 → 每块渲染一次。
     攒到 ~30ms 再落地，一次渲染替掉十几次的重排重绘；入库文本一个字没改（那是服务端的事），
     界面最多钝 30ms。别用 requestAnimationFrame 当唯一驱动：窗口没焦点时它被节流到 ~1/s，
     他会看到「切回来才刷」，所以用定时器。

     #251 缓冲区必须是**有序队列**，不能按 kind 分两个桶。
     以前是 {text:'', reason:''}，落地时固定「先正文、后思考」—— 只要一个 30ms 窗口里
     正文和思考都落了块，屏幕上就被强制换成「正文在前、思考在后」，他报的两个症状都出在这：
       · 真实顺序 思考R1 → 正文T：落成 T | R1，下一窗口的 R2 因尾部是正文只能另开一张卡
         → 一段连续的思考被正文劈成两半；
       · 真实顺序 正文T1 → 思考R → 正文T2：落成 T1 T2 | R，而 tlAppendText 只与「紧邻的」
         text 合并，T1/T2 被这张思考卡隔开后**再也合不回去** → 一段连续的正文被思考强行分开。
     按到达顺序入队、按顺序落地，这两个形状就都不会出现。 */
  /* 落一批的间隔是**自适应**的（#251 起）。
     固定 30ms 在短回复上很顺，但他报的「文本过长时整个程序会卡」正是这条路：
     流式那一段每落一次就要把整段正文重新过一遍 marked + DOMPurify + hljs，
     几万字的段落一次就是几十毫秒，30ms 一次等于把主线程占满（还要跟布局抢时间）。
     所以按「已落地的正文长度」分档，再拿上一批的实测耗时兜底：
     短会话仍是 30ms（看不出差别），贵的自动降到 140~300ms —— 视觉上依旧连续，
     而一批里攒的字符更多，总工作量没变，只是不再互相打架。 */
  const FLUSH_BASE = 30;
  function flushDelay(reply) {
    const len = String(reply.content || '').length;
    const base = len > 20000 ? 140 : len > 6000 ? 80 : len > 2000 ? 50 : FLUSH_BASE;
    const cost = Number(reply._flushCost) || 0;
    return Math.min(300, Math.max(base, Math.round(cost * 3)));
  }
  function queueStream(reply, kind, text) {
    if (!text) return;
    if (!reply._buf) reply._buf = [];
    reply._buf.push({ kind, text });
    if (reply._bufQueued) return;
    reply._bufQueued = true;
    setTimeout(() => { reply._bufQueued = false; flushStream(reply); }, flushDelay(reply));
  }
  /* 把攒下的块按**到达顺序**落地（合并判定仍交给 tlAppendText / tailReason）。
     清空缓冲要在落地之前做：tlAppend* 会改响应式数据、可能引发重入的 flush。 */
  function flushStream(reply) {
    reply._bufQueued = false;
    const buf = reply._buf;
    if (!buf || !buf.length) return;
    reply._buf = [];
    const t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : 0;
    for (const it of buf) {
      if (it.kind === 'reason') tlAppendReason(reply, it.text);
      else tlAppendText(reply, it.text);
    }
    if (t0) reply._flushCost = performance.now() - t0;   // 给下一批定间隔用
    // 一批只让 streamTick 动一次：它是「重渲染 + 跟着滚」的驱动源，
    // 以前批里每段各加一次（批里有 3 段就白渲染 3 遍）。tlAppend* 里那两个 ++ 已挪到这里。
    state.streamTick++;
  }

  /**
   * SSE 事件分发。
   * @param ctx 这条流的归属：{ chatId }，新建会话那首轮在 chat 帧里从 null 换成真实 id。
   *   凡是往「界面那一格」写的状态都要先问一句 `here()` —— 人不在看这条会话就不许动。
   *   不传 ctx 的调用（单测直接灌事件序列）等于「正在看的就是这条」，行为照旧。
   */
  function handleEvent(evt, reply, ctx) {
    const t = evt.t;
    updateFloatingPhase(reply, evt);
    if (t === 'usage' || t === 'compress' || t === 'done') {
      const usage = t === 'done' ? { used:evt.context_used, limit:evt.context_limit } : evt;
      const used = t === 'compress' && evt.phase === 'done' ? evt.after : (usage?.next ?? usage?.next_request ?? usage?.used);
      if (used != null && Number.isFinite(Number(used))) reply._floatingUsed = Number(used);
      if (Number(usage?.limit) > 0) reply._floatingLimit = Number(usage.limit);
      if (Number(usage?.threshold) > 0) reply._floatingThreshold = Number(usage.threshold);
    }
    const c = ctx || { chatId: state.chatId || null };
    // 判断「这条流是不是屏幕上那一场」必须在改 c.chatId 之前问，否则新建会话首轮自己就把自己踢掉了
    const here = () => c.chatId === (state.chatId || null);
    if (here()) state.lastEventAt = Date.now();
    // 增量之外的任何事件都要先把攒着的文字落地，否则顺序会串（工具卡插在一截正文前面）
    if (t !== 'delta' && t !== 'reason') flushStream(reply);
    if (t === 'chat') {
      // 新建会话这轮才拿到 id：顺手把服务端算出的生效审批模式接过来显示（内存里选的那份就此落地）
      const onScreen = here();
      const prevId = c.chatId;
      const nextId = evt.chat_id || c.chatId;
      if (nextId && nextId !== prevId) {
        // 新会话首次拿到 id：把 'tmp' 上的流登记与消息缓冲迁到真实 id
        const inflight = streams.get(prevId || 'tmp');
        if (inflight) {
          streams.delete(prevId || 'tmp');
          streams.set(nextId, inflight);
        }
        if (state.busyChats[prevId || 'tmp']) {
          const nb = { ...state.busyChats };
          delete nb[prevId || 'tmp'];
          nb[nextId] = true;
          state.busyChats = nb;
        }
        if (state.msgBuf[prevId || 'tmp']) {
          state.msgBuf[nextId] = state.msgBuf[prevId || 'tmp'];
          delete state.msgBuf[prevId || 'tmp'];
        }
        if (state.questions[prevId || 'tmp']) {
          state.questions[nextId] = state.questions[prevId || 'tmp'];
          delete state.questions[prevId || 'tmp'];
        }
        if (tasksByChat[prevId || 'tmp']) {
          tasksByChat[nextId] = tasksByChat[prevId || 'tmp'];
          delete tasksByChat[prevId || 'tmp'];
        }
        if (subagentsByChat[prevId || 'tmp']) {
          subagentsByChat[nextId] = subagentsByChat[prevId || 'tmp'];
          delete subagentsByChat[prevId || 'tmp'];
        }
        // 首字 / 速度那一桶也跟着搬：不然新建会话首轮拿到 id 之后，界面上那两格会掉回空桶
        movePerf(prevId, nextId);
        // 关键：登记这次迁移，让发起方收尾时按新 key 清理。
        // 否则 send() 仍拿住旧的 'tmp' 去 delete，真实 id 的 busy 永久残留，
        // 之后每一次发送都会被当成「本会话正在生成」塞进队列——表现为撤回重发卡死。
        reply._busyKey = nextId;
      }
      c.chatId = nextId;
      // 人早就切到别的会话了：这条流只把自己的归属记清楚，界面一格都不写
      // （以前这里无条件 `state.chatId = nextId`，后台新建的会话会把正在看的会话抢走）
      if (!onScreen) { refreshTree(); return; }
      if (evt.approval_effective) state.approvalMode = evt.approval_effective;
      state.chatId = nextId;
      const cRow = state.chats.find((x) => x.id === evt.chat_id);
      if (cRow && evt.title) cRow.title = evt.title;
      if (evt.user_message_id) {
        for (let i = state.messages.length - 1; i >= 0; i--) {
          if (state.messages[i].role === 'user') {
            state.messages[i].id = evt.user_message_id;
            if (typeof evt.user_content === 'string') state.messages[i].content = evt.user_content;
            if (evt.user_prompt_bypass) state.messages[i].prompt_bypass = 1;
            break;
          }
        }
      }
      refreshTree();
    } else if (t === 'turn_context') {
      reply.turn_context = Array.isArray(evt.entries) ? evt.entries : null;
    } else if (t === 'session_title') {
      const row = state.chats.find(x => Number(x.id) === Number(evt.chat_id || c.chatId));
      if (row && evt.title) row.title = evt.title;
      refreshTree();
    } else if (t === 'model') {
      reply.model_name = evt.name;
    } else if (t === 'delta') {
      // 首字 / 生成时段 / 已产出估算一律写**这条流自己那一桶**（后台那几条也在流，不能只在屏幕上时才记），
      // 只有看着这条会话时才把它镜像到界面上那两格
      const p = perfOf(c.chatId);
      markArtifact(p);
      markFirstToken(p, reply);
      p.streamTokens += estTok(evt.text);
      if (here()) mirrorPerf();
      queueStream(reply, 'text', evt.text || '');
    } else if (t === 'reason') {
      const rt = evt.text || '';
      const p = perfOf(c.chatId);
      markArtifact(p);
      markFirstToken(p, reply);
      p.streamTokens += estTok(rt);
      if (here()) mirrorPerf();
      queueStream(reply, 'reason', rt);
    } else if (t === 'compress') {
      // 「先压缩上下文、再回答」要在消息流里看得见：一条 compress 步骤卡，
      // start → done/skipped/failed 就地更新同一张卡（timeline 那边存的是 ref，改 ref 即改显示）
      let st = null;
      for (let i = reply.steps.length - 1; i >= 0; i--) {
        if (reply.steps[i].type === 'compress' && reply.steps[i].phase === 'start') { st = reply.steps[i]; break; }
      }
      const isNew = !st;
      if (isNew) {
        // threshold / manual 必须一起抄：卡片那句「已达 X%」要说的是**当时生效的阈值**，
        // 前端自己兜一个 80 的话，用户把设置改成 60 后流式期间就还在报 80%（他第七十四轮报的那条）
        st = { type: 'compress', name: '压缩上下文', phase: evt.phase, used: evt.used, limit: evt.limit, percent: evt.percent, from: evt.from, basis: evt.basis, threshold: evt.threshold, manual: evt.manual };
        reply.steps.push(st);
      }
      if (evt.phase === 'running') {
        // 进度心跳：只更新时间，不改阶段（改了卡片会从「转圈压缩中」变成别的图标）
        st.elapsed_ms = evt.elapsed_ms;
        // 摘要正文的流式增量（同 pressChat 的卡片）：展开就能看到压缩器正在写什么
        if (evt.out) { st.out = (st.out || '') + evt.out; st.chars = evt.chars ?? st.out.length; st.streaming = true; }
        if (evt.retry) { st.retry = true; st.note = evt.note || '正在重写摘要'; st.out = ''; }
      } else if (evt.phase !== 'start') {
        st.phase = evt.phase;
        st.after = evt.after ?? st.after;
        st.after_basis = evt.after_basis ?? st.after_basis;
        st.chars = evt.chars ?? st.chars;
        st.archived = evt.archived ?? st.archived;
        st.summary = evt.summary ?? st.summary;
        st.message = evt.message ?? st.message;
      }
      if (isNew) tlPush(reply, { kind: 'step', ref: st, ...st });
      // 压缩卡片本身属于这条流（reply），照写；界面那一格用量只有在看着这条会话时才动。
      // 而且取的是**压缩后**的那份：帧里的 used 是压缩前的量，after 才是压完的实际占用 ——
      // 以前只写 used，于是「压完了百分比一动不动，看着像压了个空的」（第七十三轮 ②）。
      if (here()) {
        const shown = evt.phase === 'done' && Number(evt.after) > 0 ? Number(evt.after) : Number(evt.used);
        if (shown > 0) state.contextUsed = shown;
        if (Number(evt.limit) > 0) state.contextLimit = Number(evt.limit);
        if (Number(evt.configured) > 0) state.contextConfigured = Number(evt.configured);
      }
    } else if (t === 'tool') {
      // 工具调用也是上游产物：它到了才算「这轮已经出字」，而它后面那段执行时间不算生成
      {
        const p = perfOf(c.chatId);
        markArtifact(p);
        markFirstToken(p, reply);
        if (here()) mirrorPerf();
      }
      const st = { type: 'tool', name: evt.name, args: evt.args };
      reply.steps.push(st);
      tlPush(reply, { kind: 'step', ref: st, ...st });
    } else if (t === 'tool_result') {
      let out = evt.output;
      if (out != null && typeof out !== 'string') {
        try { out = JSON.stringify(out, null, 2); } catch { out = String(out); }
      }
      const st = {
        type: 'result',
        name: evt.name,
        output: out,
        error: typeof evt.error === 'string' ? evt.error : (evt.error != null ? String(evt.error) : null),
        path: evt.path || null,
        undo_id: evt.undo_id || null,
        undone: false,
        diff: Array.isArray(evt.diff) ? evt.diff : (evt.diff || null),
        new_file: !!evt.new_file,
        image_token: evt.image_token || null,   // 截图类工具：图就在服务端内存里，按 token 取
      };
      reply.steps.push(st);
      tlPush(reply, { kind: 'step', ref: st, ...st });
      if (st.undo_id && (st.name === 'delete_file' || st.name === 'delete_dir' || st.name === 'rename_file')) {
        recycle.add({
          id: `undo-${st.undo_id}`,
          undo_id: st.undo_id,
          kind: '文件',
          name: st.path || (st.args && st.args.path) || st.name,
          path: st.path || (st.args && st.args.path) || '',
          // 归属写这条流自己的会话，不是界面当前那格 —— 后台会话删的文件不该记到正在看的会话名下
          chat_id: c.chatId,
        });
      }
    } else if (t === 'note' || t === 'insert_injected') {
      if (t === 'insert_injected' && here()) {
        // 一条只注入一次：注入即清空服务端缓冲，界面状态条同步消失
        state.insertItems = [];
      }
      const st = {
        type: 'note',
        message:
          t === 'insert_injected'
            ? `已注入 ${evt.count} 条插话或临时提示词`
            : String(evt.message ?? ''),
      };
      reply.steps.push(st);
      tlPush(reply, { kind: 'step', ref: st, ...st });
    } else if (t === 'approval') {
      soundApproval();
      // 服务端可同时挂起多条审批：入队，队首渲染，target 用于「始终允许」建规则
      state.approvals = state.approvals.concat([{
        id: evt.id,
        _floatingRun: c.runId,
        tool: evt.tool,
        args: evt.args,
        reason: evt.reason,
        level: evt.level,
        target: evt.target || null,
        is_high: !!evt.is_high,
        mode: evt.mode || state.approvalMode,
        chat_id: evt.chat_id || c.chatId,
        // 「审阅」要的数据：服务端在弹审批前算好的真 diff / 命令原文 / 目标文件信息（#214）
        preview: evt.preview || null,
      }]);
      notifyHidden('KHarness 需要审批', `${evt.tool}：${evt.reason || '敏感操作'}`);
    } else if (t === 'question') {
      soundQuestion();
      // 提问按会话落桶：后台那条会话问的，不许顶掉正在看的这条会话的提问横幅
      state.questions[c.chatId || 'tmp'] = {
        id: evt.id,
        _floatingRun: c.runId,
        question: evt.question,
        options: evt.options || [],
        chat_id: evt.chat_id || c.chatId,
        // ask_user 一次问多题时服务端按顺序下发，序号只用来显示「第 i/N 题」
        q_index: Number(evt.q_index) || 1,
        q_total: Number(evt.q_total) || 1,
      };
      notifyHidden('AI 等待回答', String(evt.question || '').slice(0, 120));
    } else if (t === 'approval_expired') {
      // 服务端到点按拒绝处理并删掉了挂起的审批：卡片必须跟着退场。
      // 留着它，用户点哪颗键都是一个 404，而且永远点不掉（他报的「赖着不走」）。
      state.approvals = state.approvals.filter((a) => a.id !== evt.id);
    } else if (t === 'approval_resolved') {
      // 手机端已裁决（批准/拒绝）：电脑端那张审批卡跟着退场。
      // 以前手机裁决只让服务端内部 Promise 放行、AI 继续跑，电脑端卡没收到任何事件，
      // 一直挂着点一下就是一个 404（他报的「手机审批完电脑端弹窗还在」）。
      state.approvals = state.approvals.filter((a) => a.id !== evt.id);
    } else if (t === 'question_expired') {
      const qk = c.chatId || 'tmp';
      if (state.questions[qk]?.id === evt.id) delete state.questions[qk];
    } else if (t === 'question_resolved') {
      // 手机端已回答/取消了提问：电脑端那条提问横幅跟着退场。
      const qk = c.chatId || 'tmp';
      if (state.questions[qk]?.id === evt.id) delete state.questions[qk];
    } else if (t === 'cmd_running') {
      // run_command 开始/结束：驱动「判定超时」按钮与已跑时长 —— 只在看着这条会话时写
      if (here()) {
        state.runningCmd = evt.command
          ? { command: String(evt.command), startedAt: Date.now(), elapsedMs: 0 }
          : null;
      }
    } else if (t === 'usage') {
      // 回合中途的用量刷新（Agent 每读完一批工具就发一次）：右侧百分比要跟着往上走，
      // 而不是整回合结束才跳一下 —— 以前那种「连读几十个文件界面纹丝不动」就是这么来的。
      // 反过来也成立：后台会话的用量帧不许写进正在看的这条会话的百分比（第七十三轮 ②）。
      if (here()) {
        if (Number(evt.used) > 0) state.contextUsed = Number(evt.used);
        if (evt.next != null) state.contextNext = Number(evt.next) || 0;
        if (evt.live != null) state.contextLive = Number(evt.live) || 0;
        if (Number(evt.limit) > 0) state.contextLimit = Number(evt.limit);
        if (Number(evt.configured) > 0) state.contextConfigured = Number(evt.configured);
      }
    } else if (t === 'heartbeat') {
      // 15s 一次；命令运行时带 pid/command/elapsed_ms
      if ((evt.command || evt.pid) && here()) {
        if (!state.runningCmd) {
          state.runningCmd = { command: String(evt.command || ''), startedAt: Date.now() - (evt.elapsed_ms || 0), elapsedMs: evt.elapsed_ms || 0 };
        } else {
          state.runningCmd.elapsedMs = evt.elapsed_ms || Date.now() - state.runningCmd.startedAt;
          state.runningCmd.pid = evt.pid || null;
        }
      }
    } else if (t === 'tasks') {
      // 侧栏 plan 清单按会话分桶，正在看的那条才镜像给界面
      const tk = c.chatId || 'tmp';
      tasksByChat[tk] = evt.tasks || [];
      if (here()) state.tasks = tasksByChat[tk];
    } else if (t === 'subagent') {
      // 子智能体进度：右栏面板据此实时更新；开始/结束各在正文里落一条 note
      // 状态按会话分桶（后台会话派出的子智能体不许混进这一栏），正在看的那条才镜像给界面
      const sk = c.chatId || 'tmp';
      const bucket = subagentsByChat[sk] || (subagentsByChat[sk] = {});
      const cur = bucket[evt.id] || { id: evt.id };
      cur.name = evt.name || cur.name || evt.id;
      cur.phase = evt.phase;
      if (evt.model) cur.model = evt.model;
      if (evt.tool) cur.tool = evt.tool;
      if (evt.phase === 'start') {
        cur.iter = 0;
        cur.task = evt.task || '';
        // subagentId 带在卡片上：点这张卡要看的是那个分身的执行步骤（ChatMessage 据此变成可点）
        const st = { type: 'note', subagentId: evt.id, message: `派出子智能体「${cur.name}」（只读）：${evt.task || ''}` };
        reply.steps = reply.steps || [];
        reply.steps.push(st);
        tlPush(reply, { kind: 'step', ref: st, ...st });
      } else if (evt.phase === 'tool') {
        cur.iter = (cur.iter || 0) + 1;
      } else if (evt.phase === 'done' || evt.phase === 'failed' || evt.phase === 'killed') {
        cur.status = evt.phase;
        cur.result = evt.result || '';
        cur.error = evt.error || '';
        const st = {
          type: 'note',
          subagentId: evt.id,
          message: evt.phase === 'done'
            ? `子智能体「${cur.name}」已交回结论（${String(evt.result || '').length} 字）`
            : `子智能体「${cur.name}」${evt.phase === 'killed' ? '被停止' : '失败'}：${evt.error || ''}`,
        };
        reply.steps = reply.steps || [];
        reply.steps.push(st);
        tlPush(reply, { kind: 'step', ref: st, ...st });
        // 结论不再凭空画一个「子智能体」气泡（第七十七轮他的口径：像工具返回一样直接交给 AI，
        // 界面上要看就点上面那条 note 进详情窗，结论在窗尾）。服务端也不落消息表了。
      }
      bucket[evt.id] = cur;
      if (here()) state.subagents = { ...bucket };
    } else if (t === 'done') {
      soundDone();
      if (!reply.errorText && !evt.cancelled) void notifyHidden('KHarness 任务已结束', '本轮回复已完成，点击返回 KHarness。');
      reply.latency_ms = evt.latency_ms || 0;
      reply.work_ms = evt.latency_ms || 0;
      // 回合收尾的这几格（延迟 / 首字 / 平均速度 / 用量 / 任务 / 运行命令）都是「屏幕上这一场」的，
      // 后台那条流跑完不许把它们换掉 —— 换了他就会看到「百分比压完不降」「速度突然变成别条会话的」
      const fin = here();
      if (evt.usage) reply.usage = evt.usage;
      if (evt.tasks) tasksByChat[c.chatId || 'tmp'] = evt.tasks;
      // 这一回合的收尾数先进**自己那一桶**（后台那条流跑完不许把屏幕上这两格换掉）
      {
        const p = perfOf(c.chatId);
        // 首字：客户端按下发送那把表已经记上了就用它（口径就是「按下发送→第一个包」）；
        // 只有接回别人的流这种没锚点的情况，才拿服务端 ttft_ms 兜底
        if (!p.firstTokenMs && evt.ttft_ms > 0) p.firstTokenMs = evt.ttft_ms;
        const outTok = evt.usage && evt.usage.completion_tokens > 0 ? evt.usage.completion_tokens : p.streamTokens;
        const genSecs = evt.gen_ms > 0 ? evt.gen_ms / 1000 : genSeconds(p);
        if (outTok > 0 && genSecs > 0.2) p.tokPerSec = outTok / genSecs;
        p.finalized = true;
      }
      if (fin) {
        if (evt.latency_ms) state.latencyMs = evt.latency_ms;
        mirrorPerf();
        if (evt.usage) state.usage = evt.usage;
        // 百分比只认服务端那一份：done 事件带的 context_used 是回合结束后按锚点重算的
        // （锚点 = 上游真实 prompt+completion，还含工具 schema 的开销）。
        // 以前这里用 evt.usage.prompt_tokens 覆盖一次 —— 少了 completion，等于一轮结束后换了一把尺。
        if (evt.context_used > 0) state.contextUsed = evt.context_used;
        // 回合结束：这一发（含工具结果）已经退场了，那句「本轮整包 X%」必须跟着收掉，
        // 否则它会在对话结束后一直挂在那儿，看着像「上下文还没降下来」。
        state.contextLive = 0;
        if (evt.tasks) state.tasks = evt.tasks;
        if (evt.context_limit != null) state.contextLimit = evt.context_limit;
        state.runningCmd = null;
      }
    } else if (t === 'error') {
      soundError();
      // 只记 errorText，由页面底部红条呈现（可撤回重发），不污染正文
      reply.errorText = String(evt.message || '未知错误');
      logErr({
        kind: 'sse',
        where: `本轮出错${evt.model ? ' · ' + evt.model : ''}`,
        summary: reply.errorText,
        detail: String(evt.detail || evt.note || JSON.stringify(evt.context || evt.raw || '')).slice(0, 1200),
      });
      notifyHidden('KHarness 本轮出错', reply.errorText.slice(0, 120));
      // 自动重试打光才断的（429/5xx）：红条上那颗键改叫「重试」，别让人以为一点就又是失败
      reply.retryExhausted = !!evt.retry_exhausted;
      // 已经吐出字却被打断 → 标未完成，下方留「继续生成」（服务端同一口径落库，刷新后还在）。
      // 一个字没出就不标：那时「继续」在上游没有锚点可接，红条那颗「重试」才是对的用法。
      if (String(reply.content || '').trim()) reply.unfinished = true;
    }
  }

  /**
   * 把队列里攒着的那条发出去 —— 只能在「它所属的那条会话」空闲且正看着它时发。
   * 以前回合结束是无条件 `state.queue.shift()` 然后 send()：人中途从 A 切到 B，
   * A 跑完就把本来要给 A 的下一条发进了 B（队列里没有归属信息，谁都拦不住）。
   */
  function flushQueue(chatId) {
    const key = chatId || 'tmp';
    if ((state.chatId || 'tmp') !== key) return Promise.resolve();
    if (state.busyChats[key]) return Promise.resolve();
    const i = state.queue.findIndex((q) => (q.chatId || 'tmp') === key);
    if (i < 0) return Promise.resolve();
    const [item] = state.queue.splice(i, 1);
    // 返回那条 promise：监工交棒要等队列里的用户消息发完才接下一棒（口径见 send 收尾）
    return send(item.text, { attachments: item.attachments, bypassSystem: item.bypassSystem, fromQueue: true }).catch(() => { /* send 内部已有红条与 toast，这里不再叠一层 */ });
  }

  async function send(content, opts = {}) {
    if (state.loading && !opts.fromQueue) return;
    const continueMode = !!opts.continue;
    let text = continueMode ? '' : String(content ?? state.draft ?? '').trim();
    const rawInput = text;
    const attachments = continueMode ? [] : (opts.attachments || []);
    const documents = attachments.filter(item => item.kind === 'paste');
    if (!continueMode && !text && !attachments.length) return;
    // /prompt-bypass（简写 /pb）：去掉命令前缀后照常发送，但本轮不携带任何系统提示词
    let bypassSystem = !continueMode && !!opts.bypassSystem;
    if (!continueMode && !bypassSystem) {
      const m = /^\/(?:prompt-bypass|pb)(?:\s+([\s\S]*))?$/.exec(text);
      if (m) {
        const body = String(m[1] || '').trim();
        if (!body) {
          return toast('用法：/prompt-bypass <提示词>（简写 /pb <提示词>）', 'warn', 4000);
        }
        text = body;
        bypassSystem = true;
      }
    }
    if (bypassSystem && documents.length) {
      if (opts.fromQueue) state.attachments = [...attachments, ...state.attachments];
      return toast('忽略系统提示词的消息不支持粘贴文档附件。', 'warn', 4000);
    }
    if (documents.length && !state.agentMode) {
      if (opts.fromQueue) state.attachments = [...attachments, ...state.attachments];
      return toast('发送粘贴文档前，请先开启 Agent 模式。', 'warn');
    }

    // 命令拦截与「\ 转义」都放在入队判断之前：命令不进队列，行首 \ 让 / 开头的文本当消息发出
    if (!continueMode && !bypassSystem && !attachments.length && (text.startsWith('/') || text.startsWith('\\'))) {
      if (text.startsWith('\\')) {
        text = text.slice(1);
      } else {
        // 先把输入框清空再执行：命令一旦抛错（压缩超时、窗口校验 400…），
        // 原来那句 `state.draft = ''` 永远走不到 —— 表现就是「按了回车命令执行了、字还留在框里」。
        state.draft = '';
        try {
          const handled = await runCommand(text);
          if (handled) return;
        } catch (e) {
          toastErr(e, `命令 ${text.split(' ')[0]} 执行失败`);
          return;
        }
      }
    }

    const busyId = state.chatId || 'tmp';
    // 压缩中同样算「这条会话被占着」：它在归档旧消息、重写摘要与锚点，这时候发出去的一轮
    // 手里攥的是压缩前那份整包、记的却是压缩后的账，两边都对不上（他报的「压缩中还能发消息」）。
    // 处理方式与「生成中」一样：进队列，压完由 pressChat 的收尾自动补发。
    const pressingHere = state.pressing && state.pressingChatId === state.chatId;
    // 本会话生成中：进消息队列，答完自动发送。队列项带着归属，收尾才敢只对号倒货
    if (!continueMode && (state.busyChats[busyId] || pressingHere)) {
      state.queue.push({ id: nextQueueId++, text, chatId: busyId, attachments, bypassSystem });
      if (opts.attachments && !opts.fromQueue) state.attachments = [];
      state.draft = '';
      if (state.chatId) delete state.drafts[state.chatId];
      toast(`已加入队列（${queued.value.length}）`, 'info', 2000);
      return;
    }
    if (continueMode && (state.busyChats[busyId] || pressingHere)) return;

    // 多模型池（「先点优先」）已于 2026-11-30 整条删掉：每条会话只用它自己选中的那一个模型，
    // 失败就报错，不再偷偷换下一个。一个模型都没选时先把话放回输入框，别发一个注定失败的请求。
    const pool = [currentModel.value?.id].filter(Boolean);
    if (!pool.length) {
      if (!continueMode) state.draft = text;
      return toast('暂无可用模型，请在模型管理中启用', 'warn', 5000);
    }

    const original = rawInput;
    if (!continueMode && !opts.fromQueue) {
      state.draft = '';
      if (state.chatId) delete state.drafts[state.chatId];
      if (opts.attachments) state.attachments = [];
    }
    const images = attachments.filter(a => a.isImage && a.token).map(a => '[[img:' + a.token + ']]');
    const sources = attachments.filter(a=>a.kind==='source' && a.path).map(a=>sourceMarker(a.path));
    text = [text, ...images, ...sources].filter(Boolean).join(String.fromCharCode(10));
    const preview = [text, ...documents.map((_, i) => '[[paste:' + '0'.repeat(32) + ':' + (i + 1) + ']]')].filter(Boolean).join(String.fromCharCode(10));
    if (!continueMode) pushMessage({ role: 'user', content: preview, prompt_bypass: bypassSystem ? 1 : 0 });
    const reply = { role: 'assistant', content: '', reasoning: '', steps: [], usage: null, model_name: '', unfinished: false };
    pushMessage(reply);
    const live = state.messages[state.messages.length - 1];
    live._startedAt = Date.now();
    // 新一轮：这一桶从零开始（旧的收尾值不许漏进来），并把界面换成它
    resetPerf(state.chatId);
    mirrorPerf();
    state.runningCmd = null;
    state.lastEventAt = Date.now();
    if (busyId) state.busyChats = { ...state.busyChats, [busyId]: true };

    const runId = state.chatId || 'tmp';
    // 这条流的归属句柄：handleEvent 每写一次界面那几格都要先问它「你还在屏幕上吗」。
    // 新建会话首轮那个 chat 帧会把它从 null 换成真实 id（并搬走 'tmp' 上的登记）。
    const ctx = { chatId: state.chatId || null };
    let accepted = false;
    const st = openChatStream(
      {
        model_row_id: pool[0],
        pool,
        chat_id: state.chatId,
        project_id: state.chatId ? undefined : activeProject.value?.id || undefined,
        plan_mode: state.planMode,
        content: text,
        prompt_bypass: bypassSystem || undefined,
        paste_documents: documents.length ? documents.map(a => a.text) : undefined,
        agent: state.agentMode,
        // 工作目录只在**新建会话**那一刻有用（服务端拿它给新行做种子）。已有会话一律以库里的
        // 会话行为准，请求体这份只是界面当时的显示 —— 切过会话后的过期值不能再去喂服务端
        // （他报的「自由会话切去某项目再切回，目录被那个项目同化」，第七十三轮 ①）。
        cwd: state.chatId ? undefined : (state.cwd || undefined),
        readonly: state.readonlyMode,
        // 只有用户为**这条会话**显式选过才发具体值；否则发空串 = 跟随全局，
        // 服务端就不会把会话行钉成一个前端缓存的旧值。
        approval_mode: state.approvalExplicit ? state.approvalMode : '',
        thinking_level: state.thinkingLevel || undefined,
        labs: readLabs(),
        continue: continueMode,
      },
      {
        onEvent: (evt) => { if (evt.t === 'chat' && evt.user_message_id) accepted = true; handleEvent(evt, live, ctx); },
        onError: (e) => {
          updateFloatingPhase(live, { t:'error' });
          live.errorText = String(e.message || '请求失败');
          live.unfinished = true;
          // 进台账：这条往往是「初始报错」，后面任何一条红条点击复制时都该带得上它
          logErr({ kind: 'sse', where: '流式中断', summary: live.errorText, detail: String(e.stack || e.message || '') });
        },
        onAbort: () => {
          updateFloatingPhase(live, { t:'stopped' });
          live.unfinished = true;
        },
        onRunId: (rid) => { ctx.runId = rid; rememberSelfRun(rid); },
      }
    );
    streams.set(runId, { abort: st.abort, live });
    await st.done;
    flushStream(live);
    if (!['done','stopped','error'].includes(live._floatingPhase)) {
      live.unfinished = true;
      updateFloatingPhase(live, { t:'error' });
    }
    // 收尾按「迁移后的 key」清理：新会话首轮流里 chat 事件会把登记从 'tmp' 迁到真实 id，
    // 只删 runId 会让真实 id 的 busy 与流永久残留，导致后续发送全被塞进队列（撤回重发卡死）
    const finalKey = live._busyKey || runId;
    if (streams.get(finalKey)?.live === live || streams.get(finalKey)?.abort === st.abort) streams.delete(finalKey);
    if (finalKey !== runId && streams.get(runId)?.live === live) streams.delete(runId);
    if ((finalKey || 'tmp') === (state.chatId || 'tmp')) state.runningCmd = null;
    if (ctx.runId) {
      state.approvals = state.approvals.filter(a => a._floatingRun !== ctx.runId);
      if (state.questions[finalKey]?._floatingRun === ctx.runId) delete state.questions[finalKey];
    }
    // 本轮什么都没产出（例如服务端拒绝继续、连接立刻失败）→ 撤掉空气泡，把错误挂到上一条回复。
    // 要在**这条流自己那份**消息数组里做：人可能已经切到别的会话，state.messages 是别人的列表
    const ownerArr = state.msgBuf[finalKey] || state.msgBuf[runId] || state.messages;
    let liveIdx = ownerArr.indexOf(live);
    if (!accepted && !continueMode) {
      if (liveIdx > 0 && ownerArr[liveIdx - 1].role === 'user' && !ownerArr[liveIdx - 1].id) {
        ownerArr.splice(liveIdx - 1, 1);
        liveIdx--;
      }
      if ((state.chatId || 'tmp') === runId) {
        state.attachments = [...attachments, ...state.attachments];
        if (!state.draft) state.draft = original;
      } else {
        state.attachmentsByChat[runId] = [...attachments, ...(state.attachmentsByChat[runId] || [])];
        if (original && !state.drafts[runId]) state.drafts[runId] = original;
      }
    }
    if (liveIdx >= 0 && !live.content.trim() && !(live.reasoning || '').trim() && !(live.steps || []).length) {
      const errText = live.errorText;
      ownerArr.splice(liveIdx, 1);
      if (errText) {
        let prev = null;
        for (let i = ownerArr.length - 1; i >= 0; i--) {
          if (ownerArr[i].role === 'assistant') { prev = ownerArr[i]; break; }
        }
        // 挂到上一条回复的红条上（那条才有「复制完整报错」的上下文）；没有上一条才直接弹 toast
        if (prev) prev.errorText = errText;
        else toast(errText, 'error', 5000, '', errReport({ message: errText }, errText, { where: '本轮流式中断', request: `POST /api/ai/chat chat=${finalKey || '(新会话)'}` }));
      }
    }
    if (busyId || finalKey) {
      const next = { ...state.busyChats };
      for (const key of [busyId, finalKey]) {
        if (!streams.has(key) && !peerTurns.has(String(key))) delete next[key];
      }
      state.busyChats = next;
      // 这一场收工：把那一桶钉住（正常结束 done 已经钉过，settlePerf 自己会跳过；
      // 手动停止 / 断流没有 done 帧，就靠这里拿本场生成时长收尾）
      settlePerf(busyId);
      if (finalKey) settlePerf(finalKey);
      mirrorPerf();
    }
    await refreshTree();
    // 队列里属于这条会话的下一条：接着发（人已经切走时 flushQueue 自己会拦，不会把话发到别处）
    await flushQueue(finalKey || busyId);
    // 监工交棒过来的这一轮跑完了：等队列里的用户消息也发完，再回叫监工接下一棒
  }

  function stop() {
    // 仅停当前会话的流
    const key = state.chatId || 'tmp';
    const cur = streams.get(key);
    cur?.abort();
    // 光断 SSE 不够：服务端要收到明确指令才 abort 上游（工具跑着的时候它根本不看 SSE 断没断）
    if (state.chatId) aiApi.stopChat(state.chatId).catch(() => { /* 已经结束，忽略 */ });
    state.runningCmd = null;
    // 这条会话派出去、还在跑的分身也要一起停（他第七十五轮点的那条）。
    // 在跑的回合那边 SSE 一断，服务端 onAbort 已经会连带 killChat；但人工从右栏下发的任务
    // 根本没有这条连接，所以这里补一枪，别让主会话都停了分身还在烧额度
    const chatId = state.chatId;
    if (!chatId) return;
    const bucket = subagentsByChat[chatId];
    // 先就地标成「已被停止」再发请求：界面不该等着一趟网络才改脸色，
    // 而这一格本来就是屏幕上这条会话的镜像（stop() 只对当前会话生效）
    if (bucket) {
      for (const k of Object.keys(bucket)) {
        if (bucket[k].phase === 'start' || bucket[k].phase === 'tool') bucket[k] = { ...bucket[k], phase: 'killed' };
      }
      state.subagents = { ...bucket };
    }
    aiApi.killSubagentsByChat(chatId).catch(() => { /* 停不掉也别把「停止」这一步报错弹出来，连接本来就断了 */ });
  }

  async function runCommand(text) {
    const [name, ...rest] = text.slice(1).split(/\s+/);
    const args = rest.join(' ').trim();
    switch (name) {
      case 'dir':
        if (!args) return toast('用法：/dir <路径>', 'warn'), true;
        await setCwd(args);
        return true;
      case 'model': {
        if (!args) {
          state.modelPicker = true;
          return true;
        }
        const m = state.models.find((x) => String(x.id) === args || x.model_id === args || x.display_name === args);
        if (!m) return toast('未找到模型', 'warn'), true;
        state.modelIdx = state.models.indexOf(m);
        persistModel();   // 不落盘的话刷新后又跳回旧模型
        toast(`已切换模型：${m.display_name || m.model_id}`, 'success');
        return true;
      }
      case 'mode': {
        const parts = args.toLowerCase().split(/\s+/).filter(Boolean);
        const flag = parts[0] || '';
        const want = parts[1] || 'on';
        const switches = {
          plan: ['planMode', 'Plan 规划'],
          agent: ['agentMode', 'Agent 工具'],
          readonly: ['readonlyMode', '只读'],
          'read-only': ['readonlyMode', '只读'],
        };
        if (!flag) {
          const on = (v) => (v ? '开' : '关');
          return toast(
            `Agent ${on(state.agentMode)} · Plan ${on(state.planMode)} · 只读 ${on(state.readonlyMode)} · `
            + `审批 ${state.approvalMode}`,
            'info', 6000
          ), true;
        }
        if (switches[flag]) {
          const [key, label] = switches[flag];
          const next = want === 'on' ? true : want === 'off' ? false : !state[key];
          await setModeFlag(key, next);
          toast(`${label}：${state[key] ? '开' : '关'}`, 'success');
          return true;
        }
        if (APPROVAL_MODES.includes(flag)) {
          const before = state.approvalMode;
          await setApprovalMode(flag);
          // FULL-SEND 那条确认框被点了「取消」时值不会变，别 toast 成功
          if (state.approvalMode === before && flag !== before) return true;
          toast(`本会话审批模式：${approvalLabels[flag]}`, 'success');
          return true;
        }
        return toast('用法：/mode [plan|agent|readonly] [on|off|toggle]，或 /mode default|strict|auto|exempt|fullsend', 'warn'), true;
      }
      case 'insert':
        if (args === '--clear') {
          await clearInserts();
          return true;
        }
        if (!args) return toast('用法：/insert <内容> 或 /insert --clear', 'warn'), true;
        await addInsert(args);
        return true;
      case 'skills-load':
        state.skillsPicker = true;
        return true;
      case 'unload-skill': {
        const skill = args.replace(/^@?\$/, '');
        if (!skill) return toast('用法：/unload-skill <技能名称>', 'warn'), true;
        const chatId = state.chatId;
        if (!chatId) return toast('请先选择会话', 'warn'), true;
        const result = await aiApi.unloadChatSkill(chatId, skill);
        if (state.chatId === chatId) state.loadedSkills = result.loaded;
        else await refreshSidecar(state.chatId);
        const scope = result.scope === 'project' ? '当前项目' : '当前会话';
        toast(result.removed ? `已取消「${skill}」在${scope}的常驻` : `「${skill}」未在${scope}常驻`, result.removed ? 'success' : 'info');
        return true;
      }
      case 'press':
        await pressChat();
        return true;
      case 'context': {
        const n = parseInt(args, 10);
        if (!Number.isInteger(n)) return toast('用法：/context <token数>', 'warn'), true;
        await setContext(n);
        return true;
      }
      case 'exit':
        await setModeFlag('agentMode', false);
        toast('已退出 Agent 模式', 'info');
        return true;
      case 'help':
      case '?':
        toast('命令：model / pool / mode / dir / insert / skills-load / unload-skill / press / context / exit / help', 'info', 6000);
        return true;
      default:
        toast(`未知命令：/${name}（输入 /help 查看）`, 'warn');
        return true;
    }
  }

  /** 全局审批模式（控制台/设置页那三颗按钮管的那份）：启动时拉一次，新建会话显示它 */
  async function loadGlobalApproval() {
    try {
      const r = await aiApi.getApprovalMode();
      const raw = r?.mode || 'default';
      state.approvalGlobal = raw;
      if (!state.approvalExplicit && !state.chatId) state.approvalMode = raw;
    } catch { /* 拿不到就沿用当前显示 */ }
  }

  /** 本会话显式选一个审批模式。会话还没 id（新会话没发过话）时先记在内存，第一条消息会把它落库 */
  async function setApprovalMode(mode) {
    if (!APPROVAL_MODES.includes(mode)) return;
    // FULL-SEND 什么都不问，所以换上去之前必须让人看清跳过了什么（他定的口径：弹一次确认）
    if (mode === 'fullsend') {
      const okGo = await confirmDialog(
        exemptionWarning('chat'),
        { title: '启用免除审批', danger: true, okText: '启用免除审批' }
      );
      if (!okGo) return;
    }
    const prev = { mode: state.approvalMode, explicit: state.approvalExplicit };
    state.approvalMode = mode;
    state.approvalExplicit = true;
    if (state.chatId) {
      // 写不成就把显示拉回原样：拦截图那边会弹出真实报错，这里只保证「屏幕上那格 = 库里真生效的那档」。
      // 以前是 catch 掉什么都不做 —— 后端不认这一档（老进程）或请求失败时，界面上还挂着 FULL-SEND，
      // 实际每条工具调用照旧弹审批，看着就是「切不到这一档」（第七十三轮 ④）。
      try {
        await aiApi.overrideApprovalMode(mode, state.chatId);
      } catch {
        state.approvalMode = prev.mode === mode ? (state.approvalGlobal || 'default') : prev.mode;
        state.approvalExplicit = prev.explicit;
      }
    }
  }

  /** 取消本会话的覆盖，回到跟随全局 */
  async function followGlobalApproval() {
    const before = { explicit: state.approvalExplicit, mode: state.approvalMode };
    state.approvalExplicit = false;
    state.approvalMode = state.approvalGlobal || 'default';
    if (state.chatId) {
      try {
        await aiApi.overrideApprovalMode('', state.chatId);
      } catch {
        // 没写成：会话行还留着它自己的覆盖值，显示就得跟着回去，否则屏幕上的档又和生效的档分家
        state.approvalExplicit = before.explicit;
        state.approvalMode = before.mode;
      }
    }
  }

  async function setThinkingLevel(level) {
    // 空值归一成 'auto'（跟随模型默认）：下拉里每一项都该是真档位，
    // 空串在界面上没有对应条目，会把当前档位显示成「medium」而实际什么都没发。
    state.thinkingLevel = level || 'auto';
    if (state.chatId) {
      try {
        await aiApi.updateChatSettings(state.chatId, { thinking_level: state.thinkingLevel });
      } catch { /* 会话未创建时忽略 */ }
    }
  }

  async function saveModelParams(patch) {
    Object.assign(state, patch);
    if (!state.chatId) return;
    const r = await aiApi.updateChatSettings(state.chatId, {
      thinking_level: state.thinkingLevel || 'auto',
      temperature: state.temperature,
      frequency_penalty: state.frequency_penalty,
      presence_penalty: state.presence_penalty,
      // 发**你自己设的那个数**，不是分母：分母可能被上游实测天花板封顶过，
      // 拿它回写等于「保存一次模型参数，把你设的 100 万悄悄改成 38 万」。
      context_limit: state.contextConfigured || state.contextLimit || 0,
      censored_words: state.censoredWords || '',
    });
    // 回填两个字段：context_effective = 你设的原值（设置框显示它），context_window = 分母（算百分比用）
    const eff = Number(r?.context_effective);
    const win = Number(r?.context_window);
    if (Number.isFinite(eff) && eff >= 0) state.contextConfigured = eff;
    if (Number.isFinite(win) && win > 0) state.contextLimit = win;
  }

  /** 找到某个步骤所属消息（撤销要把标注写回正确的 assistant 消息） */
  function ownerMessageId(step) {
    if (!step) return null;
    if (step.message_id) return step.message_id;
    for (const m of state.messages) {
      const steps = m.steps || [];
      if (steps.some((s) => s === step || (step.undo_id && s.undo_id === step.undo_id))) {
        return m.id || null;
      }
    }
    return null;
  }

  async function undo(step) {
    const opId = step.undo_id || step.opId;
    if (!opId) return null;
    if (step.undone) return null;
    const res = await aiApi.undo(opId, state.chatId, ownerMessageId(step));
    // 服务端已把 undone 标注写进 steps_json；这里同步本地（steps 与 timeline 两种引用都要覆盖）
    for (const m of state.messages) {
      for (const s of m.steps || []) {
        if (s.undo_id === opId) s.undone = true;
      }
      for (const tl of m.timeline || []) {
        if (tl && (tl === step || tl.undo_id === opId || tl.ref?.undo_id === opId)) tl.undone = true;
      }
    }
    step.undone = true;
    recycle.markRestored(opId);
    return res;
  }

  async function decideApproval(allow, expectedId) {
    const p = expectedId === undefined ? (currentApprovals.value[0] || state.approvals[0])
      : state.approvals.find(x => String(x.id) === expectedId);
    if (!p?.id) return;
    const always = allow === 'always';
    const okFlag = always || allow === true;
    if (always && !p.target) toast('该操作无固定目标，仅本次允许', 'info', 2500);
    // 卡片一律先出队再报错：服务端那半边的挂起项可能已经超时删掉了（审批超时 / 换页断流 / 后端重启），
    // 这时请求回 404。以前 404 会抛出去、卡片一条不减，于是每次点都弹一版全量报错窗且永远点不掉。
    state.approvals = state.approvals.filter((x) => x.id !== p.id);
    try {
      await aiApi.approve({
        id: p.id,
        allow: okFlag,
        always,
        target: p.target || undefined,
        chat_id: p.chat_id || (expectedId === undefined ? state.chatId : undefined),
      }, true);
    } catch (e) {
      if (e?.response?.status === 404) toast('该审批已超时或已结束，操作按拒绝处理', 'warn', 3000);
      else throw e;
    }
  }

  async function answerQuestion({ text, option, cancelled }, expectedId) {
    const key = expectedId === undefined ? (state.chatId || 'tmp')
      : Object.keys(state.questions).find(k => String(state.questions[k]?.id) === expectedId);
    if (key == null) return;
    const q = state.questions[key];
    if (!q?.id) return;
    const body = { id: q.id, chat_id: q.chat_id || (expectedId === undefined ? state.chatId : undefined) };
    if (cancelled) body.cancel = true;
    else body.answer = String(text || option || '').trim();
    delete state.questions[key];
    try {
      await aiApi.answerQuestion(body, true);
    } catch (e) {
      if (e?.response?.status === 404) toast('该提问已超时或已结束，AI 会自行决定下一步', 'warn', 3000);
      else throw e;
    }
  }

  async function addInsert(text) {
    if (!state.chatId) return toast('先选择会话', 'warn');
    await aiApi.addInsert(state.chatId, text);
    await refreshSidecar(state.chatId);
  }

  async function clearInserts() {
    if (!state.chatId) return;
    await aiApi.clearInsert(state.chatId);
    state.insertItems = [];
  }

  /** 删掉某一条待注入提示词（服务端按现存列表回一份，前端不自己 splice —— 免得两边错位） */
  async function removeInsert(index) {
    if (!state.chatId) return;
    const d = await aiApi.removeInsert(state.chatId, index);
    if (d && Array.isArray(d.items)) state.insertItems = d.items;
    else await refreshSidecar(state.chatId);
  }

  /** 整体保存插话列表（编辑内容、上下调整顺序、新增/删除后以服务端回执为准） */
  async function replaceInserts(items) {
    if (!state.chatId) { toast('先选择会话', 'warn'); return false; }
    const list = (Array.isArray(items) ? items : []).map((x) => String(x ?? '').trim()).filter(Boolean);
    try {
      const d = await aiApi.setInserts(state.chatId, list);
      if (d && Array.isArray(d.items)) state.insertItems = d.items;
      else await refreshSidecar(state.chatId);
      return true;
    } catch (e) {
      toastErr(e, '保存插话失败');
      return false;
    }
  }

  async function saveSkills(loaded) {
    if (!state.chatId) {
      toast('请先选择或新建会话', 'warn');
      return false;
    }
    await aiApi.setChatSkills(state.chatId, loaded);
    state.loadedSkills = loaded;
    return true;
  }

  async function setCwd(path) {
    const chatId = state.chatId;
    const res = await aiApi.setCwd(path, chatId);
    // 服务端回的是**规范化后的绝对路径**，界面就显示它（人可能在这期间切了会话，别写给别人）
    if (state.chatId === chatId) state.cwd = res?.cwd || path;
  }

  /** 手动压缩（/press 与右栏那颗按钮共用）。
   *  进度看得见靠两件事：① 往消息流尾部插一张**本地**压缩卡，服务端 t:'compress' 的每个阶段
   *  就地改它（start 转圈 → done/skipped/failed），跑完 openChat 重拉时自然消失 —— 这一次压缩
   *  不属于任何一轮回复，没有消息可以挂，所以不落库；② state.pressing 让那颗按钮禁用 + 转圈，
   *  以前它连 disabled 都没有，90 秒里可以反复点。 */
  async function pressChat(modelRowId) {
    if (state.pressing) return;
    if (!state.chatId) return toast('暂无会话，没有可压缩的历史', 'warn', 4000);
    const chatId = state.chatId;
    if (state.busyChats[chatId]) return toast('生成中，请先停止', 'warn', 4000);
    state.pressing = true;
    state.pressingChatId = chatId;
    // 这张卡要钉在**按下按钮那一刻所属的那份消息数组**上：中途切了会话，
    // state.messages 已经换成别条会话的列表，再按「列表最后一条」找卡片就会把压缩进度写进别人的消息里
    const msgArr = state.messages;
    msgArr.push({
      id: null, role: 'assistant', content: '', reasoning: '',
      steps: [{ type: 'compress', name: '压缩上下文', phase: 'start', manual: true, used: state.contextUsed, limit: state.contextLimit, percent: 0, out: '', chars: 0 }],
      timeline: null, usage: null, model_name: '', unfinished: false, local: true,
    });
    // 必须从响应式数组里取引用：直接改推进去的那个原始对象不会触发渲染（Vue 只代理拿到的那条路径），
    // 表现就是「进度条一直转、数字永远停在按下那一刻」—— 有用例守着（client/__tests__/press-progress.test.js）
    const entry = msgArr.at(-1);
    const c = entry.steps[0];
    let failed = '';
    let result = null;
    const reportFailure = (e) => {
      failed = String(e?.message || e);
      Object.assign(c, { phase: 'failed', message: failed });
    };
    const stream = openPressStream({ chat_id: chatId, model_row_id: modelRowId || undefined }, {
      onEvent: (evt) => {
        if (evt.t !== 'compress') return;
        if (evt.phase === 'running') {
          c.elapsed_ms = evt.elapsed_ms;
          if (evt.out) { c.out = (c.out || '') + evt.out; c.chars = evt.chars ?? c.out.length; c.streaming = true; }
          if (evt.retry) { c.retry = true; c.note = evt.note || '正在重写摘要'; c.out = ''; }
        } else Object.assign(c, evt);
        // 界面那一格用量只在「还在看这条会话」时跟着走，而且压完取的是压缩后的 after
        // （以前写的是 evt.used = 压缩**前**的量 —— 他报的「压完百分比一动不动」，第七十三轮 ②）
        if (state.chatId === chatId) {
          const shown = evt.phase === 'done' && Number(evt.after) > 0 ? Number(evt.after) : Number(evt.used);
          if (shown > 0) state.contextUsed = shown;
          if (Number(evt.limit) > 0) state.contextLimit = Number(evt.limit);
          if (Number(evt.configured) > 0) state.contextConfigured = Number(evt.configured);
        }
        if (evt.phase === 'failed') reportFailure(evt.message || '压缩失败');
        else if (['done', 'cancelled', 'skipped'].includes(evt.phase)) result = evt;
      },
      onError: reportFailure,
      onAbort: () => { Object.assign(c, { phase: 'cancelled' }); result = { phase: 'cancelled' }; },
    });
    try {
      await stream.done;
      if (!failed && !result) reportFailure('压缩连接结束，没收到最终结果');
      if (state.chatId !== chatId) return;
      if (result?.phase === 'done' && !failed) {
        const seq = openSeq + 1;
        try { await openChat(chatId, { flush: false }); }
        catch (e) { toastErr(e, '压缩已完成，刷新会话失败'); }
        if (seq !== openSeq || state.chatId !== chatId) return;
        // 不把 A 的压缩卡加到用户刚切过去的 B，也不把排队消息插到卡片前面。
        if (!state.messages.includes(entry)) state.messages.push(entry);
        if (result.after != null) state.contextUsed = result.after;
      }
      if (failed) return toastErr(new Error(failed), '压缩失败');
      if (result.phase === 'cancelled') return toast(result.message || '已取消压缩', 'info', 4000);
      if (result.phase === 'skipped') return toast(result.message || '没有可压缩的内容', 'warn');
      toast(`已压缩：归档 ${result.archived ?? 0} 条、摘要 ${result.chars ?? 0} 字`, 'success', 6000);
    } finally {
      state.pressing = false;
      state.pressingChatId = 0;
      if (state.chatId === chatId) void flushQueue(chatId);
    }
  }

  /** 取消正在跑的压缩（手动 / 自动都能取消）：只中止摘要那一发上游请求，历史原样保留。
   *  以前压缩一旦开跑就只能等 —— 界面上连一颗能点的按钮都没有（他这轮点名的那条）。 */
  async function cancelPress() {
    const chatId = state.pressingChatId || state.chatId;
    if (!chatId) return toast('请先选择会话', 'warn', 3000);
    try {
      const d = await aiApi.cancelPress({ chat_id: chatId });
      toast(d?.message || (d?.cancelled ? '已取消压缩' : '当前无进行中的压缩'), d?.cancelled ? 'success' : 'info', 4000);
    } catch (e) {
      toastErr(e, '取消压缩失败');
    }
  }

  async function setContext(limit) {
    if (!state.chatId) return toast('请先选择会话', 'warn', 4000);
    const chatId = state.chatId;
    // 窗口数字本地就能定：先立刻写进状态，右侧百分比当场按新分母重算。
    // 以前要等服务端那趟「设窗口 + 顺手压缩」（可能几十秒）回来才动，看着就像「没生效，得强刷」。
    state.contextLimit = limit;
    // 设置框回填的是**你设的原值**；分母可能被上游实测天花板封顶（那是另一格），
    // 混用会导致「敲 100 万、回填显示 38 万」—— 用户以为自己的设置被改了。
    state.contextConfigured = limit;
    toast(`上下文窗口已设为 ${limit}${limit ? `（当前用量 ${Math.round((state.contextUsed || 0) / limit * 100)}%）` : ''}`, 'info', 3000);
    let d = null;
    try {
      d = await aiApi.setContext({ chat_id: chatId, limit });
    } catch (e) {
      return toastErr(e, '设定上下文窗口失败');
    }
    // 回来时人可能已经切走了：这两格属于按下按钮那条会话，别写到别人身上
    if (state.chatId === chatId) {
      if (d && d.limit != null) state.contextLimit = d.limit;
      if (d && d.configured_limit != null) state.contextConfigured = d.configured_limit;
      if (d && d.used != null) state.contextUsed = d.used;
    }
    if (d && d.compressed) {
      if (state.chatId !== chatId) return;
      // 没到压缩线 → 服务端压根没压（改窗口不等于要动历史：摘要是有损的）
      if (d.compressed.skipped) return toast(d.compressed.message || '未达压缩线，历史保持原样', 'info', 5000);
      await openChat(chatId);   // 压过了：历史条数变了，不重拉一遍界面还是旧的
      if (d.compressed.error) toastErr(new Error(d.compressed.error), '窗口已改，但压缩失败');
      else toast('窗口已更新，并压缩了一轮历史', 'success');
    }
    /* 到了压缩线：服务端只把窗口落地，压缩交给 /chat/press（SSE）。
     * 这样「设窗口顺带压缩」这件事一样会发生，但过程中看得到实时摘要正文、也能点取消 ——
     * 原来它是在这个请求里同步压的，一等就是几分钟，界面上一个字都没有。 */
    if (d && d.compress_pending) {
      if (state.chatId !== chatId) return;
      return pressChat();
    }
  }

  function historyFromMessages() {
    const list = [];
    for (const m of state.messages) {
      for (const s of m.steps || []) {
        if (s.undo_id) {
          list.push({
            tool: s.name,
            path: s.path || s.args?.path || '',
            undo_id: s.undo_id,
            undone: !!s.undone,
            diff: s.diff || null,
            output: typeof s.output === 'string' ? s.output : (s.output != null ? safeJson(s.output) : ''),
            ref: s,
          });
        }
      }
    }
    return list;
  }

  /* ── 订阅服务端全局事件流：别的端（手机）发起的那一轮，这里也要实时看到 ──────────
   *
   * 为什么必须有这条：一轮生成由**发起方**的 HTTP 请求驱动，SSE 只写给发起方。
   * 手机发消息时，电脑端这边既没有 SSE 也没有任何通知 —— 表现就是「状态一直就绪、
   * 什么都看不到」，等落库再轮询也只能看到最终结果、看不到流式。
   *
   * 服务端在 /chat 的每一帧上顺带广播一份（见 utils/aibroadcast.js），这里订它；
   * 自己发起的那一轮带 from=desktop，直接跳过（自己那条已经有 SSE 了）。
   */
  /** 列表页订阅它来重拉会话列表（别的端新建/删除了会话） */
  const reloadChatsSignal = ref(0);
  let peerStream = null;
  /* 本端发起过的轮次 id（服务端在 SSE 响应头 X-KH-Run-Id 里回）。全局事件流里带同样
     run_id 的帧是本端的回声，必须丢掉 —— 光靠 x-kh-client 头不够，头一旦被代理吞掉，
     同一轮就会被本地 SSE 和事件流各渲染一遍，界面里叠出好几张一样的回复。 */
  const selfRuns = [];
  const rememberSelfRun = (id) => {
    if (!id || selfRuns.includes(id)) return;
    selfRuns.push(id);
    if (selfRuns.length > 60) selfRuns.shift();
  };
  const peerTurns = new Map(); // chat → { rid, live, messages }; never share one reply across chats
  let reconnectTimer;
  const liveMatches = (key, evt) => peerTurns.has(key) && (!evt.run_id || peerTurns.get(key).rid === evt.run_id);
  function closePeer(key, outcome, rid) {
    const entry = peerTurns.get(key);
    if (!entry || (rid && entry.rid !== rid)) return;
    flushStream(entry.live);
    updateFloatingPhase(entry.live, { t:outcome });
    if (outcome === 'error') entry.live.unfinished = true;
    if (!entry.live.content && !entry.live.reasoning && !entry.live.steps?.length) {
      const at = entry.messages.indexOf(entry.live);
      if (at >= 0) entry.messages.splice(at,1);
    }
    peerTurns.delete(key);
    state.approvals = state.approvals.filter(a => String(a.chat_id) !== key || a._floatingRun !== entry.rid);
    if (state.questions[key]?._floatingRun === entry.rid) delete state.questions[key];
    const next = { ...state.busyChats };
    if (!streams.has(Number(key))) delete next[key];
    state.busyChats = next;
  }
  async function reconcilePeerTurns() {
    const known = [...peerTurns.entries()];
    if (!known.length) return;
    try {
      const { runs } = await aiApi.activeTurns();
      for (const [key, entry] of known) {
        if (peerTurns.get(key) === entry && !(runs || []).some(r => String(r.chat_id) === key && r.run_id === entry.rid)) {
          closePeer(key, 'error', entry.rid);
        }
      }
    } catch { /* 后端暂时不可达；重连时再对账 */ }
  }

  function ensurePeerStream() {
    if (peerStream || typeof EventSource === 'undefined') return;
    peerStream = new EventSource('/api/ai/events');
    peerStream.onmessage = (e) => {
      let p = null;
      try { p = JSON.parse(e.data); } catch (err) { return; }
      // 全局审批事件不带 chat_id（chat_id=0），别把它一并丢掉
      if (!p || !p.evt) return;
      if (!p.chat_id && p.evt.t !== 'approval') return;
      const key = String(p.chat_id || 'tmp');
      if (p.from === 'desktop') return;                                  // 自己发起的
      if (p.run_id && selfRuns.includes(p.run_id)) return;               // 自己这轮的回声
      const t = p.evt.t;

      /* 控制类事件：不是某一轮生成的帧，而是「这条会话本身变了」。
         以前这些全都靠「重进会话」才刷新，现在收到就当场改。 */
      if (t === 'chat_created') {
        reloadChatsSignal.value = reloadChatsSignal.value + 1;   // 列表页据此重拉
        return;
      }
      if (t === 'chat_deleted') {
        closePeer(key, 'stopped');
        if (Number(p.chat_id) === Number(state.chatId)) {
          // 正开着被删掉：清空并把「这条没了」交给页面去回到列表
          state.messages = [];
          state.deletedChatId = Number(p.chat_id);
        }
        reloadChatsSignal.value = reloadChatsSignal.value + 1;
        return;
      }
      if (t === 'stopped') {
        closePeer(key, 'stopped');
        if (Number(p.chat_id) === Number(state.chatId)) {
          // 别的端按了停止：这一轮在服务端已经中止，本地别再把「重度中」挂着
          const next = { ...state.busyChats };
          delete next[String(state.chatId)];
          state.busyChats = next;
          const own = streams.get(state.chatId);
          if (own) { try { own.abort(); } catch (e) { /* 已经停了 */ } }
        }
        return;
      }
      if (t === 'retract') {
        closePeer(key, 'stopped');
        if (Number(p.chat_id) === Number(state.chatId)) {
          // 另一端撤回了提问：本地把那条及其之后一并抹掉，再按服务端结果校正
          const mid = Number(p.evt.message_id) || 0;
          if (mid > 0) {
            const keep = state.messages.filter((m) => !(Number(m.id) >= mid));
            if (keep.length !== state.messages.length) state.messages = keep;
          }
          // 那一轮如果还挂着（流没停、气泡还在长），必须一起收掉：
          // 否则撤掉提问之后，屏幕上还剩一张 AI 气泡在继续产出（看着像「撤回没生效」）
          const own = streams.get(Number(p.chat_id));
          if (own) { try { own.abort(); } catch (e) { /* 已经停了 */ } streams.delete(Number(p.chat_id)); }
          const busyNext = { ...state.busyChats };
          delete busyNext[String(state.chatId)];
          state.busyChats = busyNext;
          openChat(Number(p.chat_id)).catch(() => {});
        }
        return;
      }
      if (t === 'approval' && p.evt.scope === 'global') {
        // 另一端（手机）改了全局审批等级：头顶那排按钮直接跟着走
        if (p.evt.scope === 'global' && p.evt.mode) {
          state.approvalGlobal = p.evt.mode;
          // 本会话没有显式选过等级时，显示的就是全局那档
          if (!state.approvalExplicit) state.approvalMode = p.evt.mode;
        }
        return;
      }
      if (t === 'config') {
        if (Number(p.chat_id) === Number(state.chatId)) {
          applyChatMeta(p.evt.chat || {});
          if (p.evt.approval_effective) state.approvalMode = p.evt.approval_effective;
        }
        return;
      }

      const rid = String(p.run_id || '');
      const current = Number(p.chat_id) === Number(state.chatId);
      const pendingEvent = ['approval','question','approval_resolved','approval_expired','question_resolved','question_expired'].includes(t);
      if (pendingEvent && !liveMatches(key, p)) {
        // 独立的裁决/提问帧不应创建一条假运行；也不能把别的会话待办丢掉。
        handleEvent(p.evt, { steps:[] }, { chatId:Number(p.chat_id) || null, runId:rid });
        return;
      }
      let entry = peerTurns.get(key);
      if (entry && rid && entry.rid !== rid) {
        if (t !== 'chat') return;
        closePeer(key, 'error'); entry = null;
      }
      if (!entry) {
        if (!rid || ['usage','heartbeat','end','done','error','compress'].includes(t)) return;
        const messages = current ? state.messages : (state.msgBuf[key] ||= []);
        const text = p.evt.user_content;
        const uid = Number(p.evt.user_message_id) || 0;
        if (t === 'chat' && text && !messages.some(m => uid ? m.id === uid : m.role === 'user' && m.content === text)) {
          messages.push({ role:'user', content:text, id:uid || null, prompt_bypass:p.evt.user_prompt_bypass ? 1 : 0 });
        }
        messages.push({ role:'assistant', content:'', reasoning:'', steps:[], model_name:'', unfinished:false });
        entry = { rid, live:messages.at(-1), messages };
        peerTurns.set(key, entry);
        state.busyChats = { ...state.busyChats, [key]:true };
        if (current) state.lastEventAt = Date.now();
      }
      try { handleEvent(p.evt, entry.live, { chatId:Number(p.chat_id), runId:rid }); }
      catch (err) { console.warn('[peer-stream] 帧处理失败', t, err); }
      if (['done','error','end'].includes(t)) closePeer(key, t === 'error' ? 'error' : (p.evt.cancelled ? 'stopped' : 'end'), rid);
    };
    peerStream.onopen = () => { clearTimeout(reconnectTimer); void reconcilePeerTurns(); };
    peerStream.onerror = () => {
      if (!peerTurns.size) return;
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(() => void reconcilePeerTurns(), 2500);
    };
  }

  // 应用一启动就订阅（幂等）：不必等用户点进某条会话
  try { ensurePeerStream(); } catch (e) { /* 非浏览器环境忽略 */ }

  _storeInstance = {
    state,
    reloadChatsSignal,
    activeChat,
    activeProject,
    freeChats,
    currentModel,
    modelName,
    chatTitle,
    currentApprovals,
    currentQuestion,
    queued,
    refreshTree,
    toggleProjectOpen,
    refreshModels,
    refreshTasks,
    openChat,
    loadEarlier,
    newProject,
    editProject,
    newChat,
    removeChat,
    branchChat,
    renameChat,
    pinChat,
    pinProject,
    openInExplorer,
    send,
    stop,
    removeQueued,
    updateQueued,
    moveQueued,
    interjectQueued,
    interjectDraft,
    // SSE 事件分发器：正常只有 send() 内部在调，导出是为了给测试直接灌事件序列
    // （#243 那条「思考被 note 切成两段」只能从这一层验）
    handleEvent,
    undo,
    decideApproval,
    answerQuestion,
    setThinkingLevel,
    loadGlobalApproval,
    setApprovalMode,
    setModeFlag,
    followGlobalApproval,
    saveModelParams,
    persistModel,
    applyChatMeta,   // 会话行 → 界面那一份应用（两条打开路径共用，测试也直接打它）
    toggleModelPin,
    addInsert,
    clearInserts,
    removeInsert,
    replaceInserts,
    saveSkills,
    setCwd,
    pressChat,
    cancelPress,
    setContext,
    historyFromMessages,
  };
  return _storeInstance;
}
