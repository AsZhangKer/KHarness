<template>
  <div class="page sched-page">
    <header class="sched-head">
      <div>
        <h1>定时任务</h1>
        <p>按设定时间自动运行任务，结果会保存在新会话或指定会话中。</p>
      </div>
      <div class="sched-tools">
        <label class="sched-search">
          <i class="fas fa-magnifying-glass" aria-hidden="true"></i>
          <input v-model="query" class="k-input" type="search" placeholder="搜索" />
        </label>
        <button class="k-btn primary" type="button" @click="openCreate">
          <i class="fas fa-plus" aria-hidden="true"></i> 添加
        </button>
      </div>
    </header>

    <div v-if="loading && !tasks.length" class="sched-empty muted">正在读取定时任务…</div>
    <div v-else-if="!tasks.length" class="sched-empty">
      <svg viewBox="0 0 64 64" width="52" height="52" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <rect x="12" y="15" width="40" height="37" rx="7" />
        <path d="M21 9v10M43 9v10M12 27h40" />
        <path d="m24 41 6 6 11-12" />
      </svg>
      <h2>安排任务</h2>
      <p>设置时间和提示词后，KHarness 会按时运行并保存结果。</p>
      <button class="k-btn primary" type="button" @click="openCreate">新建任务</button>
    </div>
    <div v-else-if="!filtered.length" class="sched-empty muted">没有匹配「{{ query.trim() }}」的定时任务</div>
    <div v-else class="sched-grid">
      <article v-for="task in filtered" :key="task.id" class="sched-card" :class="{ off: !task.enabled }">
        <div class="sc-head">
          <div class="sc-title" :title="task.name || task.prompt">{{ task.name || firstLine(task.prompt) }}</div>
          <button
            type="button"
            class="k-switch"
            :class="{ on: task.enabled }"
            :aria-label="task.enabled ? '停用定时任务' : '启用定时任务'"
            :title="task.enabled ? '停用' : '启用'"
            @click="toggleEnabled(task)"
          ></button>
        </div>
        <p class="sc-prompt">{{ task.prompt }}</p>
        <div class="sc-meta">
          <span><i class="fas fa-calendar-check" aria-hidden="true"></i> {{ task.schedule_desc || scheduleText(task) }}</span>
          <span><i class="fas fa-cube" aria-hidden="true"></i> {{ task.model_name || '未选模型' }}</span>
          <span>强度 {{ thinkLabel(task.thinking_level) }}</span>
          <span>{{ execLabel(task) }}</span>
          <span><i class="fas fa-folder" aria-hidden="true"></i> {{ workspaceLabel(task) }}</span>
        </div>
        <div class="sc-status">
          <span>下次：{{ fmtNext(task.enabled ? task.next_run_at : null) }}</span>
          <span v-if="task.last_run_at">上次：{{ fmtDbTime(task.last_run_at) }} · {{ task.last_status === 'ok' ? '成功' : task.last_status === 'error' ? '失败' : task.last_status }}</span>
          <span v-else>尚未运行</span>
        </div>
        <p v-if="task.last_error" class="sc-err">{{ task.last_error }}</p>
        <div class="sc-actions">
          <button class="k-btn sm" type="button" :disabled="runningId === task.id" @click="runNow(task)">
            {{ runningId === task.id ? '运行中…' : '立即运行' }}
          </button>
          <button class="k-btn sm" type="button" @click="openEdit(task)">编辑</button>
          <button class="k-btn sm danger" type="button" @click="removeTask(task)">删除</button>
        </div>
      </article>
    </div>

    <KModal :open="modalOpen" :title="form.id ? '编辑定时任务' : '设置定时任务'" width="700px" tall fit-viewport @close="modalOpen = false">
      <div class="sched-form">
        <label class="field">
          <span>任务名称</span>
          <input v-model="form.name" class="k-input" placeholder="例如：每日资讯汇总" />
        </label>
        <label class="field">
          <span>提示词</span>
          <textarea
            v-model="form.prompt"
            class="k-input sched-desc"
            rows="5"
            placeholder="说明任务内容和预期结果&#10;例如：汇总阅读清单中的新文章，并附原文链接"
            aria-label="提示词"
          ></textarea>
        </label>

        <div class="sched-group">
          <div class="sched-row">
            <span>执行位置</span>
            <KDropdown v-model="form.exec_mode" :items="execModeItems" width="220px" @change="onExecModeChange" />
          </div>
          <div class="sched-row" :class="{ 'is-disabled': form.exec_mode === 'existing' }">
            <span>关联工作区</span>
            <KDropdown
              v-model="form.project_id"
              :items="workspaceItems"
              :disabled="form.exec_mode === 'existing'"
              width="320px"
              searchable
              search-placeholder="搜索工作区名称或路径"
              stacked-hints
              allow-empty
              aria-label="关联工作区"
              placeholder="默认工作区"
            />
          </div>
          <template v-if="form.exec_mode === 'existing'">
            <div class="sched-row">
              <span>执行器会话</span>
              <KDropdown
                v-model="form.target_chat_id"
                :items="chatItems"
                width="360px"
                searchable
                placeholder="选择已有会话"
                @change="onTargetChatChange"
              />
            </div>
            <p class="field-note sched-chat-note" :class="{ 'warn-text': !selectedChat }">{{ chatNote }}</p>
          </template>
        </div>

        <div class="sched-sub-title">运行时间</div>
        <div class="sched-group">
          <div class="sched-row">
            <span>重复</span>
            <KDropdown v-model="form.schedule_type" :items="repeatItems" width="220px" />
          </div>
          <div v-if="form.schedule_type === 'weekly'" class="sched-row">
            <span>星期</span>
            <KDropdown v-model="form.weekday" :items="weekdayItems" width="160px" />
          </div>
          <template v-if="form.schedule_type === 'custom'">
            <div class="sched-row">
              <span>自定义周期</span>
              <KDropdown v-model="form.custom_mode" :items="customModeItems" width="220px" />
            </div>
            <div v-if="form.custom_mode === 'weekly'" class="sched-row sched-row-col">
              <span>每周执行的星期（可多选）</span>
              <div class="day-chips">
                <button
                  v-for="w in weekdayOptions"
                  :key="w.value"
                  type="button"
                  class="day-chip"
                  :class="{ on: form.weekdays.includes(w.value) }"
                  :aria-pressed="form.weekdays.includes(w.value)"
                  @click="toggleWeekday(w.value)"
                >{{ w.label }}</button>
              </div>
            </div>
            <div v-else class="sched-row sched-row-col">
              <span>每月执行的日期（可多选）</span>
              <div class="day-chips month-chips">
                <button
                  v-for="d in 31"
                  :key="d"
                  type="button"
                  class="day-chip day-num"
                  :class="{ on: form.month_days.includes(d) }"
                  :aria-pressed="form.month_days.includes(d)"
                  @click="toggleMonthDay(d)"
                >{{ d }}</button>
              </div>
              <p class="field-note">选中的日期在当月不存在时会跳过（例如 31 日只在有 31 号的月份执行）。</p>
            </div>
          </template>
          <template v-if="form.schedule_type === 'once'">
            <div class="sched-row">
              <span>日期</span>
              <input v-model="form.run_date" class="k-input date-input" type="date" aria-label="执行日期" />
            </div>
          </template>
          <template v-if="form.schedule_type === 'rrule'">
            <div class="sched-row sched-row-col">
              <span>自定义规则（DTSTART + RRULE）</span>
              <textarea
                v-model="form.rrule"
                class="k-input mono rrule-input"
                rows="4"
                spellcheck="false"
                aria-label="自定义 RRULE 规则"
                placeholder="DTSTART;TZID=Asia/Shanghai:20261218T230600&#10;RRULE:FREQ=DAILY;COUNT=1"
              ></textarea>
              <p class="field-note">支持 FREQ=DAILY / WEEKLY / MONTHLY，可配 INTERVAL、COUNT、UNTIL、BYDAY、BYMONTHDAY。</p>
            </div>
          </template>
          <div v-if="form.schedule_type !== 'rrule'" class="sched-row sched-time-row">
            <span>时间</span>
            <div class="time-ctl">
              <input
                v-model="form.time_of_day"
                class="k-input mono time-input"
                type="text"
                inputmode="numeric"
                maxlength="8"
                placeholder="HH:MM 或 HH:MM:SS"
                aria-label="时间（HH:MM 或 HH:MM:SS）"
                @blur="normalizeTime"
              />
              <KDropdown
                :items="timeItems"
                :model-value="validTime(form.time_of_day) && form.time_of_day.length <= 5 ? form.time_of_day : ''"
                width="96px"
                placeholder="选择"
                @update:model-value="form.time_of_day = $event"
              />
            </div>
          </div>
          <div v-if="form.schedule_type !== 'rrule' && timeError" class="sched-inline-err">{{ timeError }}</div>
          <div class="sched-row">
            <span>时区</span>
            <span class="sched-tz">{{ tzSystemLabel }}</span>
          </div>
        </div>

        <button type="button" class="sched-adv-toggle" :aria-expanded="advancedOpen" @click="advancedOpen = !advancedOpen">
          <span>高级</span>
          <i class="fas" :class="advancedOpen ? 'fa-chevron-up' : 'fa-chevron-down'" aria-hidden="true"></i>
        </button>

        <div v-show="advancedOpen" class="sched-group sched-advanced">
          <div class="sched-row">
            <span>通知</span>
            <KDropdown v-model="form.notify" :items="notifyItems" width="170px" />
          </div>
          <div class="sched-row" :class="{ 'is-disabled': form.exec_mode === 'existing' }">
            <span>模型</span>
            <KDropdown v-model="form.model_id" :items="modelItems" :disabled="form.exec_mode === 'existing'" width="220px" searchable placeholder="选择模型" />
          </div>
          <div class="sched-row" :class="{ 'is-disabled': form.exec_mode === 'existing' }">
            <span>强度</span>
            <KDropdown v-model="form.thinking_level" :items="thinkItems" :disabled="form.exec_mode === 'existing'" width="150px" />
          </div>
        </div>
        <p v-if="form.exec_mode !== 'existing' && !modelItems.length" class="field-note warn-text">还没有可用模型，请先在「模型」页启用一个模型。</p>
      </div>
      <template #footer>
        <button class="k-btn sm ghost" type="button" @click="modalOpen = false">取消</button>
        <button class="k-btn sm primary" type="button" :disabled="!canSave || saving" @click="saveTask">
          {{ saving ? '保存中…' : (form.id ? '保存' : '创建') }}
        </button>
      </template>
    </KModal>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { aiApi } from '../../api';
