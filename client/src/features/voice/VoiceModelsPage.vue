<template>
  <div class="page voice-page">
    <header class="page-head">
      <div>
        <h1>语音模型</h1>
        <p>用于聊天输入框语音转文字 · 兼容 OpenAI /audio/transcriptions 接口</p>
      </div>
      <div class="page-actions">
        <button class="btn primary" type="button" @click="openForm()">添加语音模型</button>
      </div>
    </header>

    <section class="card">
      <div class="voice-tip">
        <i class="fas fa-circle-info" aria-hidden="true"></i>
        <span>在聊天输入框点击麦克风开始录音，再次点击结束并转写。Base URL 填到 /v1（如 https://api.openai.com/v1），也可以直接填完整的 /audio/transcriptions 地址。</span>
      </div>

      <div v-if="loading" class="voice-loading"><BusyIcon :size="13" /> 正在读取语音模型…</div>
      <KEmpty
        v-else-if="!models.length"
        title="还没有语音模型"
        desc="添加兼容 /v1/audio/transcriptions 的语音模型后，就能在输入框使用语音输入。"
      >
        <button class="btn primary" type="button" @click="openForm()">添加语音模型</button>
      </KEmpty>

      <div v-else class="voice-list">
        <article v-for="m in models" :key="m.id" class="voice-record" :class="{ active: m.id === activeId }">
          <div class="voice-main">
            <div class="voice-name">
              <b>{{ m.name }}</b>
              <span v-if="m.id === activeId" class="voice-badge">默认</span>
            </div>
            <div class="voice-model mono">{{ m.model_id }}</div>
            <div class="voice-meta">
              <span class="mono">{{ m.base_url }}</span>
              <span v-if="m.language"> · 语言 {{ m.language }}</span>
              <span v-if="m.prompt"> · 已设置提示词</span>
              <span v-if="m.proxy_enabled"> · 已启用代理</span>
            </div>
          </div>
          <div class="voice-actions">
            <button
              v-if="m.id !== activeId"
              class="btn sm primary"
              type="button"
              :disabled="busyId === m.id"
              @click="makeDefault(m)"
            >{{ busyId === m.id ? '设置中…' : '设为默认' }}</button>
            <button
              class="btn sm"
              type="button"
              :disabled="testingId === m.id"
              @click="testModel(m)"
            >{{ testingId === m.id ? '测试中…' : '测试' }}</button>
            <button class="btn sm" type="button" @click="openForm(m)">编辑</button>
            <button class="btn sm danger" type="button" :disabled="busyId === m.id" @click="removeModel(m)">删除</button>
          </div>
        </article>
      </div>
    </section>

    <KModal
      :open="formOpen"
      :title="form.id ? '编辑语音模型' : '添加语音模型'"
      board="panel"
      tall
      ef-width="1080"
      width="580px"
      auto-footer
      ok-text="保存"
      @close="formOpen = false"
      @ok="saveModel"
    >
      <div class="form">
        <KInput v-model="form.name" label="名称（可选）" block placeholder="例如：GPT 语音转写" />
        <KInput
          v-model="form.base_url"
          label="Base URL *"
          block
          placeholder="https://api.example.com/v1"
          hint="兼容 /audio/transcriptions；填到 /v1，或直接填完整转写地址"
        />
        <KInput v-model="form.api_key" label="API Key *" type="password" block placeholder="sk-..." />
        <KInput
          v-model="form.model_id"
          label="模型 ID *"
          block
          placeholder="如 gpt-4o-transcribe / gpt-transcribe / gpt-live-transcribe / whisper-1"
        />
        <div class="grid-2">
          <KInput v-model="form.language" label="识别语言（可选）" block placeholder="留空自动识别，如 zh / en" />
          <KInput v-model="form.prompt" label="提示词（可选）" block placeholder="专有名词或上下文" />
        </div>
        <label class="field inline">
          <input class="k-check" type="checkbox" v-model="form.proxy_enabled" />
          <span>启用 HTTP 代理</span>
        </label>
        <div v-if="form.proxy_enabled" class="grid-2">
          <KInput v-model="form.proxy_host" label="代理 IP / 主机" block />
          <KInput v-model="form.proxy_port" label="代理端口" type="number" block />
        </div>
        <p class="field-note">语音输入会把录音以 multipart/form-data 发送到该模型的 /audio/transcriptions，字段为 file 和 model；识别结果只填入输入框，不会自动发送。</p>
      </div>
    </KModal>
  </div>
