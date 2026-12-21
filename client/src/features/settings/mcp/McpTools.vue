<script setup>
import KDropdown from '../../../ui/KDropdown.vue';
import { computed, ref } from 'vue';
import { aiApi } from '../../../api';
import { confirmDialog } from '../../../stores/confirm';
import { errFull } from '../../../utils/errText';

const props = defineProps({ tools: Array, refresh: Function });
const query = ref(''), filter = ref(''), busy = ref(false), message = ref('');
const visible = computed(() => props.tools.filter(t => {
  if (filter.value === 'on' && !t.enabled || filter.value === 'off' && t.enabled) return false;
  if (filter.value === 'risk' && !t.annotations?.destructiveHint) return false;
  return [t.name, t.label, t.description].join(' ').toLowerCase().includes(query.value.trim().toLowerCase());
}));
async function change(list, enabled) {
  const targets = list.filter(t => !!t.enabled !== enabled);
  if (!targets.length || busy.value) return;
  const risk = targets.some(t => t.annotations?.destructiveHint);
  if ((targets.length > 1 || enabled && risk) && !await confirmDialog(`将${enabled ? '启用' : '停用'}匹配的 ${targets.length} 个工具。${enabled && risk ? '包含可能修改或删除数据的工具。' : ''}`, { danger: enabled && risk })) return;
  busy.value = true; message.value = '';
  try {
    const result = await aiApi.bulkTools(targets.map(t => t.name), enabled);
    if (result.ignored?.length) message.value = `${result.ignored.length} 个工具已下线，未修改。`;
    await props.refresh();
  } catch (e) { message.value = errFull(e); }
  finally { busy.value = false; }
}
const running = ref(''), inputs = ref({}), results = ref({});
async function test(t) {
  if (running.value) return;
  try {
    const args = JSON.parse(inputs.value[t.name]?.trim() || '{}');
    if (!args || Array.isArray(args) || typeof args !== 'object') throw Error('参数必须为 JSON 对象');
    if (!await confirmDialog(`将真实调用 ${t.name}，即使工具未启用也会执行。请确认参数和可能产生的费用或数据更改。`, { danger:true, okText:'执行试跑' })) return;
    running.value = t.name;
    results.value[t.name] = await aiApi.testApiTool(t.name, args);
    await props.refresh();
  } catch (e) { results.value[t.name] = { ok:false, text:errFull(e) }; }
  finally { running.value = ''; }
}
</script>

<template>
  <div class="toolbox">
    <div class="line">
      <input type="search" class="k-input" placeholder="搜索工具或说明" aria-label="搜索工具" v-model="query">
      <KDropdown v-model="filter" :items="[{value:'',label:'全部工具'},{value:'on',label:'已启用'},{value:'off',label:'未启用'},{value:'risk',label:'有破坏性'}]" aria-label="工具筛选" width="144px" allow-empty />
      <button class="k-btn sm" :disabled="busy || !visible.some(t => !t.enabled)" @click="change(visible, true)">启用匹配项</button>
      <button class="k-btn sm" :disabled="busy || !visible.some(t => t.enabled)" @click="change(visible, false)">停用匹配项</button>
    </div>
    <p v-if="message" role="alert" class="bad">{{ message }}</p>
    <small v-if="!visible.length">没有匹配的工具</small>
    <div v-for="t in visible" :key="t.name" class="tool">
      <details>
        <summary>{{ t.label || t.name }} <small :class="{bad:t.annotations?.destructiveHint}">{{ t.annotations?.destructiveHint ? '破坏性' : t.annotations?.readOnlyHint ? '只读' : '' }}</small></summary>
        <code>{{ t.name }}</code>
        <p>{{ t.description }}</p>
        <p v-for="p in t.schemaParams" :key="p.name"><code>{{ p.name }}</code> · {{ p.type }} {{ p.required ? '必填' : '可选' }}　{{ p.desc }}</p>
        <textarea class="k-input" v-model="inputs[t.name]" :aria-label="t.name + ' 试跑参数'" spellcheck="false" placeholder="试跑参数（JSON 对象），留空使用 {}" />
        <div class="line"><button class="k-btn sm" :disabled="!!running" @click="test(t)">{{ running === t.name ? '执行中…' : '试跑' }}</button><small>累计调用 {{ t.calls || 0 }} 次</small></div>
        <pre v-if="results[t.name]" :class="{ bad: !results[t.name].ok }">{{ results[t.name].ok ? '成功' : '失败' }}：{{ results[t.name].text }}</pre>
      </details>
      <button role="switch" :aria-checked="!!t.enabled" :aria-label="t.name" :disabled="busy" @click="change([t], !t.enabled)"><i /></button>
    </div>
  </div>
</template>

<style scoped>
.toolbox { display:grid; gap:8px; grid-template-columns:minmax(0,1fr) }
.tool { display:flex; align-items:flex-start; gap:16px; border-top:1px solid var(--border-soft); padding:8px 0 0 }
:global(.manager.modern .toolbox .tool) { border-top:0; }
details { flex:1; min-width:0 }
summary { cursor:pointer; line-height:24px; font-weight:500 }
code, pre { font:12px/1.6 var(--mono); user-select:text }
pre, p { white-space:pre-wrap; max-height:240px; overflow:auto; margin:8px 0 }
textarea { width:100%; height:auto; resize:vertical; margin:8px 0 }
</style>
