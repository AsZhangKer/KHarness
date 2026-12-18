<template>
  <KModal :open="!!hist" :title="titleText" board="panel" tall code="HISTORY.REVIEW" ghost="HIST" width="820px" ef-width="1280" @close="$emit('close')">
    <div class="rv-meta">
      <code v-if="path" class="rv-path" :title="path">{{ path }}</code>
      <button v-if="path" class="k-btn sm ghost" type="button" @click="copyPath">{{ txt('chat.hist.copyPath') }}</button>
      <span v-if="tool" class="muted">{{ tool }}</span>
      <span v-if="stats.added || stats.removed" class="nums" :aria-label="`新增 ${stats.added} 行，删除 ${stats.removed} 行`">
        <span class="num-pos">+{{ stats.added }}</span>
        <span class="num-neg">−{{ stats.removed }}</span>
      </span>
      <button
        v-if="canUndo || undone"
        class="k-btn sm danger"
        type="button"
        :disabled="undone"
        @click="$emit('undo', hist.ref || hist)"
      >{{ undone ? txt('chat.hist.undone') : txt('chat.hist.undo') }}</button>
    </div>

    <CodeDiff v-if="rows.length" :rows="rows" :path="path" />
    <div v-else class="muted rv-empty">{{ txt('chat.hist.noDiff') }}</div>

    <template #footer>
      <KButton variant="ghost" size="sm" @click="$emit('close')">{{ txt('chat.agent.close') }}</KButton>
    </template>
  </KModal>
</template>

<script setup>
import { computed } from 'vue';
import KModal from '../../ui/KModal.vue';
import KButton from '../../ui/KButton.vue';
import CodeDiff from './CodeDiff.vue';
import { baseName, diffStats } from '../../utils/diffview';
import { copyText } from '../../utils/errText';
import { toast } from '../../stores/toast';
import { txt } from '../../copy';

const props = defineProps({ hist: { type: Object, default: null } });
defineEmits(['close', 'undo']);

// 两处入口交来的是同一次操作的历史快照，不读取磁盘现状。
const path = computed(() => props.hist?.path || props.hist?.args?.path || props.hist?.new_path || '');
const tool = computed(() => props.hist?.tool || props.hist?.name || '');
const titleText = computed(() => txt('chat.hist.modalTitle', { name: baseName(path.value) || tool.value || '文件改动' }));
const canUndo = computed(() => !!(props.hist?.ref?.undo_id || props.hist?.undo_id));
const undone = computed(() => !!(props.hist?.ref?.undone || props.hist?.undone));
const rows = computed(() => Array.isArray(props.hist?.diff) ? props.hist.diff : []);
const stats = computed(() => diffStats(rows.value));

async function copyPath() {
  const ok = await copyText(path.value);
  toast(txt(ok ? 'chat.hist.pathCopied' : 'chat.hist.copyFailed'), ok ? 'success' : 'error');
}
</script>

<style scoped>
.rv-meta { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 10px; font-size: 12px; }
.rv-path { flex: 1 1 240px; min-width: 0; overflow-wrap: anywhere; }
.rv-empty { padding: 14px 0; }
.num-pos { color: var(--diff-add); }
.num-neg { color: var(--diff-del); }
.nums { display: inline-flex; gap: 6px; }
</style>
