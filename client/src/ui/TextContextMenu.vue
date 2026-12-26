<template>
  <Teleport to="body">
    <div v-if="menu" class="ctx-mask text-ctx-mask" @mousedown="close" @contextmenu.prevent="close"></div>
    <div
      v-if="menu"
      ref="menuEl"
      class="ctx-menu text-ctx-menu"
      :style="{ left: menu.x + 'px', top: menu.y + 'px' }"
      role="menu"
      aria-label="文本操作"
      @contextmenu.prevent
      @mousedown.stop
    >
      <button type="button" role="menuitem" :disabled="!menu.canSelectAll" @click="run('selectAll')">
        <i class="fas fa-object-group" aria-hidden="true"></i><span>全选</span>
      </button>
      <button type="button" role="menuitem" :disabled="!menu.canCopy" @click="run('copy')">
        <i class="fas fa-copy" aria-hidden="true"></i><span>复制</span>
      </button>
      <button type="button" role="menuitem" :disabled="!menu.canPaste" @click="run('paste')">
        <i class="fas fa-paste" aria-hidden="true"></i><span>粘贴</span>
      </button>
      <button type="button" role="menuitem" :disabled="!menu.canCut" @click="run('cut')">
        <i class="fas fa-scissors" aria-hidden="true"></i><span>剪切</span>
      </button>
    </div>
  </Teleport>
</template>

<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue';

const menu = ref(null);
const menuEl = ref(null);
const TEXT_INPUT_TYPES = new Set(['text', 'search', 'url', 'tel', 'email', 'password']);

function isTextControl(el) {
  if (!el || !(el instanceof HTMLElement)) return false;
  if (el.tagName === 'TEXTAREA') return true;
  if (el.tagName !== 'INPUT') return false;
  return TEXT_INPUT_TYPES.has(String(el.getAttribute('type') || 'text').toLowerCase());
}

function editableRoot(node) {
  let el = node?.nodeType === 3 ? node.parentElement : node;
  if (!(el instanceof Element)) return null;
  const host = el.closest('[contenteditable]');
  return host && host.isContentEditable ? host : null;
}

function isEditableControl(el) {
  return !!el && !el.disabled && !el.readOnly;
}

function selectedInControl(el) {
  try {
    const start = Number.isInteger(el.selectionStart) ? el.selectionStart : 0;
    const end = Number.isInteger(el.selectionEnd) ? el.selectionEnd : 0;
    return { start, end, text: start < end ? String(el.value || '').slice(start, end) : '' };
  } catch (e) {
    return { start: 0, end: 0, text: '' };
  }
}

function selectedRange() {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || sel.isCollapsed) return null;
  const text = sel.toString();
  if (!text) return null;
  return { range: sel.getRangeAt(0).cloneRange(), text };
}

function clampPosition(x, y) {
  const w = menuEl.value?.offsetWidth || 188;
  const h = menuEl.value?.offsetHeight || 164;
  return {
    x: Math.max(6, Math.min(x, window.innerWidth - w - 6)),
    y: Math.max(6, Math.min(y, window.innerHeight - h - 6)),
  };
}

function close() { menu.value = null; }

function onContextMenu(e) {
  const target = e.target instanceof Element ? e.target : e.target?.parentElement;
  if (!target || target.closest('.text-ctx-menu')) return;

  const control = target.closest('textarea, input');
  if (control && isTextControl(control)) {
    const sel = selectedInControl(control);
    const editable = isEditableControl(control);
    menu.value = {
      x: clampPosition(e.clientX, e.clientY).x,
      y: clampPosition(e.clientX, e.clientY).y,
      mode: 'input',
      el: control,
      start: sel.start,
      end: sel.end,
      selected: sel.text,
      editable,
      canSelectAll: true,
      canCopy: !!sel.text,
      canPaste: editable,
      canCut: editable && !!sel.text,
    };
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    return;
  }

  const sel = selectedRange();
  const ce = editableRoot(e.target);
  if (!sel && !ce) return; // 未选中文本且不是可编辑区：保留页面自己的右键菜单

  const text = sel?.text || '';
  const editable = !!ce;
  menu.value = {
    x: clampPosition(e.clientX, e.clientY).x,
    y: clampPosition(e.clientX, e.clientY).y,
    mode: editable ? 'contenteditable' : 'selection',
    el: ce,
    start: 0,
    end: 0,
    selected: text,
    range: sel?.range || null,
    editable,
    canSelectAll: true,
    canCopy: !!text,
    canPaste: editable,
    canCut: editable && !!text,
  };
  e.preventDefault();
  e.stopPropagation();
  e.stopImmediatePropagation();
}

