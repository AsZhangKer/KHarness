<script setup>
import KDropdown from '../../../ui/KDropdown.vue';
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { aiApi } from '../../../api';
import { toast } from '../../../stores/toast';
import { themeState } from '../../../stores/theme';
import { confirmDialog } from '../../../stores/confirm';
import { errFull } from '../../../utils/errText';
import { state, endpoint, configuration } from './config';
import McpEditor from './McpEditor.vue';
import McpTools from './McpTools.vue';

const props = defineProps({ active:Boolean, tools:Array, refreshTools:Function });
const emit = defineEmits(['loaded']);
const labels = { live:'已连接', connecting:'连接中', error:'连接失败', offline:'未连接', off:'已停用' };
const servers = ref([]), ready = ref(false), loading = ref(false), error = ref('');
const query = ref(''), filter = ref(''), expanded = ref(null), editor = ref(null), busy = ref(false);
const toolsById = computed(() => {
  const groups = new Map();
  for (const t of props.tools) {
    if (!t.mcp) continue;
    const id = t.mcp_server_id;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(t);
  }
  return groups;
});
const getTools = s => toolsById.value.get(s.id) || [];
const visible = computed(() => servers.value.filter(s => {
  if (filter.value && ![state(s), s.transport].includes(filter.value)) return false;
  const q = query.value.trim().toLowerCase();
  return !q || [s.name, endpoint(s), ...s.tools.map(t => t.name)].join(' ').toLowerCase().includes(q);
}));
function clear() { filter.value = ''; query.value = ''; }
let timer, generation = 0;
function schedule() {
  clearTimeout(timer);
  if (disposed || !props.active || editor.value || error.value) return;
  const waiting = servers.value.some(s => state(s) === 'connecting');
  timer = setTimeout(() => refresh(false), waiting ? 1600 : 15000);
}
const signature = rows => JSON.stringify(rows.map(s => [s.id, state(s), s.updated_at]));
async function refresh(force = true) {
  clearTimeout(timer);
  const ticket = ++generation;
  loading.value = true; error.value = '';
  try {
    const list = await aiApi.getMcpServers();
    if (ticket !== generation) return;
    const changed = ready.value && signature(list) !== signature(servers.value);
    servers.value = list; ready.value = true;
    await nextTick(); emit('loaded');
    if (force || changed) await props.refreshTools();
  } catch (e) { if (ticket === generation) error.value = errFull(e, '读取失败'); }
  finally {
    if (ticket === generation) { loading.value = false; schedule(); }
  }
}
onMounted(() => refresh(false));
watch(() => props.active, active => active ? refresh() : clearTimeout(timer));
let disposed = false;
onUnmounted(() => { disposed = true; generation++; clearTimeout(timer); });
function open(source = null, importing = false) {
  clearTimeout(timer); editor.value = { source, importing };
}
function close() { editor.value = null; schedule(); }
async function saved(id, message) {
  close(); clear(); expanded.value = id;
  toast(message, 'success'); await refresh();
}
async function perform(action) {
  if (busy.value) return;
  busy.value = true;
  try { await action(); await refresh(); }
  catch (e) { error.value = errFull(e); }
  finally { busy.value = false; }
}
async function toggle(s) {
  if (!s.enabled && !await confirmDialog(`启用「${s.name}」并在启动时自动连接？${s.transport === 'stdio' ? '将在本机运行 ' + s.command + '。请先在编辑中核对参数。' : '目标：' + endpoint(s)}`, {okText:'启用并连接'})) return;
  await perform(() => aiApi.updateMcpServer(s.id, { enabled: !s.enabled }));
}
async function remove(s) {
  if (await confirmDialog(`删除「${s.name}」的配置并断开连接？此操作无法撤销。`, { danger:true, okText:'删除' })) await perform(() => aiApi.deleteMcpServer(s.id));
}
async function exportConfig(list) {
  if (!await confirmDialog('导出的 JSON 包含完整参数、环境变量和请求头，可能包含密钥。请妥善保存，不要公开分享。', {title:'导出完整配置', okText:'导出'})) return;
  try {
    const mcpServers = Object.fromEntries(list.map(s => {
      const { name, transport, command, args, cwd, env, url, headers, enabled } = configuration(s);
      return [name, transport === 'stdio' ? {command,args,cwd,env,enabled} : {type:'http',url,headers,enabled}];
    }));
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([JSON.stringify({mcpServers}, null, 2)], {type:'application/json'}));
    link.download = 'mcp-servers.json'; link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  } catch (e) { error.value = errFull(e, '导出失败'); }
}
</script>

