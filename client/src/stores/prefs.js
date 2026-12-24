/**
 * 界面偏好。数据保存在服务端 settings 表，启动时读取一次，修改时写回。
 *
 * 这些偏好同时控制交互行为（审批等待、压缩保留条数、提示音）和消息显示（思考展开、长回复折叠、工具折叠）。
 * 统一从这里读取，避免组件各自维护 localStorage 副本。
 */
import { reactive } from 'vue';
import { settingsApi } from '../api';
import { configureSound } from '../utils/sound';
import { toastErr } from '../utils/errText';
import { bootMark } from '../utils/boot';

const state = reactive({
  loaded: false,
  sound: true,
  volume: 1,      // 默认 100%（上限 200%，见设置页音量滑块）
  compressKeep: 2,
  approvalTimeout: 180,
  // 默认语音输入模型（模型 → 语音 中注册的 ai_voice_models.id）；空 = 未配置
  voiceModelId: '',
  reasonOpen: false,
  longCollapse: false,
  toolCollapse: true,
  sidebarHoverExpand: true,
  // 禁用模型代理：为 true 时忽略提供商单独配置的代理，不关闭全局系统代理
  proxyDisabled: false,
  // 内置浏览器 UA 形态：'desktop' / 'mobile'（界面开关与 AI 工具共用）
  browserUa: 'desktop',
  // 尺寸类：终端字体/字号/浮窗高度、首页输入框高度（0 = 没拖过，用样式默认值）
  termFont: '',
  termSize: 12,
  termHeight: 300,
  composerHeight: 0,
  // 截图送给模型前的最长边上限（px）；0 = 不缩放。实际缩放发生在桌面外壳落盘那一刻。
  imgMaxSide: 0,
  // 同一操作连续重复几次就打断（防模型自循环）
  repeatBreak: 3,
  // 同一条会话同时在跑的子智能体上限；0 = 不限（判定点 server/utils/subagent.js）
  agentParallel: 0,
  // 文字级卡带检测：模型在同一段输出里原地复读时掐断这一轮
  repeatBreakOn: false,
  stallGuard: true,
  stallMin: 180,
  // 在系统提示中附带可用工具摘要，帮助模型发现当前启用的工具。
  toolMap: true,
  // 本轮工具结果自动落盘（读多文件时把早先的折成摘要腾地方）；默认关
  roundFold: false,
  // 开屏加载动画。服务端返回 index.html 时决定是否播放，uiPrefs 只负责保存和显示开关状态。
  bootPlate: true,
  pasteAsDocument: true,
  floatingEnabled: false,
  floatingStyle: 'window',
  floatingVisibility: 'always',
  floatingBallTop: false,
  floatingBallSize: 68,
  floatingOpacity: 88,
  compressThreshold: 75,
  materialEnabled: false,
  materialMode: 'acrylic',
  materialTransparency: 5,
  materialBlur: 18,
  reasonMarkdown: true,
});

function bool(v, def) {
  if (v === '1' || v === 1 || v === true) return true;
  if (v === '0' || v === 0 || v === false) return false;
  return def;
}
function num(v, def) {
  const n = Number(v);
  return Number.isFinite(n) ? n : def;
}
function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n));
}

