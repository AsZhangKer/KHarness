<script setup>
import { computed, ref } from 'vue';
import { aiApi } from '../../../api';
import { errFull } from '../../../utils/errText';
import { configuration, preview, endpoint } from './config';

const props = defineProps({ source: Object, importing: Boolean, servers: Array });
const emit = defineEmits(['close', 'saved', 'refresh']);
const s = props.source || {};
const draft = ref({ name: s.name || '', transport: s.transport || 'stdio', enabled: !!s.enabled,
  command: s.command || '', cwd: s.cwd || '', url: s.url || '',
  args: s.args?.length ? JSON.stringify(s.args) : '',
  env: s.env && Object.keys(s.env).length ? JSON.stringify(s.env, null, 2) : '',
  headers: s.headers && Object.keys(s.headers).length ? JSON.stringify(s.headers, null, 2) : '' });
const text = ref(''), error = ref(''), busy = ref(false), reveal = ref(false);
const rows = ref([]);
const chosen = computed(() => rows.value.filter(r => r.selected && !r.done));
const local = computed(() => draft.value.transport === 'stdio');
const persist = (id, body) => id ? aiApi.updateMcpServer(id, body) : aiApi.createMcpServer(body);
async function readFile(event) {
  const file = event.target.files[0];
  if (!file) return;
  text.value = ''; error.value = ''; busy.value = true;
  try { text.value = await file.text(); } catch { error.value = '文件读取失败，请粘贴 JSON'; }
  finally { busy.value = false; }
}
async function submit() {
  if (busy.value) return;
  busy.value = true; error.value = '';
  try {
    if (!props.importing) {
      const body = configuration(draft.value);
      if (props.servers.some(x => x.name === body.name && x.id !== s.id)) throw Error('名称已存在，请换一个名称');
      const r = await persist(s.id, body);
      emit('saved', r.data?.row?.id, '配置已保存');
    } else if (!rows.value.length) {
      rows.value = preview(text.value, props.servers);
    } else {
      // 按预览时的 ID 更新，新增永远走 create，避免并发导入误覆盖。
      const batch = chosen.value;
      for (const row of batch) {
        try {
          await persist(row.id, row.body);
          row.done = true; row.selected = false; row.result = '已导入';
        } catch (e) { row.result = errFull(e, '导入失败'); }
      }
      if (batch.some(r => !r.done)) {
        error.value = '部分配置未保存，可重试失败项。'; emit('refresh');
      } else emit('saved', null, `已导入 ${batch.length} 台，均未启用`);
    }
  } catch (e) { error.value = errFull(e, '配置无效'); }
  finally { busy.value = false; }
}
</script>

<template>
  <form @submit.prevent="submit">
    <fieldset :disabled="busy">
      <div class="line"><h3>{{ importing ? '导入配置' : s.id ? '编辑服务器' : '添加服务器' }}</h3>
        <button type="button" class="k-btn" @click="emit('close')">取消</button>
      </div>
      <template v-if="importing">
        <template v-if="!rows.length">
          <label>选择 JSON 文件<input type="file" accept=".json,application/json" @change="readFile"></label>
          <label>或粘贴 JSON<textarea class="k-input" v-model="text" rows="9" spellcheck="false" placeholder='{"mcpServers":{"example":{"command":"node","args":["server.js"]}}}' /></label>
          <small>支持 mcpServers、VS Code servers、名称映射和带 name 的数组。不解析变量或外部凭据。</small>
        </template>
        <template v-else>
          <p>导入后保持停用。勾选同名项会替换原配置并断开连接。</p>
          <div v-for="r in rows" :key="r.body.name">
            <label class="pick">
              <input type="checkbox" class="k-check" v-model="r.selected" :disabled="r.done">
              <span>{{ r.body.name }} · {{ endpoint(r.body) }}</span>
              <span :class="{bad: !r.done && (r.id || r.result)}">{{ r.result || (r.id ? '替换已有' : '新增') }}</span>
            </label>
            <details class="preview">
              <summary>核对完整配置（可能含密钥）</summary>
              <pre>{{ JSON.stringify(r.body, null, 2) }}</pre>
            </details>
          </div>
          <button type="button" class="k-btn" @click="rows = []; error = ''">返回修改</button>
        </template>
      </template>
      <template v-else>
        <label>名称<input class="k-input" v-model="draft.name" maxlength="40" placeholder="例如 local-files"></label>
        <div class="line"><label class="pick" v-for="(title, value) in {stdio:'本地程序 · stdio', http:'远程服务 · Streamable HTTP'}" :key="value">
          <input type="radio" v-model="draft.transport" :value="value" name="transport">{{ title }}</label></div>
        <template v-if="local">
          <label>启动命令<input class="k-input" v-model="draft.command" placeholder="node、python 或可执行文件路径"></label>
          <label>启动参数<textarea class="k-input" v-model="draft.args" rows="2" spellcheck="false" placeholder='每行一个参数，或 JSON 数组，如 ["server.js", "--mcp"]' /></label>
          <label>工作目录<input class="k-input" v-model="draft.cwd" placeholder="可选"></label>
        </template>
        <label v-else>服务地址<input class="k-input" v-model="draft.url" placeholder="https://example.com/mcp"></label>
        <details @toggle="reveal = $event.target.open">
          <summary>{{ local ? '环境变量' : '请求头' }} · {{ draft[local ? 'env' : 'headers'] ? '已填写' : '可选' }}</summary>
          <textarea v-if="reveal" class="k-input" v-model="draft[local ? 'env' : 'headers']" rows="4" spellcheck="false" aria-label="键值配置" placeholder="每行一条 KEY=VALUE，或 JSON 对象" />
        </details>
        <label class="pick"><input class="k-check" type="checkbox" v-model="draft.enabled">保存后启用，下次启动自动连接</label>
        <small>{{ local ? '启用后会在本机运行命令，请核对程序和参数。' : '仅向可信地址发送请求头。' }}{{ s.id ? '保存将断开原连接。' : '' }}</small>
      </template>
      <p v-if="error" class="bad" role="alert">{{ error }}</p>
      <div class="line end"><button type="submit" class="k-btn primary" :disabled="importing && (rows.length ? !chosen.length : !text.trim())">
        {{ busy ? '处理中…' : importing ? rows.length ? `导入所选 (${chosen.length})` : '预览配置' : draft.enabled ? '保存并连接' : '保存' }}
      </button></div>
    </fieldset>
  </form>
</template>

<style scoped>
fieldset { margin:0; padding:0; border:0; min-width:0; display:grid; gap:16px; grid-template-columns:minmax(0,1fr) }
label { display:grid; gap:8px; min-width:0 }
.pick { display:flex; align-items:center; gap:8px; flex-wrap:wrap }
.pick span:last-child { margin-left:auto }
textarea { font-family:var(--mono); resize:vertical; height:auto; line-height:1.6 }
.k-input { width:100% }
summary { cursor:pointer }
.preview { margin:8px 0 0 24px; font-size:12px; color:var(--text-2) }
pre { white-space:pre-wrap; max-height:240px; overflow:auto; user-select:text }
details[open] summary { margin-bottom:8px }
</style>
