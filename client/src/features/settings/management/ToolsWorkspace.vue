<script setup>
import KDropdown from '../../../ui/KDropdown.vue';
import { computed, ref } from 'vue';
import { confirmDialog } from '../../../stores/confirm';
const props = defineProps({tools:Array, busy:Boolean, toggle:Function, bulk:Function, save:Function, test:Function});
const q=ref(localStorage.getItem('nu_tool_q') || ''), kind=ref(''), state=ref(''), source=ref(''), expanded=ref(null);
function persist() { localStorage.setItem('nu_tool_q',q.value); }
const type=t=>t.mcp || t.kind==='mcp' ? 'mcp' : t.kind==='builtin' ? 'builtin' : 'api';
const labels={builtin:'内置增强',mcp:'MCP',api:'外部 API'};
const sources=computed(()=>[...new Set(props.tools.map(t=>t.provider).filter(Boolean))].sort());
const matches=computed(()=>props.tools.filter(t=>(!kind.value || type(t)===kind.value) && (!state.value || !!t.enabled===(state.value==='on')) && (!source.value || t.provider===source.value) && [t.name,t.label,t.description,t.provider,t.source,t.category].join(' ').toLowerCase().includes(q.value.trim().toLowerCase())));
async function change(list,on) {
  const affected=list.filter(t=>!!t.enabled!==on);
  if(!affected.length) return;
  if(on && affected.some(t=>t.annotations?.destructiveHint) && !await confirmDialog('选中项含可能修改或删除数据的工具。',{danger:true,okText:'启用'})) return;
  return affected.length===1?props.toggle(affected[0]):props.bulk(affected,on,'当前筛选');
}
async function run(t) {
  if(await confirmDialog(`将真实调用「${t.label || t.name}」，可能产生费用或修改数据。`,{okText:'执行试跑'})) props.test(t);
}
</script>
<template>
  <div class="manage-workspace">
    <header class="manage-line"><div><h3>工具</h3><p>管理内置增强、MCP 和外部接口。基础工具不受此处开关影响。</p></div><small>{{ tools.filter(t=>t.enabled).length }} / {{ tools.length }} 已启用</small></header>
    <div class="manage-line filters">
      <input class="k-input" type="search" aria-label="搜索工具" placeholder="搜索名称、说明或来源" v-model="q" @input="persist">
      <KDropdown v-model="kind" :items="[{value:'',label:'全部类型'},...Object.entries(labels).map(([value,label])=>({value,label}))]" aria-label="工具类型" width="144px" allow-empty />
      <KDropdown v-model="source" :items="[{value:'',label:'全部提供方'},...sources.map(value=>({value,label:value}))]" aria-label="提供方" width="188px" allow-empty />
      <KDropdown v-model="state" :items="[{value:'',label:'全部状态'},{value:'on',label:'已启用'},{value:'off',label:'未启用'}]" aria-label="启用状态" width="144px" allow-empty />
    </div>
    <div class="manage-line"><small class="stretch">{{matches.length}} 项匹配</small><button class="k-btn sm" :disabled="busy || !matches.some(t=>!t.enabled)" @click="change(matches,true)">启用匹配项</button><button class="k-btn sm" :disabled="busy || !matches.some(t=>t.enabled)" @click="change(matches,false)">停用匹配项</button></div>
    <p class="manage-empty" v-if="!matches.length">{{tools.length?'没有匹配的工具':'暂无可管理的工具'}}</p>
    <div v-else>
      <article class="manage-record" v-for="t in matches" :key="t.name">
        <div class="manage-line">
          <button type="button" class="manage-title stretch" :aria-expanded="expanded===t.name" @click="expanded=expanded===t.name?null:t.name"><b>{{t.label || t.name}}</b><small>{{[labels[type(t)],t.provider,t.category].filter(Boolean).join(' · ')}}</small></button>
          <small v-if="t.calls">{{t.calls}} 次调用</small>
          <button class="k-btn sm" type="button" role="switch" :aria-checked="!!t.enabled" :aria-label="t.name" :disabled="busy" @click="change([t],!t.enabled)">{{t.enabled?'已启用':'未启用'}}</button>
        </div>
        <div class="manage-detail" v-if="expanded===t.name">
          <code>{{t.name}}</code><p>{{t.description}}</p><small v-if="t.cost">费用：{{t.cost}}</small>
          <dl v-if="(t.schemaParams || t.params)?.length"><template v-for="p in t.schemaParams?.length?t.schemaParams:t.params" :key="p.name"><dt>{{p.name}} · {{p.type}}{{p.required?' · 必填':''}}</dt><dd>{{p.desc}}</dd></template></dl>
          <form v-if="t.configFields?.length" class="manage-form" @submit.prevent="save(t)"><label v-for="f in t.configFields" :key="f.key">{{f.label}}<input v-if="f.type==='bool'" class="k-check" type="checkbox" v-model="f.value"><input v-else class="k-input" :type="f.type==='secret'?'password':f.type==='number'?'number':'text'" :placeholder="f.hint" v-model="f.value"></label><button class="k-btn" type="submit">保存配置</button></form>
          <div class="manage-line"><input class="k-input stretch" v-model="t.testInput" aria-label="试跑参数" :placeholder="t.testArg ? `JSON 对象或 ${t.testArg} 的值` : 'JSON 对象（可留空）'"><button class="k-btn" :disabled="t.testResult?.loading" @click="run(t)">{{t.testResult?.loading?'执行中…':'试跑'}}</button></div>
          <pre v-if="t.testResult && !t.testResult.loading" :class="{bad:!t.testResult.ok}">{{t.testResult.text}}</pre>
        </div>
      </article>
    </div>
  </div>
</template>
