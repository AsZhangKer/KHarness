<script setup>
import { computed, onMounted, ref } from 'vue';
import { aiApi, settingsApi } from '../../../api';
import { toastErr } from '../../../utils/errText';
import KDropdown from '../../../ui/KDropdown.vue';

const models = ref([]);
const model = ref('');
const ready = ref(false);
const pending = ref(false);
const items = computed(() => [{ value: '', label: '未配置（由我确认）' }, ...models.value.map(row => ({
  value: String(row.id),
  label: `${row.display_name || row.model_id} · ${row.provider_name || '未分组'}`,
  keywords: row.model_id,
}))]);
const missing = computed(() => model.value && !items.value.some(item => item.value === model.value));
onMounted(async () => {
  try {
    const [settings, list] = await Promise.all([settingsApi.getAll(), aiApi.getModels()]);
    model.value = String(settings?.approval_model_row_id || '');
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
</script>

<template>
  <div class="review-config">
    <label class="review-label">
      <span>审批模型</span>
      <KDropdown aria-label="审批模型" :items="items" :model-value="model" :disabled="!ready || pending"
        :placeholder="missing ? '原审批模型不可用' : '未配置（由我确认）'" width="300px" searchable allow-empty @change="save" />
    </label>
    <p class="field-note">仅在本机工作区新建单个空目录时，可由模型裁决。此时会发送本轮指令的脱敏文本和目录名。</p>
    <p class="field-note">工作目录外访问、普通命令和其他需审批的工具可生成审核参考，仍由你确认。审核参考只发送操作摘要。</p>
    <p class="field-note">审批模型可否决明确要终止 KHarness 的命令。此项检查会发送符合脱敏规则的命令原文；未被否决的终止请求仍须逐次确认。KHarness 数据库请求只由你确认，不发送给审批模型。</p>
  </div>
</template>

<style scoped>
.review-config { display: grid; gap: 8px; }
.review-label { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
.review-config p { margin: 0; }
</style>
