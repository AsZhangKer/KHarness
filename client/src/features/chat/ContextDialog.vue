<template>
  <KModal :open="open" :title="shareOnly ? '导出脱敏 Markdown' : '会话导入与导出'" board="panel" tall code="CONTEXT.BOX" ghost="CTX" width="560px" ef-width="1280" @close="$emit('close')">
    <section class="blk" :aria-busy="busy">
      <h4><i class="fas fa-file-export" aria-hidden="true"></i> {{ shareOnly ? '分享副本' : '导出会话' }}</h4>
      <label v-if="!shareOnly" class="field">
        <span>导出格式</span>
        <KDropdown :items="FORMATS" v-model="fmt" :disabled="busy" block width="100%" />
      </label>
      <label v-if="!shareOnly" class="opt">
        <input v-model="raw" type="checkbox" class="k-check" :disabled="busy" @change="confirmRaw = false" />
        <span>原样导出（不脱敏）</span>
      </label>
      <p class="hint">
        {{ shareOnly ? '仅保留会话标题和消息正文，不附带工作目录、推理记录或工具轨迹。' : '会话副本包含已归档消息；JSON 支持重新导入，Markdown 用于阅读。' }}
        已知凭据与自定义规则的匹配项默认会被替换。分享前请复核正文中的敏感信息。
      </p>
      <div v-if="!shareOnly && raw" class="privacy-note" role="status">
        原样导出可能包含密钥、文件内容和本机路径，请勿直接分享。
        <label class="opt"><input v-model="confirmRaw" type="checkbox" class="k-check" :disabled="busy" /> 确认保留未经脱敏的内容</label>
      </div>
      <div class="act">
        <button class="k-btn primary sm" type="button" :disabled="busy || (!shareOnly && raw && !confirmRaw)" @click="doExport">
          <i class="fas fa-download" aria-hidden="true"></i> {{ exporting ? '正在生成…' : '下载文件' }}
        </button>
        <span v-if="exportInfo" class="muted" role="status">{{ exportInfo }}</span>
      </div>
    </section>

    <hr v-if="!shareOnly" class="sep" />

    <section v-if="!shareOnly" class="blk">
      <h4><i class="fas fa-file-import"></i> 导入上下文</h4>
      <div class="act">
        <button class="k-btn sm" type="button" :disabled="busy" @click="pickFile">
          <i class="fas fa-folder-open" aria-hidden="true"></i> 选择 JSON 文件
        </button>
        <input ref="fileEl" type="file" accept="application/json,.json" class="hide" @change="onFile" />
      </div>
      <div v-if="preview" class="prev">
        <div class="row"><span class="k">文件</span><span class="v ellip" :title="preview.name">{{ preview.name }}</span></div>
        <div class="row"><span class="k">会话标题</span><span class="v">{{ preview.title }}</span></div>
        <div class="row"><span class="k">消息</span><span class="v">{{ preview.messages }} 条（用户 {{ preview.user }} / AI {{ preview.assistant }}）</span></div>
        <div class="row"><span class="k">工具轨迹</span><span class="v">{{ preview.withSteps }} 条消息带轨迹</span></div>
        <div class="row"><span class="k">原工作目录</span><span class="v ellip" :title="preview.cwd">{{ preview.cwd || '（无）' }}</span></div>
        <div class="row"><span class="k">隐私标记</span><span class="v">{{ preview.redacted ? '标记为已脱敏' : '未标记脱敏' }} · {{ preview.size }}</span></div>
      </div>
      <p v-if="preview && !preview.ok" class="err"><i class="fas fa-triangle-exclamation"></i> {{ preview.error }}</p>
      <p v-else class="hint">导入会新建会话，不覆盖现有记录。新会话采用严格审批，不继承源会话的授权。</p>
      <div class="act">
        <button class="k-btn primary sm" type="button" :disabled="busy || !preview || !preview.ok" @click="doImport">
          <i class="fas fa-upload"></i> 导入为新会话
        </button>
      </div>
    </section>
    <template #footer>
      <KButton variant="ghost" size="sm" @click="$emit('close')">关闭</KButton>
    </template>
  </KModal>
</template>

<script setup>
import { onBeforeUnmount, ref, watch } from 'vue';
import { aiApi } from '../../api';
import { toast } from '../../stores/toast';
import KModal from '../../ui/KModal.vue';
import KButton from '../../ui/KButton.vue';
import KDropdown from '../../ui/KDropdown.vue';
import { downloadContext } from './contextDownload';

const props = defineProps({
  open: { type: Boolean, default: false },
  shareOnly: Boolean,
  chatId: { type: Number, default: 0 },
});
const emit = defineEmits(['close', 'imported']);

const FORMATS = [
  { value: 'json', label: 'JSON（可重新导入）' },
  { value: 'md', label: 'Markdown（阅读副本）' },
];
const fmt = ref('json');
const raw = ref(false);
const confirmRaw = ref(false);
const busy = ref(false);
const exporting = ref(false);
const exportInfo = ref('');
const preview = ref(null);
const fileEl = ref(null);
// 解析出来的原文，导入时整份回传
let parsed = null;

// 会话、导出模式或弹窗生命周期改变后，旧请求不能触发下载或覆盖预览。
let generation = 0;
let fileGeneration = 0;
watch(() => [props.open, props.chatId, props.shareOnly], () => {
  generation++;
  fileGeneration++;
  fmt.value = 'json';
  raw.value = false;
  confirmRaw.value = false;
  exportInfo.value = '';
  preview.value = null;
  parsed = null;
}, { flush: 'sync' });
onBeforeUnmount(() => { generation++; fileGeneration++; });

