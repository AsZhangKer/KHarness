<template>
  <div v-if="!st.supported" class="browser-col" :class="{ open: st.open }">
    <header class="bc-head">
      <span class="t"><i class="fas fa-globe"></i> 浏览器</span>
      <button class="icon-btn" type="button" title="收起" @click="store.collapse()"><i class="fas fa-xmark"></i></button>
    </header>
    <div class="bc-notice">
      <p>内置浏览器只在 <b>桌面端</b> 可用。</p>
      <p class="muted">网页模式无法读取跨域页面的 DOM。请用 <code>npm run desktop</code> 启动桌面端。</p>
    </div>
  </div>

  <div
    v-else
    ref="colEl"
    class="browser-col"
    :class="[{ open: shown }, isWin ? 'win-mode' : '', { working: st.working }]"
    :style="!isWin ? { '--browser-w': (st.width || 420) + 'px' } : null"
    @contextmenu.prevent="openCtx"
  >
    <header class="bc-head">
      <span class="t"><i class="fas fa-globe"></i> 内嵌浏览器</span>
      <span v-if="st.working" class="busy"><BusyIcon :size="12" /> 智能体正在操作</span>
      <span v-else-if="st.lastAction" class="idle" :title="st.lastArgs">上一步：{{ st.lastAction }}</span>
      <span v-if="isWin" class="grow"></span>
      <button
        v-if="!isWin"
        class="icon-btn pin-btn"
        type="button"
        :class="{ on: st.pinned }"
        :aria-pressed="st.pinned ? 'true' : 'false'"
        :title="st.pinned ? '已固定' : '固定边栏（闲置 20 秒后收起）'"
        @click="togglePin"
      ><i class="fas fa-thumbtack"></i></button>
      <button v-if="!isWin" class="icon-btn" type="button" title="收起" @click="store.collapse()"><i class="fas fa-xmark"></i></button>
    </header>

    <div class="bc-bar">
      <button class="icon-btn sm" type="button" :disabled="locked || actionHold || !st.canBack" @click="go(-1)"><i class="fas fa-arrow-left"></i></button>
      <button class="icon-btn sm" type="button" :disabled="locked || actionHold || !st.canForward" @click="go(1)"><i class="fas fa-arrow-right"></i></button>
      <button class="icon-btn sm" type="button" :disabled="locked || actionHold" @click="reload()"><i class="fas fa-rotate-right"></i></button>
      <!-- 关闭 = 回到默认空白页。「收起」只是藏起这一栏、网页还活着，之前没有真正的关闭入口 -->
      <button class="icon-btn sm" type="button" title="清除页面" :disabled="locked || actionHold" @click="closePage"><i class="fas fa-file-circle-xmark"></i></button>
      <input class="k-input mono addr" v-model="addrInput" :disabled="locked || actionHold" placeholder="输入网址" @keydown="imeEnter" />
      <!-- UA：一颗键管两种形态，图标就是当前形态（AI 的 browser_useragent 工具改的是同一个值） -->
      <button
        class="icon-btn sm ua-btn"
        type="button"
        :disabled="locked || actionHold"
        :class="{ on: uaMode === 'mobile' }"
        :title="uaMode === 'mobile' ? '手机版 UA（点击切换）' : '电脑版 UA（点击切换）'"
        :aria-pressed="uaMode === 'mobile' ? 'true' : 'false'"
        @click="setUaMode(uaMode === 'mobile' ? 'desktop' : 'mobile')"
      >
        <i class="fas" :class="uaMode === 'mobile' ? 'fa-mobile-screen-button' : 'fa-desktop'"></i>
      </button>
      <!-- 独立 / 还原：一颗键两种形态（向外扩=弹成独立窗口，向内收=放回侧栏）。
           「用系统浏览器打开」以前也挂在这一排，图标长得像「分享」被当成坏键 —— 挪进右键菜单。 -->
      <button
        class="icon-btn sm detach-btn"
        type="button"
        :disabled="actionHold"
        :title="isWin ? '还原到右侧浏览器栏' : '独立窗口'"
        @click="isWin ? attachToSidebar() : detachToWindow()"
      >
        <i class="fas" :class="isWin ? 'fa-down-left-and-up-right-to-center' : 'fa-up-right-and-down-left-from-center'"></i>
      </button>
    </div>

    <!-- 只裁剪画面，不改变网页布局或 AI 坐标。 -->
    <div ref="holeEl" class="bc-hole">
      <BrowserSurface :src="blankPage ? '' : frameUrl" :size="frameSize" :sidebar="!isWin" :mobile="uaMode === 'mobile'"
        :locked="locked || actionHold" :send="sendUserInput" />
      <div v-if="blankPage" class="bc-blank">
        <i class="fas fa-globe"></i>
        <div class="bc-blank-t">空白页</div>
        <div class="muted">输入网址后回车，或由 AI 打开。</div>
      </div>
    </div>
    <template v-if="isWin">
      <div
        v-for="e in GRIP_EDGES"
        :key="e"
        class="bc-grip"
        :class="'grip-' + e"
        :style="{ cursor: GRIP_CURSOR[e] }"
        @pointerdown="startGrip(e, $event)"
      ></div>
    </template>
    <div v-if="overlay" class="bc-overlay">{{ overlay }}</div>

    <footer class="bc-foot">
      <span class="muted ellip" :title="st.url">{{ st.title || st.url || '空白页' }}</span>
      <button v-if="manualLock" class="bc-lock" type="button" @click="setUserLock(false).catch(e => flash(e.message))">解锁用户操作</button>
      <span v-else-if="locked || actionHold" class="bc-lock">AI 接管中</span>
      <span v-if="st.errors.length" class="errs" :title="st.errors.join('\n')"><i class="fas fa-triangle-exclamation"></i> {{ st.errors.length }}</span>
      <span v-if="!viewportOk" class="errs" title="视口刷新失败，请收起后重新展开。">视口未就绪</span>
      <span class="muted">{{ online ? '在线' : '未连接' }} · 队列 {{ queued }}</span>
    </footer>

    <Teleport to="body">
      <div v-if="ctx" class="ctx-mask" @mousedown="ctx = null" @contextmenu.prevent="ctx = null"></div>
      <div v-if="ctx" class="ctx-menu" :style="{ left: ctx.x + 'px', top: ctx.y + 'px' }" @click="ctx = null" @contextmenu.prevent="ctx = null">
        <button v-if="!isWin" type="button" @click="detachToWindow"><i class="fas fa-up-right-and-down-left-from-center"></i> 独立窗口</button>
        <button v-else type="button" @click="attachToSidebar"><i class="fas fa-down-left-and-up-right-to-center"></i> 还原到侧边栏</button>
        <button type="button" @click="openExternal()"><i class="fas fa-arrow-up-right-from-square"></i> 用系统浏览器打开</button>
      </div>
    </Teleport>
  </div>

  <button v-if="st.supported && !isWin && !st.open && !st.detached" class="bc-edge" type="button" title="展开浏览器边栏" @click="store.expand()">
    <i class="fas fa-globe"></i>
  </button>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import BusyIcon from '../../ui/BusyIcon.vue';
import BrowserSurface from './BrowserSurface.vue';
import { txt } from '../../copy';
import { aiApi } from '../../api';
import { browserStore as store } from '../../stores/browser';
import { toast } from '../../stores/toast';
import { uiPrefs as prefs } from '../../stores/prefs';
import { imeKey } from '../../utils/ime';
import { logErr } from '../../utils/errlog';
import { completeBrowserAction, withinBrowserDeadline } from './browserAction';
import { browserHost, ensureBrowserHostForAction } from './browser-host';
import router from '../../router';

