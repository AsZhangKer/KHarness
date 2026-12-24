<template>
  <svg
    class="kh-busy"
    :class="{ pause: !spin }"
    :style="{ width: px, height: px, '--kh-busy-dur': dur + 's' }"
    viewBox="0 0 24 24"
    aria-hidden="true"
    focusable="false"
  >
    <circle
      class="kh-busy-arc"
      cx="12"
      cy="12"
      r="9.3"
      pathLength="100"
      fill="none"
      stroke="currentColor"
      stroke-width="3.8"
      stroke-linecap="round"
    />
  </svg>
</template>

<script setup>
import { computed } from 'vue';

/**
 * 执行中统一指示：类似 Windows 11 的圆环，弧线随运行在约 1/3 到 3/4 圈之间伸缩，
 * 同时沿圆周移动。颜色跟随 currentColor，尺寸默认跟文字对齐。
 */
const props = defineProps({
  /** 直径，数字按 px，字符串原样（如 '1em'） */
  size: { type: [Number, String], default: 14 },
  /** 圆环运行一周的时长（秒） */
  speed: { type: Number, default: 1.5 },
  /** 暂停状态（例如已结束但保留图标） */
  spin: { type: Boolean, default: true },
});

const px = computed(() => (typeof props.size === 'number' ? props.size + 'px' : props.size));
const dur = computed(() => Math.max(0.2, Number(props.speed) || 1.5));
</script>

<style scoped>
.kh-busy {
  display: inline-block;
  flex: none;
  vertical-align: -0.15em;
  transform: rotate(-90deg);
  transform-origin: 50% 50%;
}
.kh-busy-arc {
  stroke-dasharray: 50 50;
  stroke-dashoffset: 0;
  animation:
    kh-busy-arc-length var(--kh-busy-dur, 1.5s) ease-in-out infinite,
    kh-busy-arc-turn var(--kh-busy-dur, 1.5s) linear infinite;
}
.kh-busy.pause .kh-busy-arc,
html[data-motion='off'] .kh-busy .kh-busy-arc {
  animation: none;
}
@keyframes kh-busy-arc-length {
  0%, 100% { stroke-dasharray: 34 66; }
  50% { stroke-dasharray: 74 26; }
}
@keyframes kh-busy-arc-turn {
  to { stroke-dashoffset: -100; }
}
@media (prefers-reduced-motion: reduce) {
  .kh-busy-arc { animation: none; }
}
</style>
