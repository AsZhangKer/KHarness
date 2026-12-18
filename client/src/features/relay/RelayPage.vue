<template>
  <div class="page relay-page">
    <header class="page-head">
      <div>
        <h1>API 中转</h1>
        <p>基于 KHarness 的 OpenAI 兼容 API 中转，可供本机或局域网内其他 Agent 使用。</p>
      </div>
      <div class="page-actions" v-if="st.enabled">
        <button class="k-btn primary sm" type="button" @click="openCreate"><i class="fas fa-plus" aria-hidden="true"></i> 新建中转</button>
      </div>
    </header>

    <section v-if="!st.enabled" class="card relay-off">
      <h3>API 中转未开启</h3>
      <p class="muted">请先在「设置 → 关于」中打开「基于 KHarness 的 API 中转」，开启后左侧「模型」分组会出现「中转」页面。</p>
      <button class="k-btn primary sm" type="button" @click="$router.push({ path: '/settings', query: { tab: 'about' } })">前往设置 → 关于</button>
    </section>

    <template v-else>
      <section class="card relay-global">
        <div class="rg-head">
          <div>
            <h3>服务状态</h3>
            <div class="rg-status-line">
              <span class="rg-tag" :class="st.listening ? 'on' : 'bad'">{{ st.listening ? '运行中' : '未启动' }}</span>
              <span v-if="st.listening" class="mono muted">监听端口 {{ st.port }}</span>
              <span v-else-if="st.error" class="warn-text">{{ st.error }}</span>
            </div>
          </div>
        </div>
        <div v-if="st.urls?.length" class="rg-urls">
          <div v-for="u in st.urls" :key="u" class="rg-url">
            <code>{{ u }}</code>
            <button class="link-btn" type="button" @click="copyText(u)">复制</button>
          </div>
        </div>
        <p v-if="!st.listening && st.error" class="field-note warn-text">当前端口被占用或服务启动失败，请在下方修改端口后点「应用」。</p>

        <div class="relay-global-grid">
          <div class="field">
            <span>出口端口</span>
            <div class="inline-line">
              <input v-model="portInput" class="k-input mono port-input" type="number" min="0" max="65535" step="1" @keydown.enter="applyPort()" />
              <button class="btn sm" type="button" :disabled="portBusy" @click="applyPort()">{{ portBusy ? '应用中…' : '应用' }}</button>
              <button class="btn sm" type="button" :disabled="portBusy" @click="applyPort(0)">随机</button>
            </div>
            <p class="field-note">所有中转共用这一个端口；填 0 随机分配空闲端口，端口被占用时会提示。</p>
            <p v-if="portError" class="warn-text">端口错误：{{ portError }}</p>
          </div>

          <div class="field">
            <span>API Key（全局）</span>
            <div class="inline-line">
              <input v-model="keyInput" class="k-input mono key-input" type="text" autocomplete="off" />
              <button class="btn sm" type="button" :disabled="keyBusy" @click="saveKey">保存</button>
              <button class="btn sm" type="button" :disabled="keyBusy" @click="generateKey">随机生成</button>
              <button class="btn sm" type="button" @click="copyText(keyInput)">复制</button>
            </div>
            <p class="field-note">所有中转共用；请求时加 <code>Authorization: Bearer &lt;API Key&gt;</code>。</p>
          </div>
        </div>
      </section>

      <section class="card">
        <div class="relay-list-head">
          <div>
            <h3>中转列表 <span class="muted">{{ relays.length }} 个</span></h3>
            <p class="muted">每个中转绑定一个上游提供商和一组模型映射；映射后的模型名全局不能重复。</p>
          </div>
          <div class="relay-list-actions">
            <span v-if="selectedIds.length" class="muted">已选 {{ selectedIds.length }} 个</span>
            <button
              class="btn sm"
              type="button"
              :disabled="!mergeable || merging"
              :title="mergeTip"
              @click="mergeSelected"
            >{{ merging ? '合并中…' : '合并选中' }}</button>
          </div>
        </div>

        <div v-if="loading && !relays.length" class="relay-empty muted">正在读取中转配置…</div>
        <div v-else-if="!relays.length" class="relay-empty">
          <svg viewBox="0 0 64 64" width="46" height="46" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="8" y="14" width="48" height="36" rx="7" />
            <path d="M18 32h28M36 22l10 10-10 10" />
          </svg>
          <h2>暂无中转</h2>
          <p>点击「新建中转」，选择一个上游提供商并配置模型名映射。</p>
          <button class="k-btn primary sm" type="button" @click="openCreate">新建中转</button>
        </div>

        <div v-else class="relay-cards">
          <article v-for="r in relays" :key="r.id" class="relay-card">
            <div class="rc-head">
              <input class="k-check" type="checkbox" :checked="selectedIds.includes(r.id)" :aria-label="`选择中转 ${relayTitle(r)}`" @change="toggleSelect(r.id)" />
              <div class="grow">
                <div class="rc-title">{{ relayTitle(r) }}</div>
                <div class="muted rc-sub">上游：{{ r.provider_name || '未知提供商' }} · {{ r.models.length }} 个模型</div>
              </div>
              <div class="rc-actions">
                <button class="btn sm" type="button" @click="openEdit(r)">编辑</button>
                <button class="btn sm danger" type="button" @click="removeRelay(r)">删除</button>
              </div>
            </div>
            <div class="rc-table">
              <div class="rc-row rc-row-head"><span>上游模型</span><span></span><span>映射后的模型名</span></div>
              <div v-for="m in r.models" :key="m.id" class="rc-row">
                <code>{{ m.upstream_model_id }}</code>
                <span class="rc-arrow">→</span>
                <code class="pub">{{ m.public_model_id }}</code>
              </div>
            </div>
            <div class="rc-meta">
              <span>透传：{{ Number(r.passthrough) === 1 ? '是' : '否（改写为标准 OpenAI）' }}</span>
              <span>RPM：{{ r.rpm || '不限' }}</span>
              <span>RPH：{{ r.rph || '不限' }}</span>
              <span>RPD：{{ r.rpd || '不限' }}</span>
              <span>最大思考等级：{{ thinkLabel(r.max_thinking_level) }}</span>
            </div>
          </article>
        </div>
      </section>
    </template>

    <KModal :open="modalOpen" :title="form.id ? '编辑中转' : '新建中转'" width="760px" tall @close="modalOpen = false">
      <div class="relay-form">
        <label class="field">
          <span>名称（可选）</span>
          <input v-model="form.name" class="k-input" placeholder="例如：opencode go 常用模型" />
        </label>
        <div class="field">
          <span>上游提供商</span>
          <KDropdown :items="providerItems" v-model="form.provider_id" block width="100%" searchable placeholder="选择提供商" @change="onProviderChange" />
          <p v-if="!providers.length" class="field-note warn-text">还没有提供商，请先到「模型」页添加。</p>
        </div>

        <div class="field">
          <div class="map-head">
            <span>模型 ID 映射表</span>
            <button class="btn sm" type="button" :disabled="!upstreamItems.length" @click="addRow"><i class="fas fa-plus" aria-hidden="true"></i> 添加模型</button>
          </div>
          <div v-if="!form.models.length" class="field-note warn-text">请至少添加一个上游模型。</div>
          <div v-for="(row, i) in form.models" :key="i" class="map-row">
            <KDropdown :items="upstreamItems" v-model="row.upstream_model_id" block width="100%" searchable placeholder="上游模型" />
            <span class="map-arrow">→</span>
            <input v-model="row.public_model_id" class="k-input mono" placeholder="新模型名，如 dsv4f" />
            <button class="btn sm danger map-del" type="button" aria-label="删除这行映射" @click="removeRow(i)"><i class="fas fa-xmark" aria-hidden="true"></i></button>
          </div>
          <p v-if="form.provider_id && !upstreamItems.length" class="field-note warn-text">该提供商下还没有模型，请先在「模型-模型」中添加模型。</p>
          <p class="field-note">只能选择该提供商下已有的模型；映射后的名字全局不能重复。</p>
        </div>

        <div class="relay-form-grid">
          <div class="field switch-field">
            <div>
              <span>透传上游</span>
              <div class="field-note">开：上游返回内容原样透传；关：统一改写为标准 OpenAI 返回（替换 id、模型名等）。</div>
            </div>
            <button type="button" class="k-switch" :class="{ on: form.passthrough }" aria-label="透传上游" @click="form.passthrough = !form.passthrough"></button>
          </div>
          <div class="field">
            <span>最大思考等级</span>
            <KDropdown :items="thinkLevelItems" v-model="form.max_thinking_level" width="190px" />
            <p class="field-note">客户端传入更高等级时自动映射到这里设置的最大等级。</p>
          </div>
        </div>

        <div class="relay-limits">
          <label class="field"><span>RPM（每分钟）</span><input v-model.number="form.rpm" class="k-input" type="number" min="0" step="1" /></label>
          <label class="field"><span>RPH（每小时）</span><input v-model.number="form.rph" class="k-input" type="number" min="0" step="1" /></label>
          <label class="field"><span>RPD（每天）</span><input v-model.number="form.rpd" class="k-input" type="number" min="0" step="1" /></label>
        </div>
        <p class="field-note">RPM / RPH / RPD 填 0 表示不限制；超过上限时返回 HTTP 429。</p>
      </div>
      <template #footer>
        <button class="btn sm" type="button" @click="modalOpen = false">取消</button>
        <button class="k-btn primary sm" type="button" :disabled="saving" @click="saveRelay">{{ saving ? '保存中…' : (form.id ? '保存' : '创建') }}</button>
      </template>
    </KModal>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref } from 'vue';