const st = store.state;
const props = defineProps({ mode: { type: String, default: 'sidebar' } });
const isWin = props.mode === 'window';
// 独立窗口那一扇永远算「展开」：它没有收起这个概念，收起只属于侧栏那一条
const shown = computed(() => isWin || st.open);
// 侧栏面板长期挂在 App 上；只有聊天页登记了右栏槽位时才允许显示与绘制。
const hostReady = computed(() => isWin || browserHost.ready.value);
/** 没有页面或已经关到 about:blank —— 空状态与「藏视图」都按它判 */
const blankPage = computed(() => !st.url || st.url === 'about:blank');
const holeEl = ref(null);
const colEl = ref(null);
const addrInput = ref('');
const overlay = ref('');
const locked = ref(false);
const manualLock = ref(false);
const frameUrl = ref('');
const frameSize = ref({ width: 1280, height: 720 });
let frameRevision = 0, frameTimer;
function clearFrame() {
  if (frameUrl.value) URL.revokeObjectURL(frameUrl.value);
  frameUrl.value = '';
}
async function drawFrame() {
  if (shown.value && hostReady.value && viewReady && !blankPage.value) {
    try {
      const frame = await bv({ op: 'frame', after: frameRevision });
      if (!stopped && frame.bytes && shown.value) {
        const bytes = frame.bytes instanceof Uint8Array ? frame.bytes : new Uint8Array(frame.bytes.data || frame.bytes);
        const next = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }));
        clearFrame();
        frameUrl.value = next;
        frameSize.value = frame.size;
        frameRevision = frame.revision;
      }
    } catch { /* 切窗和关闭期间忽略旧帧 */ }
  }
  if (!stopped) frameTimer = setTimeout(drawFrame, 65);
}
function sendUserInput(msg) {
  if (!actionHold.value && !locked.value) bv(msg).catch(() => {});
}
async function setUserLock(value) { applyState(await bv({ op: 'set-user-lock', locked: value })); }

const online = ref(false);
const queued = ref(0);
const viewportOk = ref(true);
const settleWhy = ref('');   // 没能就位时给模型看的原因
const actionHold = ref(false);   // 模型正在用这一栏：空白页也不许把视图藏成 0×0（见 syncBounds）
const ctx = ref(null);

let stopped = false;
let statusTimer = null;
let ro = null;
let offEvents = null;
let idleWaiters = [];
let viewReady = false;   // 主进程里的离屏网页已就绪
let activeSignal = null;
let heldBounds = null;
let heldNativeBounds = null;
let activeActionId = null;
let pollController = new AbortController();

function checkAction() {
  if (stopped || activeSignal?.aborted) throw new Error('浏览器操作已结束或面板已关闭。');
}

/** 和主进程说话；那边用 { error } 表示失败，这里统一抛出去 */
async function bv(msg) {
  const signal = activeSignal;
  const r = await withinBrowserDeadline(() => {
    if (signal?.aborted) throw new Error('浏览器操作已结束。');
    return window.khDesktop.bview(msg);
  }, 3500, '内嵌浏览器未响应。');
  if (signal?.aborted) throw new Error('浏览器操作已结束。');
  if (r && r.error) {
    // 视图整个没了（独立窗口被强关、主进程重建过）：下次重新建一个，
    // 别一直拿着一具尸体，否则这一栏除了收起再展开没有别的救法
    if (/destroyed/i.test(String(r.error))) viewReady = false;
    throw new Error(r.error);
  }
  return r || {};
}

/* UA：手机版给 iPhone Safari 那条（站点认它最普遍），电脑版给一条干净的 Windows Chrome ——
   Electron 自带的那条写着 KHarness/Electron，不少站在 UA 嗅探下会当机器人挡回来。 */
const UA_PRESET = {
  mobile: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  desktop: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
};
const uaMode = computed(() => (prefs.state.browserUa === 'mobile' ? 'mobile' : 'desktop'));
const uaText = () => UA_PRESET[uaMode.value];

/** 切换并记住；reload=false 时交给调用方下一步自己导航（AI 常常紧接着就 open 新地址） */
async function setUaMode(mode, { reload = true, silent = false } = {}) {
  const next = mode === 'mobile' ? 'mobile' : 'desktop';
  const changed = next !== uaMode.value;
  await prefs.save({ browserUa: next });
  try {
    await bv({ op: 'ua', ua: UA_PRESET[next], mobile: next === 'mobile', reload: reload && changed ? true : false });
  } catch (e) {
    // 视图还没建（用户从没开过这栏）：设置已经存下，下次 ensureView 会带上
  }
  if (!silent) {
    toast(next === 'mobile' ? (changed ? '已切到手机版 UA，页面重新加载' : '本来就是手机版 UA') : (changed ? '已切到电脑版 UA，页面重新加载' : '本来就是电脑版 UA'), 'info');
  }
  return next;
}

/** 洞的原始尺寸（不做 40px 门槛）—— 报错时要说「量到的是多大」，0 也得如实报 */
function holeRaw() {
  const r = holeEl.value?.getBoundingClientRect?.();
  return { w: Math.round(r?.width || 0), h: Math.round(r?.height || 0) };
}

/** 洞在窗口里的位置（CSS px = Electron 的 DIP，主进程那边直接用） */
function holeBounds() {
  const el = holeEl.value;
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width < 40 || r.height < 40) return null;
  const surface = el.querySelector('.viewport');
  const height = !isWin && uaMode.value === 'desktop' ? (surface?.clientHeight || r.height) : r.height;
  return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(height) };
}

/**
 * 等这一栏真的撑开。
 * 收起时 `.browser-col:not(.open)` 是 width:0，展开有 **0.18s 宽度过渡**（tokens.css 的 --dur），
 * 而老代码是 `store.expand()` + 一个 `nextTick` 就去量洞 —— 那一瞬量到的还是 0，
 * 于是首次建视图直接抛「浏览器栏无法正确渲染」（他第七十四轮报的那条）。
 */
async function waitForHole(ms = 1500) {
  const signal = activeSignal;
  const deadline = Date.now() + ms;
  let previous = '';
  let stableSince = Date.now();
  for (;;) {
    if (stopped || signal?.aborted) throw new Error('浏览器操作已结束。');
    const bounds = holeBounds();
    const key = bounds ? `${bounds.x},${bounds.y},${bounds.width},${bounds.height}` : '';
    const now = Date.now();
    if (key !== previous) { previous = key; stableSince = now; }
    if ((bounds && now - stableSince >= 120) || now >= deadline) return bounds;
    await new Promise((r) => setTimeout(r, 60));
  }
}

/** 第一次用到才建视图；之后每次用到都把窗口带回前台（挡住时点击与截图都会失效） */
async function ensureView() {
  checkAction();
  const bounds = heldBounds || holeBounds();
  if (!viewReady) {
    // 建视图时就带上 UA：第一次导航之前设才算数
    // 洞量不到尺寸也照样要 create —— 主进程那边可能已经有一个视图活在独立窗口里，
    // 这一步真正的目的是把它认领回来（create 对已存在的视图就是返回现状）
    applyState(await bv({ op: 'create', bounds: bounds || undefined, ua: uaText(), mobile: uaMode.value === 'mobile' }));
    // 量不到洞就先别宣布「已就绪」：以前这里先置 viewReady 再抛错，
    // 于是第二个动作改走下面那条 `bounds: null` 的分支 → 真把视图设成 0×0，用户正看着的页面被抹掉
    if (!bounds && !isWin) {
      const r = holeRaw();
      throw new Error(txt('chat.browser.noHole', { w: r.w, h: r.h }));
    }
    viewReady = true;
    frameRevision = 0; clearFrame();
  } else if (bounds && !heldNativeBounds) {
    // 动作已经锁定原生边界时，导航只需聚焦，不重复设尺寸。
    await bv({ op: 'bounds', bounds });
  }
  await bv({ op: 'focus' }).catch(() => {});
  return bounds;
}

/** 右键这一栏：独立 / 还原两个动作互斥，所以菜单里只出现当前能做的那一条 */
function openCtx(e) {
  if (locked.value || actionHold.value) return;
  ctx.value = { x: Math.min(e.clientX, window.innerWidth - 200), y: Math.min(e.clientY, window.innerHeight - 60) };
}

async function detachToWindow() {
  try {
    if (!viewReady) await ensureView();
    await bv({ op: 'detach', bounds: holeBounds() || undefined });
    // 搬完主进程会广播 detached=true，侧栏这一列整个不再渲染（ChatPage 认这个标志）
  } catch (e) { flash(e.message); }
}

async function attachToSidebar() {
  try {
    await bv({ op: 'attach' });
    // 这扇窗紧接着就被主进程销毁，不用管自己这边的状态
  } catch (e) { flash(e.message); }
}

/** 空白或收起时停画，独立窗口改变尺寸时同步离屏视口。 */
async function syncBounds() {
  if (stopped || actionHold.value) return;
  // 面板停在 App 的隐藏区（不在聊天页 / 远端文件栏占着这一列）时，侧栏视图必须收起来，
  // 否则它会盖在设置页等别的页面上。视图本身不销毁，回到聊天页还能接着用。
  if (!hostReady.value) { await bv({ op: 'hide' }).catch(() => {}); return; }
  if (!shown.value) { await bv({ op: 'hide' }).catch(() => {}); return; }
  if (!viewReady) return;
  if (blankPage.value && !actionHold.value) { await bv({ op: 'hide' }).catch(() => {}); return; }
  const bounds = holeBounds();
  if (!bounds) return;
  await bv({ op: 'bounds', bounds }).catch(() => {});
}

