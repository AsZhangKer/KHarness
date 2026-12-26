<template>
  <div class="iq-wrap">
    <button
      ref="barEl"
      class="iq-bar"
      type="button"
      :aria-expanded="open"
      aria-controls="kh-insert-queue"
      @click="toggle"
    >
      <i class="fas fa-arrow-down-to-line" aria-hidden="true"></i>
      <span class="iq-title">插话 {{ list.length }} 条待插入</span>
      <span class="iq-hint">点击编辑、排序或新增</span>
      <svg class="iq-chevron" :class="{ open }" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="m4 10 4-4 4 4" />
      </svg>
    </button>

    <Teleport to="body">
      <div v-if="open" class="iq-mask" @mousedown="close"></div>
      <Transition name="iq-pop" :duration="150">
        <section
          v-if="open"
          id="kh-insert-queue"
          ref="panelEl"
          class="iq-panel"
          :style="panelStyle"
          aria-label="待插入插话"
          @keydown.esc.stop.prevent="close"
        >
          <header class="iq-head">
            <div>
              <strong>待插入插话</strong>
              <span class="iq-sub">{{ list.length }} 条 · 将在下一次工具边界或下一轮请求前按顺序带入模型</span>
            </div>
            <button class="iq-clear" type="button" @click="$emit('clear')">清空全部</button>
          </header>

          <ol class="iq-list">
            <li v-for="(item, i) in list" :key="`${i}-${item}`" class="iq-item">
              <div class="iq-row">
                <span class="iq-no">{{ i + 1 }}</span>
                <span class="iq-grow"></span>
                <button class="iq-btn" type="button" title="上移" aria-label="上移这条插话" :disabled="i === 0" @click="move(i, -1)">↑</button>
                <button class="iq-btn" type="button" title="下移" aria-label="下移这条插话" :disabled="i === list.length - 1" @click="move(i, 1)">↓</button>
                <button class="iq-btn" type="button" @click="startEdit(i)">编辑</button>
                <button class="iq-btn danger" type="button" @click="removeItem(i)">删除</button>
              </div>
              <div v-if="editing === i" class="iq-edit">
                <textarea
                  ref="editBox"
                  v-model="editText"
                  rows="3"
                  maxlength="20000"
                  aria-label="修改插话内容"
                  @keydown.esc.prevent="cancelEdit"
                  @keydown.ctrl.enter.prevent="saveEdit(i)"
                  @keydown.meta.enter.prevent="saveEdit(i)"
                ></textarea>
                <div class="iq-edit-actions">
                  <span class="iq-tip">Ctrl + Enter 保存</span>
                  <button class="iq-btn" type="button" @click="cancelEdit">取消</button>
                  <button class="iq-btn accent" type="button" :disabled="!editValid" @click="saveEdit(i)">保存</button>
                </div>
              </div>
              <div v-else class="iq-text" @dblclick="startEdit(i)">{{ item }}</div>
            </li>
          </ol>

          <div class="iq-add">
            <textarea
              v-model="newText"
              rows="2"
              maxlength="20000"
              aria-label="新增插话内容"
              placeholder="输入要新增的插话，Ctrl + Enter 添加"
              @keydown.ctrl.enter.prevent="addItem"
              @keydown.meta.enter.prevent="addItem"
            ></textarea>
            <div class="iq-add-actions">
              <span class="iq-tip">每行一条 · 最多 20 条 · 每条最多 20000 字</span>
              <button class="iq-btn accent" type="button" :disabled="!canAdd" @click="addItem">新增插话</button>
            </div>
          </div>

          <p class="iq-foot">注入前都可以修改、调整顺序、删除或新增；模型真正取走这些插话后，上方胶囊会自动消失。</p>
        </section>
      </Transition>
    </Teleport>
  </div>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';

const props = defineProps({
  items: { type: Array, default: () => [] },
});
const emit = defineEmits(['set-items', 'remove', 'clear']);

const open = ref(false);
const barEl = ref(null);
const panelEl = ref(null);
const panelStyle = ref({});
const editing = ref(-1);
const editText = ref('');
const editBox = ref(null);
const newText = ref('');

const list = computed(() => (props.items || []).map((x) => String(typeof x === 'string' ? x : x?.text || '')));
const editValid = computed(() => !!editText.value.trim());
const canAdd = computed(() => !!newText.value.trim() && list.value.length < 20);

function placePanel() {
  const r = barEl.value?.getBoundingClientRect();
  if (!r) return;
  const width = Math.min(460, Math.max(280, window.innerWidth - 24));
  const left = Math.min(Math.max(12, r.left), Math.max(12, window.innerWidth - width - 12));
  const bottom = Math.max(12, window.innerHeight - r.top + 8);
  const maxHeight = Math.max(180, Math.min(520, r.top - 16));
  panelStyle.value = { left: `${Math.round(left)}px`, bottom: `${Math.round(bottom)}px`, width: `${Math.round(width)}px`, maxHeight: `${Math.round(maxHeight)}px` };
}
function toggle() {
  open.value = !open.value;
  if (open.value) nextTick(placePanel);
}
function close() {
  open.value = false;
  cancelEdit();
}
watch(open, (v) => {
  if (v) {
    window.addEventListener('resize', placePanel);
    window.addEventListener('scroll', placePanel, true);
  } else {
    window.removeEventListener('resize', placePanel);
    window.removeEventListener('scroll', placePanel, true);
  }
});
watch(() => props.items.length, (n) => {
  if (editing.value >= n) cancelEdit();
  if (!n) close();
});
onBeforeUnmount(() => {
  window.removeEventListener('resize', placePanel);
  window.removeEventListener('scroll', placePanel, true);
});

