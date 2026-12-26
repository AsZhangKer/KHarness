<template>
  <aside ref="dockEl" class="dock" :class="{ collapsed, peek: collapsed && peek }">
    <button ref="toggleEl" class="dock-toggle" type="button" :title="collapsed ? '展开面板' : '收起面板'" @click="collapsed = !collapsed">
      <i class="fas" :class="collapsed ? 'fa-chevron-left' : 'fa-chevron-right'"></i>
    </button>
    <div v-show="!collapsed || peek || drawerOpen" class="dock-inner">
      <!-- 标签条右键可勾选显示哪些面板；拖住一颗标签页向下拖，松手即可把它分到下方（最多三栏） -->
      <div
        ref="tabsEl"
        class="dock-tabs"
        :class="{ 'tab-reordering': tabDrag && tabDrag.active && tabDrag.mode === 'reorder' }"
        @contextmenu.prevent="openTabsMenu"
        @pointerdown="onTabsPointerDown"
        @click.capture="onTabsClickCapture"
      >
        <KTabs v-model="tab" :items="topTabs" />
        <div
          v-if="tabDrag && tabDrag.active && tabDrag.mode === 'reorder'"
          class="dock-tabs-drop"
          :style="{ left: tabDrag.lineLeft + 'px' }"
          aria-hidden="true"
        ></div>
      </div>
      <div ref="bodyEl" class="dock-body" :class="{ 'dock-split': split, 'pane-reordering': paneDrag && paneDrag.active }">
        <template v-for="(pane, idx) in paneList" :key="pane.id">
          <div
            v-if="idx > 0"
            class="dock-splitter"
            role="separator"
            aria-orientation="horizontal"
            title="拖动调整上下高度（双击等分）"
            @pointerdown.prevent="startSplitDrag(idx - 1, $event)"
            @dblclick.prevent="resetSplitRatios"
          ></div>
          <DockPane
            :tab="pane.tab"
            :split="split"
            :ratio="pane.ratio"
            :closable="idx > 0"
            :paused="collapsed"
            :tasks="tasks"
            :history="history"
            :usage="usage"
            :plan-mode="planMode"
            :agent-mode="agentMode"
            :readonly-mode="readonlyMode"
            :approval-mode="approvalMode"
            :model-name="modelName"
            :loaded-skills="loadedSkills"
            :insert-items="insertItems"
            :context-used="contextUsed"
            :context-next="contextNext"
            :context-live="contextLive"
            :context-limit="contextLimit"
            :context-configured="contextConfigured"
            :pressing="pressing"
            @press="$emit('press')"
            @cancel-press="$emit('cancel-press')"
            @set-context="$emit('set-context', $event)"
            @clear-insert="$emit('clear-insert')"
            @remove-insert="$emit('remove-insert', $event)"
            @open-agent="$emit('open-agent', $event)"
            @review="$emit('review', $event)"
            @close="closeSplitPane(idx)"
            @pane-drag-start="startPaneDrag(idx, $event)"
          />
        </template>
        <div
          v-if="paneDrag && paneDrag.active && paneDrag.over >= 0"
          class="dock-pane-drop"
          :style="{ top: paneDrag.lineTop + 'px' }"
          aria-hidden="true"
        ></div>
        <div v-if="tabDrag && tabDrag.active && tabDrag.mode === 'split'" class="dock-drop-guide" :class="{ ready: tabDrag.ready }">
          <i class="fas" :class="tabDrag.ready ? 'fa-table-columns' : 'fa-arrow-down'"></i>
          <span>{{ tabDrag.ready ? ('松手：把「' + tabDrag.label + '」分到下方') : '继续向下拖动，松手后分屏' }}</span>
        </div>
      </div>
    </div>

    <!-- 标签条的右键菜单：勾哪些页就显示哪些页，点一下即时生效并写回本地 -->
    <Teleport to="body">
      <div v-if="tabsMenu" class="ctx-mask" @mousedown="tabsMenu = false" @contextmenu.prevent="tabsMenu = false"></div>
      <div v-if="tabsMenu" class="ctx-menu dock-tabs-menu" :style="{ left: tabsPos.x + 'px', top: tabsPos.y + 'px' }" @contextmenu.prevent="tabsMenu = false">
        <div class="dtm-hint">在标签条显示</div>
        <button v-for="t in visibleTabs" :key="t.id" type="button" @click="toggleTabShown(t.id)">
          <i class="fas" :class="shownTabs.includes(t.id) ? 'fa-square-check' : 'fa-square'"></i>
          <span class="grow">{{ t.label }}</span>
        </button>
        <div class="dtm-sep"></div>
        <button type="button" @click="resetTabsShown"><i class="fas fa-rotate-left"></i> 恢复默认</button>
      </div>
    </Teleport>
  </aside>
</template>

<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { txt } from '../../copy';
import KTabs from '../../ui/KTabs.vue';
import DockPane from './DockPane.vue';
import { useEdgePeek } from '../../ui/useEdgePeek';
import { useCollapsedPanel } from '../../ui/useCollapsedPanel';
import { uiPrefs } from '../../stores/prefs';
import { toast } from '../../stores/toast';