import { toast } from '../../stores/toast';
import { toastErr } from '../../utils/errText';
import { confirmDialog } from '../../stores/confirm';
import KModal from '../../ui/KModal.vue';
import KDropdown from '../../ui/KDropdown.vue';

const tasks = ref([]);
const models = ref([]);
const chats = ref([]);
const projects = ref([]);
const remoteHosts = ref([]);
const loading = ref(false);
const query = ref('');
const modalOpen = ref(false);
const saving = ref(false);
const runningId = ref(null);
const advancedOpen = ref(true);

const form = reactive({
  id: 0,
  name: '',
  prompt: '',
  schedule_type: 'daily',
  time_of_day: '09:00',
  weekday: 1,
  custom_mode: 'weekly',
  weekdays: [1],
  month_days: [1],
  run_date: '',
  rrule: '',
  timezone: '',
  exec_mode: 'new_reuse',
  project_id: '',
  target_chat_id: '',
  model_id: '',
  thinking_level: 'medium',
  notify: 'important',
  enabled: true,
});

const repeatItems = [
  { value: 'daily', label: '每天' },
  { value: 'weekdays', label: '工作日' },
  { value: 'weekly', label: '每周' },
  { value: 'custom', label: '自定义（按周/按月）' },
  { value: 'once', label: '仅一次' },
  { value: 'rrule', label: '自定义规则（RRULE）' },
];
const execModeItems = [
  { value: 'new_reuse', label: '新建会话并复用' },
  { value: 'new_each', label: '每次新建会话' },
  { value: 'existing', label: '使用已有会话' },
];
const customModeItems = [
  { value: 'weekly', label: '按周（选择星期）' },
  { value: 'monthly', label: '按月（选择日期）' },
];
const weekdayItems = [
  { value: 1, label: '周一' }, { value: 2, label: '周二' }, { value: 3, label: '周三' },
  { value: 4, label: '周四' }, { value: 5, label: '周五' }, { value: 6, label: '周六' },
  { value: 0, label: '周日' },
];
const weekdayOptions = [
  { value: 1, label: '周一' }, { value: 2, label: '周二' }, { value: 3, label: '周三' },
  { value: 4, label: '周四' }, { value: 5, label: '周五' }, { value: 6, label: '周六' },
  { value: 0, label: '周日' },
];
const weekdayLabelOf = (v) => weekdayOptions.find((w) => w.value === Number(v))?.label || '周一';
const thinkItems = [
  { value: 'minimal', label: '极低' },
  { value: 'low', label: '低' },
  { value: 'medium', label: '中' },
  { value: 'high', label: '高' },
  { value: 'xhigh', label: '极高' },
  { value: 'auto', label: '自动' },
];
const notifyItems = [
  { value: 'important', label: '重要更新' },
  { value: 'always', label: '每次运行' },
  { value: 'fail', label: '仅失败' },
  { value: 'none', label: '不通知' },
];