function applyState(s) {
  if (!s) return;
  if (typeof s.locked === 'boolean') locked.value = s.locked;
  if (typeof s.manualLock === 'boolean') manualLock.value = s.manualLock;
  if (typeof s.url === 'string') st.url = s.url;
  if (typeof s.title === 'string') st.title = s.title;
  if (s.canBack !== undefined) st.canBack = !!s.canBack;
  if (s.canForward !== undefined) st.canForward = !!s.canForward;
  if (typeof s.url === 'string' && s.type !== 'lock') addrInput.value = st.url && st.url !== 'about:blank' ? st.url : '';
}

function guestId() { return 'bview'; }

async function execJs(expr) {
  const r = await bv({ op: 'exec', code: expr });
  return r.result;
}

/**
 * executeJavaScript 在 guest 正在换页时会吐 Electron 的序列化错误
 * （`GUEST_VIEW_MANAGER_CALL` / `An object could not be cloned`），
 * 有时是 reject、有时把错误当字符串 resolve 回来。两种都当失败重试一次。
 * 另外：guest 里返回 Promise 不会被 await，所以异步等待一律放宿主侧轮询。
 */
async function execJsSafe(expr, tries = 3) {
  const signal = activeSignal;
  let lastErr = null;
  for (let i = 0; i < tries; i += 1) {
    if (stopped || signal?.aborted) throw new Error('浏览器操作已结束。');
    try {
      const v = await execJs(expr);
      if (typeof v === 'string' && /could not be cloned|GUEST_VIEW_MANAGER_CALL/i.test(v)) {
        lastErr = new Error(v);
      } else {
        return v;
      }
    } catch (e) {
      lastErr = e;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw lastErr || new Error('页面内脚本执行失败');
}

/**
 * 界面缩放倍数（视图 → 放大/缩小，或 视图 → 还原）。
 *
 * 为什么在这儿算而不是问外壳：主窗口被缩放过之后，`getBoundingClientRect()` 给的是页面 CSS px，
 * 而视图那边的 `innerWidth` 是 DIP（外壳放置时已经乘过 zoomFactor），
 * 直接拿这两个数比永远差一个倍数 —— 他撞的「视口错误（页面 1296×702，栏位 1176×626）」就是这么来的
 * （1176×1.1≈1294）。Chromium 的 devicePixelRatio 含缩放（实测 +1 档 ×1.100、+2 档 ×1.200），
 * 而视图那一扇从没被缩放、dPR 只剩显示器缩放，两个一除就是 zoomFactor：
 * 前端自己就能对齐单位，不用改外壳、他也不用重启。
 */
function mainZoom(guestDpr) {
  const g = Number(guestDpr);
  const z = g > 0 ? (window.devicePixelRatio || 1) / g : 1;
  // 读出乱七八糟的 dPR（0、负数、离谱倍数）就当没缩放，退回原来的绝对比法
  return Number.isFinite(z) && z > 0.2 && z < 6 ? z : 1;
}

/** 页面实际拿到的视口（和洞的尺寸比对用；dpr 用来反推界面缩放倍数） */
async function guestBox() {
  let inner = { iw: 0, ih: 0, dpr: 0 };
  let err = '';
  try {
    inner = JSON.parse(await execJsSafe('JSON.stringify({iw:innerWidth,ih:innerHeight,dpr:devicePixelRatio})'));
  } catch (e) {
    err = String((e && e.message) || e);   // 读不到视口时，把原因留给上层说
  }
  // 外壳那侧的实际边界也要问一遍：视图被收成 0×0（隐藏）之后，页面里的 innerWidth **仍留着上一次提交的尺寸**
  // （实测：边界 0×0 时页面照样报 419×700）。只看页面那一路就会回一个「视口正好、动作成功」，
  // 而屏幕上其实什么都没有。
  let real = { w: 0, h: 0 };
  try {
    const s = await bv({ op: 'state' });
    if (s && s.bounds) real = { w: Number(s.bounds.width) || 0, h: Number(s.bounds.height) || 0 };
  } catch (e) { /* 问不到就当没尺寸，让上层报出来 */ }
  // 独立窗口里页面尺寸由那一扇说了算，洞照样量得到（就是它自己那块让出 10px 的洞）
  const b = heldBounds || holeBounds();
  return { hw: b ? b.width : 0, hh: b ? b.height : 0, iw: inner.iw || 0, ih: inner.ih || 0, dpr: inner.dpr || 0, realW: real.w, realH: real.h, err };
}

/**
 * 动手之前保证：这一栏展开着、视图已经建好并摆在洞上、页面视口和洞一致。
 * 视口不对时一切都废（坐标算成 0、截图只有一条带子），
 * 所以宁可多等几秒，也不要回给模型一个「成功但什么也没发生」的结果。
 */
async function settleForAction() {
  // 独立窗口那一扇没有「收起」状态，不用为它撑开侧栏（也绝不许把视图搬回侧边）
  const signal = activeSignal;
  if (!shown.value) store.expand();
  await nextTick();
  // 展开是有 0.18s 宽度过渡的，等洞量得到再动视图 —— 不等就有第一次动作必抛错
  const bounds = await waitForHole();
  if (stopped || signal?.aborted) return false;
  heldBounds = bounds;
  try {
    if (!heldBounds) {
      const { w, h } = holeRaw();
      throw new Error(txt('chat.browser.noHole', { w, h }));
    }
    await ensureView();
    if (stopped || signal?.aborted) return false;
    heldNativeBounds = (await bv({ op: 'hold-layout', id: activeActionId })).bounds || null;
  } catch (e) {
    settleWhy.value = String((e && e.message) || e);
    flash(settleWhy.value);
    return false;
  }
  const deadline = Date.now() + 5000;
  for (;;) {
    const b = await guestBox();
    if (stopped || signal?.aborted) return false;
    const z = mainZoom(b.dpr);
    // 洞是 CSS px、视图是 DIP，乘上缩放倍数才是同一个东西；
    // 容差按尺寸给（两边各自取整 + 缩放读数的浮点误差），但搬歪一格仍然过不了
    const wantW = heldNativeBounds?.width ?? Math.round(b.hw * z);
    const wantH = heldNativeBounds?.height ?? Math.round(b.hh * z);
    const tolW = Math.max(10, Math.round(wantW * 0.03));
    const tolH = Math.max(10, Math.round(wantH * 0.03));
    if (b.iw > 40 && b.ih > 40 && b.realW >= 40 && b.realH >= 40 && Math.abs(b.iw - wantW) <= tolW && Math.abs(b.ih - wantH) <= tolH) {
      viewportOk.value = true;
      settleWhy.value = '';
      return true;
    }
    if (Date.now() > deadline) {
      viewportOk.value = false;
      // 洞自己都量不到（这一栏根本没撑开）时说「面板 0×0」没人看得懂，直接报这一栏的尺寸
      settleWhy.value = b.hw < 40 || b.hh < 40
        ? txt('chat.browser.noHole', { w: b.hw, h: b.hh })
        : (b.realW < 40 || b.realH < 40
        ? txt('chat.browser.hidden', { w: b.realW, h: b.realH, pw: b.hw, ph: b.hh })
        : txt('chat.browser.viewportBad', {
          iw: b.iw, ih: b.ih, w: wantW, h: wantH,
          zoom: z !== 1 ? txt('chat.browser.zoom', { z: z.toFixed(2) }) : '',
        }) + (b.err ? '：' + b.err : ''));
      flash(settleWhy.value);
      return false;
    }
    // 等 Chromium 提交刚设定的视口，不追着鼠标反复重设尺寸。
    checkAction();
    await new Promise((r) => setTimeout(r, 150));
  }
}

async function cdp(method, params) {
  const signal = activeSignal;
  checkAction();
  const r = await withinBrowserDeadline(() => window.khDesktop.cdp(guestId(), method, params), 3500, '页面未响应输入操作。');
  if (signal?.aborted) throw new Error('浏览器操作已结束。');
  if (r && r.error) throw new Error(r.error);
  return r && r.result;
}

function flash(msg) {
  overlay.value = msg;
  setTimeout(() => { if (overlay.value === msg) overlay.value = ''; }, 2600);
}

/** 等主进程那边报来「加载完了」（did-stop-loading），超时也放行；再给 300ms 画首屏 */
function waitIdle(ms = 15000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      idleWaiters = idleWaiters.filter((f) => f !== finish);
      setTimeout(resolve, 300);
    };
    idleWaiters.push(finish);
    setTimeout(finish, ms);
  });
}

