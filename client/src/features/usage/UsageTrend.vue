<script setup>
import { computed, onBeforeUnmount, ref, useId, watch } from 'vue';
import { amount, ceiling, exactTokens, smoothPath, usedTokens, yuan } from './usage-data';
const props=defineProps({rows:{type:Array,required:true}, money:Boolean, format:Function});
const n=computed(()=>props.rows.length), index=ref(-1), plot=ref(null);
const gradient=useId();
const max=computed(()=>ceiling(Math.max(0,...props.rows.map(d=>props.money?amount(d,'cost'):usedTokens(d)))));
const tick=computed(()=>props.money?yuan:props.format || exactTokens);
const points=computed(()=>props.rows.map((d,i)=>[(i+.5)/n.value*1000,200*(1-amount(d,'cost')/max.value)]));
const path=computed(()=>smoothPath(points.value));
const fill=computed(()=>points.value.length?`${path.value} L ${points.value.at(-1)[0]} 200 L ${points.value[0][0]} 200 Z`:'');
const focused=computed(()=>props.rows[index.value]);
const pos=computed(()=>(index.value+.5)/n.value*100);
const dateLabels = computed(() => {
  const positions = new Set(Array.from({ length: Math.min(5,n.value) }, (_, i) => Math.round(i * (n.value - 1) / Math.max(1,Math.min(5,n.value) - 1))));
  return Array.from(positions, i => ({ day: props.rows[i].day, left: `${(i+.5)/n.value*100}%` }));
});
let frame = null;
let pointerX = 0;
function cancelFrame() {
  if (frame !== null) cancelAnimationFrame(frame);
  frame = null;
}
function clear() { cancelFrame(); index.value = -1; }
watch(() => props.rows, clear);
onBeforeUnmount(cancelFrame);
const percent=(row,key)=>`${100*amount(row,key)/max.value}%`;
function move(e) {
  pointerX = e.clientX;
  if (frame !== null) return;
  frame = requestAnimationFrame(() => {
    frame = null;
    // 一帧只读一次布局，只在跨过日期时更新读数，避免重绘整张图。
    const bounds = plot.value?.getBoundingClientRect();
    if (!bounds?.width) return;
    index.value = Math.max(0, Math.min(n.value - 1, Math.floor((pointerX - bounds.left) / bounds.width * n.value)));
  });
}
function step(delta) {
  cancelFrame();
  index.value = index.value < 0 ? (delta < 0 ? n.value - 1 : 0) : Math.max(0, Math.min(n.value - 1, index.value + delta));
}
</script>
<template>
  <div v-if="rows.length" class="usage-chart">
    <div class="usage-axis" aria-hidden="true"><span v-for="v in [1,.5,0]" :key="v">{{tick(max*v)}}</span></div>
    <div ref="plot" class="usage-plot" tabindex="0" :aria-label="(money?'费用估算折线图':'每日 Token 分段柱状图')+'，按左右方向键查看日期'" @pointermove="move" @pointerleave="clear" @blur="clear" @keydown.left.prevent="step(-1)" @keydown.right.prevent="step(1)" @keydown.esc="clear">
      <i v-for="i in [0,50,100]" :key="i" class="chart-gridline" :style="{top:`${i}%`}" aria-hidden="true" />
      <svg v-if="money" class="cost-plot" viewBox="0 0 1000 200" preserveAspectRatio="none" aria-hidden="true">
        <defs><linearGradient :id="gradient" x2="0" y2="1"><stop stop-color="currentColor" stop-opacity=".2"/><stop offset="1" stop-color="currentColor" stop-opacity=".015"/></linearGradient></defs>
        <path class="area" :d="fill" :fill="`url(#${gradient})`"/><path class="trend-line" pathLength="1" :d="path" stroke="currentColor" fill="none" stroke-width="2" vector-effect="non-scaling-stroke"/>
      </svg>
      <div v-else class="token-plot" aria-hidden="true"><div v-for="(d,i) in rows" :key="d.day" class="bin"><div class="stack" :class="{focused:i===index}"><i class="out" :style="{height:percent(d,'completion')}"/><i class="inp" :style="{height:percent(d,'prompt')}"/></div></div></div>
      <div class="cursor" :class="{visible:focused}" :style="{left:`${pos}%`}" aria-hidden="true"><i v-if="money && points[index]" :style="{top:`${points[index][1]/2}%`}" /></div>
      <Transition name="chart-tip">
      <div v-if="focused" class="chart-tooltip" :style="{'--tip-x':`${pos}%`}" role="status">
        <b>{{focused.day}}</b><div><span>合计 Token</span><strong>{{exactTokens(usedTokens(focused))}}</strong></div>
        <div><span>输入</span><strong>{{exactTokens(amount(focused,'prompt'))}}</strong></div><div><span>输出</span><strong>{{exactTokens(amount(focused,'completion'))}}</strong></div>
        <div><span>缓存</span><strong>{{exactTokens(amount(focused,'cached'))}}</strong></div><div><span>估算费用</span><strong>{{yuan(amount(focused,'cost'))}}</strong></div>
      </div>
      </Transition>
    </div>
    <div class="usage-dates" aria-hidden="true"><span v-for="d in dateLabels" :key="d.day" :style="{left:d.left}">{{d.day.slice(5)}}</span></div>
  </div>
