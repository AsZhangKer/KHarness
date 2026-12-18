<template>
  <KModal :open="open" title="上下文用量" board="panel" code="CONTEXT.USAGE" ghost="CTX" width="520px" @close="$emit('close')">
    <div class="wrap">
      <div class="head">
        <div class="big">{{ totalText }}</div>
        <div class="sub">{{ limitText }}</div>
      </div>

      <div class="bar">
        <i
          v-for="s in segments"
          :key="s.key"
          class="seg"
          :class="'seg-' + s.key"
          :style="{ width: s.width + '%' }"
          :title="s.label + '：' + s.pctText"
        ></i>
      </div>

      <div class="list">
        <div v-for="s in segments" :key="s.key" class="row" :class="'r-' + s.key">
          <i class="swatch"></i>
          <span class="name">{{ s.label }}</span>
          <span class="tok">{{ s.tokText }}</span>
          <span class="pct">{{ s.pctText }}</span>
        </div>
      </div>
    </div>
  </KModal>
</template>

<script setup>
import { computed, ref, watch } from 'vue';
import KModal from '../../ui/KModal.vue';
import { aiApi } from '../../api';

const props = defineProps({
  open: { type: Boolean, default: false },
  chatId: { type: [Number, String], default: null },
  // 弹窗还没拿到明细时，先用主界面已有的数字兜底，避免打开瞬间一片空白
  fallbackTotal: { type: Number, default: 0 },
  fallbackLimit: { type: Number, default: 0 },
});
defineEmits(['close']);

const data = ref(null);
const loading = ref(false);

watch(() => props.open, async (v) => {
  if (!v) return;
  data.value = null;
  if (!props.chatId) return;
  loading.value = true;
  try {
    data.value = await aiApi.contextBreakdown(props.chatId);
  } catch (e) {
    data.value = null;
  } finally {
    loading.value = false;
  }
});

const total = computed(() => {
  const d = data.value;
  if (d && Number.isFinite(Number(d.total))) return Number(d.total);
  return Number(props.fallbackTotal) || 0;
});
const limit = computed(() => {
  const d = data.value;
  if (d && Number.isFinite(Number(d.limit))) return Number(d.limit);
  return Number(props.fallbackLimit) || 0;
});
const totalText = computed(() => `${total.value.toLocaleString('en-US')} tok${limit.value > 0 ? ` / ${limit.value.toLocaleString('en-US')}` : ''}`);
const limitText = computed(() => (limit.value > 0
  ? `占窗口 ${Math.min(100, Math.round((total.value / limit.value) * 100))}%`
  : '未设窗口上限，只有已用量'));

/** 各分项：没有数据 → pct 为 null，界面显示 --% */
const rows = computed(() => {
  const p = (data.value && data.value.parts) || {};
  const mk = (key, label, val) => {
    const n = Number(val);
    const has = Number.isFinite(n) && n > 0;
    const pct = has && total.value > 0 ? (n / total.value) * 100 : null;
    return {
      key,
      label,
      tok: has ? n : null,
      tokText: has ? n.toLocaleString('en-US') : '--',
      pct,
      pctText: pct == null ? '--%' : `${pct < 1 ? pct.toFixed(1) : Math.round(pct)}%`,
      width: pct == null ? 0 : pct,
    };
  };
  return [
    mk('user', '用户输入', p.user),
    mk('assistant', 'AI 输出', p.assistant),
    mk('tools', '工具调用', p.tools),
    mk('subagents', '子智能体返回', p.subagents),
    mk('summary', '历史摘要', p.summary),
    mk('system', '系统提示 / 工具 schema', p.system),
  ];
});

const segments = computed(() => rows.value.filter((r) => r.pct != null));
</script>

<style scoped>
.wrap { display: flex; flex-direction: column; gap: 12px; }
.head { display: flex; align-items: baseline; gap: 10px; }
.big { font-size: 20px; font-variant-numeric: tabular-nums; color: var(--text); }
.sub { font-size: 12px; color: var(--text-3); }
.bar {
  display: flex;
  height: 10px;
  border-radius: 999px;
  overflow: hidden;
  background: var(--bg-elev);
  border: 1px solid var(--border-soft);
}
.seg { display: block; height: 100%; }
.seg-user { background: var(--accent); }
.seg-assistant { background: var(--success, #4caf50); }
.seg-tools { background: var(--warning, #e0a800); }
.seg-subagents { background: var(--info, #4a9eff); }
.seg-subagents { background: var(--info, #4a9eff); }
.seg-summary { background: var(--purple, #9b7bff); }
.seg-system { background: var(--text-3); }
.list { display: flex; flex-direction: column; gap: 6px; }
.row { display: flex; align-items: center; gap: 8px; font-size: 12px; }
.swatch { width: 8px; height: 8px; border-radius: 2px; flex: none; }
.r-user .swatch { background: var(--accent); }
.r-assistant .swatch { background: var(--success, #4caf50); }
.r-tools .swatch { background: var(--warning, #e0a800); }
.r-subagents .swatch { background: var(--info, #4a9eff); }
.r-summary .swatch { background: var(--purple, #9b7bff); }
.r-system .swatch { background: var(--text-3); }
.name { flex: 1; color: var(--text-2); }
.tok { font-variant-numeric: tabular-nums; color: var(--text); }
.pct { width: 48px; text-align: right; color: var(--text-3); font-variant-numeric: tabular-nums; }
</style>