const props = defineProps({
  drawerOpen: Boolean,
  tasks: { type: Array, default: () => [] },
  history: { type: Array, default: () => [] },
  usage: { type: Object, default: () => ({}) },
  planMode: Boolean,
  agentMode: Boolean,
  readonlyMode: Boolean,
  approvalMode: { type: String, default: 'default' },
  modelName: { type: String, default: '' },
  loadedSkills: { type: Array, default: () => [] },
  insertItems: { type: Array, default: () => [] },
  contextUsed: { type: Number, default: 0 },
  contextNext: { type: Number, default: 0 },
  contextLive: { type: Number, default: 0 },
  contextLimit: { type: Number, default: 0 },
  contextConfigured: { type: Number, default: 0 },
  pressing: { type: Boolean, default: false },
  dockW: { type: Number, default: 300 },
});

defineEmits(['undo', 'press', 'cancel-press', 'set-context', 'clear-insert', 'remove-insert', 'open-agent', 'review']);

const ALL_TABS = [
  { id: 'plan', label: '计划', icon: 'fas fa-list-check' },
  { id: 'bg', label: '后台', icon: 'fas fa-gears' },
  { id: 'cu', label: '电脑', icon: 'fas fa-arrow-pointer' },
  { id: 'agents', label: '子智能体', icon: 'fas fa-diagram-project' },
  { id: 'history', label: '历史', icon: 'fas fa-clock-rotate-left' },
  { id: 'usage', label: '用量参数', icon: 'fas fa-chart-simple' },
];
const DEFAULT_SHOWN = ['plan', 'bg', 'cu', 'agents', 'usage'];
const SHOWN_KEY = 'kh.dock.tabs';
const TAB_KEY = 'kh.dock.tab';
const CU_BACKFILL_KEY = 'kh.dock.tabs.cu_backfilled';
const SPLIT_KEY = 'kh.dock.split';

function loadShownTabs() {
  try {
    const raw = JSON.parse(localStorage.getItem(SHOWN_KEY) || 'null');
    if (!Array.isArray(raw)) return [...DEFAULT_SHOWN];
    // 保留用户拖动后的顺序（不能再用 ALL_TABS.filter 把顺序拉回默认）。
    const known = new Set(ALL_TABS.map((t) => t.id));
    const ok = [];
    for (const id of raw) {
      if (typeof id !== 'string' || !known.has(id) || ok.includes(id)) continue;
      ok.push(id);
    }
    if (!ok.includes('cu') && !localStorage.getItem(CU_BACKFILL_KEY)) {
      try { localStorage.setItem(CU_BACKFILL_KEY, '1'); } catch (e) { /* 写不进去就算了 */ }
      // 旧版本补回「电脑」时按默认位置插回，但不动已有自定义顺序。
      const cuAt = ALL_TABS.findIndex((t) => t.id === 'cu');
      const pos = ok.findIndex((id) => ALL_TABS.findIndex((t) => t.id === id) > cuAt);
      if (pos < 0) ok.push('cu'); else ok.splice(pos, 0, 'cu');
    }
    return ok.length ? ok : [...DEFAULT_SHOWN];
  } catch (e) {
    return [...DEFAULT_SHOWN];
  }
}

const TAB_BY_ID = new Map(ALL_TABS.map((t) => [t.id, t]));
const shownTabs = ref(loadShownTabs());
const visibleTabs = computed(() => ALL_TABS);
const tabs = computed(() => shownTabs.value.map((id) => TAB_BY_ID.get(id)).filter(Boolean));
const tabsMenu = ref(false);
const tabsPos = ref({ x: 0, y: 0 });

function persistShownTabs() {
  try { localStorage.setItem(SHOWN_KEY, JSON.stringify(shownTabs.value)); } catch (e) { /* 隐私模式下写不进 */ }
}

/* ---------- 上下分屏状态：落到 localStorage，切页/重启后保持，且被分出去的标签页暂时不占顶部标签条 ----------
   存 { tabs: ['bg', ...], ratios: [0.5, 0.5] }。最多两个分屏（共三栏），并至少留一个顶部标签页 ——
   这样「分出去的标签页从顶部消失」之后顶栏不会空掉；顶部标签栏只渲染 shownTabs 减去 splitTabs。 */
function parseSplitState(shown) {
  const known = new Set(ALL_TABS.map((t) => t.id));
  const allowed = Math.max(0, Math.min(2, shown.length - 1));
  let rawTabs = [];
  let rawRatios = null;
  try {
    const raw = JSON.parse(localStorage.getItem(SPLIT_KEY) || 'null');
    if (Array.isArray(raw)) rawTabs = raw;
    else if (raw && typeof raw === 'object') {
      rawTabs = Array.isArray(raw.tabs) ? raw.tabs : [];
      rawRatios = Array.isArray(raw.ratios) ? raw.ratios : null;
    }
  } catch (e) { /* 坏数据当没分屏 */ }
  const picked = [];
  for (const id of rawTabs) {
    if (typeof id !== 'string' || !known.has(id) || !shown.includes(id) || picked.includes(id)) continue;
    if (picked.length >= allowed) break;
    picked.push(id);
  }
  const total = picked.length + 1;
  let ratios = Array.from({ length: total }, () => 1 / total);
  if (rawRatios && rawRatios.length === total) {
    const nums = rawRatios.map(Number);
    const sum = nums.reduce((a, b) => a + (Number.isFinite(b) && b > 0 ? b : 0), 0);
    if (sum > 0 && nums.every((n) => Number.isFinite(n) && n > 0)) ratios = nums.map((n) => n / sum);
  }
  return {
    tabs: picked.map((tab) => ({ id: 'split-' + tab, tab })),
    ratios: picked.length ? ratios : [1],
  };
}
const loadedSplit = parseSplitState(shownTabs.value);
const splitTabs = ref(loadedSplit.tabs);
const splitRatios = ref(loadedSplit.ratios);
const topTabs = computed(() => tabs.value.filter((t) => !splitTabs.value.some((p) => p.tab === t.id)));