const tzId = (() => {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch (e) { return 'UTC'; }
})();
const tzSystemLabel = computed(() => {
  try {
    const parts = new Intl.DateTimeFormat('zh-CN', { timeZoneName: 'shortOffset' }).formatToParts(new Date());
    const off = parts.find((p) => p.type === 'timeZoneName')?.value || '';
    return `${off} · ${tzId}（系统）`.trim();
  } catch (e) { return `${tzId}（系统）`; }
});

const timeItems = computed(() => {
  const out = [];
  for (let h = 0; h < 24; h++) for (let m = 0; m < 60; m += 30) out.push(`${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`);
  const cur = String(form.time_of_day || '').trim();
  if (validTime(cur) && !out.includes(cur)) out.push(cur);
  out.sort();
  return out.map((t) => ({ value: t, label: t }));
});
const modelItems = computed(() => models.value.map((m) => ({
  value: String(m.id),
  label: m.display_name || m.model_id || String(m.id),
  hint: m.disabled ? '已停用' : '',
  disabled: !!m.disabled,
})));
function remoteHostOf(id) {
  const rid = Number(id) || 0;
  if (!rid) return null;
  return remoteHosts.value.find((h) => Number(h.id) === rid) || null;
}
function remoteHostText(id) {
  const h = remoteHostOf(id);
  if (h) return `${h.name || ('远程连接 #' + h.id)}（${h.username || 'root'}@${h.host}${h.port ? ':' + h.port : ''}）`;
  return id ? `远程连接 #${id}（已不存在）` : '';
}
const workspaceItems = computed(() => {
  const list = [{ value: '', label: '默认工作区', hint: '本机自由会话默认目录' }];
  for (const p of projects.value.filter((x) => !Number(x.remote_id))) {
    list.push({ value: String(p.id), label: p.name || `项目 #${p.id}`, hint: p.root_path || '' });
  }
  const remoteProjects = projects.value.filter((x) => Number(x.remote_id));
  if (remoteProjects.length) {
    list.push({ sep: true });
    for (const p of remoteProjects) {
      const h = remoteHostOf(p.remote_id);
      list.push({
        value: String(p.id),
        label: `远程「${h?.name || ('连接 #' + p.remote_id)}」· ${p.name || ('项目 #' + p.id)}`,
        hint: `${h ? `${h.username || 'root'}@${h.host}${h.port ? ':' + h.port : ''}` : '远程连接'} · ${p.root_path || ''}`,
      });
    }
  }
  return list;
});

