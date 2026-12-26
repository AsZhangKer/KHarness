const express = require('express');
const fs = require('fs');
const path = require('path');
const os = require('node:os');
const { db } = require('../database');
const { ok, fail, wrap } = require('../utils/respond');

const router = express.Router();

// 公开设置（桌面端 harness 无鉴权，但凭据类键不回传正文）
const SECRET_SETTING_KEY = /(?:^|_)(?:api_?key|token|secret|password)$/i;
router.get('/', wrap((req, res) => {
  const settings = db.prepare('SELECT key, value FROM settings').all();
  const settingsObj = {};
  for (const s of settings) {
    if (SECRET_SETTING_KEY.test(String(s.key || ''))) continue;
    settingsObj[s.key] = s.value;
  }
  ok(res, settingsObj);
}));

/**
 * 版本信息（设置-关于要显示真实版本号，别再写死「NewUI-dev 重构版」）。
 * 来源与「开发版/正式版」的判定统一在 utils/build.js —— 「调试」板块显不显示、
 * 后端 /api/debug/* 开不开，问的都是同一个答案。
 */
router.get('/app-info', wrap((req, res) => {
  const b = require('../utils/build').resolve();
  ok(res, { version: b.version, display: b.display, packaged: b.packaged, builtAt: b.builtAt, platform: process.platform,
    os: `${os.version()} (${os.arch()})`, node: process.version });
}));

// 设置 → 关于 连点版本号五次后调用：只在本进程内存里临时放行调试通道，下次启动恢复隐藏。
router.post('/debug/unlock', wrap((req, res) => {
  require('../utils/debug-session').unlock();
  ok(res, { unlocked: true }, '调试功能已开启（本次启动有效）');
}));

// 局域网手机桥状态（前端顶栏那颗「手机」开关显示用）
router.get('/lanbridge', wrap((req, res) => {
  const lb = require('../utils/lanbridge');
  ok(res, lb.status());
}));

// 局域网手机桥：解除配对（清掉这台电脑记着的手机 cid/token）。
// 为什么要它：手机重装 App / 点过「重置」之后 cid 变了，服务端还绑着旧 cid，
// 握手一律回 cid_mismatch —— 表现就是「配对被拒」，而且两边都没有出口能救回来。
// 清掉之后手机下一次连上来就是「首次绑定」，自动认下新的 cid。
router.post('/lanbridge/reset-pairing', wrap((req, res) => {
  const lb = require('../utils/lanbridge');
  lb.resetPairing();
  try { lb.sync(); } catch (e) { /* 重启失败不影响已清掉的配对 */ }
  ok(res, lb.status(), '已解除配对。手机重新连接时，需要在电脑上确认。');
}));

router.post('/lanbridge/pairing', wrap((req, res) => {
  const lb = require('../utils/lanbridge');
  const accept = req.body?.accept === true;
  const r = lb.decidePairing(req.body?.id, accept);
  if (!r?.ok) return fail(res, 404, r?.error || '配对请求已失效');
  ok(res, lb.status(), accept ? '已允许这台手机连接' : '已拒绝这台手机');
}));

// 局域网手机桥「测试推送」：推一条演示审批给手机，验证协议闭环（联调/自检用）。
// 只在实际启用时可用；推的是假数据，不会触发任何真实操作。
router.post('/lanbridge/test', wrap((req, res) => {
  const lb = require('../utils/lanbridge');
  if (!lb.enabled()) return fail(res, 400, '手机桥未启用');
  // push 只写帧、不保证送达，判断「到底推没推出去」得看连接状态（有 session 才算送达）
  const st = lb.status();
  if (!st.connected) {
    return ok(res, { sent: false }, '手机桥未连接，推送未送达（请先启动手机 App 并配对）');
  }
  lb.push({
    kind: 'approval',
    id: 'test-' + Date.now(),
    tool: 'run_command',
    reason: '联调测试：这条审批来自手机桥自检，批准/拒绝都不会执行任何操作',
    args: { command: 'echo test' },
    chat_id: null,
  });
  ok(res, { sent: true }, '已推送一条测试审批到手机');
}));

// 布尔型设置统一存成 '1' / '0'
function boolSetting(v) {
  if (v === true || v === 1 || v === '1' || v === 'true') return '1';
  if (v === false || v === 0 || v === '0' || v === 'false') return '0';
  return null;
}