async function nav(url) {
  const signal = activeSignal;
  const raw = String(url || '').trim();
  if (!raw) throw new Error('url 不能为空');
  const full = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  if (!/^https?:\/\//i.test(full)) throw new Error('只允许 http/https 地址');
  await ensureView();
  if (stopped || signal?.aborted) throw new Error('浏览器操作已结束。');
  await bv({ op: 'nav', url: full });
  await waitIdle();
  return full;
}

async function go(dir) {
  if (!viewReady) return;
  if (dir < 0 && st.canBack) applyState(await bv({ op: 'back' }));
  else if (dir > 0 && st.canForward) applyState(await bv({ op: 'forward' }));
  await waitIdle(8000);
}

/**
 * 「关闭」：把这栏送回默认空白页。
 * 以前只能「收起」—— 栏是藏了，网页还挂在那儿，下次展开又是上一张页面；
 * 想回到干净状态没有任何入口（他点名的那条）。
 * 走的就是 AI 那边 browser_close 同一条 nav about:blank，行为一致。
 */
async function closePage() {
  addrInput.value = '';
  if (!viewReady) { st.url = ''; st.title = ''; return; }
  try {
    applyState(await bv({ op: 'nav', url: 'about:blank' }));
    st.url = 'about:blank';
    st.title = '';
    toast('已关闭页面，回到空白页', 'info', 2000);
  } catch (e) { flash(e.message); }
}

async function reload(hard) {
  if (!viewReady) return;
  await bv({ op: 'reload', hard: !!hard }).catch(() => {});
  await waitIdle(8000);
}

function navFromBox() {
  nav(addrInput.value).catch((e) => flash(e.message));
}

// 地址栏的 Enter：输入法候选词还没上屏时不许抢（抢了会把 v-model 弄失聪，见 utils/ime.js）
const imeEnter = imeKey('enter', () => navFromBox());

function openExternal() {
  if (st.url && st.url !== 'about:blank') window.open(st.url, '_blank');
}

/**
 * 钉住 / 取消钉住。这颗图钉只影响一件事：AI 停手 20 秒后这一栏会不会自己收起，
 * 平时点了看不出差别，所以除了按钮自身变色，再补一句 toast 把「管的是什么」说清楚。
 */
function togglePin() {
  const on = !st.pinned;
  store.setPinned(on);
  toast(on ? '已固定浏览器边栏：不再自动收起' : '已取消固定：20s无操作自动收起', 'info', 2200);
}

/* ---------------- 给 guest 页面用的脚本与真实输入 ---------------- */

/**
 * 给可交互元素编号并抓结构；编号写进 data-kh-ref，后续 click/type 用它定位。
 *
 * 分页：offset 是「跳过前多少个可交互元素」，编号按 offset+n 继续往下排，
 * 所以第二页给出的 ref 和第一页不会撞号，模型翻完页还能引用它看到的那一行。
 * 只有在从头快照（offset=0）时才清理上一轮留下的编号 —— 否则翻页会把前一页的 ref 抹掉，
 * 让模型刚读到的编号当场失效。
 */
const SNAP_JS = `(() => {
  const SEL = 'a[href],button,input:not([type=hidden]),select,textarea,[role=button],[role=link],[role=textbox],[role=checkbox],[role=radio],[onclick],summary,[contenteditable=true]';
  const off = window.__khOffset || 0;
  const limit = window.__khLimit || 150;
  const out = [];
  const keep = new Set();
  let matched = 0;
  for (const el of document.querySelectorAll(SEL)) {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.05) continue;
    if (r.width < 2 || r.height < 2) continue;
    matched += 1;
    if (matched <= off) continue;
    if (out.length >= limit) continue;   // 不 break：还得把总数数完，好告诉模型还剩多少
    const ref = off + out.length + 1;
    el.setAttribute('data-kh-ref', String(ref));
    keep.add(String(ref));
    const name = (el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('placeholder')
      || el.getAttribute('title') || el.getAttribute('alt') || '').replace(/\\s+/g, ' ').trim().slice(0, 90);
    out.push({
      ref,
      tag: el.tagName.toLowerCase(),
      type: (el.type || '').toLowerCase(),
      role: el.getAttribute('role') || '',
      name,
      href: el.href ? String(el.href).slice(0, 140) : '',
      off: (r.top < 0 || r.bottom > innerHeight),
    });
  }
  if (!off) {
    for (const el of document.querySelectorAll('[data-kh-ref]')) {
      if (!keep.has(el.getAttribute('data-kh-ref'))) el.removeAttribute('data-kh-ref');
    }
  }
  return JSON.stringify({ url: location.href, title: document.title, shown: out.length, all: matched, next: off + out.length, elements: out });
})()`;

/** 在正文里找一个词，只回命中处的上下文（找一句话不该把整篇读进上下文） */
function findJs(query, context, maxHits) {
  return `(() => {
    const q = ${JSON.stringify(String(query || ''))};
    const ctx = ${Number(context) || 160};
    const maxHits = ${Number(maxHits) || 8};
    if (!q) return JSON.stringify({ error: 'browser_find:query 不能为空' });
    const text = (document.body && document.body.innerText) || '';
    const needle = q.toLowerCase();
    const hay = text.toLowerCase();
    const hits = [];
    let at = hay.indexOf(needle);
    while (at >= 0 && hits.length < maxHits) {
      const s = Math.max(0, at - ctx);
      const e = Math.min(text.length, at + q.length + ctx);
      hits.push({ n: hits.length + 1, start: s, text: text.slice(s, e).replace(/\\s+/g, ' ').trim() });
      at = hay.indexOf(needle, at + needle.length);
    }
    let total = 0; let scan = hay.indexOf(needle);
    while (scan >= 0 && total < 999) { total += 1; scan = hay.indexOf(needle, scan + needle.length); }
    return JSON.stringify({ url: location.href, chars: text.length, total, hits });
  })()`;
}

/** 定位一个 ref/选择器 → 滚到视口中间并回坐标（坐标交给 CDP 打真实点击） */
function locateJs(ref, selector, index) {
  return `(() => {
    const ref = ${JSON.stringify(String(ref || ''))};
    const sel = ${JSON.stringify(String(selector || ''))};
    const idx = ${Number(index) || 0};
    let el = null;
    if (ref) el = document.querySelector('[data-kh-ref="' + ref + '"]');
    if (!el && sel) { const list = document.querySelectorAll(sel); el = list[idx]; }
    if (!el) return JSON.stringify({ error: ref ? ('编号 ' + ref + ' 已失效，请重新 browser_snapshot') : ('选择器没命中元素：' + sel) });
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const r = el.getBoundingClientRect();
    el.focus();
    return JSON.stringify({
      x: r.left + r.width / 2,
      y: r.top + r.height / 2,
      w: r.width,
      h: r.height,
      tag: el.tagName.toLowerCase(),
      href: el.href ? String(el.href) : '',
      inView: r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth,
      ref: el.getAttribute('data-kh-ref') || '',
      name: (el.innerText || el.value || '').replace(/\\s+/g, ' ').trim().slice(0, 60),
    });
  })()`;
}

/**
 * 定位 + 量坐标。scrollIntoView 之后立刻量有时拿到旧位置，
 * 量到零尺寸就再等一轮 —— 真拿不到尺寸宁可报错，也别往 (0,0) 上点。
 */
async function locate(ref, selector, index) {
  let loc = JSON.parse(await execJsSafe(locateJs(ref, selector, index)));
  for (let i = 0; i < 3 && !loc.error && (loc.w < 1 || loc.h < 1); i += 1) {
    await new Promise((r) => setTimeout(r, 200));
    loc = JSON.parse(await execJsSafe(locateJs(ref, selector, index)));
  }
  if (!loc.error && (loc.w < 1 || loc.h < 1)) {
    loc.error = `编号 ${ref || selector} 对应的元素没有实际尺寸（隐藏或已失效），请重新 browser_snapshot 换一个`;
  }
  return loc;
}

async function clickAt(x, y) {
  const p = { x: Math.round(x), y: Math.round(y), button: 'left' };
  await cdp('Input.dispatchMouseEvent', { ...p, type: 'mouseMoved' });
  // buttons 是位掩码：不给的话 Chromium 可能把这一下当成没有按下的移动事件
  await cdp('Input.dispatchMouseEvent', { ...p, type: 'mousePressed', buttons: 1, clickCount: 1 });
  await cdp('Input.dispatchMouseEvent', { ...p, type: 'mouseReleased', buttons: 0, clickCount: 1 });
}

const KEYS = {
  Enter: { key: 'Enter', code: 'Enter', vk: 13 },
  Tab: { key: 'Tab', code: 'Tab', vk: 9 },
  Escape: { key: 'Escape', code: 'Escape', vk: 27 },
  Backspace: { key: 'Backspace', code: 'Backspace', vk: 8 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
};

async function pressKey(key) {
  const k = KEYS[key] || { key, code: key, vk: 0 };
  const base = { key: k.key, code: k.code, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk };
  await cdp('Input.dispatchKeyEvent', { type: 'keyDown', ...base });
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
}

function ok(text) { return { text: String(text) }; }
function bad(error) { return { error: String(error) }; }

/** 截图动作的统一回包：文字说明 + 把文件路径单独带出去（服务端按路径把图片回喂给模型） */
function shotResult(kind, box, r) {
  const g = (r && r.result) || {};
  const kb = Math.round((g.bytes || 0) / 1024);
  const dims = g.width && g.height ? `${g.width}×${g.height}` : `${box.iw}×${box.ih}`;
  let text = `已截图（${kind} ${dims}，${kb} KB）：${g.file}`;
  if (g.truncated) text += `；页面总高 ${g.page_height}，超出单次整页上限 ${g.height}，只拍了上面这一段`;
  if (g.scale && g.scale < 1) text += `；页面太大，已按 ${Math.round(g.scale * 100)}% 缩放后拍全（原宽 ${g.page_width}）`;
  if (g.fell_back_from_full) text += `；整页截取没成功（${g.full_error}），已退回只拍当前视口`;
  return { text, image_file: g.file || null };
}

/**
 * 在 guest 里装一个小工具，省得每段脚本重复写 ref/选择器兜底。
 * 注意末尾的 `return 1`：executeJavaScript 会把完成值序列化回宿主，
 * 裸赋值语句的完成值是那个函数本身，Electron 会直接报
 * 「An object could not be cloned」—— 这个坑踩过一次。
 */
const PICK_INSTALL = `(() => {
  window.__khPick = (ref, sel) => {
    if (ref) { const e = document.querySelector('[data-kh-ref="' + ref + '"]'); if (e) return e; }
    if (sel) { const list = document.querySelectorAll(sel); if (list.length) return list[0]; }
    return null;
  };
  return 1;
})()`;

async function pick(ref, sel) {
  await execJsSafe(PICK_INSTALL);
  return execJsSafe(`(() => { const e = window.__khPick(${JSON.stringify(String(ref || ''))}, ${JSON.stringify(String(sel || ''))}); return e ? 'found' : 'missing'; })()`);
}

const ACTIONS = {
  async browser_lock() { await setUserLock(true); return ok('已锁定用户网页输入；AI 操作不受影响。'); },
  async browser_unlock() { await setUserLock(false); return ok('已解除手动锁；当前操作结束后用户可继续操作。'); },
  async browser_open(a) {
    const url = await nav(a.url);
    return ok(`已打开 ${url}\n标题：${st.title || '（无）'}\n页面就在${st.detached ? '「浏览器」的独立窗口' : '右侧「浏览器」栏'}，当前 AI 操作结束且未手动锁定时，用户可以直接操作。`);
  },
  async browser_navigate(a) {
    const url = await nav(a.url);
    return ok(`已跳转到 ${url}\n标题：${st.title || '（无）'}`);
  },
  async browser_back() {
    await go(-1);
    if (!st.url || st.url === 'about:blank') return ok('已退到空白页：这已经是本栏里的第一条记录，再退没有了');
    return ok(`已后退，当前 ${st.url}`);
  },
  async browser_forward() { await go(1); return ok(`已前进，当前 ${st.url}`); },
  async browser_reload(a) {
    const hard = a && (a.hard === true || a.hard === 'true');
    await reload(hard);
    return ok(`已刷新 ${st.url}`);
  },
  async browser_snapshot(a) {
    const limit = Math.min(400, Number(a && a.limit) > 0 ? Number(a.limit) : 150);
    const offset = Math.max(0, Number(a && a.offset) || 0);
    // 同样要包 IIFE：裸赋值的完成值会被 Electron 当成不可序列化对象
    await execJsSafe(`(() => { window.__khLimit = ${limit}; window.__khOffset = ${offset}; return 1; })()`);
    const s = JSON.parse(await execJsSafe(SNAP_JS));
    const lines = s.elements.map((e) => {
      const bits = [`[${e.ref}] ${e.tag}${e.type ? ':' + e.type : ''}${e.role ? '/' + e.role : ''}`];
      if (e.name) bits.push(`"${e.name}"`);
      if (e.href) bits.push(`→ ${e.href}`);
      if (e.off) bits.push('(不在视口内)');
      return bits.join(' ');
    });
    const rest = s.all - (offset + s.shown);
    const tail = rest > 0
      ? `\n…（可交互元素共 ${s.all} 个，这里是第 ${offset + 1}–${offset + s.shown} 个，还有 ${rest} 个没列出：把 offset=${offset + s.shown} 传回来继续取。`
        + '一般不用翻到底，页面下方的控件多半是页脚/广告，需要时先 browser_scroll 再重新快照）'
      : '';
    return ok(`URL: ${s.url}\n标题: ${s.title}\n可交互元素 ${s.all} 个，本次列出 ${s.shown} 个（click/type 用 ref 编号）\n${lines.join('\n')}${tail}`);
  },
  async browser_text(a) {
    const ref = String((a && a.ref) || '');
    const sel = String((a && a.selector) || '');
    const expr = (ref || sel)
      ? `(() => { const e = window.__khPick(${JSON.stringify(ref)}, ${JSON.stringify(sel)}); return e ? (e.innerText || e.value || '') : '找不到元素'; })()`
      : 'document.body.innerText';
    await execJsSafe(PICK_INSTALL);
    const full = String(await execJsSafe(expr)).replace(/\n{3,}/g, '\n\n');
    // 这里只挡极端巨页（几 MB 的 innerText 会把 IPC 拖死），
    // 「给模型看多少」的预算在服务端 pagecap 统一管，免得两处各切一刀还口径不一
    const PAGE_CEIL = 200000;
    return { text: full.slice(0, PAGE_CEIL), url: st.url || '', note: full.length > PAGE_CEIL ? `页面正文 ${full.length} 字，宿主只回了前 ${PAGE_CEIL} 字` : '' };
  },
  async browser_find(a) {
    const r = JSON.parse(await execJsSafe(findJs((a && a.query) || '', a && a.context, a && a.max_hits)));
    if (r.error) return bad(r.error);
    if (!r.total) return ok(`页面正文 ${r.chars} 字，没找到「${a.query}」。可能还没渲染完（先 browser_wait_for）或在 iframe/影子 DOM 里（这套读取进不去）。`);
    const lines = r.hits.map((h) => `第 ${h.n} 处（正文第 ${h.start} 字起）：…${h.text}…`);
    return ok(`「${a.query}」命中 ${r.total} 处（页面正文 ${r.chars} 字），显示前 ${r.hits.length} 处：\n${lines.join('\n')}`
      + (r.total > r.hits.length ? `\n…还有 ${r.total - r.hits.length} 处，要更多把 max_hits 调大，或直接 browser_text 从相关 offset 读` : '')
      + '\n（要点它所在的那块区域，先用 browser_snapshot 找它附近的 ref）');
  },
  async browser_click(a) {
    if (a.x !== undefined || a.y !== undefined) {
      const b = await guestBox();
      if (!Number.isFinite(a.x) || !Number.isFinite(a.y) || a.x < 0 || a.y < 0 || a.x >= b.iw || a.y >= b.ih)
        return bad(`x、y 应同时提供，且必须在完整视口 ${b.iw}×${b.ih} 内。`);
      await clickAt(Math.floor(a.x), Math.floor(a.y));
      return ok(`已点击完整视口坐标 (${a.x}, ${a.y})`);
    }
    const loc = await locate(a.ref, a.selector, a.index);
    if (loc.error) return bad(loc.error);
    const href0 = String(await execJsSafe('location.href').catch(() => st.url));
    await clickAt(loc.x, loc.y);
    await new Promise((r) => setTimeout(r, 400));
    let how = '真实鼠标';
    const href1 = String(await execJsSafe('location.href').catch(() => href0));
    // 链接没跳走：多半是这一下没落到页面上（窗口没焦点等）。只对 <a> 兜底，
    // 按钮不能补点第二下 —— 那会把「切换」类的操作又点回去。
    if (href1 === href0 && loc.tag === 'a' && loc.href) {
      const ref = String(a.ref || '');
      const sel = String(a.selector || '');
      await execJsSafe(PICK_INSTALL);
      const hit = await execJsSafe(`(() => { const e = window.__khPick(${JSON.stringify(ref)}, ${JSON.stringify(sel)}); if (!e) return 'missing'; e.click(); return 'clicked'; })()`);
      if (hit === 'clicked') {
        how = '脚本兜底（真实鼠标没让链接跳转）';
        await new Promise((r) => setTimeout(r, 400));
      }
    }
    return ok(`已点击 ${loc.tag} "${loc.name || a.selector || ('ref ' + a.ref)}"（${how}，坐标 ${Math.round(loc.x)},${Math.round(loc.y)}${loc.inView ? '' : '，元素原本在视口外'}`
      + `）${href1 === href0 && loc.tag !== 'a' ? '\n（地址没变；按钮类点击看不出有没有生效，用 browser_snapshot 核对结果）' : ''}\n当前 ${st.url}`);
  },
  async browser_type(a) {
    const loc = await locate(a.ref, a.selector, a.index);
    if (loc.error) return bad(loc.error);
    const ref = String(a.ref || '');
    const sel = String(a.selector || '');
    if (await pick(ref, sel) === 'found') {
      await execJsSafe(`(() => { const e = window.__khPick(${JSON.stringify(ref)}, ${JSON.stringify(sel)}); if (e && 'value' in e) e.value = ''; return 1; })()`);
    }
    await cdp('Input.insertText', { text: String(a.text ?? '') });
    if (a.submit === true || a.submit === 'true') await pressKey('Enter');
    await new Promise((r) => setTimeout(r, 250));
    return ok(`已输入 ${String(a.text ?? '').length} 个字符到 ${loc.tag}${a.submit ? ' 并回车' : ''}`);
  },
};

Object.assign(ACTIONS, {
  async browser_press(a) {
    if (!a.key) return bad('key 必填');
    await pressKey(String(a.key));
    return ok(`已按键 ${a.key}`);
  },
  async browser_scroll(a) {
    const dir = String((a && a.direction) || 'down');
    const amt = Number(a && a.amount) || 800;
    const cmd = dir === 'top' ? 'scrollTo(0,0)'
      : dir === 'bottom' ? 'scrollTo(0, document.body.scrollHeight)'
      : `scrollBy(0, ${dir === 'up' ? -Math.abs(amt) : Math.abs(amt)})`;
    await execJsSafe(`(() => { ${cmd}; return 1; })()`);
    return ok(`滚动后 scrollTop=${Math.round(await execJsSafe('window.scrollY'))}`);
  },
  async browser_select(a) {
    const ref = String(a.ref || '');
    const sel = String(a.selector || '');
    await execJsSafe(PICK_INSTALL);
    const done = await execJsSafe(`(() => {
      const e = window.__khPick(${JSON.stringify(ref)}, ${JSON.stringify(sel)});
      if (!e) return '找不到元素（ref 可能已失效，重新 snapshot）';
      if (e.tagName !== 'SELECT') return '那个元素不是 select';
      e.value = ${JSON.stringify(String(a.value ?? ''))};
      e.dispatchEvent(new Event('input', { bubbles: true }));
      e.dispatchEvent(new Event('change', { bubbles: true }));
      return 'ok';
    })()`);
    return done === 'ok' ? ok(`已选择 ${a.value}`) : bad(done);
  },
  /**
   * 等待一律在宿主侧轮询：guest 里返回 Promise 不会被 executeJavaScript await，
   * 会撞上 Electron 的对象序列化错误。
   */
  async browser_wait_for(a) {
    const sel = String((a && a.selector) || '');
    const want = String((a && a.text) || '');
    // 默认 8 秒而不是 20 秒：监工跑清单时「元素没出现」是常态分支，等满 20 秒一轮清单就跑不动了
    const signal = activeSignal;
    const budget = Math.min(Math.max(Number(a && a.timeout_ms) || 8000, 500), 20000);
    const deadline = Date.now() + budget;
    if (sel) {
      while (!signal?.aborted && !stopped && Date.now() < deadline) {
        const hit = await execJsSafe(`(() => !!document.querySelector(${JSON.stringify(sel)}))()`).catch(() => false);
        if (hit) return ok(`出现：${sel}`);
        await new Promise((r) => setTimeout(r, 250));
      }
      return bad(`等超时（${Math.round(budget / 1000)}s）：没出现 ${sel}`);
    }
    if (want) {
      while (!signal?.aborted && !stopped && Date.now() < deadline) {
        const hit = await execJsSafe(`(() => !!(document.body && document.body.innerText.includes(${JSON.stringify(want)})))()`).catch(() => false);
        if (hit) return ok(`出现文本：${want}`);
        await new Promise((r) => setTimeout(r, 300));
      }
      return bad(`等超时（${Math.round(budget / 1000)}s）：正文里没有「${want}」`);
    }
    const ms = Math.min(Number(a && a.ms) || 1000, 15000);
    await new Promise((r) => setTimeout(r, ms));
    return ok(`已等待 ${ms}ms`);
  },
  async browser_console(a) {
    const errs = st.errors.slice();
    if (a && (a.clear === true || a.clear === 'true')) st.errors.splice(0, st.errors.length);
    return ok(errs.length ? `${errs.length} 条：\n- ${errs.join('\n- ')}` : '没有控制台报错');
  },
  async browser_screenshot() {
    const b = await guestBox();
    if (b.hw < 40 || b.iw < 40) return bad('浏览器栏还没展开，抓不到画面');
    checkAction();
  const r = await withinBrowserDeadline(() => window.khDesktop.screenshot(guestId(), false), 9000, '页面截图超时。');
    if (r && r.error) return bad(r.error);
    return shotResult(isWin ? '视口' : uaMode.value === 'mobile' ? '完整竖屏视口' : '完整横屏视口', b, r);
  },
  /* 整页截取：主进程走 CDP captureBeyondViewport，把滚动区外一次渲出来拍全。
     返回里带上 file，服务端按路径把 PNG 作为图片回喂给多模态模型（模型自己看页面比读文本快得多）。 */
  async browser_screenshot_full() {
    const b = await guestBox();
    if (b.hw < 40 || b.iw < 40) return bad('浏览器栏还没展开，抓不到画面');
    checkAction();
  const r = await withinBrowserDeadline(() => window.khDesktop.screenshot(guestId(), true), 18000, '整页截图超时。');
    if (r && r.error) return bad(r.error);
    const res = shotResult('整页', b, r);
    if (res.image_file) return { text: res.text, image_file: res.image_file };
    return res;
  },
  // 全屏截取：整块屏幕（含别的窗口）。高权限，服务端那边免除审批也要人工确认才发得出这个动作
  async screen_capture(a) {
    const want = a && a.display !== undefined && a.display !== null && a.display !== '' ? a.display : null;
    const r = await window.khDesktop.screenCapture(want);
    if (r && r.error) return bad(r.error);
    const g = r.result || {};
    const kb = Math.round((g.bytes || 0) / 1024);
    let text = `已截取全屏 ${g.width}×${g.height}，${kb} KB：${g.file}`;
    if (g.displays > 1) {
      const map = (g.list || []).map((x) => `${x.index}=${x.width}×${x.height}${x.primary ? '(主屏)' : ''}`).join('，');
      // 说清楚这块是怎么挑出来的：传了序号就别提鼠标，没传才说光标所在
      const how = want === null ? (g.byCursor ? `鼠标所在那块，即第 ${g.display} 号` : `未指定，默认第 ${g.display} 号`) : `按你传的 display=${g.display}`;
      text += `（共 ${g.displays} 块屏，本次是${how}；全部：${map}。要换屏就传对应序号）`;
      if (g.via === 'region') text += '（这块屏系统没让它出现在屏幕采集清单里，已按屏幕坐标直接抓取，内容是该屏的真实画面）';
    }
    return { text, image_file: g.file };
  },
  // UA 切换：AI 也能改（改的就是栏上那颗键的值），切完自动重载当前页
  async browser_useragent(a) {
    const want = String((a && a.mode) || '').trim().toLowerCase();
    if (want !== 'mobile' && want !== 'desktop') {
      return bad('mode 只能是 mobile（手机版）或 desktop（电脑版）');
    }
    const applied = await setUaMode(want, { silent: true });
    return ok(applied === 'mobile'
      ? '已切成手机版 UA（iPhone Safari），当前页已重新加载；设置记住了，下次开这栏还是手机版'
      : '已切成电脑版 UA（Windows Chrome），当前页已重新加载；设置记住了');
  },
  async browser_close() {
    await bv({ op: 'nav', url: 'about:blank' });
    return ok('已回到空白页');
  },
});

/** 长轮询取动作 → 执行 → 回填。失败也要回填，否则服务端白等 90 秒超时 */
// 连续失败只往台账记第一条：恢复在线之前再记就是每 2 秒刷一条，把真原因淹掉
let pollErrLogged = false;

async function runLoop() {
  while (!stopped) {
    // 独立窗口接管期间由那一扇自己的 BrowserPanel 轮询，主窗口这份停在原地，
    // 免得两个渲染进程同时抢动作队列。还原后主进程广播 detached=false，这里自动接回。
    if (!isWin && st.detached) {
      online.value = false;
      await new Promise((r) => setTimeout(r, 250));
      continue;
    }
    // 独立窗口接管时旧的长轮询已被 abort 掉；还原后这里换新控制器接着轮询。
    if (pollController.signal.aborted) pollController = new AbortController();
    const controller = pollController;
    let action = null;
    try {
      action = await aiApi.browserPoll(controller.signal);
      online.value = true;
      pollErrLogged = false;
    } catch (e) {
      if (stopped) return;
      if (controller.signal.aborted) { online.value = false; await new Promise((r) => setTimeout(r, 100)); continue; }
      // api 层把这条标成 silent（后台长轮询不该刷红色报错弹窗），失败原因在这里进台账，
      // 「点击复制报错」照样看得见，面板也照常显示离线并 2 秒后重试
      if (!pollErrLogged) {
        logErr({
          kind: 'net',
          where: 'GET /ai/browser/poll',
          summary: '浏览器动作长轮询失败，2 秒后重试',
          detail: String((e && e.message) || e),
        });
        pollErrLogged = true;
      }
      online.value = false;
      await new Promise((r) => setTimeout(r, 2000));
      continue;
    }
    if (!action) continue;
    if (stopped) {
      await aiApi.browserReport({ id: action.id, result: bad('浏览器面板已关闭，未执行操作。') }).catch(() => {});
      return;
    }
    if (!isWin && st.detached) {
      await aiApi.browserReport({ id: action.id, result: bad('浏览器正由独立窗口使用，请稍后重试。') }).catch(() => {});
      continue;
    }
    // 当前不在聊天页（设置页、模型页等）：先把应用带回聊天页，等右栏槽位登记出来再执行。
    // 否则原来的 settleForAction 只能面对隐藏区里 0×0 的洞，必然报「无法渲染」。
    if (!isWin && action.name !== 'screen_capture' && !browserHost.ready.value) {
      const hosted = await ensureHostForAction();
      if (stopped) {
        await aiApi.browserReport({ id: action.id, result: bad('浏览器面板已关闭，未执行操作。') }).catch(() => {});
        return;
      }
      if (!hosted) {
        await aiApi.browserReport({ id: action.id, result: bad('聊天页的浏览器栏未能打开，操作未执行。') }).catch(() => {});
        continue;
      }
    }
    const fn = ACTIONS[action.name];
    const offColumn = action.name === 'screen_capture';
    activeActionId = action.id;
    actionHold.value = !offColumn;
    store.markWorking(true);
    const report = async (result) => {
      const body = { id: action.id, result };
      // 重试的是幂等回执，不是浏览器操作本身。
      try { await aiApi.browserReport(body); }
      catch { await aiApi.browserReport(body); }
    };
    try {
      await completeBrowserAction(async (signal) => {
        activeSignal = signal;
        store.noteAction(action.name, JSON.stringify(action.args || {}), offColumn);
        if (!offColumn && !(await settleForAction())) {
          return bad(txt('chat.browser.initFail', { why: settleWhy.value || txt('chat.browser.notReady') }));
        }
        checkAction();
        return fn ? fn(action.args || {}) : bad('不支持的浏览器操作：' + action.name);
      }, report, async () => {
        const id = activeActionId;
        activeActionId = null;
        activeSignal = null;
        heldBounds = null;
        heldNativeBounds = null;
        store.markWorking(false);
        if (!offColumn) await bv({ op: 'release-layout', id }).catch(() => {});
        actionHold.value = false;
        if (!offColumn) onLayoutChange();
      });
    } catch (e) {
      logErr({ kind: 'net', where: 'POST /ai/browser/report', summary: '浏览器操作回执提交失败', detail: String(e?.message || e) });
    }
  }
}

/** 主进程转来的视图事件：更新界面状态，并唤醒等加载的 waitIdle */
function onBviewEvent(ev) {
  if (!ev) return;
  applyState(ev);
  if (ev.type === 'console' && ev.message) store.logError(ev.message);
  if (ev.type === 'idle') {
    const waiters = idleWaiters.splice(0);
    waiters.forEach((f) => f());
  }
}

let boundsTimer = null;
function onLayoutChange() {
  // 拖动窗口时观察器会连着触发，攒一下再挪（每次都是两趟 IPC）
  if (boundsTimer) return;
  boundsTimer = setTimeout(() => {
    boundsTimer = null;
    syncBounds().catch(() => {});
  }, 80);
}

/* ── 独立窗口的拖边缩放 ─────────────────────────────────────────────────
   frame:false 在 Windows 上只剩一圈 8px 的隐形缩放边，既难找又嫌窄。
   所以这一栏把视图四周各让出 10px，那条带子是 DOM，能放八条抓手：
   按下后把「哪条边 + 从按下点算起的累计位移 + 本次拖动的 id」报给主进程，
   由它按 id 记住起始边界、再 setContentBounds —— 报累计量而不报增量，
   掉帧也不会把窗口越拖越大。 */
const GRIP_EDGES = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];
const GRIP_CURSOR = {
  n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize',
  ne: 'nesw-resize', sw: 'nesw-resize', nw: 'nwse-resize', se: 'nwse-resize',
};

function startGrip(edge, ev) {
  if (!isWin || !window.khDesktop || !window.khDesktop.winCtl) return;
  ev.preventDefault();
  const id = Date.now();
  const x0 = ev.screenX;
  const y0 = ev.screenY;
  let last = { dx: 0, dy: 0 };
  let raf = 0;
  const move = (e) => {
    last = { dx: e.screenX - x0, dy: e.screenY - y0 };
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      window.khDesktop.winCtl('resize', { id, edge, dx: Math.round(last.dx), dy: Math.round(last.dy) }).catch(() => {});
    });
  };
  const up = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    if (raf) cancelAnimationFrame(raf);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
}