import { aiApi } from '../../api';
import { relayStore } from '../../stores/relay';
import { toast } from '../../stores/toast';
import { toastErr } from '../../utils/errText';
import { confirmDialog } from '../../stores/confirm';
import KModal from '../../ui/KModal.vue';
import KDropdown from '../../ui/KDropdown.vue';

const st = relayStore.state;
const relays = ref([]);
const providers = ref([]);
const models = ref([]);
const loading = ref(false);
const portInput = ref('');
const portBusy = ref(false);
const portError = ref('');
const keyInput = ref('');
const keyBusy = ref(false);
const modalOpen = ref(false);
const saving = ref(false);
const merging = ref(false);
const selectedIds = ref([]);

const form = reactive({
  id: 0,
  name: '',
  provider_id: '',
  passthrough: true,
  rpm: 0,
  rph: 0,
  rpd: 0,
  max_thinking_level: '',
  models: [],
});

const thinkLevelItems = [
  { value: '', label: '不限制' },
  { value: 'minimal', label: '最低' },
  { value: 'low', label: '低' },
  { value: 'medium', label: '中' },
  { value: 'high', label: '高' },
  { value: 'xhigh', label: '最高' },
];
const thinkLabel = (v) => thinkLevelItems.find((x) => x.value === String(v || ''))?.label || '不限制';

