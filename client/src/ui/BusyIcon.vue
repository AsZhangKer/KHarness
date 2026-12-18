<template>
  <svg
    class="kh-busy"
    :class="{ pause: !spin }"
    :style="{ width: px, height: px, '--kh-busy-dur': dur + 's' }"
    viewBox="0 0 16 16"
    aria-hidden="true"
    focusable="false"
  >
    <!-- 8 个等距圆点，从 12 点位置顺时针由亮到暗；中心严格在 (8,8)，不会像字体图标那样偏重心 -->
    <circle
      v-for="(d, i) in dots"
      :key="i"
      :cx="d.x"
      :cy="d.y"
      :r="d.r"
      :opacity="d.o"
      fill="currentColor"
    />
  </svg>
</template>

<script setup>
import { computed } from 'vue';

/**
 * 「执行中」的统一转圈指示（2026-12-10 重绘）。
 *
 * 以前各处用的是 FontAwesome 的 fa-circle-notch / fa-spinner：
 *   · 重心不在字形盒中心（尤其和文字并排时上下差一截，用户说「重心不对」）；
 *   · 没挂 fa-spin 的（计划任务那一列）根本不转。
 * 这里用自绘 SVG：8 个点均匀落在半径 5.4 的圆上，圆心就是 viewBox 中心；
 * 尺寸跟着字体大小（默认 1em），垂直对齐用 baseline 偏移而不是 margin 猜。
 */
const props = defineProps({
  /** 直径，数字按 px，字符串原样（如 '1em'） */
  size: { type: [Number, String], default: 14 },
  /** 一圈多少秒 */
  speed: { type: Number, default: 0.9 },
  /** 暂停角色（比如后台任务已退出但想保留图标形状） */
  spin: { type: Boolean, default: true },
});

const px = computed(() => (typeof props.size === 'number' ? props.size + 'px' : props.size));
const dur = computed(() => Math.max(0.2, Number(props.speed) || 0.9));

const dots = Array.from({ length: 8 }, (_, i) => {
  const a = (i / 8) * Math.PI * 2 - Math.PI / 2;
  return {
    x: Number((8 + Math.cos(a) * 5.4).toFixed(2)),
    y: Number((8 + Math.sin(a) * 5.4).toFixed(2)),
    r: 1.35,
    // 12 点最亮 → 逆时针渐暗，转起来就是一圈拖着尾巴的点
    o: Number((1 - i * 0.1).toFixed(2)),
  };
});
</script>

<style scoped>
.kh-busy {
  display: inline-block;
  flex: none;
  vertical-align: -0.15em;   /* 和文字并排时落在视觉中线上 */
  animation: kh-busy-spin var(--kh-busy-dur, 0.9s) steps(8, end) infinite;
  transform-origin: 50% 50%;
}
.kh-busy.pause { animation: none; }
@keyframes kh-busy-spin {
  to { transform: rotate(360deg); }
}
/* 系统里关了动画的人：不转，但点阵还在（仍然看得出「在忙」） */
html[data-motion='off'] .kh-busy { animation: none; }
</style>
