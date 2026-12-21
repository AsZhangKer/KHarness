<template>
  <div v-if="frame.enabled" class="float-root" :class="{ orb: isOrb }" :style="surfaceStyle" @mouseenter="stopCollapse" @mouseleave="armCollapse">
    <template v-if="isOrb">
      <button v-if="frame.pending" type="button" class="prompt-pill" @click="act('expand')">
        {{ frame.pending.kind === 'approval' ? '待审批 · 点击处理' : '待回答 · 点击处理' }}
      </button>
      <button type="button" class="orb-ring" :style="ringStyle" :title="`${status} · 上下文 ${frame.pct}% · 拖动移动`"
        @pointerdown="startPointer($event, 'move')" @pointermove="movePointer" @pointerup="finishPointer"
        @pointercancel="cancelPointer" @lostpointercapture="cancelPointer" @click="openOrbByKeyboard">
        <span>{{ status }}</span>
      </button>
    </template>
    <div v-else class="float-card">
      <header>
        <div class="float-status"><i :class="frame.phase"></i>{{ panelStatus }}</div>
        <div class="float-actions">
          <button type="button" title="返回 KHarness" aria-label="返回 KHarness" @click="act('main')">↗</button>
          <button v-if="frame.style === 'ball'" type="button" title="缩回悬浮球" aria-label="缩回悬浮球" @click="act('collapse')">−</button>
        </div>
      </header>
      <main ref="bodyEl" class="float-content" :class="{ waiting: frame.pending }">
        <template v-if="frame.pending?.kind === 'approval'">
          <strong>{{ frame.pending.high ? '高权限操作审批' : '操作审批' }} · {{ frame.pending.title }}</strong>
          <p>{{ frame.pending.text }}</p>
          <details :key="frame.pending.id" :open="frame.pending.high || undefined"><summary>查看参数与变更</summary>
            <pre v-if="frame.pending.review">{{ frame.pending.review }}</pre><pre>{{ frame.pending.detail }}</pre>
          </details>
          <div class="decision-buttons">
            <button type="button" class="k-btn danger sm" @click="respond('deny')">拒绝</button>
            <button v-if="frame.pending.needsMain" type="button" class="k-btn primary sm" @click="act('main')">在主窗口审阅</button>
            <button v-else type="button" class="k-btn primary sm" @click="respond('allow')">批准本次</button>
          </div>
        </template>
        <template v-else-if="frame.pending?.kind === 'question'">
          <strong>AI 提问 <span v-if="frame.pending.total > 1">· {{ frame.pending.index }}/{{ frame.pending.total }}</span></strong>
          <p>{{ frame.pending.text }}</p>
          <div class="decision-buttons options">
            <button v-for="(option,i) in frame.pending.options" :key="i" type="button" class="k-btn sm" @click="respond('answer',option)">{{ option }}</button>
          </div>
          <form @submit.prevent="respond('answer', answer)">
            <input v-model="answer" class="k-input" maxlength="8000" placeholder="输入回答" aria-label="输入回答" />
            <div class="decision-buttons">
              <button type="button" class="k-btn sm" @click="respond('cancel')">取消</button>
              <button type="submit" class="k-btn primary sm" :disabled="!answer.trim()">提交</button>
            </div>
          </form>
        </template>
        <p v-else class="reply-text">{{ frame.text || '暂无回复' }}</p>
      </main>
      <footer>
        <span :title="frame.project">{{ frame.project }}</span>
        <span :title="frame.model">{{ frame.model }}</span>
        <span class="float-usage" :title="`${frame.used} / ${frame.limit} tokens`">上下文 {{ frame.limit ? `${frame.pct}%` : '—' }}</span>
      </footer>
      <span v-for="edge in resizeEdges" :key="edge" class="float-resize" :data-edge="edge" aria-hidden="true"
        @pointerdown="startPointer($event, edge)" @pointermove="movePointer" @pointerup="finishPointer"
        @pointercancel="cancelPointer" @lostpointercapture="cancelPointer"></span>
    </div>
  </div>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { themeMeta } from '../../stores/theme';