onMounted(() => {
  if (st.supported) {
    runLoop();
    drawFrame();
    if (window.khDesktop.onBview) offEvents = window.khDesktop.onBview(onBviewEvent);
    if (typeof ResizeObserver !== 'undefined' && colEl.value) {
      // 这一栏或整页布局变了 → 把原生视图挪到新的洞位
      ro = new ResizeObserver(() => onLayoutChange());
      ro.observe(colEl.value);
    }
    window.addEventListener('resize', onLayoutChange);
    // 挂载先对一次账：栏是收起的就顺手把上一次留下的视图收掉
    syncBounds().catch(() => {});
    // 独立窗口一开就是给用户用的，直接把视图认领过来；
    // 侧栏这一份只在「挂载时栏已经是展开的」时才需要 —— 那基本只发生在刚从独立窗口还原回来
    if (isWin || shown.value) ensureView().catch(() => {});
  }
  statusTimer = setInterval(async () => {
    try {
      const s = await aiApi.browserStatus();
      queued.value = s ? s.queued : 0;
    } catch (e) { /* 服务没起来时静默 */ }
  }, 5000);
});

// 收起时藏掉原生视图（它盖在网页上面，不藏就浮在聊天区上）；展开时对齐位置，
// 顺手把视图建起来，用户也能自己拿这一栏当浏览器用
watch(shown, async (v) => {
  await nextTick();
  if (v && !viewReady) ensureView().catch(() => {});
  syncBounds().catch(() => {});
});