async function writeClipboard(text) {
  const value = String(text ?? '');
  try {
    if (window.khDesktop?.clipboardWrite) {
      const r = await window.khDesktop.clipboardWrite(value);
      if (r && r.error) throw new Error(r.error);
      return;
    }
  } catch (e) { /* 退回浏览器剪贴板 */ }
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(value);
    return;
  }
  const ta = document.createElement('textarea');
  ta.value = value;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  document.execCommand('copy');
  ta.remove();
}

async function readClipboard() {
  try {
    if (window.khDesktop?.clipboardRead) {
      const r = await window.khDesktop.clipboardRead();
      if (r?.error) throw new Error(r.error);
      return String(r?.text ?? '');
    }
  } catch (e) { /* 退回浏览器剪贴板 */ }
  if (navigator.clipboard?.readText) return await navigator.clipboard.readText();
  return '';
}

function fireInput(el) {
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function selectAllIn(menuValue) {
  if (menuValue.mode === 'input') {
    const el = menuValue.el;
    el.focus();
    try { el.select(); } catch (e) { /* 某些类型不支持 */ }
    return true;
  }
  if (menuValue.mode === 'contenteditable' && menuValue.el) {
    const el = menuValue.el;
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    return true;
  }
  const body = document.body;
  if (!body) return false;
  const range = document.createRange();
  range.selectNodeContents(body);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
  return true;
}

async function run(action) {
  const m = menu.value;
  if (!m) return;
  close();
  if (action === 'selectAll') {
    selectAllIn(m);
    return;
  }
  if (action === 'copy') {
    if (!m.canCopy) return;
    await writeClipboard(m.selected).catch(() => {});
    return;
  }
  if (action === 'cut') {
    if (!m.canCut) return;
    await writeClipboard(m.selected).catch(() => {});
    if (m.mode === 'input') {
      const el = m.el;
      el.focus();
      try {
        el.setSelectionRange(m.start, m.end);
        el.setRangeText('', m.start, m.end, 'end');
      } catch (e) { /* 选择失效 */ }
      fireInput(el);
      return;
    }
    if (m.mode === 'contenteditable') {
      const sel = window.getSelection();
      if (m.range && sel) {
        sel.removeAllRanges();
        sel.addRange(m.range.cloneRange());
      }
      try { document.execCommand('cut'); } catch (e) { /* 剪贴板已写 */ }
      if (m.el) fireInput(m.el);
    }
    return;
  }
  if (action === 'paste') {
    if (!m.canPaste) return;
    const text = await readClipboard().catch(() => '');
    if (!text) return;
    if (m.mode === 'input') {
      const el = m.el;
      el.focus();
      try {
        el.setSelectionRange(m.start, m.end);
        el.setRangeText(text, m.start, m.end, 'end');
      } catch (e) {
        el.value = String(el.value || '') + text;
      }
      fireInput(el);
      return;
    }
    if (m.mode === 'contenteditable' && m.el) {
      const el = m.el;
      el.focus();
      const sel = window.getSelection();
      if (m.range && sel) {
        sel.removeAllRanges();
        sel.addRange(m.range.cloneRange());
      }
      let ok = false;
      try { ok = document.execCommand('insertText', false, text); } catch (e) { ok = false; }
      if (!ok) {
        const range = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
        if (range) {
          range.deleteContents();
          range.insertNode(document.createTextNode(text));
          range.collapse(false);
          sel.removeAllRanges();
          sel.addRange(range);
        } else {
          el.textContent = String(el.textContent || '') + text;
        }
      }
      fireInput(el);
    }
  }
}

function onKey(e) { if (e.key === 'Escape') close(); }

onMounted(() => {
  document.addEventListener('contextmenu', onContextMenu, true);
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('blur', close);
  window.addEventListener('resize', close);
  document.addEventListener('scroll', close, true);
});
onBeforeUnmount(() => {
  document.removeEventListener('contextmenu', onContextMenu, true);
  window.removeEventListener('keydown', onKey, true);
  window.removeEventListener('blur', close);
  window.removeEventListener('resize', close);
  document.removeEventListener('scroll', close, true);
});

</script>

<style scoped>
.text-ctx-menu {
  min-width: 168px;
  user-select: none;
  -webkit-user-select: none;
}
.text-ctx-menu button:disabled {
  opacity: 0.42;
  cursor: default;
}
.text-ctx-menu button:disabled:hover {
  background: transparent;
  color: var(--text-2);
}
.text-ctx-menu button i {
  width: 14px;
  flex: none;
  text-align: center;
  font-size: 11px;
  opacity: 0.78;
}
.text-ctx-menu button span { flex: 1; white-space: nowrap; }
</style>
