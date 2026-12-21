<script setup>
import KDropdown from '../../ui/KDropdown.vue';
import { computed, ref } from 'vue';
import { amount, completeDaily, exactTokens, usedTokens, yuan } from './usage-data';
import UsageTrend from './UsageTrend.vue';
const props=defineProps({summary:Object, daily:Array, models:Array, format:Function, hasPrices:Boolean});
const detail=ref('models'), ranking=ref('token');
const series=computed(()=>completeDaily(props.daily));
const ranked=computed(()=>[...props.models].sort((a,b)=>ranking.value==='cost'?amount(b,'cost')-amount(a,'cost'):usedTokens(b)-usedTokens(a)));
const best=computed(()=>ranked.value.slice(0,5));
const metric=r=>ranking.value==='cost'?amount(r,'cost'):usedTokens(r);
const ceilings=computed(()=>Math.max(1e-10,...best.value.map(metric)));
const metricText=r=>ranking.value==='cost'?yuan(metric(r)):exactTokens(metric(r));
</script>
<template>
  <div class="usage-workspace">
    <div class="usage-kpis">
      <div><small>合计 Token</small><b>{{format(usedTokens(summary))}}</b></div>
      <div><small>输入</small><b>{{format(summary.prompt)}}</b></div>
      <div><small>输出</small><b>{{format(summary.completion)}}</b></div>
      <div><small>缓存读取</small><b>{{format(summary.cached)}}</b></div>
      <div><small>费用估算</small><b>{{yuan(summary.cost)}}</b></div>
    </div>
    <p v-if="!series.length" class="usage-empty">该时段没有用量记录。生成对话后会在这里显示统计。</p>
    <template v-else>
      <div class="usage-visuals">
        <section class="usage-surface"><header><h2>Token 用量</h2><div class="usage-legend"><span><i />输入</span><span><i class="hatched" />输出</span></div></header><UsageTrend :rows="series" :format="format"/><footer>缓存单列展示，不另加到合计中</footer></section>
        <section class="usage-surface"><header><h2>费用趋势</h2><small>按日估算</small></header><UsageTrend :rows="series" money/><footer>{{hasPrices?'按模型当前单价计算，不等同于实际账单':'尚未配置输入或输出单价，费用仅供参考'}}</footer></section>
      </div>
      <section v-if="best.length" class="usage-surface"><header><h2>模型用量排行</h2><KDropdown v-model="ranking" :items="[{value:'token',label:'按 Token'},{value:'cost',label:'按估算费用'}]" aria-label="排行指标" width="144px" /></header>
        <div v-for="m in best" :key="m.model_row_id ?? m.name" class="usage-rank" tabindex="0" :aria-label="`${m.name}：${metricText(m)}`"><span>{{m.name}}</span><div class="usage-track"><i :style="{width:`${metric(m)/ceilings*100}%`}" /></div><b>{{metricText(m)}}</b></div>
      </section>
      <section class="usage-surface"><header><h2>用量明细</h2><KDropdown v-model="detail" :items="[{value:'models',label:'按模型'},{value:'daily',label:'按日期'}]" aria-label="明细分组" width="144px" /></header>
        <div class="usage-scroll manage-content" :key="detail"><table><thead><tr><th scope="col">{{detail==='models'?'模型':'日期'}}</th><th scope="col">输入</th><th scope="col">输出</th><th scope="col">缓存</th><th scope="col">费用估算</th></tr></thead><tbody><tr v-for="r in detail==='models'?ranked:[...daily].reverse()" :key="r.day||r.model_row_id||r.name"><th scope="row">{{r.day||r.name}}</th><td>{{format(amount(r,'prompt'))}}</td><td>{{format(amount(r,'completion'))}}</td><td>{{format(amount(r,'cached'))}}</td><td>{{yuan(amount(r,'cost'))}}</td></tr></tbody></table></div>
      </section>
    </template>
  </div>
</template>
<style scoped>
.usage-workspace { display:grid; gap:16px; font-variant-numeric:tabular-nums; }
.usage-kpis { display:grid; grid-template-columns:repeat(auto-fit,minmax(120px,1fr)); gap:8px; }
.usage-kpis div,.usage-surface { background:var(--manage-surface,var(--bg-elev)); border-radius:var(--radius); padding:16px; min-width:0; }
.usage-kpis div { display:grid; gap:8px; }
.usage-kpis b { font-size:20px; overflow-wrap:anywhere; }
.usage-workspace small,.usage-surface footer,.usage-legend { color:var(--text-2); font-size:12px; }
.usage-visuals { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(372px,100%),1fr)); gap:16px; }
.usage-surface { display:grid; gap:16px; }
.usage-surface header,.usage-legend { display:flex; align-items:center; flex-wrap:wrap; gap:8px; }
.usage-surface header { justify-content:space-between; }
.usage-surface h2 { font-size:15px; margin:0; }
.usage-legend i { display:inline-block; width:8px; height:8px; margin-right:4px; background:color-mix(in srgb,var(--accent) 66%,var(--text-2)); border-radius:2px; }
.usage-legend i.hatched { background:repeating-linear-gradient(135deg,transparent 0 2px,var(--text-2) 2px 3px); }

.usage-rank { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,2fr) auto; gap:8px; align-items:center; font-size:12px; }
.usage-rank span { overflow-wrap:anywhere; }
.usage-track { height:6px; background:var(--border-soft); border-radius:3px; overflow:hidden; }
.usage-track i { transition:width 200ms var(--ease); display:block; height:100%; background:color-mix(in srgb,var(--accent) 70%,var(--text-2)); }
.usage-scroll { overflow:auto; }
.usage-scroll table { width:100%; border-collapse:collapse; font-size:12px; white-space:nowrap; }
.usage-scroll th,.usage-scroll td { padding:8px 12px; text-align:right; }
.usage-scroll thead { background:color-mix(in srgb,var(--text) 6%,transparent); }
.usage-scroll tbody tr:hover { background:color-mix(in srgb,var(--text) 5%,transparent); }
.usage-scroll th:first-child { border-radius:8px 0 0 8px; }
.usage-scroll td:last-child,.usage-scroll thead th:last-child { border-radius:0 8px 8px 0; }
.usage-scroll th:first-child { text-align:left; }
.usage-scroll th[scope=row] { font-weight:500; }
.usage-scroll thead { color:var(--text-2); }
.usage-empty { padding:48px 16px; color:var(--text-2); text-align:center; }
</style>
