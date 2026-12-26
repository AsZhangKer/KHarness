<script setup>
import { computed, onMounted, ref } from 'vue';
import { aiApi, settingsApi } from '../../../api';
import { toastErr } from '../../../utils/errText';
import KDropdown from '../../../ui/KDropdown.vue';

const models = ref([]);
const model = ref('');
const autoLevel = ref('default');
const ready = ref(false);
const pending = ref(false);
const promptLimit = 4000;
const savedPrompt = ref('');
const promptDraft = ref('');
const promptStatus = ref('');
const promptDirty = computed(() => promptDraft.value.trim() !== savedPrompt.value);
const items = computed(() => [{ value: '', label: '未配置（由我确认）' }, ...models.value.map(row => ({
  value: String(row.id),
  label: `${row.display_name || row.model_id} · ${row.provider_name || '未分组'}`,
  keywords: row.model_id,
}))]);
const levelItems = [
  { value: 'strict', label: '严格自动审批' },
  { value: 'default', label: '普通自动审批' },
  { value: 'exempt', label: '宽松自动审批' },
  { value: 'fullsend', label: '自动免除审批', danger: true },
];
const levelHelp = {
  strict: '按严格审批的范围自动裁决：修改文件、执行命令等操作交给审批模型判断。',
  default: '按默认审批的范围自动裁决：工作目录外访问、敏感目标和危险命令交给审批模型判断。',
  exempt: '按宽松审批的范围自动裁决：普通操作直接放行，高权限操作交给审批模型判断。',
  fullsend: '按免除审批的范围自动裁决；数据库只读查询和终止进程请求也交由审批模型判断。',
};
const missing = computed(() => model.value && !items.value.some(item => item.value === model.value));
onMounted(async () => {
  try {
    const [settings, list] = await Promise.all([settingsApi.getAll(), aiApi.getModels()]);
    model.value = String(settings?.approval_model_row_id || '');
    savedPrompt.value = promptDraft.value = String(settings?.approval_review_prompt || '');
    autoLevel.value = ['strict', 'default', 'exempt', 'fullsend'].includes(settings?.approval_auto_level)
      ? settings.approval_auto_level : 'default';
    models.value = Array.isArray(list) ? list.filter(row => !row.disabled) : [];
    ready.value = true;
  } catch (err) { toastErr(err, '审批模型设置读取失败'); }
});
async function save(id) {
  if (pending.value) return;
  pending.value = true;
  try {
    await settingsApi.update({ approval_model_row_id: id });
    model.value = id;
  } catch (err) { toastErr(err, '审批模型设置保存失败'); }
  finally { pending.value = false; }
}
async function saveLevel(level) {
  if (pending.value) return;
  pending.value = true;
  try {
    await settingsApi.update({ approval_auto_level: level });
    autoLevel.value = level;
  } catch (err) { toastErr(err, '自动审批权限等级保存失败'); }
  finally { pending.value = false; }
}
async function savePrompt() {
  if (!ready.value || pending.value || !promptDirty.value) return;
  const text = promptDraft.value.trim();
  pending.value = true;
  promptStatus.value = '';
  try {
    await settingsApi.update({ approval_review_prompt: text });
    savedPrompt.value = promptDraft.value = text;
    promptStatus.value = text ? '已保存' : '已恢复默认';
  } catch (err) { toastErr(err, '审批系统提示词保存失败'); }
  finally { pending.value = false; }
}
function resetPrompt() {
  promptDraft.value = '';
  return savePrompt();
}
</script>

<template>
  <div class="review-config">
    <label class="review-label">
      <span>审批模型</span>
      <KDropdown aria-label="审批模型" :items="items" :model-value="model" :disabled="!ready || pending"
        :placeholder="missing ? '原审批模型不可用' : '未配置（由我确认）'" width="300px" searchable allow-empty @change="save" />
    </label>
    <label class="review-label">
      <span>自动审批权限等级</span>
      <KDropdown aria-label="自动审批权限等级" :items="levelItems" :model-value="autoLevel" :disabled="!ready || pending"
        width="300px" @change="saveLevel" />
    </label>
    <p class="field-note">仅在审批模式为「自动审批」时生效；审批模式本身仍只显示严格审批、默认审批、宽松审批、免除审批和自动审批。</p>
    <p class="field-note">{{ levelHelp[autoLevel] }}</p>
    <p class="field-note">需要审批模型裁决时会发送本轮用户指令的脱敏文本和本次操作参数；模型拒绝则不执行，结论不明确或未配置模型时仍由你确认。</p>
    <p class="field-note">「自动免除审批」下，数据库只读查询和终止进程请求也交给审批模型裁决；明确要终止 KHarness 自身的命令仍由静态规则直接拒绝。</p>
    <form class="review-prompt" @submit.prevent="savePrompt">
      <label class="review-prompt-label">
        <span>系统提示词编辑器</span>
        <textarea v-model="promptDraft" class="k-input" rows="5" :maxlength="promptLimit"
          :disabled="!ready || pending" spellcheck="false" placeholder="留空使用默认规则。例：凡涉及删除文件，一律交给我确认。"
          @input="promptStatus = ''" />
      </label>
      <p class="field-note">这里只编辑发给自动审批模型的补充规则，不会改动审批档位、固定安全规则或人工确认回退。</p>
      <div class="review-prompt-actions">
        <small>{{ promptDraft.length }} / {{ promptLimit }}</small>
        <span role="status">{{ promptStatus }}</span>
        <button class="k-btn" type="button" :disabled="!ready || pending || (!savedPrompt && !promptDraft)" @click="resetPrompt">恢复默认</button>
        <button class="k-btn primary" type="submit" :disabled="!ready || pending || !promptDirty">保存提示词</button>
      </div>
    </form>
  </div>
</template>

<style scoped>
.review-config { display: grid; gap: 8px; }
.review-label { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
.review-config p { margin: 0; }
.review-prompt { display: grid; min-width: 0; gap: 8px; margin-top: 8px; padding-top: 16px; border-top: 1px solid var(--border-soft, var(--border)); }
.review-prompt-label { display: grid; min-width: 0; gap: 8px; }
.review-prompt textarea { box-sizing: border-box; width: 100%; resize: vertical; }
.review-prompt-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.review-prompt-actions small { font-variant-numeric: tabular-nums; color: var(--text-3); }
.review-prompt-actions [role='status'] { margin-inline-end: auto; color: var(--text-2); }
</style>