function persistSplit() {
  try {
    localStorage.setItem(SPLIT_KEY, JSON.stringify({
      tabs: splitTabs.value.map((p) => p.tab),
      ratios: splitRatios.value.map((n) => Number(Number(n).toFixed(4))),
    }));
  } catch (e) { /* 隐私模式下写不进 */ }
}

function openTabsMenu(e) {
  const h = ALL_TABS.length * 30 + 68;
  tabsPos.value = {
    x: Math.max(6, Math.min(e.clientX, window.innerWidth - 200)),
    y: Math.max(6, Math.min(e.clientY, window.innerHeight - h)),
  };
  tabsMenu.value = true;
}

function toggleTabShown(id) {
  const i = shownTabs.value.indexOf(id);
  if (i >= 0) {
    if (shownTabs.value.length === 1) {
      toast('至少要留一个面板', 'warn');
      return;
    }
    shownTabs.value = shownTabs.value.filter((x) => x !== id);
  } else {
    // 新勾选的标签追加到末尾，已排好的顺序保持不动。
    shownTabs.value = [...shownTabs.value, id];
    tab.value = id;
  }
  persistShownTabs();
}

function resetTabsShown() {
  shownTabs.value = [...DEFAULT_SHOWN];
  persistShownTabs();
  tabsMenu.value = false;
}

function ensureTopTab() {
  if (topTabs.value.some((t) => t.id === tab.value)) return;
  const first = topTabs.value[0];
  if (first) tab.value = first.id;
}

function loadActiveTab(shown) {
  try {
    const saved = localStorage.getItem(TAB_KEY) || '';
    if (saved && shown.includes(saved)) return saved;
  } catch (e) { /* 用第一栏 */ }
  return shown[0] || 'plan';
}

const tab = ref(loadActiveTab(topTabs.value.map((t) => t.id)));
let unloading = false;
watch(tab, (v) => {
  if (!v || unloading) return;
  try { localStorage.setItem(TAB_KEY, v); } catch (e) { /* 写不进去不影响本次使用 */ }
  // 程序/外部把当前页切到一个没显示过的页时补回显示清单；但分屏页除外 —— 它本来就该暂时藏在顶部下面。
  if (shownTabs.value.includes(v) || splitTabs.value.some((p) => p.tab === v)) return;
  shownTabs.value = ALL_TABS.filter((t) => t.id === v || shownTabs.value.includes(t.id)).map((t) => t.id);
  persistShownTabs();
}, { immediate: true });
watch(topTabs, () => { if (!unloading) ensureTopTab(); });

const collapsed = useCollapsedPanel('dock');
const dockEl = ref(null);
const toggleEl = ref(null);
const tabsEl = ref(null);
const { peek } = useEdgePeek({
  collapsed,
  side: 'right',
  enabled: () => uiPrefs.state.sidebarHoverExpand,
  hostEl: dockEl,
  toggleEl,
  widthOf: () => props.dockW || 300,
});

/* ---------- 上下分屏（最多三个）：拖动顶部标签页向下，松手加到下方并暂时从顶部隐藏 ---------- */
const bodyEl = ref(null);
const split = computed(() => splitTabs.value.length > 0);
const paneList = computed(() => {
  const total = splitTabs.value.length + 1;
  const ratios = splitRatios.value.length === total ? splitRatios.value : Array.from({ length: total }, () => 1 / total);
  return [
    { id: 'main', tab: tab.value, ratio: ratios[0] || 1 },
    ...splitTabs.value.map((p, i) => ({ id: p.id, tab: p.tab, ratio: ratios[i + 1] || 1 })),
  ];
});

function resetSplitRatios() {
  const n = splitTabs.value.length + 1;
  splitRatios.value = Array.from({ length: n }, () => 1 / n);
  persistSplit();
}

function addSplit(tabId) {
  const def = visibleTabs.value.find((t) => t.id === tabId);
  if (!def) return;
  if (splitTabs.value.length >= 2) {
    toast('右侧栏最多分三个面板', 'warn', 2200);
    return;
  }
  if (splitTabs.value.some((p) => p.tab === tabId)) {
    toast('这个面板已经分到下方了', 'info', 1800);
    return;
  }
  // 至少得留一个标签页在顶部：分出去的会暂时从顶栏消失，不能把顶栏分空。
  if (!topTabs.value.some((t) => t.id !== tabId)) {
    toast('至少保留一个顶部标签页才能分屏', 'warn', 2200);
    return;
  }
  const wasActive = tab.value === tabId;
  splitTabs.value = [...splitTabs.value, { id: 'split-' + tabId, tab: tabId }];
  if (wasActive) ensureTopTab();
  resetSplitRatios();
}

function closeSplitPane(idx) {
  if (idx <= 0) return;
  // 关闭下方面板 = 把它对应的标签页放回顶部标签条（顺序由 shownTabs 决定）。
  splitTabs.value = splitTabs.value.filter((_, i) => i !== idx - 1);
  resetSplitRatios();
  ensureTopTab();
}