function validTime(v) { return /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/.test(String(v || '').trim()); }
function validDateStr(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v || '').trim());
  if (!m) return false;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const dt = new Date(y, mo - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d;
}
const timeError = computed(() => (form.schedule_type === 'rrule' || validTime(form.time_of_day) ? '' : '时间格式需为 HH:MM 或 HH:MM:SS（如 09:30）'));

function parseList(raw) {
  const arr = Array.isArray(raw) ? raw : String(raw ?? '').split(/[,，\s]+/);
  return arr.map((x) => Number(x)).filter((n) => Number.isInteger(n));
}

const chatItems = computed(() => {
  const items = [];
  let lastGroup = null;
  for (const c of chats.value) {
    const remoteId = Number(c.effective_remote_id || c.remote_id || c.project_remote_id || 0);
    const group = remoteId ? `remote:${remoteId}:${c.project_id || 'free'}` : (c.project_id ? `p:${c.project_id}` : 'free');
    if (lastGroup !== null && group !== lastGroup) items.push({ sep: true });
    lastGroup = group;
    const hostMissing = !!remoteId && !c.remote_host_name && !c.remote_host;
    const usable = !!c.model_row_id && !!c.model_name && Number(c.model_disabled) !== 1 && !hostMissing;
    const remoteScope = remoteId
      ? `远程「${c.remote_host_name || ('连接 #' + remoteId)}」${c.project_id ? ` · 项目「${c.project_name || '未命名'}」` : ' · 自由会话'}`
      : (c.project_id ? `项目「${c.project_name || '未命名'}」` : '自由会话');
    const title = c.title || `会话 #${c.id}`;
    const hostHint = remoteId && c.remote_host ? ` · ${c.remote_host}${c.remote_port ? ':' + c.remote_port : ''}` : '';
    const statusHint = hostMissing ? ' · 远程连接已不存在' : (c.model_name ? (usable ? '' : ' · 模型已停用') : '未绑定模型');
    items.push({
      value: String(c.id),
      label: `${remoteScope} · ${title}`,
      hint: `${c.model_name || '未绑定模型'}${statusHint}${hostHint}`,
      disabled: !usable,
    });
  }
  return items;
});
const selectedChat = computed(() => {
  const id = String(form.target_chat_id || '');
  if (!id) return null;
  return chats.value.find((c) => String(c.id) === id) || null;
});
const chatNote = computed(() => {
  if (!form.target_chat_id) return '执行位置为「使用已有会话」时，必须选择一个已有会话作为执行器。';
  const c = selectedChat.value;
  if (!c) return '所选执行器会话已不存在，请重新选择。';
  if (!c.model_row_id || !c.model_name) return '该会话未绑定模型，请先在该会话里选择模型。';
  if (Number(c.model_disabled) === 1) return '该会话使用的模型已停用，请先在会话中换一个模型。';
  const remoteId = Number(c.effective_remote_id || c.remote_id || c.project_remote_id || 0);
  const remoteNote = remoteId ? `；将在${remoteHostText(remoteId)}上通过 SSH 远程执行` : '';
  return `执行时沿用该会话的模型：${c.model_name}，强度：${thinkLabel(c.thinking_level)}；关联工作区跟随该会话${remoteNote}。`;
});