// 聊天页重新把右栏槽位登记回来（或离开聊天页清空槽位）时，同步隐藏 / 恢复视图。
// hostReady 变化后等一拍，让 App 里那个 Teleport 先把面板搬进新槽位再量位置。
watch(() => browserHost.ready.value, async (ready) => {
  if (isWin) return;
  await nextTick();
  if (ready && shown.value && !viewReady) ensureView().catch(() => {});
  syncBounds().catch(() => {});
});

// 独立窗口一接管，立刻中止主窗口手里那条长轮询：不中止的话服务端仍把
// 主窗口当成当前 holder，独立窗口起来前的空档里动作会被它领走并报错。
watch(() => st.detached, (detached) => {
  if (isWin || !detached) return;
  online.value = false;
  if (!pollController.signal.aborted) pollController.abort();
});

async function ensureHostForAction() {
  return ensureBrowserHostForAction({
    path: router.currentRoute && router.currentRoute.value ? router.currentRoute.value.path : '',
    push: (to) => router.push(to),
  });
}

// 空白页 ↔ 有页面 的来回切换也要重摆视图：
// 藏起来才能露出那块 DOM 空状态，导航走了就得把位置还回去（hide 是把边界收成 0×0，setBounds 就恢复）。
watch(blankPage, async () => {
  await nextTick();
  syncBounds().catch(() => {});
});