watch(shownTabs, (ids) => {
  const maxSplits = Math.max(0, Math.min(2, ids.length - 1));
  const kept = splitTabs.value.filter((p) => ids.includes(p.tab)).slice(0, maxSplits);
  if (kept.length !== splitTabs.value.length) {
    splitTabs.value = kept;
    resetSplitRatios();
  }
  ensureTopTab();
});

/* 标签页拖拽：左右拖动 = 调整顶部标签顺序；向下拖动 = 分屏（两种都落 localStorage） */
const tabDrag = ref(null);
let finishTabDrag = null;
let suppressTabClick = false;

function cleanupTabDrag() {
  finishTabDrag?.();
}
function onTabsClickCapture(e) {
  if (!suppressTabClick) return;
  e.preventDefault();
  e.stopPropagation();
  suppressTabClick = false;
}

/** 把顶部标签拖到另一个顶部标签的前/后；隐藏在下方的分屏页留在其原始相对位置。 */
function applyTopTabOrder(dragId, targetId, after) {
  if (!dragId || !targetId || dragId === targetId) return;
  const order = shownTabs.value.slice();
  const from = order.indexOf(dragId);
  const targetAt = order.indexOf(targetId);
  if (from < 0 || targetAt < 0) return;
  order.splice(from, 1);
  const at = order.indexOf(targetId);
  if (at < 0) return;
  order.splice(at + (after ? 1 : 0), 0, dragId);
  const next = order;
  if (next.join('|') === shownTabs.value.join('|')) return;
  shownTabs.value = next;
  persistShownTabs();
}

function locateTabInsert(ev, dragId) {
  const host = tabsEl.value;
  if (!host) return { targetId: '', after: false, lineLeft: 0 };
  const hostRect = host.getBoundingClientRect();
  const buttons = [...host.querySelectorAll('[data-tab-id]')]
    .filter((b) => String(b.getAttribute('data-tab-id') || '') !== dragId);
  if (!buttons.length) return { targetId: '', after: false, lineLeft: 0 };
  for (const b of buttons) {
    const r = b.getBoundingClientRect();
    if (ev.clientX < r.left + r.width / 2) {
      return {
        targetId: String(b.getAttribute('data-tab-id') || ''),
        after: false,
        lineLeft: Math.max(0, Math.min(hostRect.width, r.left - hostRect.left)),
      };
    }
  }
  const last = buttons[buttons.length - 1];
  const r = last.getBoundingClientRect();
  return {
    targetId: String(last.getAttribute('data-tab-id') || ''),
    after: true,
    lineLeft: Math.max(0, Math.min(hostRect.width, r.right - hostRect.left)),
  };
}

function onTabsPointerDown(e) {
  if (e.button !== 0 || !e.isPrimary) return;
  const target = e.target instanceof Element ? e.target.closest('[data-tab-id]') : null;
  if (!target) return;
  cleanupTabDrag();
  const id = String(target.getAttribute('data-tab-id') || '');
  const def = visibleTabs.value.find((t) => t.id === id);
  if (!def) return;
  const pointer = e.pointerId;
  const x0 = e.clientX;
  const y0 = e.clientY;
  tabDrag.value = {
    id,
    label: def.label,
    active: false,
    mode: '',
    ready: false,
    targetId: '',
    after: false,
    lineLeft: 0,
  };
  const move = (ev) => {
    if (ev.pointerId !== pointer || !tabDrag.value) return;
    const dy = ev.clientY - y0;
    const dx = ev.clientX - x0;
    const drag = tabDrag.value;
    if (!drag.active) {
      const ax = Math.abs(dx);
      const ay = Math.abs(dy);
      if (ax < 12 && ay < 12) return;
      if (ay >= ax) {
        // 只有向下拖才是分屏；向上拖动不抢页面滚动/折叠。
        if (dy < 12 || dy <= ax) return;
        tabDrag.value = { ...drag, active: true, mode: 'split', ready: false };
      } else {
        // 至少还要有另一个顶部标签才值得进入排序态。
        if (topTabs.value.length < 2) return;
        const hit = locateTabInsert(ev, drag.id);
        tabDrag.value = {
          ...drag,
          active: true,
          mode: 'reorder',
          targetId: hit.targetId,
          after: hit.after,
          lineLeft: hit.lineLeft,
        };
      }
      suppressTabClick = true;
    }
    const current = tabDrag.value;
    if (current?.active && current.mode === 'split') {
      const ready = dy >= 32;
      if (ready !== current.ready) tabDrag.value = { ...current, ready };
    } else if (current?.active && current.mode === 'reorder') {
      const hit = locateTabInsert(ev, current.id);
      if (hit.targetId !== current.targetId || hit.after !== current.after || Math.abs(hit.lineLeft - current.lineLeft) > 0.5) {
        tabDrag.value = { ...current, ...hit };
      }
    }
    if (ev.cancelable) ev.preventDefault();
  };
  const end = (commit) => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onCancel);
    window.removeEventListener('blur', onCancel);
    finishTabDrag = null;
    const drag = tabDrag.value;
    tabDrag.value = null;
    if (drag?.active) {
      suppressTabClick = true;
      setTimeout(() => { suppressTabClick = false; }, 0);
      if (!commit) return;
      if (drag.mode === 'split' && drag.ready) addSplit(drag.id);
      else if (drag.mode === 'reorder' && drag.targetId) applyTopTabOrder(drag.id, drag.targetId, drag.after);
    }
  };
  const onUp = () => end(true);
  const onCancel = () => end(false);
  finishTabDrag = onCancel;
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onCancel);
  window.addEventListener('blur', onCancel);
}

