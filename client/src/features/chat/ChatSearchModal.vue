<template>
  <Teleport to="body">
    <Transition name="hs-pop">
      <div
        v-if="open"
        class="hs-mask"
        @mousedown.self="close"
        @keydown.esc.stop.prevent="close"
      >
        <div
          class="hs-box"
          role="dialog"
          aria-modal="true"
          aria-label="历史搜索"
          @keydown.esc.stop.prevent="close"
        >
          <div class="hs-bar">
            <i class="fas fa-magnifying-glass" aria-hidden="true"></i>
            <input
              ref="inputEl"
              v-model="query"
              class="hs-input"
              type="search"
              aria-label="搜索历史消息"
              placeholder="搜索历史会话内容…"
              autocomplete="off"
              spellcheck="false"
              @input="onInput"
              @keydown.esc.stop.prevent="close"
            />
            <button v-if="query" class="hs-clear" type="button" title="清空搜索" aria-label="清空搜索" @click="clearQuery">
              <i class="fas fa-xmark" aria-hidden="true"></i>
            </button>
            <kbd class="hs-esc">Esc</kbd>
          </div>

          <div v-if="query.trim()" class="hs-results" role="listbox" aria-label="搜索结果">
            <div v-if="loading && !items.length" class="hs-state">正在搜索…</div>
            <div v-else-if="!items.length && !loading" class="hs-state">没有找到匹配的内容</div>
            <button
              v-for="r in items"
              :key="r.message_id"
              class="hs-item"
              type="button"
              role="option"
              @click="pick(r)"
            >
              <span class="hs-ico" :class="r.role" aria-hidden="true">
                <i class="fas" :class="r.role === 'user' ? 'fa-user' : 'fa-robot'"></i>
              </span>
              <span class="hs-main">
                <span class="hs-snippet">
                  <template v-for="(p, i) in snippetParts(r)" :key="i">
                    <mark v-if="p.hit">{{ p.text }}</mark>
                    <template v-else>{{ p.text }}</template>
                  </template>
                </span>
                <span class="hs-sub">{{ r.chat_title }}</span>
              </span>
              <span class="hs-time">{{ formatTime(r.created_at) }}</span>
            </button>
          </div>
          <div v-else class="hs-hint">输入关键词搜索全部历史消息，点击结果快速定位到对应会话并高亮。</div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<script setup>
import { nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { aiApi } from '../../api';

const props = defineProps({ open: { type: Boolean, default: false } });
const emit = defineEmits(['update:open', 'select']);

const inputEl = ref(null);
const query = ref('');
const items = ref([]);
const loading = ref(false);
const searchedQuery = ref('');
let timer = null;
let seq = 0;

function clearTimer() { if (timer) { clearTimeout(timer); timer = null; } }
function reset() {
  clearTimer();
  seq += 1;
  query.value = '';
  items.value = [];
  loading.value = false;
  searchedQuery.value = '';
}
function close() {
  emit('update:open', false);
}
function focusInput() {
  nextTick(() => {
    inputEl.value?.focus();
    inputEl.value?.select?.();
  });
}
watch(() => props.open, (on) => {
  if (on) { reset(); focusInput(); }
  else { clearTimer(); seq += 1; loading.value = false; }
}, { immediate: true });

function onGlobalKey(e) {
  if (!props.open) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    close();
  }
}
if (typeof window !== 'undefined') window.addEventListener('keydown', onGlobalKey, true);
onBeforeUnmount(() => {
  clearTimer();
  if (typeof window !== 'undefined') window.removeEventListener('keydown', onGlobalKey, true);
});

function clearQuery() {
  query.value = '';
  items.value = [];
  searchedQuery.value = '';
  loading.value = false;
  seq += 1;
  clearTimer();
  inputEl.value?.focus();
}
function onInput() {
  clearTimer();
  const q = query.value.trim();
  if (!q) {
    seq += 1;
    items.value = [];
    searchedQuery.value = '';
    loading.value = false;
    return;
  }
  loading.value = true;
  timer = setTimeout(() => { timer = null; void runSearch(q); }, 180);
}
async function runSearch(q) {
  const current = ++seq;
  if (typeof aiApi.searchMessages !== 'function') { loading.value = false; items.value = []; searchedQuery.value = q; return; }
  try {
    const res = await aiApi.searchMessages(q, { limit: 40 });
    if (current !== seq || !props.open) return;
    items.value = Array.isArray(res?.items) ? res.items : [];
    searchedQuery.value = q;
  } catch (e) {
    if (current !== seq) return;
    items.value = [];
    searchedQuery.value = q;
  } finally {
    if (current === seq) loading.value = false;
  }
}