onBeforeUnmount(() => {
  stopped = true;
  pollController.abort();
  clearTimeout(frameTimer);
  clearFrame();
  if (activeActionId !== null) {
    aiApi.browserReport({ id: activeActionId, result: bad('浏览器面板已关闭，操作结果未能确认。') }).catch(() => {});
  }
  if (statusTimer) clearInterval(statusTimer);
  if (ro) ro.disconnect();
  if (boundsTimer) clearTimeout(boundsTimer);
  if (offEvents) offEvents();
  window.removeEventListener('resize', onLayoutChange);
  // 离开聊天页就把视图收掉，免得原生层浮在别的页面上。
  // 两种情况不能销毁：独立窗口那一扇（视图是跟主窗口共享的，销毁等于把用户的页面杀了）、
  // 以及侧栏因为「已独立」而被卸载的这一瞬间（视图正活在另一扇窗里）。
  if (!isWin && !st.detached) bv({ op: 'destroy' }).catch(() => {});
  viewReady = false;
});
</script>

<style scoped>
/*
 * .bc-hole 负责承载网页画面。浏览器实际渲染尺寸由主进程维护。
 */
.browser-col {
  position: relative;
  width: var(--browser-w, 420px);
  height: 100%;
  flex-shrink: 0;
  overflow: hidden;
  background: var(--bg-elev);
  border-left: 1px solid var(--border-soft);
  transition: width var(--dur) var(--ease), border-left-width var(--dur) var(--ease);
}
/* 收起 = 宽度收到 0（走上面那条过渡）。
   以前是 position:absolute + left:100%「滑到窗口外」，硬跳一步没有动画；
   仍然不能用 display:none —— 原生视图的洞量不到尺寸，guest 会拿不到视口。
   现在 0 宽时 holeBounds() 拿不到尺寸，syncBounds 自己会把视图收掉。 */
