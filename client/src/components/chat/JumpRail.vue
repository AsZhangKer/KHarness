<template>
  <div ref="railEl" class="jump-rail" :style="jumpStyle" aria-label="消息快速定位" @wheel.prevent="onWheel">
    <div class="ticks" :style="{ maxHeight: ticksMaxHeight + 'px' }" @mouseleave="hover = -1">
      <!-- 上方还有更多：三个小圆点，而不是一根长胶囊（用户点名） -->
      <div v-if="win.above || win.below" class="more" :class="{ spacer: !win.above }">
        <span></span><span></span><span></span>
      </div>

      <button
        v-for="(t, i) in win.list"
        :key="t.id"
        class="tick"
        type="button"
        :data-turn-id="t.id"
        :class="{ peak: hover === i }"
        :style="{ '--w': wave(i), '--d': dist(i) }"
        @click="$emit('goto', t.id)"
        @mouseenter="hover = i"
      >
        <span class="dot"></span>
      </button>

      <div v-if="win.above || win.below" class="more" :class="{ spacer: !win.below }">
        <span></span><span></span><span></span>
      </div>
    </div>
    <div v-if="hover >= 0 && win.list[hover]" class="peek">
      <div class="peek-q">{{ win.list[hover].q }}</div>
      <div class="peek-a">{{ win.list[hover].a }}</div>
    </div>
  </div>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { turnsFromMessages } from './jump-turns';

const props = defineProps({
  messages: { type: Array, default: () => [] },
  /** 完整历史轮次索引 [{ id, q, a }]；不给时退回按 messages 推导（设置预览与旧调用仍兼容） */
  turns: { type: Array, default: null },
  /** 定位条长度倍率（设置里的 60%–200%，1 = 当前默认长度）；由界面偏好的定位条长度传入 */
  scale: { type: Number, default: 1 },
  /** 切换会话时重置翻页位置，避免把上一条会话的 offset 带过来 */
  resetKey: { type: [String, Number], default: '' },
});
defineEmits(['goto']);

const jumpScale = computed(() => Math.min(2, Math.max(0.6, Number(props.scale) || 1)));
const jumpStyle = computed(() => ({
  '--jump-max-px': `${(280 * jumpScale.value).toFixed(2)}px`,
  '--jump-max-pct': `${(65 * jumpScale.value).toFixed(2)}%`,
}));

const hover = ref(-1);
const railEl = ref(null);
const TICK_H = 13;
const MORE_H = 11;
const MAX_TICKS = 30;   // 最多显示 30 个定位点
const MAX_HEIGHT = 280;
const RAIL_H = ref(MAX_HEIGHT); // 容器中心的有限视窗，不随消息数量增高
const offset = ref(0);      // 从末尾往前翻了多少条（0 = 停在最新）
// 鼠标上下各约 3 条跟着抬起来，越远抬得越少 —— 移到哪，波峰就跟到哪
const WAVE_SPAN = 3;

/** 0~1 的抬升量：指数衰减，比线性更像一道滚过去的浪 */
function wave(i) {
  if (hover.value < 0) return 0;
  const d = Math.abs(i - hover.value);
  if (d > WAVE_SPAN) return 0;
  return Number((1 - d / (WAVE_SPAN + 1)) ** 1.6);
}

/** 离波峰几格：CSS 用它算 transition-delay，让远处的条晚一点跟上 */
function dist(i) {
  return hover.value < 0 ? 0 : Math.abs(i - hover.value);
}

const turnList = computed(() => (
  Array.isArray(props.turns) ? props.turns : turnsFromMessages(props.messages)
));

/** 一屏能放几条（上下各留一个「还有更多」位置）：点距始终用默认 13px，长度设置只是最大上限。 */
const maxTicks = computed(() => Math.min(
  MAX_TICKS,
  Math.max(3, Math.floor((RAIL_H.value - MORE_H * 2) / TICK_H)),
));

/**
 * 当前窗口：默认停在**最近**的若干条；滚轮往上就往前翻。
 * 上下都还有更多时给出 above/below，用三个小圆点表示「还能再翻」。
 */
const win = computed(() => {
  const all = turnList.value;
  const n = maxTicks.value;
  if (all.length <= n) return { list: all, above: false, below: false };
  const maxOffset = all.length - n;
  const off = Math.min(Math.max(offset.value, 0), maxOffset);
  const end = all.length - off;
  const start = Math.max(0, end - n);
  return { list: all.slice(start, end), above: start > 0, below: end < all.length };
});

/** 窗口高度：交给 CSS max-height，滚动时不再改布局（避免整条上下抖） */
const ticksMaxHeight = computed(() => RAIL_H.value);

/** 滚轮：鼠标落在定位条上就上下翻看（一次 2 条，按住 shift 翻得更快） */
function onWheel(e) {
  const step = e.shiftKey ? 6 : 2;
  const maxOffset = Math.max(0, turnList.value.length - maxTicks.value);
  if (maxOffset <= 0) return;
  const dir = e.deltaY > 0 ? -step : step;   // 下滚 = 看更新的（offset 减小）
  offset.value = Math.min(Math.max(offset.value + dir, 0), maxOffset);
  hover.value = -1;
}