/* 中间横条调高：相邻两栏按比例分整个栏高，最低留 12% 防止拖没 */
let finishSplitDrag = null;
function startSplitDrag(i, ev) {
  if (ev.button !== 0 || !ev.isPrimary) return;
  finishSplitDrag?.();
  const ratios = splitRatios.value;
  const startA = Number(ratios[i]) || 0;
  const startB = Number(ratios[i + 1]) || 0;
  const total = startA + startB;
  if (!(total > 0)) return;
  const handle = ev.currentTarget;
  const pointer = ev.pointerId;
  const startY = ev.clientY;
  const height = Math.max(120, bodyEl.value?.clientHeight || 320);
  try { handle.setPointerCapture(pointer); } catch (e) { /* window 监听兜底 */ }
  const move = (e) => {
    if (e.pointerId !== pointer) return;
    const delta = (e.clientY - startY) / height;
    const min = Math.min(0.12, total * 0.3);
    const nextA = Math.max(min, Math.min(total - min, startA + delta));
    const next = [...splitRatios.value];
    next[i] = nextA;
    next[i + 1] = total - nextA;
    splitRatios.value = next;
  };
  const end = (e) => {
    if (e?.pointerId != null && e.pointerId !== pointer) return;
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', end);
    window.removeEventListener('pointercancel', end);
    window.removeEventListener('blur', end);
    handle.removeEventListener('lostpointercapture', end);
    finishSplitDrag = null;
    persistSplit();
  };
  finishSplitDrag = end;
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', end);
  window.addEventListener('pointercancel', end);
  window.addEventListener('blur', end);
  handle.addEventListener('lostpointercapture', end);
}

/* 分屏面板上下拖动排序：面板头和抓手都能拖；顺序写回 split.tabs，首栏是顶部激活标签 */
const paneDrag = ref(null);
let finishPaneDrag = null;

function movePane(from, to) {
  const order = paneList.value.map((p) => p.tab);
  const n = order.length;
  if (from < 0 || from >= n || to < 0 || to >= n || from === to) return;
  const [moved] = order.splice(from, 1);
  order.splice(to, 0, moved);
  const [first, ...rest] = order;
  splitTabs.value = rest.map((id) => ({ id: 'split-' + id, tab: id }));
  if (tab.value !== first) tab.value = first;
  persistSplit();
}

function startPaneDrag(idx, ev) {
  if (!split.value || ev.button !== 0 || !ev.isPrimary) return;
  finishPaneDrag?.();
  if (ev.cancelable) ev.preventDefault();
  const pointer = ev.pointerId;
  const startY = ev.clientY;
  paneDrag.value = { from: idx, active: false, over: idx, after: false, lineTop: 0 };
  const paneEls = () => {
    const body = bodyEl.value;
    if (!body) return [];
    const list = [];
    for (const child of body.children) {
      if (child.classList?.contains('dock-pane')) list.push(child);
    }
    return list;
  };
  const move = (e) => {
    if (e.pointerId !== pointer || !paneDrag.value) return;
    const drag = paneDrag.value;
    if (!drag.active) {
      if (Math.abs(e.clientY - startY) < 8) return;
      paneDrag.value = { ...drag, active: true };
    }
    const body = bodyEl.value;
    const els = paneEls();
    if (!body || !els.length) return;
    const bodyRect = body.getBoundingClientRect();
    let over = els.length - 1;
    let after = true;
    for (let i = 0; i < els.length; i++) {
      const r = els[i].getBoundingClientRect();
      if (e.clientY < r.top + r.height / 2) { over = i; after = false; break; }
    }
    const target = els[over].getBoundingClientRect();
    const rawTop = (after ? target.bottom : target.top) - bodyRect.top;
    const maxTop = Math.max(2, (body.clientHeight || Math.round(bodyRect.height)) - 2);
    const lineTop = Math.max(2, Math.min(maxTop, rawTop));
    const cur = paneDrag.value;
    if (cur && (cur.over !== over || cur.after !== after || Math.abs(cur.lineTop - lineTop) > 0.5)) {
      paneDrag.value = { ...cur, over, after, lineTop };
    }
    if (e.cancelable) e.preventDefault();
  };
  const end = (commit, e) => {
    if (e?.pointerId != null && e.pointerId !== pointer) return;
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onCancel);
    window.removeEventListener('blur', onCancel);
    finishPaneDrag = null;
    const drag = paneDrag.value;
    paneDrag.value = null;
    if (!commit || !drag?.active || drag.over < 0) return;
    let to = drag.over + (drag.after ? 1 : 0);
    if (to > drag.from) to -= 1;
    movePane(drag.from, to);
  };
  const onUp = (e) => end(true, e);
  const onCancel = (e) => end(false, e);
  finishPaneDrag = onCancel;
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onCancel);
  window.addEventListener('blur', onCancel);
}

onBeforeUnmount(() => {
  unloading = true;
  finishTabDrag?.();
  finishSplitDrag?.();
  finishPaneDrag?.();
});
</script>

