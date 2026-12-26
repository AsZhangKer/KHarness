<template>
  <!-- 终末地下这条栏换成母本 ai/TAB_BAR/公告标签栏.html 的页签（hatch 顶带 + 下缘站立的页签 + 图标方块），
       类名用母本自己的 .ui-announcement__*；其余六套主题照旧走 .k-tabs 那套滑动胶囊。 -->
  <div ref="rootEl" class="k-tabs ui-announcement__top" :class="{ compact: iconMode }" role="tablist">
    <div class="ui-announcement__tabs">
      <button
        v-for="t in items"
        :key="t.id"
        :ref="(el) => setRef(t.id, el)"
        class="k-tab ui-announcement__tab ui-interactive"
        :class="{ active: t.id === modelValue, 'is-active': t.id === modelValue }"
        :data-tab-id="t.id"
        type="button"
        role="tab"
        :title="t.label"
        :aria-selected="t.id === modelValue"
        @click="select(t.id)"
      >
        <span v-if="t.icon" class="ui-announcement__tab-icon" aria-hidden="true"><i :class="t.icon"></i></span>
        <span v-if="!iconMode || !t.icon" class="k-tab-label">{{ t.label }}</span>
      </button>
    </div>
    <span v-if="!ef" class="k-tab-bar" :style="barStyle" aria-hidden="true"></span>
  </div>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { themeState } from '../stores/theme';
import { indicatorRect } from './indicator-rect';

const props = defineProps({
  items: { type: Array, default: () => [] },
  modelValue: { type: String, default: '' },
  // 只显示图标、文字留给 title 悬浮提示（右侧栏那种窄栏用）。
  // 没配 icon 的条目会退回显示文字，不会出现空按钮。
  iconsOnly: { type: Boolean, default: false },
});
const emit = defineEmits(['update:modelValue']);

const refs = new Map();
let observer;
let queued = false;
const rootEl = ref(null);
const compact = ref(false);
const fullNeeded = ref(0);
const barLeft = ref(0);
const barTop = ref(0);
const barW = ref(0);
const barH = ref(0);

const iconMode = computed(() => props.iconsOnly || compact.value);
const ef = computed(() => themeState.id === 'endfield');
function onWindowResize() { measure(); }

function setRef(id, el) {
  const old = refs.get(id);
  if (old === el) return;
  if (old) observer?.unobserve(old);
  if (el) { refs.set(id, el); observer?.observe(el); }
  else refs.delete(id);
}

function scheduleBar() {
  if (queued) return;
  queued = true;
  nextTick(() => { queued = false; moveBar(); });
}

/** 真实占宽 = 首个标签左沿到末个标签右沿 + 容器左右内距。
    不能直接拿 root.scrollWidth：内容比容器窄时它也等于 clientWidth（会把容器宽误记成所需宽，
    收起再展开后永远判定「286+4 ≤ 286」不成立，标签文字就再也回不来）。 */
function contentWidth(root) {
  const els = props.items.map((t) => refs.get(t.id)).filter((el) => el && el.isConnected);
  if (els.length) {
    const first = els[0].getBoundingClientRect();
    const last = els[els.length - 1].getBoundingClientRect();
    const content = last.right - first.left;
    if (content > 0) {
      const cs = getComputedStyle(root);
      const pad = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
      return Math.ceil(content + pad);
    }
  }
  return root.scrollWidth;
}

function measure(forceFull = false) {
  const root = rootEl.value;
  if (!root || !root.clientWidth) return;
  if (props.iconsOnly) { compact.value = true; return; }
  if (forceFull) compact.value = false;
  const avail = root.clientWidth;
  if (!compact.value) {
    // 完整标签排布时记下它真实需要多宽；切到图标模式后按钮变窄，靠这份宽度判断
    // 空间重新够了再展开名称（不能拿 compact 态的 scrollWidth 比，那永远「放得下」）。
    const want = contentWidth(root);
    if (want > 0) fullNeeded.value = Math.max(fullNeeded.value || 0, want);
    if (want > avail + 2) compact.value = true;
  } else {
    const need = fullNeeded.value;
    if (need && need <= avail) {
      compact.value = false;
      nextTick(() => { measure(); scheduleBar(); });
    }
  }
}

function moveBar() {
  const rect = ef.value ? null : indicatorRect(rootEl.value, refs.get(props.modelValue));
  if (!rect) { barW.value = 0; return; }
  barLeft.value = rect.x;
  barTop.value = rect.y + 4;
  barW.value = rect.width;
  barH.value = Math.max(0, rect.height - 8);
}

const barStyle = computed(() => ({
  width: `${barW.value}px`,
  height: `${barH.value}px`,
  transform: `translate(${barLeft.value}px, ${barTop.value}px)`,
  opacity: barW.value ? 1 : 0,
}));

function select(id) {
  emit('update:modelValue', id);
  nextTick(scheduleBar);
}

onMounted(() => {
  if (typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver((entries) => {
      // 只跟着整条标签栏的宽度重新判断「够不够显示名称」；
      // 按钮自己尺寸变化（compact 切换导致）只重摆高亮框，不能再触发 measure 反复横跳。
      if (entries.some((e) => e.target === rootEl.value)) measure();
      scheduleBar();
    });
    if (rootEl.value) observer.observe(rootEl.value);
    for (const el of refs.values()) observer.observe(el);
  }
  measure();
  window.addEventListener('resize', onWindowResize);
});
watch(() => [props.modelValue, iconMode.value, ef.value], scheduleBar, { flush: 'post' });
watch(() => props.items, () => {
  fullNeeded.value = 0;
  compact.value = false;
  nextTick(() => { measure(); scheduleBar(); });
}, { deep: true, flush: 'post' });
onBeforeUnmount(() => {
  window.removeEventListener('resize', onWindowResize);
  observer?.disconnect();
  refs.clear();
});
</script>

<style scoped>
.k-tabs {
  position: relative;
  display: flex;
  gap: 4px;
  padding: 0 8px;
  border-bottom: 1px solid var(--border-soft);
}
/* 母本那层 .ui-announcement__tabs 只是终末地页签的定位盒；其余六套主题里让它从盒树里消失，
   按钮仍旧直接排在 .k-tabs 这条 flex 上 —— 不然六套主题会平白少掉 4px 间距。
   终末地下母本规则 (0,3,0) 把它改回 display:flex，这条 (0,1,0) 自然让位。 */
.ui-announcement__tabs {
  display: contents;
}
.k-tab {
  position: relative;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 10px 12px;
  color: var(--text-3);
  font-size: 12px;
  white-space: nowrap;
}
.ui-announcement__tab-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  font-size: 11px;
  line-height: 1;
}
.k-tab-label { display: inline-block; line-height: 1.2; }
.k-tabs.compact .k-tab {
  padding: 10px;
  width: 36px;
  justify-content: center;
}
.k-tabs.compact {
  overflow: hidden;
}
.k-tab.active { color: var(--text); }
/* 高亮框：整块跟在选中标签后面滑，带一点点回弹，切换时眼睛跟得上 */
.k-tab-bar {
  position: absolute;
  left: 0;
  top: 0;
  border-radius: var(--radius-sm);
  background: var(--bg-active);
  box-shadow: inset 0 0 0 1px var(--border);
  z-index: 0;
  transition: transform 0.2s cubic-bezier(0.34, 1.32, 0.64, 1), width 0.2s var(--ease),
    height 0.2s var(--ease), opacity 0.15s ease;
}
.k-tab { z-index: 1; }

  html[data-motion='off'] .k-tab-bar{ transition: none; }

</style>