<template>
  <div class="manager" :class="{ modern:themeState.id !== 'endfield' }">
    <McpEditor v-if="editor" v-bind="editor" :servers="servers" @close="close" @refresh="refresh" @saved="saved" />
    <template v-else>
      <div class="line" data-mcp-index>
        <h3>MCP 服务器 <small v-if="ready">{{ servers.filter(s => state(s) === 'live').length }} / {{ servers.length }} 已连接</small></h3>
        <button class="k-btn" :disabled="busy || !servers.length" @click="exportConfig(servers)">导出</button>
        <button class="k-btn" :disabled="busy || !ready" @click="open(null, true)">导入 JSON</button>
        <button class="k-btn primary" :disabled="busy || !ready" @click="open()">添加服务器</button>
      </div>
      <div class="line" v-if="servers.length || error">
        <input class="k-input" type="search" aria-label="搜索服务器" placeholder="搜索服务器、地址或工具名" v-model="query">
        <KDropdown v-model="filter" :items="[{value:'',label:'所有服务器'},{sep:true},...Object.entries(labels).map(([value,label])=>({value,label})),{sep:true},{value:'stdio',label:'本地程序'},{value:'http',label:'远程服务'}]" aria-label="筛选服务器" width="172px" allow-empty />
        <button class="k-btn" :disabled="busy || loading" @click="refresh()">刷新</button>
      </div>
      <p v-if="error" role="alert" class="bad">{{ error }}</p>
      <div v-else-if="!ready" role="status">正在读取服务器…</div>
      <div v-else-if="!servers.length" class="empty">
        <strong>尚未添加服务器</strong>
        <p>添加本地程序或远程 HTTP 服务，也可以导入已有的 MCP 配置。</p>
        <small>连接成功后，展开服务器选择允许模型使用的工具。</small>
      </div>
      <div v-else-if="!visible.length" class="empty">没有符合条件的服务器 <button class="k-btn sm" @click="clear">清除筛选</button></div>
      <div v-if="visible.length">
        <article v-for="s in visible" :key="s.id">
          <div class="server">
            <button class="identity" :aria-expanded="expanded === s.id" @click="expanded = expanded === s.id ? null : s.id">
              <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3l5 5-5 5" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>
              <span data-mcp-index><strong>{{ s.name }}</strong><small>{{ s.transport === 'stdio' ? 'stdio' : 'HTTP' }} · {{ endpoint(s) }}</small></span>
            </button>
            <div class="status"><span :class="state(s)">{{ labels[state(s)] }}</span>
              <small v-if="s.connected">{{ getTools(s).filter(t => t.enabled).length }} / {{ getTools(s).length }} 工具启用</small>
            </div>
            <button class="k-btn sm" :disabled="busy" @click="open(s)">编辑</button>
            <button role="switch" :aria-checked="!!s.enabled" :aria-label="'启用 ' + s.name" :disabled="busy" @click="toggle(s)"><i /></button>
          </div>
          <div v-if="expanded === s.id" class="inspector">
            <div class="line">
              <small class="info">{{ s.server_info?.name || (s.transport === 'stdio' ? '本地程序' : 'Streamable HTTP') }} {{ s.server_info?.version }}</small>
              <button v-if="s.enabled" class="k-btn sm" :disabled="busy || state(s) === 'connecting'" @click="perform(() => aiApi.reconnectMcpServer(s.id))">重新连接</button>
              <button class="k-btn sm" :disabled="busy" @click="open({...s, name:'', id:null, enabled:false})">创建副本</button>
              <button class="k-btn sm" @click="exportConfig([s])">导出配置</button>
              <button class="k-btn sm bad" :disabled="busy" @click="remove(s)">删除</button>
            </div>
            <p v-if="s.last_error && state(s) !== 'off'" :class="{ bad: !s.connected }">{{ s.last_error }}</p>
            <template v-if="s.connected">
              <small v-if="!getTools(s).length">{{ s.tools.length ? '工具列表尚未同步，请刷新。' : '服务未提供工具。' }}</small>
              <McpTools v-else :tools="getTools(s)" :refresh="refreshTools" />
            </template>
            <small v-else-if="state(s) === 'connecting'">正在等待服务器响应，首次启动可能需要几分钟。</small>
            <small v-else>连接后可管理工具。{{ s.tools.length ? `上次发现 ${s.tools.length} 个工具。` : '' }}</small>
          </div>
        </article>
      </div>
    </template>
  </div>