<style scoped>
.task-status { flex: none; color: var(--text-3); font-size: 11px; white-space: nowrap; }
.turn-meter { display:grid; gap:8px; margin-bottom:8px; font-variant-numeric:tabular-nums; }
.turn-metric { position:relative; }
.turn-track { height:5px; border-radius:3px; background:var(--border-soft); overflow:hidden; }
.turn-track i { display:block; height:100%; border-radius:3px; background:color-mix(in srgb,var(--accent) 72%,var(--text-2)); }
.turn-metric.secondary i { opacity:.55; }
.turn-tip { display:none; position:absolute; z-index:3; right:0; top:100%; padding:8px; border-radius:8px; background:var(--bg-panel); box-shadow:var(--shadow); color:var(--text); font-size:11px; }
.turn-metric:is(:hover,:focus-visible) .turn-tip { display:block; }
.turn-meter > a { justify-self:start; text-decoration:none; }

/* 右栏：对齐参考图环境信息/任务清单面板 */
/* 面板切换动画：DOM 保留（懒渲染 + 状态不丢），显示交给 is-active，
   切过来时淡入并向上 4px 收位 —— 之前是硬切，切标签时视觉上会「跳」一下。 */
.dock-panel { display: none; }
.dock-panel.is-active { display: block; animation: dock-panel-in 0.16s var(--ease, ease-out) both; }
.dock-tabs { position: relative; touch-action: none; }
.dock-tabs.tab-reordering { cursor: grabbing; }
.dock-tabs-drop {
  position: absolute;
  top: 3px;
  bottom: 2px;
  width: 2px;
  border-radius: 2px;
  background: var(--accent);
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--accent) 35%, transparent);
  pointer-events: none;
  z-index: 6;
  transform: translateX(-1px);
}
.dock-pane-drop {
  position: absolute;
  left: 6px;
  right: 6px;
  height: 2px;
  border-radius: 2px;
  background: var(--accent);
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--accent) 35%, transparent);
  pointer-events: none;
  z-index: 9;
  transform: translateY(-1px);
}
.dock-body.pane-reordering { cursor: row-resize; user-select: none; }
@keyframes row-in {
  from { opacity: 0; transform: translateY(3px); }
  to { opacity: 1; transform: none; }
}
@keyframes dock-panel-in {
  from { opacity: 0; transform: translateY(4px); }
  to { opacity: 1; transform: none; }
}
html[data-motion='off'] .dock-panel.is-active,
html[data-motion='off'] .bg-item,
html[data-motion='off'] .task { animation: none; }

.dock {
  width: var(--dock-w, 300px);
  flex-shrink: 0;
  border-left: 0;
  background: transparent;
  display: flex;
  flex-direction: column;
  min-height: 0;
  padding: 10px 10px 10px 0;
  position: relative;
  transition: width var(--dur) var(--ease);
}
.dock.collapsed { width: 36px; padding-right: 0; }
/* 贴边临时探出：占排版位置把消息区推过去（浮层盖法在半透明主题下会让两层文字叠在一起） */
.dock.collapsed.peek { width: var(--dock-w, 300px); padding: 10px; }
.dock.collapsed.peek .dock-toggle { left: -14px; }
.dock-inner {
  display: flex;
  flex-direction: column;
  min-height: 0;
  flex: 1;
  background: var(--bg-elev);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  box-shadow: var(--shadow-soft);
  overflow: hidden;
}
.dock-toggle {
  position: absolute;
  left: -14px;
  top: 18px;
  z-index: 5;
  width: 28px;
  height: 28px;
  border-radius: 50%;
  border: 1px solid var(--border);
  background: var(--bg-panel);
  color: var(--text-2);
  display: grid;
  place-items: center;
}
.dock-toggle:hover { color: var(--text); background: var(--bg-hover); }
.dock.collapsed .dock-toggle { left: 2px; }
.dock-body {
  flex: 1;
  overflow: auto;
  padding: 12px;
}
h4 {
  margin: 0 0 8px;
  font-size: 11px;
  color: var(--text-3);
  font-weight: 600;
}
section + section,
section h4 + .card { margin-bottom: 14px; }
section h4 + h4 { margin-top: 14px; }
.card {
  background: var(--bg-panel);
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-sm);
  padding: 10px;
}
.muted { color: var(--text-3); font-size: 12px; }
.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 0;
  border-bottom: 1px solid var(--border-soft);
  font-size: 12px;
}
.row:last-child { border-bottom: 0; }
.grow { flex: 1; min-width: 0; }
/* 标签条右键菜单：勾选态用对勾方块，未选用空方块 */
.dock-tabs :deep(.k-tabs:not(.compact) .k-tab) { padding-left: 8px; padding-right: 8px; gap: 4px; }
.dock-tabs-menu { min-width: 168px; }
.dtm-hint { padding: 6px 10px 4px; font-size: 11px; color: var(--text-3); }
.dtm-sep { height: 1px; margin: 4px 2px; background: var(--border-soft); }
.dock-tabs-menu i.fa-square-check { color: var(--accent); }
.dock-tabs-menu i.fa-square { color: var(--text-3); }
.mono {
  font-family: var(--mono);
  font-size: 11px;
  word-break: break-all;
}
/* 后台任务列表 */
section h4 .refresh { margin-left: auto; }
.loading-row { display: flex; align-items: center; gap: 6px; padding: 8px 0; }
.bg-item {
  animation: row-in 0.16s var(--ease, ease-out) both;
  padding: 8px 0; border-bottom: 1px solid var(--border-soft); }