const api = window.khFloating;
const frame = ref({ enabled:false });
const answer = ref('');
const bodyEl = ref(null);
const isOrb = computed(() => frame.value.style === 'ball' && !frame.value.expanded);
const status = computed(() => frame.value.pending ? (frame.value.pending.kind === 'approval' ? '待审批' : '待回答')
  : ({ waiting:'等待模型', tool:'操作中', thinking:'思考中', output:'输出中', compress:'压缩中', done:'已完成', stopped:'已停止', error:'已中断' })[frame.value.phase] || '空闲');
const panelStatus = computed(() => frame.value.pending ? (frame.value.pending.kind === 'approval' ? '等待审批' : '等待回答')
  : `${status.value}${['idle','done','stopped','error'].includes(frame.value.phase) ? '' : '……'}`);
const colors = { green:'#44ae7c', orange:'#f5a552', red:'#eb6767', gray:'#8c939e' };
const ringStyle = computed(() => ({ '--fill':colors[frame.value.tone] || colors.green, '--progress':`${frame.value.pct || 0}%` }));
const act = (type, data) => api?.action(type, data);
const surfaceStyle = computed(() => ({ '--surface-opacity': `${frame.value.opacity ?? 88}%`, '--ball-size': `${frame.value.ballSize ?? 68}px` }));
const resizeEdges = ['n','ne','e','se','s','sw','w','nw'];
let timeout, off, pointerId = null;
function openOrbByKeyboard(event) {
  // 鼠标点击由主进程按移动阈值裁定；键盘和辅助技术的原生 click 仍可展开。
  if (!event.detail) act('expand');
}
function startPointer(event, edge) {
  if (event.button !== 0 || pointerId !== null) return;
  stopCollapse();
  pointerId = event.pointerId;
  event.currentTarget.setPointerCapture(event.pointerId);
  act('pointer-start', { edge, x:event.screenX, y:event.screenY });
}
function movePointer(event) {
  if (event.pointerId === pointerId) act('pointer-move', { x:event.screenX, y:event.screenY });
}
function endPointer(event, type) {
  if (event.pointerId !== pointerId) return;
  pointerId = null;
  act(type, { x:event.screenX, y:event.screenY });
  // 释放时光标可能已经移出正在缩放的矩形，此时不用等另一个 mouseleave。
  if (!document.elementFromPoint(event.clientX, event.clientY)?.closest('.float-root')) armCollapse();
}
const finishPointer = event => endPointer(event, 'pointer-end');
const cancelPointer = event => endPointer(event, 'pointer-cancel');
function stopCollapse() { clearTimeout(timeout); }
function armCollapse() {
  stopCollapse();
  if (pointerId === null && frame.value.style === 'ball' && frame.value.expanded) timeout = setTimeout(() => act('collapse'), 2000);
}
function respond(choice, text = '') {
  if (choice === 'answer' && !text.trim()) return;
  if (frame.value.pending) act('reply', { id:frame.value.pending.id, choice, text });
}
watch(() => frame.value.pending?.id, () => { answer.value = ''; });
watch(() => [frame.value.text, isOrb.value, frame.value.pending?.id], async () => {
  await nextTick();
  if (bodyEl.value && !frame.value.pending) bodyEl.value.scrollTop = bodyEl.value.scrollHeight;
});
onMounted(() => {
  document.documentElement.classList.add('kh-floating');
  off = api?.onFrame(next => {
    if (frame.value.expanded !== next.expanded || frame.value.style !== next.style || next.resetInteraction) {
      pointerId = null; stopCollapse();
    }
    const theme = themeMeta(next.theme);
    document.documentElement.dataset.theme = theme.id;
    document.documentElement.dataset.themeMode = theme.mode;
    document.documentElement.style.colorScheme = theme.mode;
    frame.value = next;
  });
  act('ready');
});
onBeforeUnmount(() => { stopCollapse(); off?.(); document.documentElement.classList.remove('kh-floating'); });
</script>

<style scoped>
:global(html.kh-floating), :global(html.kh-floating body), :global(html.kh-floating #app) {
  background:transparent !important; min-width:0 !important; width:100%; height:100%; overflow:hidden;
}
.float-root { height:100%; padding:6px; box-sizing:border-box; }
.float-card { position:relative; height:100%; display:grid; grid-template-rows:auto minmax(0,1fr) auto; overflow:hidden;
  border:1px solid var(--border); border-radius:18px; background:color-mix(in srgb,var(--bg-elev) var(--surface-opacity), transparent); color:var(--text); }
