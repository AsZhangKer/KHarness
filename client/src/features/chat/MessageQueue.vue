<template>
  <div v-if="items.length" class="queue-wrap">
    <button
      class="queue-strip queue-bar"
      type="button"
      :aria-expanded="open"
      aria-controls="kh-message-queue"
      @click="open = !open"
    >
      <span class="qb-glyph" aria-hidden="true">
        <svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round">
          <path d="M4 6.5h12M4 10h12M4 13.5h7" />
        </svg>
      </span>
      <span class="qb-title">队列 {{ items.length }} 条</span>
      <span class="qb-hint">回复后自动发送，点击查看</span>
      <span class="qb-count" aria-hidden="true">{{ items.length }}</span>
      <svg class="qb-chevron" :class="{ open }" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="m4 6 4 4 4-4" />
      </svg>
    </button>

    <Transition name="queue-pop">
      <section v-if="open" id="kh-message-queue" class="queue-panel" aria-label="消息队列">
        <header class="qp-head">
          <div>
            <strong>待发送消息</strong>
            <span class="qp-sub">{{ items.length }} 条 · 按从上到下的顺序发送</span>
          </div>
          <button class="qp-clear" type="button" @click="$emit('clear')">清空全部</button>
        </header>

        <ol class="qp-list">
          <li v-for="(item, i) in items" :key="item.id ?? i" class="qp-item">
            <div class="qp-row">
              <span class="qp-no">{{ i + 1 }}</span>
              <span v-if="item.attachments?.length" class="qp-tag">附件 {{ item.attachments.length }}</span>
              <span v-if="item.bypassSystem" class="qp-tag bypass"><i class="fas fa-circle-exclamation" aria-hidden="true"></i> 不含系统提示词</span>
              <span class="qp-grow"></span>
              <button
                class="qp-btn"
                type="button"
                title="上移"
                aria-label="上移这条消息"
                :disabled="i === 0"
                @click="$emit('move', { id: item.id, direction: -1 })"
              >↑</button>
              <button
                class="qp-btn"
                type="button"
                title="下移"
                aria-label="下移这条消息"
                :disabled="i === items.length - 1"
                @click="$emit('move', { id: item.id, direction: 1 })"
              >↓</button>
              <button class="qp-btn" type="button" @click="startEdit(item)">编辑</button>
              <button
                class="qp-btn accent"
                type="button"
                :disabled="!canInterject(item)"
                :title="interjectTitle(item)"
                @click="$emit('interject', item)"
              >立刻插话</button>
              <button class="qp-btn danger" type="button" @click="remove(item)">删除</button>
            </div>

            <div v-if="editingId === item.id" class="qp-edit">
              <textarea
                ref="editBox"
                v-model="editText"
                rows="3"
                aria-label="修改排队消息"
                @keydown.esc.prevent="cancelEdit"
                @keydown.ctrl.enter.prevent="saveEdit(item)"
                @keydown.meta.enter.prevent="saveEdit(item)"
              ></textarea>
              <div class="qp-edit-actions">
                <span class="qp-tip">Ctrl + Enter 保存</span>
                <button class="qp-btn" type="button" @click="cancelEdit">取消</button>
                <button class="qp-btn accent" type="button" :disabled="!editValid(item)" @click="saveEdit(item)">保存</button>
              </div>
            </div>
            <div v-else class="qp-text" @dblclick="startEdit(item)">{{ item.text || '（仅附件）' }}</div>
          </li>
        </ol>
        <p class="qp-foot">「立刻插话」会让 AI 在当前回合停下未执行的步骤，马上接上这条；含附件或超过 2 万字的消息请等待自动发送。</p>
      </section>
    </Transition>
  </div>
</template>

<script setup>
import { nextTick, ref } from 'vue';

defineProps({
  items: { type: Array, default: () => [] },
});
const emit = defineEmits(['clear', 'remove', 'move', 'update', 'interject']);

const open = ref(false);
const editingId = ref(null);
const editText = ref('');
const editBox = ref(null);

function canInterject(item) {
  return !!(item?.id != null && !item.bypassSystem && String(item.text || '').trim() && !(item.attachments || []).length && String(item.text).length <= 20000);
}
function interjectTitle(item) {
  if (item.bypassSystem) return '忽略系统提示词的消息不能作为插话，请等待自动发送';
  if ((item.attachments || []).length) return '含附件的消息暂不支持插话，请等待自动发送';
  if (String(item.text || '').length > 20000) return '插话内容最多 20000 字';
  if (!String(item.text || '').trim()) return '没有可插话的文字内容';
  return '停下当前回复的后续步骤，立即把这条作为插话交给 AI';
}
function startEdit(item) {
  if (item?.id == null) return;
  editingId.value = item.id;
  editText.value = String(item.text || '');
  nextTick(() => {
    const box = Array.isArray(editBox.value) ? editBox.value[0] : editBox.value;
    box?.focus();
  });
}
function editValid(item) {
  return !!(String(editText.value || '').trim() || (item?.attachments || []).length);
}
function saveEdit(item) {
  if (!editValid(item)) return;
  emit('update', { id: item.id, text: editText.value });
  cancelEdit();
}
function cancelEdit() {
  editingId.value = null;
  editText.value = '';
}
function remove(item) {
  if (editingId.value === item.id) cancelEdit();
  emit('remove', item.id);
}
</script>

