<template>
  <div class="phase">
    <BusyIcon :size="12" />
    <span>{{ label }}</span>
  </div>
</template>

<script setup>
import { computed, ref, watch } from 'vue';
import BusyIcon from '../../ui/BusyIcon.vue';
import { THINKING_LINES } from '../../copy/thinking-lines';

const props = defineProps({ phase: { type: String, required: true } });
const current = ref(-1);

function pickLine() {
  // Sample all indices except the current one, so every tick visibly changes the line.
  const previous = current.value;
  const choice = Math.floor(Math.random() * (THINKING_LINES.length - Number(previous >= 0)));
  current.value = previous >= 0 && choice >= previous ? choice + 1 : choice;
}

watch(() => props.phase, (phase, _previous, onCleanup) => {
  if (phase !== 'thinking') return;
  pickLine();
  const timer = setInterval(pickLine, 8000);
  onCleanup(() => clearInterval(timer));
}, { immediate: true });

const label = computed(() => {
  if (props.phase === 'editing') return '~ Editing…';
  if (props.phase === 'working') return '~ Working…';
  return THINKING_LINES[current.value];
});
</script>

<style scoped>
.phase {
  margin-top: 4px;
  font-size: 11px;
  color: var(--text-3);
  display: flex;
  align-items: flex-start;
  gap: 6px;
}
.phase :deep(.kh-busy) { margin-top: 2px; }
.phase span { min-width: 0; overflow-wrap: anywhere; }
</style>