// 高度用 ResizeObserver 量，并做 6px 滞回：容器高度在流式/输入框长高时会有 1~2px 抖动，
// 每次都重算条数会让整条定位器跟着上下跳（用户报的「随聊天滚动轻微移动」就是它）。
// scale 变化时（设置里拖定位条长度）必须立刻重量一次：即使外框高度没变到 6px 阈值，
// 也要在第一帧按新长度重算可见条数。
let ro = null;
function syncRailHeight(force = false) {
  const el = railEl.value;
  if (!el) return;
  const h = el.clientHeight;
  if (!h) return;
  if (force || Math.abs(h - RAIL_H.value) >= 6) RAIL_H.value = h;
}
onMounted(() => {
  const el = railEl.value;
  if (!el) return;
  RAIL_H.value = el.clientHeight || RAIL_H.value;
  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(() => syncRailHeight(false));
    ro.observe(el);
  }
});
function clampOffset() {
  const maxOffset = Math.max(0, turnList.value.length - maxTicks.value);
  offset.value = Math.min(Math.max(offset.value, 0), maxOffset);
}
watch(() => props.scale, async () => {
  await nextTick();
  syncRailHeight(true);
  clampOffset();
});
watch(() => props.resetKey, () => {
  offset.value = 0;
  hover.value = -1;
});
watch([() => turnList.value.length, maxTicks], clampOffset);
onBeforeUnmount(() => { try { ro && ro.disconnect(); } catch (e) { /* 已断开 */ } });
</script>

<style scoped>
.jump-rail {
  position: relative;
  /* 20px 宽刚好容得下波峰那一条（18px），不用 overflow 探到消息区上 */
  width: 20px;
  flex-shrink: 0;
  align-self: center;
  /* 100% = 原来的默认长度（min(280px, 65%)）；60%–200% 等比缩放，同时不超出容器高度。 */
  height: min(var(--jump-max-px, 280px), var(--jump-max-pct, 65%), calc(100% - 8px));
  max-height: none;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  /* 自己滚动自己翻页，不把滚轮事件漏给消息区 */
  overscroll-behavior: contain;
}
.ticks {
  display: flex;
  flex-direction: column;
  align-items: center;
  /* 点距固定用默认 13px 紧凑排列并居中；长度设置只是最大高度上限，不足一屏时不拉伸间距。
     不用 mask 渐隐两端，否则紧贴边缘的「还有更多」三个点会被渐隐吃掉。 */
  justify-content: center;
  gap: 0;
  overflow: hidden;
}
.tick { flex: 0 0 13px;
  display: flex;
  align-items: center;
  justify-content: center;
  height: 13px;          /* 固定高度：条数由高度算出来，条数一变布局也不抖 */
  width: 100%;
  padding: 0;
  line-height: 0;
}
/* 横向胶囊，上下更窄。--w 是这一条的抬升量（0~1），--d 是离波峰几格 */
.dot {
  display: block;
  flex-shrink: 0; /* 不写这条，窄栏里 flex 会把胶囊压扁，动画就看不见了 */
  width: calc(12px + var(--w, 0) * 6px);
  height: 3px;
  border-radius: 999px;
  background: var(--text-3);
  opacity: calc(0.5 + var(--w, 0) * 0.5);
  /* 厚度靠 scaleY：胶囊两端是圆的，直接加高度会显得笨 */
  transform: scaleY(calc(1 + var(--w, 0) * 1.6));
  /* 越远的条延后一点起步，看着就像浪从指尖往外推 */
  transition:
    width 0.26s cubic-bezier(0.34, 1.56, 0.64, 1) calc(var(--d, 0) * 18ms),
    transform 0.26s cubic-bezier(0.34, 1.56, 0.64, 1) calc(var(--d, 0) * 18ms),
    opacity 0.2s linear calc(var(--d, 0) * 10ms),
    background 0.2s linear;
}
.tick:hover .dot {
  background: var(--text);
}
/* 波峰单独上色，写在 :hover 之后才盖得住（两者特异性相同） */
.tick.peak .dot {
  background: var(--accent);
}
/* 上下溢出的三个小圆点：告诉用户「这一头还有，滚轮能翻」 */
.more {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 2px;
  flex: 0 0 11px;
  height: 11px;
}
.more.spacer { visibility: hidden; }
.more span {
  width: 3px;
  height: 3px;
  border-radius: 50%;
  background: var(--text-3);
  opacity: 0.55;
}
.peek {
  position: absolute;
  left: 22px;
  top: 50%;
  transform: translateY(-50%);
  width: 260px;
  background: var(--bg-elev);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  box-shadow: var(--shadow);
  padding: 10px 12px;
  z-index: 30;
  pointer-events: none;
}
.peek-q {
  font-size: 12px;
  color: var(--text);
  margin-bottom: 6px;
}
.peek-a {
  font-size: 11px;
  color: var(--text-3);
  white-space: pre-wrap;
}
:global(html[data-motion='off'] .dot) { transform: none; transition: none; }
@media (prefers-reduced-motion: reduce) {
  .dot { transform: none; transition: none; }
}
</style>