.bg-item:last-child { border-bottom: 0; }
.bg-item .row { border-bottom: 0; padding: 2px 0; }
.bg-item .small { font-size: 11px; gap: 10px; justify-content: flex-start; }
/* 后台命令：和计划标题一样，单行省略、点了摊开（窄栏里长命令会把整行挤爆） */
.bg-item .cmd {
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
}
.bg-item .cmd.open { white-space: normal; overflow: visible; word-break: break-all; }
/* 返回日志：默认只有一行（多出来用省略号），点一下整段铺开；再点收回。
   以前是 140px 的滚动框 —— 一条任务就把面板占掉一半，几条叠起来谁也看不清。 */
.bg-tail {
  margin: 6px 0 0;
  padding: 6px 8px;
  max-height: 1.6em;
  overflow: hidden;
  background: var(--bg-elev);
  border-radius: var(--radius-sm);
  font-family: var(--mono);
  font-size: 11px;
  color: var(--text-3);
  white-space: pre;
  text-overflow: ellipsis;
  cursor: pointer;
}
.bg-tail.open { max-height: 320px; overflow: auto; white-space: pre-wrap; }
/* 子智能体：一行一路。名称不换行、超出省略号；状态只留一颗红/绿点（红=还在跑，绿=已停下）。
   整行可点（开执行步骤弹窗），右键出停止/删除，所以这里不放按钮 —— 几路并排时一排键比名字还长。 */