function defaultDateStr() {
  const d = new Date(Date.now() + 24 * 3600 * 1000);
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function defaultRrule() {
  const d = new Date(Date.now() + 30 * 60000);
  const p = (x) => String(x).padStart(2, '0');
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}T${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  return `DTSTART;TZID=${tzId}:${stamp}\nRRULE:FREQ=DAILY;COUNT=1`;
}

watch(() => form.schedule_type, (v) => {
  if (v === 'once' && !form.run_date) form.run_date = defaultDateStr();
  if (v === 'rrule' && !String(form.rrule || '').trim()) form.rrule = defaultRrule();
});

const canSave = computed(() => {
  if (!form.prompt.trim()) return false;
  if (form.schedule_type !== 'rrule' && timeError.value) return false;
  if (form.schedule_type === 'once' && !validDateStr(form.run_date)) return false;
  if (form.schedule_type === 'rrule' && !String(form.rrule || '').trim()) return false;
  if (form.schedule_type === 'custom') {
    if (form.custom_mode === 'weekly' && !form.weekdays.length) return false;
    if (form.custom_mode === 'monthly' && !form.month_days.length) return false;
  }
  if (form.exec_mode === 'existing') {
    const c = selectedChat.value;
    return !!(form.target_chat_id && c && c.model_row_id && c.model_name && Number(c.model_disabled) !== 1);
  }
  return !!form.model_id;
});

const filtered = computed(() => {
  const q = query.value.trim().toLowerCase();
  if (!q) return tasks.value;
  return tasks.value.filter((t) => `${t.name || ''} ${t.prompt || ''} ${t.model_name || ''} ${t.schedule_desc || scheduleText(t)} ${execLabel(t)} ${workspaceLabel(t)} ${t.remote_host_name || ''}`.toLowerCase().includes(q));
});

function thinkLabel(v) { return { low: '低', medium: '中', high: '高', minimal: '极低', xhigh: '极高', auto: '自动' }[v] || v || '中'; }
function firstLine(s) {
  const line = String(s || '').split(/\r?\n/).find((x) => x.trim()) || '未命名任务';
  return line.length > 38 ? `${line.slice(0, 38)}…` : line;
}
function execLabel(t) {
  const mode = t.exec_mode || (Number(t.new_chat) === 0 ? 'existing' : 'new_each');
  if (mode === 'new_reuse') return '新建会话并复用';
  if (mode === 'new_each') return '每次新建会话';
  if (!t.target_chat_title) return '使用已有会话（未指定）';
  const rn = t.remote_host_name ? `远程「${t.remote_host_name}」` : '';
  const scope = t.target_project_name ? `${rn ? rn + ' · ' : ''}项目「${t.target_project_name}」` : (rn || '自由会话');
  return `使用会话 · ${scope} · ${t.target_chat_title}`;
}
function workspaceLabel(t) {
  const p = t.project_name || '默认工作区';
  return t.remote_host_name ? `远程「${t.remote_host_name}」· ${p}` : p;
}
function scheduleText(t) {
  const time = String(t.time_of_day || '');
  if (t.schedule_type === 'once') return `${t.run_date || '未定日期'} ${time}（仅一次）`;
  if (t.schedule_type === 'rrule') return '自定义规则（RRULE）';
  if (t.schedule_type === 'weekdays') return `工作日 ${time}`;
  if (t.schedule_type === 'weekly') return `每周${weekdayLabelOf(t.weekday ?? 1).replace('周', '')} ${time}`;
  if (t.schedule_type === 'custom') {
    if (String(t.custom_mode || 'weekly') === 'monthly') {
      const days = parseList(t.month_days);
      return `每月${days.length ? ' ' + days.join('、') + ' 日' : ''} ${time}`;
    }
    const set = new Set(parseList(t.weekdays));
    const names = weekdayOptions.map((w) => w.value).filter((v) => set.has(v)).map((v) => weekdayLabelOf(v).replace('周', ''));
    return `每周${names.length ? names.join('、') : ''} ${time}`;
  }
  return `每天 ${time}`;
}
function fmtNext(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return '—';
  const d = new Date(n);
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日 ${p(d.getHours())}:${p(d.getMinutes())}${d.getSeconds() ? ':' + p(d.getSeconds()) : ''}`;
}
function fmtDbTime(s) {
  if (!s) return '';
  const str = String(s);
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(str)) return str.slice(5, 16).replace('T', ' ');
  const d = new Date(str);
  if (Number.isNaN(d.getTime())) return str;
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日 ${p(d.getHours())}:${p(d.getMinutes())}`;
}

async function loadTasks() {
  loading.value = true;
  try {
    const r = await aiApi.scheduledList();
    tasks.value = r?.tasks || [];
  } catch (e) {
    toastErr(e, '读取定时任务失败');
  } finally {
    loading.value = false;
  }
}
async function loadModels() {
  try {
    const list = await aiApi.getModels();
    models.value = Array.isArray(list) ? list : (list?.models || []);
  } catch (e) { models.value = []; }
}
async function loadChatOptions() {
  try {
    const r = await aiApi.scheduledChatOptions();
    chats.value = r?.chats || [];
  } catch (e) { chats.value = []; }
}
async function loadProjects() {
  try {
    const list = await aiApi.getProjects();
    projects.value = Array.isArray(list) ? list : (list?.projects || []);
  } catch (e) { projects.value = []; }
}
async function loadRemoteHosts() {
  try {
    const list = await aiApi.getRemoteHosts();
    remoteHosts.value = Array.isArray(list) ? list : (list?.hosts || []);
  } catch (e) { remoteHosts.value = []; }
}

function firstModelId() {
  const m = models.value.find((x) => !x.disabled) || models.value[0];
  return m ? String(m.id) : '';
}
function applyChatToForm(chat) {
  if (!chat) return;
  if (chat.model_row_id) form.model_id = String(chat.model_row_id);
  form.thinking_level = chat.thinking_level || 'medium';
  form.project_id = chat.project_id ? String(chat.project_id) : '';
}
function onExecModeChange(mode) {
  form.exec_mode = String(mode || 'new_reuse');
  if (form.exec_mode === 'existing') applyChatToForm(selectedChat.value);
}
function onTargetChatChange(v) {
  form.target_chat_id = v ? String(v) : '';
  applyChatToForm(selectedChat.value);
}
function toggleWeekday(v) {
  const s = new Set(form.weekdays);
  if (s.has(v)) s.delete(v); else s.add(v);
  form.weekdays = weekdayOptions.map((w) => w.value).filter((x) => s.has(x));
}
function toggleMonthDay(d) {
  const s = new Set(form.month_days);
  if (s.has(d)) s.delete(d); else s.add(d);
  form.month_days = [...s].sort((a, b) => a - b);
}
function normalizeTime() {
  const v = String(form.time_of_day || '').trim().replace(/：/g, ':');
  let m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(v);
  if (m) {
    const h = Number(m[1]);
    const mi = Number(m[2]);
    const s = Number(m[3] || 0);
    if (h >= 0 && h < 24 && mi >= 0 && mi < 60 && s >= 0 && s < 60) {
      form.time_of_day = `${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}${m[3] !== undefined ? ':' + String(s).padStart(2, '0') : ''}`;
      return;
    }
  }
  form.time_of_day = v;
}

function openCreate() {
  Object.assign(form, {
    id: 0, name: '', prompt: '', schedule_type: 'daily', time_of_day: '09:00', weekday: 1,
    custom_mode: 'weekly', weekdays: [1], month_days: [1], run_date: '', rrule: '', timezone: '',
    exec_mode: 'new_reuse', project_id: '', target_chat_id: '', model_id: firstModelId(), thinking_level: 'medium',
    notify: 'important', enabled: true,
  });
  loadChatOptions();
  loadProjects();
  loadRemoteHosts();
  advancedOpen.value = true;
  modalOpen.value = true;
}
function openEdit(task) {
  const wds = parseList(task.weekdays).filter((n) => n >= 0 && n <= 6);
  const mds = parseList(task.month_days).filter((n) => n >= 1 && n <= 31);
  const mode = task.exec_mode || (Number(task.new_chat) === 0 ? 'existing' : 'new_each');
  Object.assign(form, {
    id: task.id,
    name: task.name || '',
    prompt: task.prompt || '',
    schedule_type: task.schedule_type || 'daily',
    time_of_day: task.time_of_day || '09:00',
    weekday: Number(task.weekday ?? 1),
    custom_mode: task.custom_mode === 'monthly' ? 'monthly' : 'weekly',
    weekdays: wds.length ? wds : [1],
    month_days: mds.length ? mds : [1],
    run_date: task.run_date || defaultDateStr(),
    rrule: task.rrule || (task.schedule_type === 'rrule' ? defaultRrule() : ''),
    timezone: task.timezone || '',
    exec_mode: ['new_reuse', 'new_each', 'existing'].includes(mode) ? mode : 'new_each',
    project_id: task.project_id ? String(task.project_id) : '',
    target_chat_id: task.target_chat_id ? String(task.target_chat_id) : '',
    model_id: task.model_id ? String(task.model_id) : '',
    thinking_level: task.thinking_level || 'medium',
    notify: task.notify || 'important',
    enabled: !!Number(task.enabled),
  });
  loadChatOptions();
  loadProjects();
  loadRemoteHosts();
  advancedOpen.value = true;
  modalOpen.value = true;
}

function payload() {
  const c = selectedChat.value;
  const existing = form.exec_mode === 'existing';
  return {
    name: String(form.name || '').trim(),
    prompt: form.prompt.trim(),
    schedule_type: form.schedule_type,
    time_of_day: String(form.time_of_day || '').trim() || '09:00',
    weekday: Number(form.weekday),
    custom_mode: form.custom_mode,
    weekdays: form.weekdays.join(','),
    month_days: form.month_days.join(','),
    run_date: form.run_date || '',
    timezone: form.timezone || '',
    rrule: String(form.rrule || '').trim(),
    exec_mode: form.exec_mode,
    project_id: existing ? (c?.project_id || null) : (Number(form.project_id) || null),
    target_chat_id: existing ? (Number(form.target_chat_id) || null) : null,
    model_id: Number(form.model_id) || Number(c?.model_row_id) || 0,
    thinking_level: existing ? (c?.thinking_level || 'medium') : form.thinking_level,
    notify: form.notify,
    enabled: form.enabled,
  };
}

async function saveTask() {
  if (!canSave.value) return;
  saving.value = true;
  try {
    if (form.id) await aiApi.scheduledUpdate(form.id, payload());
    else await aiApi.scheduledCreate(payload());
    toast(form.id ? '定时任务已保存' : '定时任务已创建', 'success');
    modalOpen.value = false;
    await loadTasks();
  } catch (e) {
    toastErr(e, form.id ? '保存定时任务失败' : '创建定时任务失败');
  } finally {
    saving.value = false;
  }
}
async function toggleEnabled(task) {
  try {
    const r = await aiApi.scheduledUpdate(task.id, { ...task, prompt: task.prompt, enabled: !Number(task.enabled) });
    if (r?.task) {
      const i = tasks.value.findIndex((x) => x.id === task.id);
      if (i >= 0) tasks.value[i] = r.task;
    }
  } catch (e) { toastErr(e, '切换任务状态失败'); }
}
async function removeTask(task) {
  if (!(await confirmDialog(`删除定时任务「${task.name || firstLine(task.prompt)}」？`, { danger: true, okText: '删除' }))) return;
  try {
    await aiApi.scheduledDelete(task.id);
    tasks.value = tasks.value.filter((x) => x.id !== task.id);
    toast('定时任务已删除', 'success');
  } catch (e) { toastErr(e, '删除定时任务失败'); }
}
async function runNow(task) {
  if (runningId.value) return;
  runningId.value = task.id;
  try {
    const r = await aiApi.scheduledRun(task.id);
    if (r?.task) {
      const i = tasks.value.findIndex((x) => x.id === task.id);
      if (i >= 0) tasks.value[i] = r.task;
    }
    if (r?.ok) toast('定时任务已运行完成', 'success', 3000);
    else toast(`任务运行失败：${r?.error || '未知原因'}`, 'error', 6000);
  } catch (e) {
    toastErr(e, '运行定时任务失败');
    await loadTasks();
  } finally {
    runningId.value = null;
  }
}

onMounted(() => {
  loadModels();
  loadChatOptions();
  loadProjects();
  loadRemoteHosts();
  loadTasks();
});
</script>

<style scoped>
.sched-page { padding: 24px 28px 40px; max-width: 1120px; margin: 0 auto; }
.sched-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 16px; margin-bottom: 22px; flex-wrap: wrap; }
.sched-head h1 { margin: 0; font-size: 22px; font-weight: 650; }
.sched-head p { margin: 6px 0 0; color: var(--text-3); font-size: 12px; }
.sched-tools { display: flex; align-items: center; gap: 10px; }
.sched-search { position: relative; display: inline-flex; align-items: center; }
.sched-search i { position: absolute; left: 10px; color: var(--text-3); font-size: 12px; pointer-events: none; }
.sched-search .k-input { width: 210px; padding-left: 30px; }
.sched-empty { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; min-height: 360px; text-align: center; color: var(--text-3); }
.sched-empty svg { color: var(--text-2); }
.sched-empty h2 { margin: 6px 0 0; color: var(--text); font-size: 16px; font-weight: 600; }
.sched-empty p { margin: 0 0 12px; color: var(--text-3); font-size: 12px; }
.sched-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(330px, 1fr)); gap: 14px; }
.sched-card { display: flex; flex-direction: column; gap: 10px; padding: 14px; border: 1px solid var(--border-soft); border-radius: var(--radius); background: var(--bg-panel); }
.sched-card.off { opacity: 0.7; }
.sc-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.sc-title { font-size: 14px; font-weight: 600; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sc-prompt { margin: 0; font-size: 12px; line-height: 1.55; color: var(--text-2); white-space: pre-wrap; overflow-wrap: anywhere; max-height: 56px; overflow: hidden; }
.sc-meta, .sc-status { display: flex; flex-wrap: wrap; gap: 6px 12px; font-size: 11px; color: var(--text-3); }
.sc-meta i { margin-right: 4px; }
.sc-status { padding-top: 8px; border-top: 1px solid var(--border-soft); }
.sc-err { margin: 0; color: var(--danger); font-size: 11px; overflow-wrap: anywhere; }
.sc-actions { display: flex; gap: 6px; margin-top: 2px; }

.sched-form { display: grid; gap: 14px; }
.sched-form > .field { display: flex; flex-direction: column; gap: 6px; }
.sched-form > .field > span { font-size: 12px; color: var(--text-2); }
.sched-desc { width: 100%; min-height: 112px; resize: vertical; padding: 12px; line-height: 1.55; }
.sched-sub-title { font-size: 12px; color: var(--text-2); font-weight: 600; margin-top: 2px; }
.sched-group { display: grid; border: 1px solid var(--border); border-radius: var(--radius-sm); background: var(--bg-panel); overflow: visible; }
.sched-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 14px; min-height: 50px; font-size: 12px; color: var(--text); }
.sched-row + .sched-row { border-top: 1px solid var(--border-soft); }
.sched-row > span { color: var(--text-2); flex: none; }
html[data-theme='endfield'] .sched-group .sched-row > span,
html[data-theme='endfield'] .sched-group .sched-tz { color: #e1dfdf; }
html[data-theme='endfield'] .sched-group .sched-row.is-disabled > span { color: #d0cece; }
.sched-row-col { flex-direction: column; align-items: stretch; gap: 8px; }
.sched-row-col .field-note { margin: 0; }
.sched-row.is-disabled > span { color: var(--text-3); opacity: 0.65; }
.sched-row.is-disabled .k-dropdown { opacity: 0.55; }
.sched-time-row { align-items: flex-start; }
.time-ctl { display: flex; align-items: center; gap: 6px; }
.time-input { width: 132px; text-align: center; }
.date-input { width: 160px; }
.rrule-input { width: 100%; min-height: 96px; resize: vertical; padding: 10px; line-height: 1.55; font-size: 12px; }
.sched-tz { color: var(--text-2); font-size: 12px; }
.sched-inline-err { padding: 0 14px 10px; color: var(--warn); font-size: 11px; }
.day-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.day-chip {
  border: 1px solid var(--border);
  background: var(--bg-elev);
  color: var(--text-2);
  border-radius: 999px;
  padding: 5px 11px;
  font-size: 12px;
  line-height: 1.2;
  cursor: pointer;
  transition: background 0.12s ease, color 0.12s ease, border-color 0.12s ease;
}
.day-chip:hover { color: var(--text); border-color: var(--border-strong, var(--border)); }
.day-chip.on { background: var(--accent, #3b82f6); border-color: var(--accent, #3b82f6); color: #fff; }
.month-chips { display: grid; grid-template-columns: repeat(11, minmax(34px, 1fr)); gap: 6px; }
.day-num { padding: 5px 0; width: 100%; border-radius: 7px; text-align: center; }
.sched-chat-note { margin: 0; padding: 0 14px 10px; }
.sched-adv-toggle { display: inline-flex; align-items: center; gap: 6px; padding: 2px 0; width: max-content; color: var(--text-3); font-size: 12px; }
.sched-adv-toggle:hover { color: var(--text); }
.sched-adv-toggle i { font-size: 10px; transition: transform 0.15s ease; }
.sched-form .warn-text { margin: 0; }
@media (max-width: 640px) {
  .sched-page { padding: 16px; }
  .sched-tools { width: 100%; }
  .sched-search { flex: 1; }
  .sched-search .k-input { width: 100%; }
  .month-chips { grid-template-columns: repeat(7, minmax(34px, 1fr)); }
}
</style>