.browser-col:not(.open) {
  width: 0;
  border-left-width: 0;
  pointer-events: none;
}
.bc-head {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 46px;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 12px;
  border-bottom: 1px solid var(--border-soft);
  font-size: 13px;
  font-weight: 600;
}
.bc-head .t { display: inline-flex; align-items: center; gap: 6px; }
.bc-head .busy { font-size: 11px; color: var(--accent); font-weight: 400; }
.bc-head .idle { font-size: 11px; color: var(--text-3); font-weight: 400; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bc-bar {
  position: absolute;
  top: 46px;
  left: 0;
  right: 0;
  height: 48px;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 10px;
  border-bottom: 1px solid var(--border-soft);
}
.bc-bar .addr { flex: 1; min-width: 0; padding: 4px 8px; font-size: 12px; }
/* 头部 46 + 地址栏 48，底栏 28 */
.bc-lock { white-space:nowrap; flex:none; font-size:11px; color:var(--warn); }
.bc-hole { position: absolute; top: 94px; right: 0; bottom: 28px; left: 0; background: #fff; }
/* 空白页占位（原生视图此时被藏着，这块才露得出来） */
.bc-blank {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 20px;
  background: var(--bg);
  color: var(--text-2);
  text-align: center;
}
.bc-blank i {
  font-size: 26px;
  opacity: 0.45;
}
.bc-blank-t {
  font-size: 14px;
  color: var(--text-1);
}
.bc-blank .muted { font-size: 12px; line-height: 1.6; }
/* ---- 独立窗口：整页就是这一栏 ---------------------------------------------
   视图四周各让出 10px，那条带子留给 DOM 抓手（原生视图永远盖在网页上面，
   抓手做在它底下点不到）；顶栏兼作窗口拖拽区，但最上那 10px 让给缩放。 */
.browser-col.win-mode {
  position: fixed;
  inset: 0;
  width: auto;
  height: auto;
  border-left: 0;
  overflow: hidden;
}
.win-mode::after {
  content: '';
  position: absolute;
  inset: 0;
  border: 1px solid var(--border);
  pointer-events: none;
  z-index: 5;
}
.win-mode .bc-head { -webkit-app-region: drag; }
.win-mode .bc-head button,
.win-mode .bc-head .idle,
.win-mode .bc-head .busy { -webkit-app-region: no-drag; }
.win-mode .bc-hole { top: 94px; right: 10px; bottom: 38px; left: 10px; }
.win-mode .bc-foot { bottom: 10px; left: 10px; right: 10px; }
.bc-grip { position: absolute; z-index: 6; -webkit-app-region: no-drag; touch-action: none; }
.grip-n { top: 0; left: 14px; right: 14px; height: 10px; }
.grip-s { bottom: 0; left: 14px; right: 14px; height: 10px; }
.grip-w { left: 0; top: 14px; bottom: 14px; width: 10px; }
.grip-e { right: 0; top: 14px; bottom: 14px; width: 10px; }
.grip-nw, .grip-ne, .grip-sw, .grip-se { width: 16px; height: 16px; }
.grip-nw { left: 0; top: 0; }
.grip-ne { right: 0; top: 0; }
.grip-sw { left: 0; bottom: 0; }
.grip-se { right: 0; bottom: 0; }
.grow { flex: 1; }
.bc-notice {
  position: absolute;
  top: 46px;
  left: 0;
  right: 0;
  bottom: 0;
  padding: 16px;
  overflow: auto;
  background: var(--bg-elev);
  font-size: 13px;
}
.bc-overlay {
  position: absolute;
  z-index: 3;
  left: 12px;
  right: 12px;
  bottom: 40px;
  padding: 6px 10px;
  border-radius: var(--radius-xs);
  background: var(--danger-soft);
  color: var(--danger);
  font-size: 12px;
}
.bc-foot {
  position: absolute;
  bottom: 0;
  left: 0;
  right: 0;
  height: 28px;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 10px;
  border-top: 1px solid var(--border-soft);
  font-size: 11px;
}
.bc-foot .ellip { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bc-foot .errs { color: var(--warn); }
.browser-col.working { box-shadow: inset 0 0 0 1px var(--accent); }
.icon-btn.sm { width: 26px; height: 26px; font-size: 12px; }
.icon-btn.on { color: var(--accent); }
/* 图钉：没钉时斜着、灰着；钉上了才摆正、涂上主题色并垫一层底 —— 状态一眼分得清 */
.pin-btn { width: 26px; height: 26px; font-size: 12px; }
.pin-btn i {
  color: var(--text-3);
  transform: rotate(-45deg);
  transition: transform .18s var(--ease), color .18s;
}
.pin-btn:hover i { color: var(--text-2); }
.pin-btn.on { background: var(--bg-hover); border-radius: 8px; }
.pin-btn.on i { color: var(--accent); transform: rotate(0deg); }
.bc-edge {
  position: fixed;
  right: 0;
  top: 50%;
  transform: translateY(-50%);
  z-index: 40;
  width: 26px;
  height: 54px;
  border: 1px solid var(--border);
  border-right: 0;
  border-radius: var(--radius-sm) 0 0 var(--radius-sm);
  background: var(--surface-pop);
  color: var(--text-2);
}
.bc-edge:hover { color: var(--text); border-color: var(--border-strong); }
</style>