const providerItems = computed(() => providers.value.map((p) => ({
  value: String(p.id),
  label: p.name || String(p.id),
  hint: p.model_count != null ? `${p.model_count} 个模型` : '',
})));
const providerModels = computed(() => models.value.filter((m) => String(m.provider_id) === String(form.provider_id)));
const upstreamItems = computed(() => providerModels.value.map((m) => ({
  value: String(m.model_id),
  label: `${m.display_name || m.model_id} (${m.model_id})`,
  hint: Number(m.disabled) === 1 ? '已停用' : '',
})));

const mergeable = computed(() => {
  const picked = relays.value.filter((r) => selectedIds.value.includes(r.id));
  return picked.length >= 2 && new Set(picked.map((r) => Number(r.provider_id))).size === 1;
});
const mergeTip = computed(() => {
  const picked = relays.value.filter((r) => selectedIds.value.includes(r.id));
  if (picked.length < 2) return '请选择至少两个中转';
  if (new Set(picked.map((r) => Number(r.provider_id))).size > 1) return '只能合并同一上游提供商的中转';
  return '合并到列表中第一个选中的中转';
});

function relayTitle(r) {
  return r.name || r.models?.[0]?.public_model_id || `中转 #${r.id}`;
}

function applyStatus(s) {
  relayStore.apply(s || {});
  if (s && s.port != null) portInput.value = s.port;
  if (s && s.api_key != null) keyInput.value = s.api_key;
}