</template>

<script setup>
import { onMounted, reactive, ref } from 'vue';
import { voiceApi } from '../../api';
import { toast } from '../../stores/toast';
import { toastErr } from '../../utils/errText';
import { uiPrefs } from '../../stores/prefs';
import KEmpty from '../../ui/KEmpty.vue';
import KModal from '../../ui/KModal.vue';
import KInput from '../../ui/KInput.vue';
import BusyIcon from '../../ui/BusyIcon.vue';

const models = ref([]);
const activeId = ref(null);
const loading = ref(true);
const busyId = ref(null);
const testingId = ref(null);
const formOpen = ref(false);

const blankForm = () => ({
  id: null,
  name: '',
  base_url: '',
  api_key: '',
  model_id: '',
  language: '',
  prompt: '',
  proxy_enabled: false,
  proxy_host: '',
  proxy_port: '',
});
const form = reactive(blankForm());

function syncActive(id) {
  activeId.value = id ?? null;
  uiPrefs.state.voiceModelId = activeId.value ? String(activeId.value) : '';
}

async function load() {
  loading.value = true;
  try {
    const res = await voiceApi.getModels();
    models.value = Array.isArray(res?.list) ? res.list : [];
    syncActive(res?.active_id ?? null);
  } catch (e) {
    toastErr(e, '读取语音模型失败');
  } finally {
    loading.value = false;
  }
}

onMounted(load);

function openForm(row = null) {
  Object.assign(form, blankForm());
  if (row) {
    Object.assign(form, {
      id: row.id,
      name: row.name || '',
      base_url: row.base_url || '',
      api_key: row.api_key || '',
      model_id: row.model_id || '',
      language: row.language || '',
      prompt: row.prompt || '',
      proxy_enabled: !!row.proxy_enabled,
      proxy_host: row.proxy_host || '',
      proxy_port: row.proxy_port || '',
    });
  }
  formOpen.value = true;
}

async function saveModel() {
  const body = {
    name: String(form.name || '').trim(),
    base_url: String(form.base_url || '').trim(),
    api_key: String(form.api_key || '').trim(),
    model_id: String(form.model_id || '').trim(),
    language: String(form.language || '').trim(),
    prompt: String(form.prompt || '').trim(),
    proxy_enabled: !!form.proxy_enabled,
    proxy_host: String(form.proxy_host || '').trim(),
    proxy_port: Number(form.proxy_port) || 0,
  };
  if (!body.base_url) return toast('请填写 Base URL', 'warn');
  if (!body.api_key) return toast('请填写 API Key', 'warn');
  if (!body.model_id) return toast('请填写模型 ID', 'warn');
  busyId.value = form.id || 'new';
  try {
    const res = form.id
      ? await voiceApi.updateModel(form.id, body)
      : await voiceApi.createModel(body);
    formOpen.value = false;
    if (res && 'active_id' in res) syncActive(res.active_id);
    await load();
    toast('已保存语音模型', 'success');
  } catch (e) {
    toastErr(e, '保存语音模型失败');
  } finally {
    busyId.value = null;
  }
}

async function makeDefault(row) {
  if (busyId.value) return;
  busyId.value = row.id;
  try {
    await voiceApi.setDefault(row.id);
    syncActive(row.id);
    toast(`已将「${row.name}」设为默认语音模型`, 'success');
  } catch (e) {
    toastErr(e, '设置默认语音模型失败');
  } finally {
    busyId.value = null;
  }
}