async function doExport() {
  if (busy.value || !props.open) return;
  if (!props.chatId) return toast('请先选择会话', 'warn');
  const shareOnly = props.shareOnly;
  const unredacted = !shareOnly && raw.value;
  if (unredacted && !confirmRaw.value) return;
  const format = shareOnly ? 'md' : fmt.value;
  const seq = generation;
  const id = props.chatId;
  busy.value = true;
  exporting.value = true;
  exportInfo.value = '';
  confirmRaw.value = false;
  try {
    const ctx = await aiApi.exportContext(id, unredacted, shareOnly);
    if (!props.open || seq !== generation) return;
    if (!ctx || !Array.isArray(ctx.messages) || (!unredacted && ctx.redacted !== true)) {
      toast('服务端未返回确认已脱敏的导出数据，未生成文件。', 'error');
      return;
    }
    try {
      downloadContext(ctx, format, { shareOnly });
    } catch {
      toast('无法生成下载文件。', 'error');
      return;
    }
    exportInfo.value = '已生成 ' + ctx.messages.length + ' 条消息的' + (unredacted ? '原样' : '脱敏') + '副本';
    toast('已发起下载', 'success');
  } catch (e) {
    // 请求失败由接口统一提示。
  } finally {
    busy.value = false;
    exporting.value = false;
  }
}

function pickFile() {
  fileEl.value?.click();
}

// 前端先按后端同口径校验一遍，好把问题写在「预览」里而不是等报错
async function onFile(ev) {
  const f = ev.target?.files?.[0];
  if (!f || busy.value || !props.open || props.shareOnly) return;
  ev.target.value = '';
  const seq = ++fileGeneration;
  preview.value = null;
  parsed = null;
  if (f.size > 20 * 1024 * 1024) return toast('文件超过 20 MB 导入上限。', 'warn');
  let text = '';
  try {
    text = await f.text();
  } catch (e) {
    if (seq === fileGeneration) toast('文件读取失败。', 'error');
    return;
  }
  if (seq !== fileGeneration || !props.open) return;
  let obj = null;
  try {
    obj = JSON.parse(text);
  } catch (e) {
    return toast('不是合法的 JSON 文件', 'error');
  }
  const msgs = Array.isArray(obj?.messages) ? obj.messages : [];
  const okKind = obj?.kind === 'kharness.context';
  const bytes = f.size;
  preview.value = {
    name: f.name,
    ok: okKind && msgs.length > 0,
    error: !okKind
      ? '这个文件不是 KHarness 的上下文导出（缺少 kind: kharness.context 标识）'
      : !msgs.length
        ? '文件里没有消息'
        : '',
    title: obj?.chat?.title || '（无标题）',
    messages: msgs.length,
    user: msgs.filter((m) => m?.role === 'user').length,
    assistant: msgs.filter((m) => m?.role === 'assistant').length,
    withSteps: msgs.filter((m) => Array.isArray(m?.steps) && m.steps.length).length,
    cwd: obj?.chat?.cwd || '',
    redacted: obj?.redacted === true,
    size: bytes > 1048576 ? (bytes / 1048576).toFixed(2) + ' MB' : Math.round(bytes / 1024) + ' KB',
  };
  parsed = obj;
}

async function doImport() {
  if (!parsed || !preview.value?.ok || busy.value || !props.open || props.shareOnly) return;
  const seq = generation;
  busy.value = true;
  try {
    const res = await aiApi.importContext(parsed);
    const data = res?.data || {};
    // 失败详情（模型降级、项目没匹配上）都在 message 里，直接照播
    toast(res?.message || '导入完成', 'success');
    if (seq === generation && props.open) {
      emit('imported', data);
      emit('close');
    }
  } catch (e) {
    // 拦截器已经弹过一次错误提示，这里只收尾
  } finally {
    busy.value = false;
  }
}
</script>

<style scoped>
.blk h4 {
  margin: 0 0 10px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
  display: flex;
  align-items: center;
  gap: 8px;
}
.sep {
  border: 0;
  border-top: 1px solid var(--border-soft);
  margin: 16px 0;
}
.opt {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--text-2);
  margin-top: 10px;
  cursor: pointer;
}
.hint {
  margin: 8px 0 0;
  font-size: 11.5px;
  line-height: 1.65;
  color: var(--text-3);
}
.privacy-note {
  margin-top: 10px;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-inline-start: 3px solid var(--danger);
  border-radius: var(--radius-sm);
  color: var(--text-2);
  font-size: 12px;
  line-height: 1.5;
}
.act {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 10px;
}
.hide {
  display: none;
}
.prev {
  margin-top: 10px;
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-sm);
  background: var(--bg-panel);
  padding: 6px 12px;
}
.row {
  display: flex;
  gap: 10px;
  padding: 5px 0;
  font-size: 12px;
  border-bottom: 1px solid var(--border-soft);
}
.row:last-child {
  border-bottom: 0;
}
.k {
  flex: 0 0 82px;
  color: var(--text-3);
}
.v {
  flex: 1;
  min-width: 0;
  color: var(--text);
}
.ellip {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.err {
  margin: 8px 0 0;
  font-size: 12px;
  color: var(--danger);
}
.muted {
  font-size: 12px;
  color: var(--text-3);
}
</style>