</template>

<style scoped>
.manager { container-type:inline-size; font-size:13px; font-variant-numeric:tabular-nums; overflow-wrap:anywhere }
.manager,.inspector,.empty { display:grid; grid-template-columns:minmax(0,1fr); gap:16px }
.manager :deep(.line) { display:flex; align-items:center; flex-wrap:wrap; gap:8px }
.manager :deep(.end) { justify-content:flex-end }
.manager :deep(h3) { margin:0 auto 0 0; font-size:16px; font-weight:600 }
h3 small { margin-left:8px }
.manager :deep(small) { font-size:12px; font-weight:400; color:var(--text-2) }
.manager :deep(input[type=search]) { flex:1 1 168px; min-width:0 }
.manager :deep(.bad),.status .error { color:var(--danger) }
.manager :deep(button:disabled) { cursor:not-allowed; opacity:.5 }
.empty { text-align:center; justify-items:center; padding:32px 8px; gap:8px }
article { border-top:1px solid var(--border-soft) }
.modern article { border:0; border-radius:10px; padding-inline:8px; }
.modern article:has(.identity[aria-expanded=true]) { background:color-mix(in srgb,var(--text) 5%,transparent); }
.modern .inspector,
.modern > :deep(form) { animation:manage-in 180ms var(--ease) both; }
@media(prefers-reduced-motion:reduce) { .modern .inspector,.modern > :deep(form) { animation:none; } }
.server { display:grid; grid-template-columns:minmax(0,1fr) 120px auto auto; gap:16px; align-items:center; padding:16px 0 }
.identity { display:flex; min-width:0; align-items:center; gap:8px; background:none; border:0; padding:0; color:inherit; text-align:left; font:inherit; cursor:pointer }
.identity[aria-expanded=true] svg { transform:rotate(90deg) }
.identity svg { color:var(--text-2); flex:none }
.identity:hover svg { color:var(--accent) }
.identity span, .status { display:grid; min-width:0; gap:4px }
.identity strong,.identity small { white-space:nowrap; text-overflow:ellipsis; overflow:hidden }
.identity strong { font-size:14px; font-weight:600 }
.status { font-size:12px; color:var(--text-2) }
.status span::before { content:''; display:inline-block; width:6px; height:6px; border-radius:50%; margin:0 8px 2px 0; background:currentColor }
.live::before { color:var(--ok) }
.connecting::before { color:var(--warn) }
.manager :deep([role=switch]) { display:flex; flex:none; width:34px; height:20px; align-items:center; border:none; border-radius:12px; background:var(--border-strong); padding:3px; cursor:pointer }
.manager :deep([role=switch] i) { width:14px; height:14px; border-radius:50%; background:var(--text) }
.manager :deep([role=switch][aria-checked=true]) { justify-content:flex-end; background:var(--accent) }
.manager :deep([role=switch][aria-checked=true] i) { background:var(--on-accent) }
.inspector { padding:16px; margin-bottom:16px; background:var(--bg-elev); border-radius:12px }
.inspector p,.empty p { margin:0; line-height:1.6; user-select:text }
.info { margin-right:auto }
@container (max-width:540px) {
  .server { grid-template-columns:minmax(0,1fr) auto auto; gap:8px }
  .status { grid-column:1/-1; grid-row:2; display:flex; gap:8px; padding-left:24px }
  .manager :deep(h3) { width:100%; margin-bottom:8px }
  .inspector { padding:8px }
}
</style>
