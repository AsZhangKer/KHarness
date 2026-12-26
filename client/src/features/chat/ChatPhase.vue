<template>
  <div class="phase">
    <span class="phase-text">{{ label }}</span>
  </div>
</template>

<script setup>
import { computed, ref, watch } from 'vue';
import { THINKING_LINES } from '../../copy/thinking-lines';
import { uiPrefs } from '../../stores/prefs';

const props = defineProps({ phase: { type: String, required: true } });
const current = ref(-1);

/* 每日一言：设置 → 环境 里编辑，一行一条；清空后状态下方不再显示随机句子。
   uiPrefs 尚未读回时沿用内置默认（与原有随机句子完全一致）。 */
const lines = computed(() => {
  const raw = uiPrefs.state.loaded ? String(uiPrefs.state.thinkingLines ?? '') : THINKING_LINES.join('\n');
  return raw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
});

function pickLine() {
  const list = lines.value;
  if (!list.length) { current.value = -1; return; }
  // Sample all indices except the current one, so every tick visibly changes the line.
  const previous = current.value;
  const prevValid = previous >= 0 && previous < list.length;
  const choice = Math.floor(Math.random() * (list.length - Number(prevValid)));
  current.value = prevValid && choice >= previous ? choice + 1 : choice;
}

watch(lines, () => {
  current.value = -1;
  if (props.phase === 'thinking') pickLine();
});
watch(() => props.phase, (phase, _previous, onCleanup) => {
  if (phase !== 'thinking') return;
  pickLine();
  const timer = setInterval(pickLine, 8000);
  onCleanup(() => clearInterval(timer));
}, { immediate: true });

const label = computed(() => {
  if (props.phase === 'editing') return '~ Editing…';
  if (props.phase === 'working') return '~ Working…';
  return lines.value[current.value] || '';
});
</script>

<style scoped>
.phase {
  margin-top: 4px;
  font-size: 11px;
  color: var(--text-3);
  display: flex;
  align-items: flex-start;
  min-width: 0;
}
/* 去掉状态圆环：让状态句本身做一道变暗波纹从左向右扫过（opencode 那种 shimmer）。
   背景宽 220%，暗带在图片正中：位置 100%→0% 时暗带正好从文字左外侧扫到右外侧，
   两端都落在盒外，循环不会跳。文字始终保留 currentColor，只把经过的一小段压暗。 */
.phase-text {
  display: inline-block;
  min-width: 0;
  max-width: 100%;
  overflow-wrap: anywhere;
  color: inherit;
  background-image: linear-gradient(
    100deg,
    currentColor 0%,
    currentColor 42%,
    color-mix(in srgb, currentColor 22%, transparent) 50%,
    currentColor 58%,
    currentColor 100%
  );
  background-size: 220% 100%;
  background-repeat: no-repeat;
  background-position: 100% 0;
  -webkit-background-clip: text;
  background-clip: text;
  -webkit-text-fill-color: transparent;
  animation: phase-wave 2.2s linear infinite;
  will-change: background-position;
}
@keyframes phase-wave {
  from { background-position: 100% 0; }
  to { background-position: 0% 0; }
}
html[data-motion='off'] .phase-text {
  animation: none;
  background-image: none;
  -webkit-text-fill-color: currentColor;
}
@media (prefers-reduced-motion: reduce) {
  .phase-text {
    animation: none;
    background-image: none;
    -webkit-text-fill-color: currentColor;
  }
}
</style>