function emitList(next) {
  emit('set-items', next);
}
function move(i, delta) {
  const target = i + delta;
  if (target < 0 || target >= list.value.length) return;
  const next = [...list.value];
  [next[i], next[target]] = [next[target], next[i]];
  if (editing.value === i) editing.value = target;
  else if (editing.value === target) editing.value = i;
  emitList(next);
}
function startEdit(i) {
  editing.value = i;
  editText.value = list.value[i] || '';
  nextTick(() => {
    const box = Array.isArray(editBox.value) ? editBox.value[0] : editBox.value;
    box?.focus();
  });
}
function saveEdit(i) {
  const value = editText.value.trim();
  if (!value) return;
  const next = [...list.value];
  next[i] = value;
  emitList(next);
  cancelEdit();
}
function cancelEdit() {
  editing.value = -1;
  editText.value = '';
}
function removeItem(i) {
  if (editing.value === i) cancelEdit();
  emit('remove', i);
}
function addItem() {
  const value = newText.value.trim();
  if (!value || list.value.length >= 20) return;
  emitList([...list.value, value]);
  newText.value = '';
}
</script>

<style scoped>
.iq-wrap { display: inline-flex; max-width: 100%; }
.iq-bar {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  font-size: 11px;
  color: var(--text-2);
  background: var(--bg-panel);
  border: 1px solid var(--border-soft);
  border-radius: 999px;
  padding: 3px 10px;
  cursor: pointer;
  transition: background var(--dur, 0.18s) var(--ease, ease), border-color var(--dur, 0.18s) var(--ease, ease);
}
.iq-bar:hover { background: var(--bg-hover); border-color: var(--border); color: var(--text); }
.iq-bar:focus-visible { outline: 2px solid var(--ring); outline-offset: 2px; }
.iq-title { color: var(--text); font-weight: 600; white-space: nowrap; }
.iq-hint { color: var(--text-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.iq-chevron { flex: none; color: var(--text-3); transition: transform var(--dur, 0.18s) var(--ease, ease); }
.iq-chevron.open { transform: rotate(180deg); }
.iq-mask { position: fixed; inset: 0; z-index: 59; }
.iq-panel {
  position: fixed;
  z-index: 60;
  display: flex;
  flex-direction: column;
  gap: 8px;
  overflow: auto;
  padding: 12px;
  background: var(--bg-elev);
  border: 1px solid var(--border);
  border-radius: 12px;
  box-shadow: var(--shadow);
  box-sizing: border-box;
}
.iq-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
.iq-head strong { display: block; font-size: 13px; color: var(--text); font-weight: 600; }
.iq-sub { display: block; margin-top: 2px; font-size: 11px; line-height: 1.5; color: var(--text-3); }
.iq-clear { flex: none; font-size: 11px; color: var(--text-2); padding: 4px 8px; border-radius: 6px; }
.iq-clear:hover { color: var(--danger); background: var(--danger-soft); }
.iq-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
.iq-item { padding: 8px 10px; border: 1px solid var(--border-soft); border-radius: 8px; background: var(--bg-panel); }
.iq-row { display: flex; align-items: center; gap: 4px; min-height: 24px; }
.iq-no { width: 20px; flex: none; font-size: 11px; color: var(--text-3); font-variant-numeric: tabular-nums; }
.iq-grow { flex: 1; min-width: 4px; }
.iq-btn { flex: none; font-size: 11px; line-height: 1; padding: 5px 6px; border-radius: 6px; color: var(--text-2); }
.iq-btn:hover:not(:disabled) { background: var(--bg-hover); color: var(--text); }
.iq-btn:disabled { opacity: 0.35; cursor: default; }
.iq-btn.accent { color: var(--accent); }
.iq-btn.danger:hover:not(:disabled) { color: var(--danger); background: var(--danger-soft); }
.iq-text { margin: 6px 0 0 24px; font-size: 12px; line-height: 1.55; color: var(--text); white-space: pre-wrap; overflow-wrap: anywhere; max-height: 108px; overflow: auto; cursor: text; }
.iq-edit { margin: 8px 0 0 24px; display: grid; gap: 6px; }
.iq-edit textarea, .iq-add textarea {
  width: 100%; box-sizing: border-box; resize: vertical; min-height: 60px; max-height: 220px;
  padding: 8px; border: 1px solid var(--border); border-radius: 8px;
  background: var(--bg-input); color: var(--text); font-size: 12px; line-height: 1.55; font-family: inherit;
}
.iq-edit-actions, .iq-add-actions { display: flex; align-items: center; justify-content: flex-end; gap: 4px; }
.iq-tip { margin-right: auto; font-size: 10px; color: var(--text-3); }
.iq-add { display: grid; gap: 6px; padding-top: 8px; border-top: 1px solid var(--border-soft); }
.iq-foot { margin: 0; font-size: 11px; line-height: 1.55; color: var(--text-3); }
.iq-pop-enter-active, .iq-pop-leave-active { transition: opacity 0.15s ease, transform 0.15s ease; }
.iq-pop-enter-from, .iq-pop-leave-to { opacity: 0; transform: translateY(4px); }
:global(html[data-motion='off'] .iq-chevron) { transition: none; }
@media (prefers-reduced-motion: reduce) { .iq-chevron { transition: none; } }
</style>
