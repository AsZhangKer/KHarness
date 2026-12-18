<template>
  <div class="code-diff">
    <div ref="viewport" class="diff" :class="{ compact }" tabindex="0" role="region" :aria-label="txt('chat.hist.diffRegion')">
      <div v-for="(line, index) in visible" :key="start + index" class="diff-line" :class="line.kind">
        <span class="gutter" aria-hidden="true">{{ start + index + 1 }}</span>
        <span class="mark">{{ line.mark }}</span>
        <span class="code" v-html="line.html"></span>
      </div>
    </div>
    <div v-if="all.length > pageSize" class="diff-controls">
      <span class="muted" role="status">{{ txt('chat.hist.range', { from: start + 1, to: start + visible.length, total: all.length }) }}</span>
      <button v-if="!compact" type="button" class="k-btn sm ghost" :disabled="page === 0" @click="go(page - 1)">{{ txt('chat.hist.prev') }}</button>
      <button v-if="!compact" type="button" class="k-btn sm ghost" :disabled="start + visible.length >= all.length" @click="go(page + 1)">{{ txt('chat.hist.next') }}</button>
    </div>
  </div>
</template>

<script setup>
import { computed, ref, watch } from 'vue';
import { txt } from '../../copy';
import { diffView } from '../../utils/diffview';
import { langFromPath } from '../../utils/highlight';

const props = defineProps({
  rows: { type: Array, default: () => [] },
  path: { type: String, default: '' },
  compact: Boolean,
});
const viewport = ref(null);
const page = ref(0);
const pageSize = computed(() => props.compact ? 80 : 160);
const all = computed(() => Array.isArray(props.rows) ? props.rows : []);
const start = computed(() => Math.min(page.value, Math.max(0, Math.ceil(all.value.length / pageSize.value) - 1)) * pageSize.value);
const visible = computed(() => diffView(all.value.slice(start.value, start.value + pageSize.value), langFromPath(props.path)));
function go(next) {
  page.value = next;
  if (viewport.value) viewport.value.scrollTop = 0;
}
watch(() => [props.rows, props.path, props.compact], () => go(0));
</script>

<style scoped>
.code-diff { min-width: 0; }
.diff {
  max-height: 55vh;
  overflow: auto;
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-sm);
  font: 12px/1.55 var(--mono, monospace);
  padding: 4px 0;
}
.diff.compact { max-height: 320px; }
.diff:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.diff-line { display: grid; grid-template-columns: 5ch 1ch minmax(0, 1fr); gap: 8px; padding: 1px 8px; color: var(--text-2); }
.gutter { text-align: end; color: var(--text-3); user-select: none; }
.mark { font-weight: 700; }
.code { white-space: pre-wrap; overflow-wrap: anywhere; }
.diff-line.add { background: var(--diff-add-bg); color: var(--diff-add-fg); }
.diff-line.del { background: var(--diff-del-bg); color: var(--diff-del-fg); }
.diff-line.add .mark { color: var(--diff-add); }
.diff-line.del .mark { color: var(--diff-del); }
.diff-line.meta { color: var(--text-3); background: var(--bg-elev); }
.diff-line.add .code :deep([class^='hljs-']), .diff-line.del .code :deep([class^='hljs-']) { color: inherit; }
.diff-controls { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding-top: 6px; font-size: 12px; }
.diff-controls > span { margin-inline-end: auto; }
</style>