header,footer { display:flex; align-items:center; padding:8px 12px; gap:8px; }
header { border-bottom:1px solid var(--border-soft); -webkit-app-region:drag; }
.float-status { flex:1; display:flex; align-items:center; gap:7px; font-weight:600; font-size:12px; }
.float-status i { width:7px; height:7px; background:var(--text-3); border-radius:50%; }
.float-status i:not(.idle) { background:var(--accent); }
.float-actions { display:flex; gap:4px; -webkit-app-region:no-drag; }
.float-actions button { width:24px; height:24px; border-radius:6px; color:var(--text-2); }
.float-actions button:hover { background:var(--bg-hover); color:var(--text); }
.float-content { padding:10px 12px; overflow:auto; font-size:12px; line-height:1.6; user-select:text; }
.float-content p { white-space:pre-wrap; overflow-wrap:anywhere; margin:0; }
.float-content.waiting { display:block; }
.float-content.waiting > * + * { margin-top:8px; }
.float-content pre { white-space:pre-wrap; overflow-wrap:anywhere; max-height:120px; overflow:auto; }
.decision-buttons { display:flex; flex-wrap:wrap; gap:6px; margin-top:8px; }
.options button { max-width:100%; white-space:normal; overflow-wrap:anywhere; }
footer { font-size:11px; border-top:1px solid var(--border-soft); color:var(--text-2); }
footer span { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
footer .float-usage { margin-left:auto; flex:none; }
.orb { display:flex; flex-direction:column; justify-content:flex-end; align-items:flex-end; gap:4px; }
.orb-ring { width:var(--ball-size); height:var(--ball-size); touch-action:none; cursor:grab; border-radius:50%; flex:none; padding:4px; display:grid; place-items:center;
  position:relative; background:transparent; }
.orb-ring::before { content:''; position:absolute; inset:0; border-radius:inherit; pointer-events:none;
  background:conic-gradient(var(--fill) var(--progress), color-mix(in srgb,var(--text-3) 40%,var(--bg-elev)) 0);
  opacity:var(--surface-opacity); mask-image:radial-gradient(circle closest-side, transparent calc(100% - 4px), #000 calc(100% - 3.5px)); }
.orb-ring:active { cursor:grabbing; }
.orb-ring > span { width:100%; height:100%; display:grid; place-items:center; border-radius:50%;
  background:color-mix(in srgb,var(--bg-elev) var(--surface-opacity),transparent); color:var(--text); font-size:11px; font-weight:600; }
.prompt-pill { padding:4px 8px; border-radius:100px; background:color-mix(in srgb,var(--bg-elev) var(--surface-opacity),transparent); color:var(--text); border:1px solid var(--warn); font-size:11px; white-space:nowrap; }
/* Electron 的透明无边框窗不能依赖系统缩放边框：用显式边缘和角手柄。 */
.float-resize { position:absolute; z-index:3; touch-action:none; -webkit-app-region:no-drag; }
.float-resize[data-edge="n"], .float-resize[data-edge="s"] { left:12px; right:12px; height:8px; cursor:ns-resize; }
.float-resize[data-edge="e"], .float-resize[data-edge="w"] { top:12px; bottom:12px; width:8px; cursor:ew-resize; }
.float-resize[data-edge="n"] { top:0; } .float-resize[data-edge="s"] { bottom:0; }
.float-resize[data-edge="e"] { right:0; } .float-resize[data-edge="w"] { left:0; }
.float-resize:is([data-edge="nw"],[data-edge="ne"],[data-edge="sw"],[data-edge="se"]) { width:13px; height:13px; }
.float-resize[data-edge="nw"] { top:0; left:0; cursor:nwse-resize; }
.float-resize[data-edge="ne"] { top:0; right:0; cursor:nesw-resize; }
.float-resize[data-edge="sw"] { bottom:0; left:0; cursor:nesw-resize; }
.float-resize[data-edge="se"] { bottom:0; right:0; cursor:nwse-resize; }
</style>