async function testModel(row) {
  if (testingId.value) return;
  testingId.value = row.id;
  try {
    const res = await voiceApi.testModel(row.id);
    const ms = res?.latency_ms != null ? `（${res.latency_ms} ms）` : '';
    toast(res?.text ? `接口可用${ms} · 返回「${String(res.text).slice(0, 24)}」` : `接口可用${ms}`, 'success', 4500);
  } catch (e) {
    toastErr(e, '语音模型测试失败');
  } finally {
    testingId.value = null;
  }
}

async function removeModel(row) {
  if (!window.confirm(`删除语音模型「${row.name}」？`)) return;
  busyId.value = row.id;
  try {
    const res = await voiceApi.deleteModel(row.id);
    if (res && 'active_id' in res) syncActive(res.active_id);
    await load();
    toast('已删除语音模型', 'success');
  } catch (e) {
    toastErr(e, '删除语音模型失败');
  } finally {
    busyId.value = null;
  }
}
</script>

<style scoped>
.page { padding: 24px 28px 40px; max-width: 1000px; margin: 0 auto; }
.page-head { display: flex; justify-content: space-between; gap: 16px; margin-bottom: 16px; flex-wrap: wrap; }
.page-head h1 { margin: 0; font-size: 20px; }
.page-head p { margin: 4px 0 0; color: var(--text-3); font-size: 12px; }
.page-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.btn {
  border: 1px solid var(--border);
  background: var(--bg-panel);
  color: var(--text);
  border-radius: var(--radius-xs);
  padding: 6px 12px;
  font-size: 12px;
}
.btn.sm { padding: 4px 8px; font-size: 11px; }
.btn:disabled { opacity: .5; cursor: default; }
.btn.primary { background: var(--accent); border-color: transparent; color: var(--on-accent); font-weight: 600; }
.btn.danger { color: var(--danger); }
.form { display: flex; flex-direction: column; gap: 12px; }
.field { display: flex; flex-direction: column; gap: 6px; }
.field.inline { flex-direction: row; align-items: center; gap: 8px; cursor: pointer; }
.field span { font-size: 12px; color: var(--text-3); }
.field.inline span { color: var(--text-2); }
.field-note { margin: 2px 0 0; font-size: 11px; line-height: 1.6; color: var(--text-3); }
.card {
  background: var(--bg-elev);
  border: 1px solid var(--border-soft);
  border-radius: var(--radius);
  padding: 14px;
  margin-bottom: 16px;
}
.voice-tip {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 10px 12px;
  margin-bottom: 10px;
  border: 1px solid var(--border-soft);
  border-radius: 10px;
  background: color-mix(in srgb, var(--accent) 7%, transparent);
  color: var(--text-2);
  font-size: 12px;
  line-height: 1.6;
}
.voice-tip i { margin-top: 3px; color: var(--accent); }
.voice-loading { display: inline-flex; align-items: center; gap: 6px; padding: 16px 4px; color: var(--text-3); font-size: 12px; }
.voice-list { display: grid; gap: 8px; }
.voice-record {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding: 12px;
  border: 1px solid var(--border-soft);
  border-radius: 10px;
  background: var(--bg);
}
.voice-record.active { border-color: color-mix(in srgb, var(--accent) 55%, var(--border-soft)); }
.voice-main { min-width: 0; flex: 1; display: grid; gap: 4px; }
.voice-name { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 14px; }
.voice-badge {
  padding: 1px 7px;
  border: 1px solid color-mix(in srgb, var(--accent) 55%, transparent);
  border-radius: 999px;
  color: var(--accent);
  font-size: 10px;
  font-weight: 500;
}
.voice-model { font-size: 12px; color: var(--text-2); word-break: break-all; }
.voice-meta { color: var(--text-3); font-size: 11px; line-height: 1.5; overflow-wrap: anywhere; }
.voice-actions { display: flex; flex-wrap: wrap; gap: 6px; justify-content: flex-end; flex: none; max-width: 280px; }
.grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
@media (max-width: 720px) {
  .page { padding: 18px 14px 32px; }
  .voice-record { align-items: stretch; flex-direction: column; }
  .voice-actions { max-width: none; justify-content: flex-start; }
  .grid-2 { grid-template-columns: 1fr; }
}
</style>