async function loadAll() {
  loading.value = true;
  try {
    const [status, list, prov, mods] = await Promise.all([
      aiApi.relayStatus(),
      aiApi.relayList(),
      aiApi.getProviders(),
      aiApi.getModels(),
    ]);
    applyStatus(status);
    relays.value = list?.relays || [];
    providers.value = Array.isArray(prov) ? prov : (prov?.providers || []);
    models.value = Array.isArray(mods) ? mods : (mods?.models || []);
    selectedIds.value = selectedIds.value.filter((id) => relays.value.some((r) => r.id === id));
  } catch (e) {
    toastErr(e, '读取中转配置失败');
  } finally {
    loading.value = false;
  }
}

async function applyPort(preset) {
  portError.value = '';
  const raw = preset === 0 ? 0 : Number(portInput.value);
  if (!Number.isInteger(raw) || raw < 0 || raw > 65535) {
    portError.value = '端口号需为 0-65535 的整数';
    return;
  }
  portBusy.value = true;
  try {
    const s = await aiApi.relaySetPort(raw);
    applyStatus(s);
    toast(`中转端口已设为 ${s.port}`, 'success', 2200);
  } catch (e) {
    const msg = e?.response?.data?.message || String(e?.message || e);
    portError.value = msg;
    toast(msg, 'warn', 5000);
  } finally {
    portBusy.value = false;
  }
}

async function saveKey() {
  const key = String(keyInput.value || '').trim();
  if (!key) return toast('API Key 不能为空', 'warn');
  keyBusy.value = true;
  try {
    const r = await aiApi.relaySetKey(key);
    keyInput.value = r?.api_key || key;
    relayStore.state.api_key = keyInput.value;
    toast('API Key 已保存', 'success', 2200);
  } catch (e) { toastErr(e, '保存 API Key 失败'); }
  finally { keyBusy.value = false; }
}

async function generateKey() {
  keyBusy.value = true;
  try {
    const r = await aiApi.relayGenerateKey();
    keyInput.value = r?.api_key || '';
    relayStore.state.api_key = keyInput.value;
    toast('已随机生成新的 API Key', 'success', 2200);
  } catch (e) { toastErr(e, '生成 API Key 失败'); }
  finally { keyBusy.value = false; }
}

async function copyText(text) {
  const s = String(text || '').trim();
  if (!s) return;
  try {
    await navigator.clipboard.writeText(s);
    toast('已复制', 'success', 1600);
  } catch (e) { toast('复制失败：' + String(e?.message || e), 'warn', 3000); }
}

function firstModelIdForProvider() {
  return providerModels.value[0]?.model_id ? String(providerModels.value[0].model_id) : '';
}

function onProviderChange(v) {
  form.provider_id = String(v ?? '');
  form.models = [{ upstream_model_id: firstModelIdForProvider(), public_model_id: '' }];
}

function addRow() {
  const used = new Set(form.models.map((r) => String(r.upstream_model_id || '')));
  const next = providerModels.value.find((m) => !used.has(String(m.model_id))) || providerModels.value[0];
  form.models.push({ upstream_model_id: next ? String(next.model_id) : '', public_model_id: '' });
}
function removeRow(i) {
  form.models.splice(i, 1);
}

function openCreate() {
  const firstProvider = providers.value[0] ? String(providers.value[0].id) : '';
  Object.assign(form, {
    id: 0, name: '', provider_id: firstProvider, passthrough: true,
    rpm: 0, rph: 0, rpd: 0, max_thinking_level: '', models: [],
  });
  form.models = [{ upstream_model_id: '', public_model_id: '' }];
  if (firstProvider) form.models[0].upstream_model_id = firstModelIdForProvider();
  modalOpen.value = true;
}