.ag-row {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 6px 8px;
  border-radius: var(--radius-sm);
  cursor: pointer;
  min-width: 0;
}
.ag-row + .ag-row { margin-top: 2px; }
.ag-row:hover { background: var(--bg-elev); }
.ag-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; }
/* 修改历史：标题是文件名，下面那行才是路径，两行都不换行 */
.hist-name { font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.hist-path { font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bg-tail.err-text { color: var(--danger); }
.badge.err {
  color: var(--danger);
  border-color: var(--danger-line);
}
.badge {
  font-size: 10px;
  padding: 1px 7px;
  border-radius: 999px;
  border: 1px solid var(--border-strong);
  color: var(--text-3);
}
.badge.on {
  color: var(--ok);
  border-color: var(--ok);
  background: var(--ok-soft);
}
.ellip { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.actions { display: flex; gap: 8px; margin-top: 8px; }
.task {
  animation: row-in 0.16s var(--ease, ease-out) both;
  display: flex;
  gap: 8px;
  align-items: center;      /* 图标和文字上下对齐（原来顶对齐，图标比文字高半行） */
  padding: 8px 0;
  border-bottom: 1px solid var(--border-soft);
  font-size: 12px;
}
.task:last-child { border-bottom: 0; }
.task .task-icon {
  width: 14px;
  height: 14px;
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  line-height: 1;
}
.task .t {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;             /* 点一下摊开全文，再点收起 */
}
.task .t.open { white-space: normal; overflow: visible; word-break: break-word; }
.task.is-done .t {
  color: var(--text-3);
  text-decoration: line-through;
}
.task.is-failed .t { color: var(--danger); }
.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.chip {
  background: var(--bg-hover);
  border: 1px solid var(--border-soft);
  border-radius: 999px;
  padding: 3px 8px;
  font-size: 11px;
}
.insert-item {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  font-family: var(--mono);
  font-size: 11px;
  color: var(--text-2);
  padding: 4px 0;
  border-bottom: 1px solid var(--border-soft);
}
.insert-item .insert-text {
  flex: 1 1 auto;
  min-width: 0;
  white-space: pre-wrap;
  word-break: break-word;
}
.insert-item .insert-x {
  flex: 0 0 auto;
  border: 0;
  background: none;
  color: var(--text-3);
  font-size: 14px;
  line-height: 1;
  padding: 0 2px;
  cursor: pointer;
  border-radius: 4px;
}
.insert-item .insert-x:hover {
  color: var(--danger);
  background: var(--bg-2);
}
.actions {
  display: flex;
  gap: 8px;
  margin-top: 10px;
}
.btn {
  border: 1px solid var(--border);
  background: var(--bg-hover);
  color: var(--text);
  border-radius: var(--radius-xs);
  padding: 6px 12px;
  font-size: 12px;
}
.btn:disabled { opacity: 0.45; }
.mini-select {
  background: var(--bg-elev);
  border: 1px solid var(--border);
  color: var(--text-2);
  border-radius: 4px;
  font-size: 11px;
  padding: 2px 4px;
}

/* 监工页 */
.ck-tpl {
  margin: 8px 0 0;
  padding: 8px;
  max-height: 220px;
  overflow: auto;
  border: 1px dashed var(--border-strong);
  border-radius: var(--radius-xs);
  background: var(--bg-panel);
  font-family: var(--mono);
  font-size: 11px;
  line-height: 1.6;
  white-space: pre-wrap;
  color: var(--text-2);
}
.ck-file { font-family: var(--mono); font-size: 11px; word-break: break-all; margin-bottom: 6px; }
.ck-case { padding: 6px 0; border-top: 1px solid var(--border-soft); }
.ck-case:first-of-type { border-top: 0; }
.ck-name { font-size: 12.5px; }
.ck-asserts { font-size: 11px; line-height: 1.6; margin-top: 2px; }
.ck-errs { margin-top: 8px; display: flex; flex-direction: column; gap: 3px; }
.ck-bad { color: var(--danger); font-size: 11.5px; }
.ck-run { padding: 6px 0; border-top: 1px solid var(--border-soft); }
.ck-run:first-child { border-top: 0; }
.ck-hd { display: flex; align-items: center; gap: 6px; font-size: 12.5px; }
.ck-hd .nm { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ck-run.is-pass i { color: var(--ok, #3fb950); }
.ck-run.is-fail i { color: var(--danger); }
.ck-run.is-run i { color: var(--accent); }
.ck-line { font-size: 11.5px; line-height: 1.6; padding-left: 18px; word-break: break-word; }
.ck-line.bad { color: var(--danger); }
.ck-acts { margin-top: 8px; }

/* ---------------- 监工控制台 ---------------- */
.sup-console { display: flex; flex-direction: column; gap: 8px; margin-bottom: 10px; }
.sup-input {
  width: 100%;
  resize: vertical;
  min-height: 62px;
  padding: 8px 10px;
  border: 1px solid var(--border-soft);
  border-radius: 10px;
  background: var(--surface-2, transparent);
  color: var(--text);
  font: inherit;
  font-size: 12.5px;
  line-height: 1.6;
}
.sup-input:focus { outline: none; border-color: var(--accent); }
.sup-acts { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.sup-hint { font-size: 11px; color: var(--text-3); margin-left: auto; }
.sup-status { font-size: 11.5px; color: var(--text-3); line-height: 1.6; }
.sup-status i { margin-right: 5px; color: var(--accent); }
.sup-turns { display: flex; flex-direction: column; gap: 8px; }
.sup-turn { font-size: 12.5px; line-height: 1.65; word-break: break-word; }
.sup-turn.is-user {
  align-self: flex-end;
  max-width: 92%;
  padding: 6px 10px;
  border-radius: 10px;
  background: var(--surface-2, rgba(255, 255, 255, .06));
  color: var(--text-2);
}
.sup-turn.is-sup { padding: 2px 0 2px 9px; border-left: 2px solid var(--accent); }
.sup-turn.is-cmd { color: var(--text-2); }
.sup-turn.is-cmd .t { font-size: 11.5px; color: var(--text-3); }
.sup-turn.is-cmd pre {
  margin: 4px 0 0;
  padding: 6px 8px;
  max-height: 132px;
  overflow: auto;
  border-radius: 8px;
  background: var(--surface-2, rgba(255, 255, 255, .04));
  font-size: 11.5px;
  white-space: pre-wrap;
}
.sup-turn.is-note { font-size: 11.5px; color: var(--text-2); line-height: 1.7; }
.sup-turn.is-ok { color: var(--ok); }
.sup-turn.is-bad { color: var(--danger); }
.s-steps { display: flex; flex-wrap: wrap; gap: 4px; margin-bottom: 4px; }
.s-chip {
  padding: 1px 6px;
  border: 1px solid var(--border-soft);
  border-radius: 999px;
  font-size: 11px;
  color: var(--text-3);
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.s-chip.bad { color: var(--danger); border-color: var(--danger); }
.s-chip.note { border-style: dashed; }
.s-text { color: var(--text); }
.s-caret { color: var(--accent); animation: sup-blink 1s steps(2) infinite; }
@keyframes sup-blink { 0%, 49% { opacity: 1; } 50%, 100% { opacity: 0; } }
.sup-manual { margin-top: 12px; border-top: 1px solid var(--border-soft); padding-top: 8px; }
.sup-manual > summary { cursor: pointer; font-size: 11.5px; color: var(--text-3); }
 html[data-motion='off'] .s-caret{ animation: none; } 

/* ---- 上下分屏：拖动标签页向下分 2～3 等分，中间横条可调高度 ---- */
.dock-body { position: relative; }
.dock-body.dock-split {
  padding: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  gap: 0;
}
.dock-splitter {
  flex: none;
  height: 8px;
  cursor: row-resize;
  touch-action: none;
  display: flex;
  align-items: center;
  justify-content: center;
  background: transparent;
}
.dock-splitter::after {
  content: '';
  width: 100%;
  height: 1px;
  background: var(--border-soft);
  transition: background var(--dur) var(--ease), height var(--dur) var(--ease);
}
.dock-splitter:hover::after,
.chat-page.resizing-panel .dock-splitter::after {
  height: 2px;
  background: var(--accent);
}
.dock-drop-guide {
  position: absolute;
  left: 10px;
  right: 10px;
  bottom: 10px;
  z-index: 8;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  padding: 9px 12px;
  border: 1px dashed var(--border-strong);
  border-radius: var(--radius-sm);
  background: var(--surface-pop);
  color: var(--text-2);
  box-shadow: var(--shadow);
  font-size: 12px;
  pointer-events: none;
}
.dock-drop-guide.ready {
  border-color: var(--accent);
  color: var(--accent);
  background: color-mix(in srgb, var(--accent) 9%, var(--surface-pop));
}
.dock-drop-guide i { font-size: 12px; }
html[data-motion='off'] .dock-splitter::after { transition: none; }
</style>