</template>
<style scoped>
.usage-chart { --series:color-mix(in srgb, var(--accent) 66%, var(--text-2)); display:grid; grid-template-columns: max-content minmax(0,1fr); gap:8px; font-size:11px; font-variant-numeric:tabular-nums; }
.usage-axis { display:flex; flex-direction:column; justify-content:space-between; text-align:right; margin:-6px 0; color:var(--text-2); }
.usage-plot { height:180px; position:relative; isolation:isolate; margin-left:4px; }
.chart-gridline { position:absolute; inset-inline:0; border-top:1px solid color-mix(in srgb,var(--text) 12%,transparent); pointer-events:none; }
.usage-dates { grid-column:2; position:relative; margin-left:4px; height:16px; color:var(--text-2); }
.usage-dates span { position:absolute; transform:translateX(-50%); white-space:nowrap; }
.usage-dates span:first-child { transform:translateX(max(-50%,calc(-1 * var(--label-inset,14px)))); }
.usage-dates span:last-child:not(:first-child) { transform:translateX(min(-50%,calc(-100% + var(--label-inset,14px)))); }
.token-plot,.cost-plot { position:absolute; inset:0; width:100%; height:100%; color:var(--series); pointer-events:none; }
.token-plot { display:flex; animation:bars-in 320ms var(--ease) both; transform-origin:bottom; }
.trend-line { animation:trace-in 550ms var(--ease) both; stroke-dasharray:1; }
.area { animation:surface-in 480ms var(--ease) both; }
@keyframes bars-in { from { opacity:0; transform:scaleY(.12); } }
@keyframes trace-in { from { stroke-dashoffset:1; } to { stroke-dashoffset:0; } }
@keyframes surface-in { from { opacity:0; } }
.usage-plot:focus { outline:none; }
.usage-plot:focus-visible { outline:1px solid var(--ring); outline-offset:4px; border-radius:6px; }
.bin { display:flex; flex:1; justify-content:center; min-width:0; }
.stack { display:flex; width:66%; max-width:36px; flex-direction:column; justify-content:flex-end; overflow:hidden; }
.stack i { display:block; }
.stack .inp { background:var(--series); opacity:.76; }
.stack .out { border-radius:3px 3px 0 0; background:repeating-linear-gradient(135deg,transparent 0 3px,var(--series) 3px 4px); opacity:.66; }
.stack.focused i { opacity:1; }
.cursor { position:absolute; top:0; bottom:0; width:1px; background:color-mix(in srgb,var(--series) 48%,transparent); pointer-events:none; opacity:0; transition:left 85ms ease-out,opacity 120ms ease; }
.cursor.visible { opacity:1; }
.cursor i { transition:top 85ms ease-out; position:absolute; width:7px; height:7px; background:var(--series); border:1px solid var(--bg-panel); border-radius:50%; transform:translate(-50%,-50%); }
.chart-tooltip { transition:left 85ms ease-out; position:absolute; z-index:4; pointer-events:none; top:8px; left:max(8px,min(calc(var(--tip-x) + 12px),calc(100% - 176px))); width:168px; max-width:calc(100% - 16px); padding:8px 12px; display:grid; gap:4px; border:1px solid var(--border); background:var(--bg-panel); color:var(--text); border-radius:8px; box-shadow:var(--shadow); }
.chart-tip-enter-active,.chart-tip-leave-active { transition:opacity 110ms ease; }
.chart-tip-enter-from,.chart-tip-leave-to { opacity:0; }
@media (prefers-reduced-motion:reduce) { .token-plot,.trend-line,.area { animation:none; } .cursor,.cursor i,.chart-tooltip,.chart-tip-enter-active,.chart-tip-leave-active { transition:none; } }
.chart-tooltip b { color:var(--text-2); padding-bottom:4px; }
.chart-tooltip div { display:flex; justify-content:space-between; gap:4px; }
@media(max-width:500px) {.usage-plot { height:144px; } .usage-dates span:nth-child(even):not(:last-child) { display:none; } }
</style>