function openEdit(relay) {
  Object.assign(form, {
    id: relay.id,
    name: relay.name || '',
    provider_id: String(relay.provider_id || ''),
    passthrough: Number(relay.passthrough) === 1,
    rpm: Number(relay.rpm) || 0,
    rph: Number(relay.rph) || 0,
    rpd: Number(relay.rpd) || 0,
    max_thinking_level: relay.max_thinking_level || '',
    models: (relay.models || []).map((m) => ({ upstream_model_id: String(m.upstream_model_id), public_model_id: String(m.public_model_id) })),
  });
  if (!form.models.length) form.models = [{ upstream_model_id: firstModelIdForProvider(), public_model_id: '' }];
  modalOpen.value = true;
}

async function saveRelay() {
  if (!form.provider_id) return toast('请选择上游提供商', 'warn');
  if (!form.models.length) return toast('请至少添加一个模型映射', 'warn');
  for (let i = 0; i < form.models.length; i++) {
    if (!form.models[i].upstream_model_id) return toast(`第 ${i + 1} 行没有选择上游模型`, 'warn');
    if (!String(form.models[i].public_model_id || '').trim()) return toast(`第 ${i + 1} 行没有填写映射后的新模型名`, 'warn');
  }
  const payload = {
    name: String(form.name || '').trim(),
    provider_id: Number(form.provider_id),
    passthrough: !!form.passthrough,
    rpm: Number(form.rpm) || 0,
    rph: Number(form.rph) || 0,
    rpd: Number(form.rpd) || 0,
    max_thinking_level: form.max_thinking_level || '',
    models: form.models.map((r) => ({ upstream_model_id: String(r.upstream_model_id), public_model_id: String(r.public_model_id).trim() })),
  };
  saving.value = true;
  try {
    if (form.id) await aiApi.relayUpdate(form.id, payload);
    else await aiApi.relayCreate(payload);
    toast(form.id ? '中转已保存' : '中转已创建', 'success', 2200);
    modalOpen.value = false;
    await loadAll();
  } catch (e) {
    toastErr(e, form.id ? '保存中转失败' : '创建中转失败');
  } finally { saving.value = false; }
}

async function removeRelay(r) {
  if (!(await confirmDialog(`删除中转「${relayTitle(r)}」？映射后的模型名将不能再调用。`, { danger: true, okText: '删除' }))) return;
  try {
    await aiApi.relayDelete(r.id);
    selectedIds.value = selectedIds.value.filter((id) => id !== r.id);
    toast('中转已删除', 'success', 2000);
    await loadAll();
  } catch (e) { toastErr(e, '删除中转失败'); }
}

function toggleSelect(id) {
  if (selectedIds.value.includes(id)) selectedIds.value = selectedIds.value.filter((x) => x !== id);
  else selectedIds.value = [...selectedIds.value, id];
}

async function mergeSelected() {
  if (!mergeable.value) return;
  const picked = relays.value.filter((r) => selectedIds.value.includes(r.id));
  const target = picked[0];
  const ids = picked.map((r) => r.id);
  if (!(await confirmDialog(`将选中的 ${ids.length} 个中转合并到「${relayTitle(target)}」？其余中转会被删除，模型映射全部并入。`, { okText: '合并' }))) return;
  merging.value = true;
  try {
    await aiApi.relayMerge(ids);
    selectedIds.value = [];
    toast('中转已合并', 'success', 2200);
    await loadAll();
  } catch (e) { toastErr(e, '合并中转失败'); }
  finally { merging.value = false; }
}

onMounted(loadAll);
</script>