<style scoped>
.queue-wrap {
  width: 100%;
  max-width: var(--msg-w, 860px);
  margin: 0 auto 8px;
  box-sizing: border-box;
}
.queue-strip.queue-bar {
  width: 100%;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  padding: 8px 12px;
  min-height: 36px;
  text-align: left;
  font-size: 12px;
  color: var(--text-2);
  background: var(--bg-panel);
  border: 1px solid var(--border-soft);
  border-radius: 10px;
  transition: background var(--dur) var(--ease), border-color var(--dur) var(--ease);
}
.queue-bar:hover { background: var(--bg-hover); border-color: var(--border); }
.queue-bar:focus-visible { outline: 2px solid var(--ring); outline-offset: 2px; }
.qb-glyph { display: inline-flex; color: var(--text-3); flex: none; }
.qb-title { color: var(--text); font-weight: 600; white-space: nowrap; }
.qb-hint { color: var(--text-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.qb-count { margin-left: auto; flex: none; font-variant-numeric: tabular-nums; font-size: 11px; color: var(--text-3); }
.qb-chevron { flex: none; color: var(--text-3); transition: transform var(--dur, 0.18s) var(--ease, ease); }
.qb-chevron.open { transform: rotate(180deg); }

.queue-panel {
  margin-top: 6px;
  padding: 12px;
  background: var(--bg-elev);
  border: 1px solid var(--border);
  border-radius: 12px;
  box-shadow: var(--shadow);
}
.qp-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 10px; }
.qp-head strong { display: block; font-size: 13px; color: var(--text); font-weight: 600; }
.qp-sub { display: block; margin-top: 2px; font-size: 11px; color: var(--text-3); }
.qp-clear { flex: none; font-size: 11px; color: var(--text-2); padding: 4px 8px; border-radius: 6px; }
.qp-clear:hover { color: var(--danger); background: var(--danger-soft); }
.qp-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; max-height: min(42vh, 360px); overflow: auto; }
.qp-item { padding: 8px 10px; border: 1px solid var(--border-soft); border-radius: 8px; background: var(--bg-panel); }
.qp-row { display: flex; align-items: center; gap: 4px; min-height: 24px; }
.qp-no { width: 20px; flex: none; font-size: 11px; color: var(--text-3); font-variant-numeric: tabular-nums; }
.qp-tag { font-size: 11px; color: var(--text-3); }
.qp-tag.bypass { color: var(--warn); display: inline-flex; align-items: center; gap: 3px; }
.qp-grow { flex: 1; min-width: 4px; }
.qp-btn { flex: none; font-size: 11px; line-height: 1; padding: 5px 6px; border-radius: 6px; color: var(--text-2); }
.qp-btn:hover:not(:disabled) { background: var(--bg-hover); color: var(--text); }
.qp-btn.accent { color: var(--accent); }
.qp-btn.accent:hover:not(:disabled) { background: var(--bg-hover); }
.qp-btn.danger:hover:not(:disabled) { color: var(--danger); background: var(--danger-soft); }
.qp-text { margin: 6px 0 0 24px; font-size: 12px; line-height: 1.55; color: var(--text); white-space: pre-wrap; overflow-wrap: anywhere; max-height: 108px; overflow: auto; cursor: text; }
.qp-edit { margin: 8px 0 0 24px; display: grid; gap: 6px; }
.qp-edit textarea {
  width: 100%; box-sizing: border-box; resize: vertical; min-height: 68px; max-height: 220px;
  padding: 8px; border: 1px solid var(--border); border-radius: 8px;
  background: var(--bg-input); color: var(--text); font-size: 12px; line-height: 1.55;
}
.qp-edit-actions { display: flex; align-items: center; gap: 4px; }
.qp-tip { margin-right: auto; font-size: 10px; color: var(--text-3); }
.qp-foot { margin: 10px 0 0; font-size: 11px; line-height: 1.55; color: var(--text-3); }
.queue-pop-enter-active, .queue-pop-leave-active { transition: opacity 0.15s ease, transform 0.15s ease; }
.queue-pop-enter-from, .queue-pop-leave-to { opacity: 0; transform: translateY(4px); }
:global(:root[data-theme='endfield']) .queue-wrap { max-width: none; }
:global(html[data-motion='off']) .qb-chevron { transition: none; }
@media (prefers-reduced-motion: reduce) { .qb-chevron { transition: none; } }
</style>