// 更新设置（白名单键；桌面端无鉴权）
const SETTING_KEYS = {
  rl_retry_max: v => { const n = parseInt(v); return Number.isInteger(n) && n >= 0 && n <= 100 ? String(n) : null; },
  // 上游不可用（500/502/503/504/524）的自动重试次数，和 429 各算各的
  gw_retry_max: v => { const n = parseInt(v); return Number.isInteger(n) && n >= 0 && n <= 100 ? String(n) : null; },
  // run_command 单次超时（秒）；0 = 不限制（长构建场景）
  cmd_timeout_seconds: v => { const n = parseInt(v); return Number.isInteger(n) && n >= 0 && n <= 7200 ? String(n) : null; },
  default_context_limit: v => { const n = parseInt(v); return Number.isInteger(n) && n >= 0 && n <= 2147483647 ? String(n) : null; },
  agent_shell: v => String(v || '').trim().substring(0, 300) || null,
  // 提示音总闸与音量（音量和音效一起存，界面上滑条即时生效）
  sound_enabled: boolSetting,
  // 音量：0..2（对应界面 0%..200%）。上限从 1 抬到 2 时忘了同步这一行，
  // 于是拖到 150% 保存就报「设置 sound_volume 的值无效」—— 前后端校验收口不一致的典型。
  sound_volume: v => { const n = Number(v); return Number.isFinite(n) && n >= 0 && n <= 2 ? String(Math.round(n * 100) / 100) : null; },
  // 压缩时保留最近几条原文（0 = 全压进摘要）
  compress_keep_messages: v => { const n = parseInt(v); return Number.isInteger(n) && n >= 0 && n <= 50 ? String(n) : null; },
  // 审批等待时长（秒）：太短会来不及看，太长挂着一轮不放
  approval_timeout_seconds: v => { const n = parseInt(v); return Number.isInteger(n) && n >= 30 && n <= 3600 ? String(n) : null; },
  approval_model_row_id: v => {
    if (v === '') return '';
    if (!['string', 'number'].includes(typeof v) || !/^\d+$/.test(String(v))) return null;
    const id = Number(v);
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    return db.prepare('SELECT id FROM ai_models WHERE id = ? AND COALESCE(disabled, 0) = 0').get(id) ? String(id) : null;
  },
  approval_auto_level: v => {
    const level = String(v || '').trim();
    return ['strict', 'default', 'exempt', 'fullsend'].includes(level) ? level : null;
  },
  approval_review_prompt: require('../utils/approval-review').normalizeReviewPrompt,
  show_background_approval: boolSetting,
  voice_model_row_id: v => {
    if (v === '') return '';
    if (!['string', 'number'].includes(typeof v) || !/^\d+$/.test(String(v))) return null;
    const id = Number(v);
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    return db.prepare('SELECT id FROM ai_voice_models WHERE id = ?').get(id) ? String(id) : null;
  },
  // 这三条是给前端看的显示偏好，服务端只管存
  reasoning_default_open: boolSetting,
  long_reply_collapse: boolSetting,
  tool_call_collapse: boolSetting,
  // 工作步骤详细程度：只影响前端显示，完整轨迹照常入库
  step_detail_level: v => (['full', 'compact', 'minimal'].includes(String(v ?? '').trim()) ? String(v).trim() : null),
  sidebar_hover_expand: boolSetting,
  // 每日一言：一行一条，去掉首尾空白与空行；允许清空（清空后不显示随机句子）
  thinking_lines: v => {
    const lines = String(v ?? '').replace(/\r\n?/g, '\n').split('\n').map((s) => s.trim()).filter(Boolean);
    if (lines.length > 500) return null;
    const out = lines.join('\n');
    return out.length <= 20000 ? out : null;
  },
  // 会话定位条长度：基准 100%，允许 60%–200%
  locator_length: v => { const n = parseInt(v); return Number.isInteger(n) && n >= 60 && n <= 200 ? String(n) : null; },
  // 聊天框自动延长开关与上限：100% = 默认基准高度，最高 450%
  composer_auto_grow: boolSetting,
  composer_grow_max: v => { const n = parseInt(v); return Number.isInteger(n) && n >= 100 && n <= 450 ? String(n) : null; },
  // 繁忙时两个发送快捷键互斥：queue=enter → 插话=ctrl-enter；queue=ctrl-enter → 插话=enter
  busy_queue_shortcut: v => (['enter', 'ctrl-enter'].includes(String(v ?? '').trim()) ? String(v).trim() : null),
  // 全局代理总闸：打开后所有提供商即使勾了「代理」也走直连（判定点见 utils/proxy.js）
  proxy_disabled: boolSetting,
  system_proxy_url: require('../utils/system-proxy').normalizeProxy,
  // 内置浏览器 UA 形态：只有这两种，工具与界面开关共用
  browser_ua_mode: v => (['desktop', 'mobile'].includes(String(v || '').trim()) ? String(v).trim() : null),
  /* 开屏加载动画开关。它不只被前端读：server/index.js 在返回 index.html 那一刻就要拿它决定
     往页面里注入 boot=1 还是 boot=0 —— 首帧就得知道播不播，等 uiPrefs.load() 回来再决定已经晚了。 */
  boot_plate: boolSetting,
  paste_as_document: boolSetting,
  reason_markdown: boolSetting,
  material_enabled: boolSetting,
  floating_enabled: boolSetting,
  floating_style: v => ['window', 'ball'].includes(v) ? v : null,
  floating_visibility: v => ['always', 'minimized', 'background'].includes(v) ? v : null,
  floating_ball_top: boolSetting,
  floating_ball_size: v => /^\d+$/.test(String(v)) && Number(v) >= 48 && Number(v) <= 144 ? String(Number(v)) : null,
  floating_opacity: v => /^\d+$/.test(String(v)) && Number(v) >= 30 && Number(v) <= 100 ? String(Number(v)) : null,
  material_mode: v => ['acrylic', 'clear'].includes(v) ? v : null,
  material_transparency: v => /^\d+$/.test(String(v)) && Number(v) <= 65 ? String(Number(v)) : null,
  material_blur: v => /^\d+$/.test(String(v)) && Number(v) <= 32 ? String(Number(v)) : null,
  /* 界面尺寸类偏好也放这儿，不放 localStorage：
     桌面端每次启动的端口都可能变，origin 带端口，localStorage 就跟着分家，
     存在那里的东西每启动一次回一次默认值（终端字体「设置了不记住」就是这么来的）。 */
  term_font: v => String(v || '').trim().substring(0, 120) || '',
  term_size: v => { const n = parseInt(v); return Number.isInteger(n) && n >= 9 && n <= 28 ? String(n) : null; },
  // 底部终端浮窗高度（px）
  term_height: v => { const n = parseInt(v); return Number.isInteger(n) && n >= 120 && n <= 4000 ? String(n) : null; },
  // 首页输入框被拖到多高（px）；0 = 没调过，用样式默认值
  composer_height: v => { const n = parseInt(v); return Number.isInteger(n) && n >= 0 && n <= 2000 ? String(n) : null; },
  /* 截图送给模型前的最长边上限（px）；0 = 不缩放。
     存服务端而不是 localStorage：桌面端每次启动端口都可能变，localStorage 按 origin 分家会失忆。
     读取方是桌面外壳（截图在那里落盘），GET /api/settings 一次就拿走。 */
  img_max_side: v => { const n = parseInt(v); return Number.isInteger(n) && n >= 0 && n <= 8192 ? String(n) : null; },
  /* 同一操作（工具名 + 参数完全一样）连续几次就打断，防模型自循环。
     下限 2：设成 1 等于第一次就掐，正常重试都会被打断。判定点见 routes/ai.js 的 repeatStreak。 */
  repeat_break_threshold: v => { const n = parseInt(v); return Number.isInteger(n) && n >= 2 && n <= 20 ? String(n) : null; },
  // 重复调用自动打断的开关：默认关（只在阈值上面那层控制，阈值本身保持可读）
  repeat_break_enabled: boolSetting,
  // 监工 / 托管：已半废弃，默认关，只有实验室里打开才能用（判定点见 routes/ai.js 的 supervisorOn()）
  // 工具能力地图（第五十三轮，补充五）：把本轮真要发出去的工具表压成一览塞进 system，
  // 默认开；关掉它就退回只有那段手写规则。判定点 routes/ai.js 的 capabilityMapOn()
  tool_capability_map: boolSetting,
  // 文本级卡带检测：模型在一段输出里原地复读时掐断。判据照第三方同类项目的成熟参数，
  // 阈值可下调到 60 字（更灵敏更易误报）或关掉。判定点 routes/ai.js 的 stallBreak
  stall_guard_enabled: boolSetting,
  // 本轮工具结果自动落盘（超预算折成摘要 + 全文写缓存）；关=本轮一个字都不折，靠压缩兜
  round_tool_fold: boolSetting,
  // 上游响应超时（秒，默认 600）：从发出请求到收到响应头 / 两段数据之间允许的静默上限。
  // 思考类模型经代理排队时 5 分钟才回响应头是常事，undici 默认 300 秒会把它当卡死掐断
  // （UND_ERR_HEADERS_TIMEOUT）。判定点 utils/netclient.js 的 setUpstreamTimeoutMs。
  // 上游请求超时后的重试次数（默认 8，0 = 不重试）。和 rl_retry_max / gw_retry_max 各算各的：
  // 超时是「对面一直不回」，限流是「对面明确拒绝」，网关 5xx 是「对面坏了」，三种原因不该互相挤占额度。
  upstream_timeout_retry_max: v => { const n = parseInt(v); return Number.isInteger(n) && n >= 0 && n <= 10 ? String(n) : null; },
  upstream_timeout_sec: v => { const n = parseInt(v); return Number.isInteger(n) && n >= 60 && n <= 3600 ? String(n) : null; },
  stall_min_chars: v => { const n = parseInt(v); return Number.isInteger(n) && n >= 60 && n <= 2000 ? String(n) : null; },
  // 上下文自动压缩阈值（占窗口百分比）。原来写死 80%，没得调 —— 长上下文模型想早点压、
  // 短上下文模型想压到极限再压，都改不了。判定点 routes/ai.js 的 maybeAutoCompress。
  compress_threshold: v => { const n = parseInt(v); return Number.isInteger(n) && n >= 10 && n <= 95 ? String(n) : null; },
  // 同一条会话同时在跑的子智能体上限。0 = 不限（他自己盯着额度时用），判定点 utils/subagent.js。
  // 上限给到 50：再高就已经不是「开几个分身」而是拿它刷接口了，误填一个三位数只会把机器压死。
  subagent_max_parallel: v => { const n = parseInt(v); return Number.isInteger(n) && n >= 0 && n <= 50 ? String(n) : null; },
  /* 局域网手机审批/回答桥（lanbridge）：总开关（默认关）+ TCP 端口（默认 45678）。
     判定点 utils/lanbridge.js 的 enabled()/tcpPort()。开关在聊天页顶栏那颗「手机」，不设到设置页。 */
  lanbridge_enabled: boolSetting,
  lanbridge_port: v => { const n = parseInt(v); return Number.isInteger(n) && n >= 1024 && n <= 65535 ? String(n) : null; }
};
router.put('/', wrap((req, res) => {
  const updates = [];
  const params = [];
  /* 请求体里出现了白名单没有的键 = 前端比后端新（装机版没重启就是这种形状）。
     以前是静默丢掉、照样回「设置已保存」，于是界面上填着的值根本没进库，刷新就回原值 —— 看着像「没做持久化」。
     现在直接说清楚，别让人对着一个没写进去的输入框猜。 */
  const unknown = Object.keys(req.body || {}).filter((k) => !(k in SETTING_KEYS));
  if (unknown.length) {
    return fail(res, 400, `服务端不认识这些设置项：${unknown.join('、')}。多半是后端还在跑旧版本，重启 KHarness 后再试。`);
  }
  for (const [key, validate] of Object.entries(SETTING_KEYS)) {
    if (req.body?.[key] !== undefined) {
      const v = validate(req.body[key]);
      if (v === null) return fail(res, 400, `设置 ${key} 的值无效`);
      updates.push(key);
      params.push(v);
    }
  }
  if (!updates.length) return fail(res, 400, '没有可更新的设置项');
  // updated_at 必须跟着写：这张表的列是建表时给的默认值，ON CONFLICT 不点它就一直停在插入那天。
  // 今天查「default_context_limit 到底什么时候被人改回 1000000 的」就因为这个问题完全没答案。
  const stmt = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP');
  const tx = db.transaction(() => { for (let i = 0; i < updates.length; i++) stmt.run(updates[i], params[i]); });
  tx();
  // 代理总闸是缓存着读的（每条请求都要判一次），改完立刻失效，不然要等 5 秒才生效
  if (updates.includes('proxy_disabled')) require('../utils/proxy').cacheBust();
  if (updates.includes('system_proxy_url')) require('../utils/system-proxy').applyStoredProxy();
  // 上游响应超时：undici 的超时是建 Agent 时定的，改完得重建连接池才生效（旧连接自然用完）
  if (updates.includes('upstream_timeout_sec')) {
    try { require('../utils/netclient').setUpstreamTimeoutMs(Number(req.body.upstream_timeout_sec) * 1000); } catch (e) { /* 连接层不可用不影响保存 */ }
  }
  // 局域网手机桥开关/端口变更：立即启停，不用等重启
  if (updates.some((k) => k === 'lanbridge_enabled' || k === 'lanbridge_port')) {
    try {
      const lb = require('../utils/lanbridge');
      // 关桥 = 解除配对：手机那头换过 cid（重装/重置）时，用户能靠「关一次再开」自己救回来，
      // 不用去翻数据库
      if (req.body?.lanbridge_enabled === false || req.body?.lanbridge_enabled === 0) lb.resetPairing();
      lb.sync();
    } catch (e) { /* 启动失败不阻塞保存 */ }
  }
  ok(res, null, '设置已保存');
}));

module.exports = router;