function apply(s) {
  state.sound = bool(s.sound_enabled, state.sound);
  state.volume = Math.min(2, Math.max(0, num(s.sound_volume, state.volume)));
  state.compressKeep = num(s.compress_keep_messages, state.compressKeep);
  state.approvalTimeout = num(s.approval_timeout_seconds, state.approvalTimeout);
  state.voiceModelId = /^\d+$/.test(String(s.voice_model_row_id ?? '')) ? String(s.voice_model_row_id) : '';
  state.reasonOpen = bool(s.reasoning_default_open, state.reasonOpen);
  state.longCollapse = bool(s.long_reply_collapse, state.longCollapse);
  state.toolCollapse = bool(s.tool_call_collapse, state.toolCollapse);
  state.sidebarHoverExpand = bool(s.sidebar_hover_expand, state.sidebarHoverExpand);
  state.proxyDisabled = bool(s.proxy_disabled, state.proxyDisabled);
  if (s.browser_ua_mode === 'mobile' || s.browser_ua_mode === 'desktop') state.browserUa = s.browser_ua_mode;
  if (s.term_font !== undefined) state.termFont = String(s.term_font || '');
  state.termSize = clamp(Math.round(num(s.term_size, state.termSize)), 9, 28);
  state.termHeight = clamp(Math.round(num(s.term_height, state.termHeight)), 120, 4000);
  state.composerHeight = clamp(Math.round(num(s.composer_height, state.composerHeight)), 0, 2000);
  state.imgMaxSide = clamp(Math.round(num(s.img_max_side, state.imgMaxSide)), 0, 8192);
  state.repeatBreak = clamp(Math.round(num(s.repeat_break_threshold, state.repeatBreak)), 2, 20);
  state.repeatBreakOn = bool(s.repeat_break_enabled, state.repeatBreakOn);
  // 0 是有效值（不限），不能被 num 的默认值逻辑吃掉
  state.agentParallel = clamp(Math.round(num(s.subagent_max_parallel, state.agentParallel)), 0, 50);
  state.stallGuard = bool(s.stall_guard_enabled, state.stallGuard);
  state.stallMin = clamp(Math.round(num(s.stall_min_chars, state.stallMin)), 60, 2000);
  state.toolMap = bool(s.tool_capability_map, state.toolMap);
  state.roundFold = bool(s.round_tool_fold, state.roundFold);
  state.bootPlate = bool(s.boot_plate, state.bootPlate);
  state.pasteAsDocument = bool(s.paste_as_document, state.pasteAsDocument);
  state.reasonMarkdown = bool(s.reason_markdown, state.reasonMarkdown);
  state.floatingEnabled = bool(s.floating_enabled, state.floatingEnabled);
  if (['window', 'ball'].includes(s.floating_style)) state.floatingStyle = s.floating_style;
  if (['always', 'minimized', 'background'].includes(s.floating_visibility)) state.floatingVisibility = s.floating_visibility;
  state.floatingBallTop = bool(s.floating_ball_top, state.floatingBallTop);
  state.floatingBallSize = clamp(num(s.floating_ball_size, state.floatingBallSize), 48, 144);
  state.floatingOpacity = clamp(num(s.floating_opacity, state.floatingOpacity), 30, 100);
  state.compressThreshold = clamp(num(s.compress_threshold, state.compressThreshold), 10, 95);
  state.materialEnabled = bool(s.material_enabled, state.materialEnabled);
  if (['acrylic', 'clear'].includes(s.material_mode)) state.materialMode = s.material_mode;
  state.materialTransparency = clamp(Math.round(num(s.material_transparency, state.materialTransparency)), 0, 65);
  state.materialBlur = clamp(Math.round(num(s.material_blur, state.materialBlur)), 0, 32);
  configureSound({ enabled: state.sound, volume: state.volume });
  state.loaded = true;
}

async function load(force = false) {
  if (state.loaded && !force) return state;
  try {
    apply((await settingsApi.getAll()) || {});
  } catch (e) {
    // 拿不到就用默认值，不能把界面卡住；报错本身由拦截器提示过一次
    state.loaded = true;
  }
  // 开屏板的里程碑之一（设置真读回来了）。放这里而不是 App.vue：
  // 失败路径也算「这一步做过了」，否则板子会卡在 READING SETTINGS 等 fuse 收尾。
  bootMark('prefs');
  return state;
}

/** 保存并即时生效（先改本地、界面马上动；写库失败就回服务端重读一次，回到真实值） */
const FIELD_TO_KEY = {
  sound: 'sound_enabled', volume: 'sound_volume', compressKeep: 'compress_keep_messages',
  approvalTimeout: 'approval_timeout_seconds', voiceModelId: 'voice_model_row_id', reasonOpen: 'reasoning_default_open',
  longCollapse: 'long_reply_collapse', toolCollapse: 'tool_call_collapse',
  sidebarHoverExpand: 'sidebar_hover_expand',
  proxyDisabled: 'proxy_disabled',
  browserUa: 'browser_ua_mode',
  termFont: 'term_font', termSize: 'term_size', termHeight: 'term_height',
  composerHeight: 'composer_height', imgMaxSide: 'img_max_side',
  repeatBreak: 'repeat_break_threshold', repeatBreakOn: 'repeat_break_enabled',
  agentParallel: 'subagent_max_parallel',
  stallGuard: 'stall_guard_enabled', stallMin: 'stall_min_chars', toolMap: 'tool_capability_map',
  roundFold: 'round_tool_fold',
  bootPlate: 'boot_plate',
  pasteAsDocument: 'paste_as_document', reasonMarkdown: 'reason_markdown',
  floatingEnabled: 'floating_enabled', floatingStyle: 'floating_style', floatingBallTop: 'floating_ball_top',
  floatingVisibility: 'floating_visibility',
  floatingBallSize: 'floating_ball_size', floatingOpacity: 'floating_opacity',
  materialEnabled: 'material_enabled', materialMode: 'material_mode',
  materialTransparency: 'material_transparency', materialBlur: 'material_blur',
};

async function save(patch) {
  const body = {};
  for (const [field, key] of Object.entries(FIELD_TO_KEY)) {
    if (patch[field] === undefined) continue;
    const v = patch[field];
    body[key] = typeof v === 'boolean' ? (v ? '1' : '0') : String(v);
  }
  if (!Object.keys(body).length) return true;
  apply(body);
  try {
    await settingsApi.update(body);
    return true;
  } catch (e) {
    toastErr(e, '设置保存失败');
    await load(true);          // 服务端才是准的：失败后把界面拉回真实值
    return false;
  }
}

export const uiPrefs = { state, load, save };