<style scoped>
.relay-page { padding: 24px 28px 40px; max-width: 1080px; margin: 0 auto; }
.relay-page .page-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 16px; margin-bottom: 20px; }
.relay-page .page-head h1 { margin: 0; font-size: 22px; font-weight: 650; }
.relay-page .page-head p { margin: 6px 0 0; color: var(--text-3); font-size: 12px; }
.relay-off { display: grid; justify-items: start; gap: 10px; }
.relay-off h3 { margin: 0; }
.relay-off p { margin: 0; line-height: 1.65; }
.relay-global h3 { margin: 0 0 8px; }
.rg-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
.rg-status-line { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.rg-tag { display: inline-flex; align-items: center; padding: 2px 8px; border-radius: 999px; font-size: 11px; border: 1px solid var(--border); color: var(--text-2); }
.rg-tag.on { color: var(--ok); border-color: color-mix(in srgb, var(--ok) 50%, transparent); }
.rg-tag.bad { color: var(--warn); border-color: color-mix(in srgb, var(--warn) 50%, transparent); }
.rg-urls { display: grid; gap: 4px; margin: 10px 0 4px; }
.rg-url { display: flex; align-items: center; gap: 10px; font-size: 12px; }
.rg-url code { color: var(--text); user-select: text; }
.rg-url .link-btn { margin-left: 0; }
.relay-global-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.2fr); gap: 18px; margin-top: 14px; }
.inline-line { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.port-input { width: 120px; }
.key-input { flex: 1; min-width: 220px; }
.relay-list-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; margin-bottom: 14px; }
.relay-list-head h3 { margin: 0 0 4px; }
.relay-list-head p { margin: 0; font-size: 12px; }
.relay-list-actions { display: flex; align-items: center; gap: 8px; flex: none; }
.relay-empty { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; min-height: 260px; text-align: center; color: var(--text-3); }
.relay-empty svg { color: var(--text-2); }
.relay-empty h2 { margin: 4px 0 0; font-size: 16px; color: var(--text); font-weight: 600; }
.relay-empty p { margin: 0 0 8px; font-size: 12px; }
.relay-cards { display: grid; gap: 12px; }
.relay-card { border: 1px solid var(--border-soft); border-radius: var(--radius-sm); background: var(--bg-panel); padding: 12px 14px; display: grid; gap: 10px; }
.rc-head { display: flex; align-items: center; gap: 10px; }
.rc-title { font-size: 13px; font-weight: 600; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rc-sub { font-size: 11px; margin-top: 2px; }
.rc-actions { display: flex; gap: 6px; flex: none; }
.rc-table { border: 1px solid var(--border-soft); border-radius: 6px; overflow: hidden; }
.rc-row { display: grid; grid-template-columns: minmax(0, 1fr) 24px minmax(0, 1fr); align-items: center; gap: 6px; padding: 6px 10px; font-size: 12px; }
.rc-row + .rc-row { border-top: 1px solid var(--border-soft); }
.rc-row-head { background: var(--bg-elev); color: var(--text-3); font-size: 11px; }
.rc-row code { overflow-wrap: anywhere; color: var(--text-2); }
.rc-row code.pub { color: var(--text); font-weight: 600; }
.rc-arrow { color: var(--text-3); text-align: center; }
.rc-meta { display: flex; flex-wrap: wrap; gap: 6px 14px; font-size: 11px; color: var(--text-3); }
.relay-form { display: grid; gap: 14px; }
.relay-form .field { display: flex; flex-direction: column; gap: 6px; }
.relay-form .field > span { font-size: 12px; color: var(--text-2); }
.map-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.map-head > span { font-size: 12px; color: var(--text-2); }
.map-row { display: grid; grid-template-columns: minmax(0, 1fr) 22px minmax(0, 1fr) 34px; align-items: center; gap: 6px; }
.map-arrow { text-align: center; color: var(--text-3); }
.map-del { height: 30px; padding: 0 8px; }
.relay-form-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 240px); gap: 18px; align-items: start; }
.switch-field { flex-direction: row !important; align-items: center; justify-content: space-between; gap: 14px !important; }
.switch-field > div { display: grid; gap: 4px; }
.switch-field .field-note { margin: 0; }
.relay-limits { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; }
.relay-limits .field { display: flex; flex-direction: column; gap: 6px; }
.relay-limits .field > span { font-size: 12px; color: var(--text-2); }
@media (max-width: 760px) {
  .relay-page { padding: 16px; }
  .relay-global-grid, .relay-form-grid { grid-template-columns: 1fr; }
  .map-row { grid-template-columns: 1fr; }
  .map-arrow { display: none; }
  .relay-limits { grid-template-columns: 1fr; }
}
</style>