function snippetParts(r) {
  const text = String(r?.snippet || '');
  const q = searchedQuery.value.trim();
  if (!q) return [{ text, hit: false }];
  const lower = text.toLowerCase();
  const needle = q.toLowerCase();
  const out = [];
  let pos = 0;
  while (pos < text.length) {
    const at = lower.indexOf(needle, pos);
    if (at < 0) { out.push({ text: text.slice(pos), hit: false }); break; }
    if (at > pos) out.push({ text: text.slice(pos, at), hit: false });
    out.push({ text: text.slice(at, at + q.length), hit: true });
    pos = at + q.length;
  }
  return out.length ? out : [{ text, hit: false }];
}
function formatTime(s) {
  if (!s) return '';
  const raw = String(s).trim();
  const d = /^\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d$/.test(raw)
    ? new Date(raw.replace(' ', 'T') + 'Z')
    : new Date(raw);
  if (Number.isNaN(d.getTime())) return '';
  const diff = Math.max(0, Date.now() - d.getTime());
  if (diff < 60_000) return '刚刚';
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)}分钟前`;
  if (diff < 86400_000) return `${Math.floor(diff / 3600_000)}小时前`;
  if (diff < 7 * 86400_000) return `${Math.floor(diff / 86400_000)}天前`;
  return `${d.getMonth() + 1}/${d.getDate()}`;
}
function pick(r) {
  emit('update:open', false);
  emit('select', r);
}
</script>

<style scoped>
.hs-mask {
  position: fixed;
  inset: 0;
  z-index: 210;
  display: flex;
  justify-content: center;
  align-items: flex-start;
  padding: 13vh 16px 24px;
  background: rgba(0, 0, 0, 0.22);
  box-sizing: border-box;
}
.hs-box {
  width: min(680px, 100%);
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}
.hs-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 54px;
  padding: 0 18px;
  box-sizing: border-box;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--bg-elev);
  box-shadow: var(--shadow);
  color: var(--text);
}
.hs-bar > i { flex: none; font-size: 15px; color: var(--text-3); }
.hs-input {
  flex: 1;
  min-width: 0;
  height: 100%;
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--text);
  font-size: 15px;
  font-family: inherit;
}
.hs-input::placeholder { color: var(--text-3); }
.hs-input::-webkit-search-cancel-button { display: none; }
.hs-clear {
  flex: none;
  width: 26px;
  height: 26px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  color: var(--text-3);
}
.hs-clear:hover { color: var(--text); background: var(--bg-hover); }
.hs-esc {
  flex: none;
  padding: 2px 7px;
  border: 1px solid var(--border-soft);
  border-radius: 6px;
  color: var(--text-3);
  font-size: 10px;
  font-family: var(--mono);
  background: var(--bg-panel);
}
.hs-results {
  max-height: min(52vh, 460px);
  overflow: auto;
  padding: 6px;
  border-radius: 16px;
  border: 1px solid var(--border);
  background: var(--bg-elev);
  box-shadow: var(--shadow);
}
.hs-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-width: 0;
  padding: 10px 12px;
  border-radius: 10px;
  text-align: left;
  color: var(--text);
}
.hs-item:hover, .hs-item:focus-visible { background: var(--bg-hover); outline: none; }
.hs-ico {
  flex: none;
  width: 30px;
  height: 30px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  background: var(--bg-panel);
  border: 1px solid var(--border-soft);
  color: var(--text-3);
  font-size: 12px;
}
.hs-ico.assistant { color: var(--accent); }
.hs-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.hs-snippet {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  line-height: 1.5;
  color: var(--text);
}
.hs-snippet mark {
  padding: 0 2px;
  border-radius: 3px;
  background: var(--gold-soft, rgba(255, 213, 79, 0.28));
  color: var(--text);
}
.hs-sub {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  color: var(--text-3);
}
.hs-time { flex: none; margin-left: 8px; font-size: 11px; color: var(--text-3); white-space: nowrap; }
.hs-state, .hs-hint {
  padding: 16px 12px;
  text-align: center;
  font-size: 12px;
  color: var(--text-3);
}
.hs-hint { padding: 10px 4px; text-align: center; text-shadow: 0 1px 2px var(--bg-main); }
.hs-pop-enter-active, .hs-pop-leave-active { transition: opacity 0.14s ease, transform 0.14s ease; }
.hs-pop-enter-from, .hs-pop-leave-to { opacity: 0; transform: translateY(-6px); }
</style>
