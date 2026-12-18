<template>
  <aside ref="dockEl" class="dock" :class="{ collapsed, peek: collapsed && peek }">
    <button ref="toggleEl" class="dock-toggle" type="button" :title="collapsed ? '展开面板' : '收起面板'" @click="collapsed = !collapsed">
      <i class="fas" :class="collapsed ? 'fa-chevron-left' : 'fa-chevron-right'"></i>
    </button>
    <div v-show="!collapsed || peek" class="dock-inner">
      <!-- 标签条右键可勾选显示哪些面板：默认显示 计划任务 / 后台任务 / 电脑操作 / 子智能体 / 文件列表 / 用量信息 -->
      <div class="dock-tabs" @contextmenu.prevent="openTabsMenu">
        <KTabs v-model="tab" :items="tabs" icons-only />
      </div>
      <div class="dock-body">
      <!-- 计划 -->
      <section v-if="tabVisible('plan')" class="dock-panel" :class="{ 'is-active': tab === 'plan' }">
        <h4>计划任务</h4>
        <div class="card">
          <div v-if="!tasks.length" class="muted">{{ txt('chat.dock.planEmpty') }}</div>
          <div v-for="t in tasks" :key="t.id" class="task" :class="'is-' + t.status">
            <BusyIcon v-if="t.status === 'doing'" class="task-icon" :size="13" />
            <i v-else :class="taskIcon(t.status)" class="task-icon"></i>
            <div
              class="t"
              :class="{ open: expandedPlan.has(t.id) }"
              :title="t.error_summary || t.content"
              @click="toggleExpand(expandedPlan, t.id)"
            >{{ t.content }}</div>
            <KDropdown
              class="task-status"
              :items="TASK_STATUS"
              :model-value="t.status"
              :label="taskStatusLabel(t.status)"
              width="104px"
              @change="(v) => $emit('update-task', t.id, { status: v })"
            />
          </div>
        </div>
      </section>

      <!-- 后台任务 -->
      <section v-if="tabVisible('bg')" class="dock-panel" :class="{ 'is-active': tab === 'bg' }">
        <h4>
          后台任务
          <button class="k-btn sm ghost refresh" type="button" @click="loadBg">刷新</button>
        </h4>
        <div class="card">
          <div v-if="bgErr" class="muted">{{ bgErr }}</div>
          <div v-else-if="bgLoading && !bgTasks.length" class="muted loading-row">
            <BusyIcon :size="12" /> 加载中…
          </div>
          <div v-else-if="!bgTasks.length" class="muted">
            {{ txt('chat.dock.bgEmpty') }}
          </div>
          <div v-for="t in bgTasks" :key="t.id" class="bg-item">
            <div class="row">
              <span class="badge" :class="t.state === 'running' ? 'on' : ''">{{ bgState(t.state) }}</span>
              <span
                class="mono grow cmd"
                :class="{ open: expandedCmd.has(t.id) }"
                :title="t.command"
                @click="toggleExpand(expandedCmd, t.id)"
              >{{ t.command }}</span>
              <button
                v-if="t.state === 'running'"
                class="k-btn sm danger"
                type="button"
                @click="killBg(t.id)"
              >终止</button>
            </div>
            <div class="row muted small">
              <span>{{ t.id }}</span><span>PID {{ t.pid }}</span><span>{{ fmtDur(t.runtime_ms) }}</span>
              <span v-if="t.exit != null">退出码 {{ t.exit }}</span>
            </div>
            <pre
              v-if="t.tail"
              class="bg-tail"
              :class="{ open: expandedTail.has(t.id) }"
              :title="expandedTail.has(t.id) ? '收起' : '展开全部'"
              @click="toggleExpand(expandedTail, t.id)"
            >{{ t.tail }}</pre>
          </div>
          <div v-if="bgHidden" class="muted small">{{ txt('chat.dock.bgHidden', { n: bgHidden }) }}</div>
        </div>
      </section>

      <!-- 电脑操作（Computer Use）：总开关和急停快捷键在「设置 → 实验室功能」，
           这一栏看的是「屏幕上现在有什么、已经放行了什么」，并留一颗急停。 -->
      <section v-if="tabVisible('cu')" class="dock-panel" :class="{ 'is-active': tab === 'cu' }">
        <!-- 只在这一页开着时挂着：面板自己 3 秒一轮状态 + 一条长轮询，切走就该把定时器和轮询一起停 -->
        <ComputerUsePanel v-if="tab === 'cu'" :chat-id="store.state.chatId || 0" :paused="collapsed" />
      </section>

      <!-- 子智能体 -->
      <section v-if="tabVisible('agents')" class="dock-panel" :class="{ 'is-active': tab === 'agents' }">
        <h4>
          子智能体
          <button class="k-btn sm ghost refresh" type="button" @click="loadAgents">刷新</button>
          <button v-if="runningAgents" class="k-btn sm danger" type="button" @click="killAllAgents">
            {{ txt('chat.agent.stopAll') }}
          </button>
        </h4>
        <div class="card">
          <div v-if="!agents.length" class="muted">{{ txt('chat.dock.agentEmpty') }}</div>
          <!-- 一行一路，只留名称 + 一颗红绿点（第七十六轮他定的形状）：
               名称不换行、超出用省略号；点一下开执行步骤弹窗；右键出「停止 / 删除」。
               状态文字与任务全文都在 title 里，不占版面。 -->
          <div
            v-for="a in agents"
            :key="a.id"
            class="ag-row"
            :title="`${a.name || a.id} · ${agentState(a.status)}\n${a.task || ''}`"
            @click="emit('open-agent', a.id)"
            @contextmenu.prevent="openAgMenu(a, $event)"
          >
            <i class="ag-dot" :class="a.running ? 'run' : 'stop'"></i>
            <span class="ag-name">{{ a.name || a.id }}</span>
          </div>
        </div>
      </section>

      <!-- 修改历史 -->
      <section v-if="tabVisible('history')" class="dock-panel" :class="{ 'is-active': tab === 'history' }">
        <h4>修改历史</h4>
        <div class="card">
          <div v-if="!history.length" class="muted">暂无修改记录。</div>
          <!-- 标题只显文件名（路径行单独放不下），第二行是它所在路径：都不换行，长了省略号。
               「展开」改成「审阅」：点开弹窗看彩色 diff（新增绿/删除红 + 语法高亮），撤销那颗红键在弹窗里。 -->
          <div v-for="(h, i) in history" :key="i" class="row hist">
            <div class="grow">
              <div class="hist-name" :title="h.path || h.tool">{{ baseName(h.path) || h.tool }}</div>
              <div class="mono muted hist-path" :title="h.path">{{ h.path || h.undo_id }}</div>
            </div>
            <div class="col">
              <button class="k-btn sm ghost" type="button" @click="$emit('review', h)">{{ txt('chat.hist.review') }}</button>
            </div>
          </div>
        </div>
      </section>

      <!-- 文件列表：只列本会话读写过的文件。原来顶部还有一行「工作目录 + 路径」，
           与输入框上方那条信息横条重复，删掉（用户点名）。 -->
      <section v-if="tabVisible('files')" class="dock-panel" :class="{ 'is-active': tab === 'files' }">
        <h4>文件列表</h4>
        <div class="card">
          <div v-if="!files.length" class="muted">暂无文件记录。</div>
          <div v-for="f in files" :key="f" class="file">
            <i class="fas fa-file-lines"></i>
            <span class="mono" :title="f">{{ f }}</span>
          </div>
        </div>

        <h4 class="sub-head">
          工作区变更
          <button class="k-btn sm ghost" type="button" @click="loadChanges">刷新</button>
        </h4>
        <div class="card">
          <div v-if="!labGit" class="muted">
            该功能已弃用。
          </div>
          <div v-else-if="chgErr" class="muted">{{ chgErr }}</div>
          <div v-else-if="!chg.is_repo" class="muted">非 Git 仓库。</div>
          <template v-else>
            <div class="row">
              <span class="muted">分支</span>
              <span class="mono">{{ chg.branch || '—' }}</span>
              <span class="muted">{{ chg.files.length }} 项未提交{{ chg.truncated ? '（已截断）' : '' }}</span>
            </div>
            <div v-if="chg.stat" class="chg-stat">{{ chg.stat }}</div>
            <div v-for="f in chg.files.slice(0, 60)" :key="f.path" class="row chg-row">
              <span class="chg-flag" :class="flagClass(f.status)">{{ f.status || '?' }}</span>
              <span class="mono grow ellip" :title="f.path">{{ f.path }}</span>
            </div>
            <div v-if="!chg.files.length" class="muted">工作区无未提交变更。</div>
            <div class="actions">
              <button class="btn" type="button" :disabled="!chg.files.length" @click="$emit('git-action', 'commit')">
                提交全部
              </button>
              <button class="btn" type="button" :disabled="!chg.files.length" @click="$emit('git-action', 'commit-push')">
                提交并推送
              </button>
            </div>
            <p class="muted tip">提交由服务端执行；暂存区含数据库、日志或撤销快照时会被拦截。</p>
          </template>
        </div>
      </section>

      <!-- 用量 + 参数 -->
      <section v-if="tabVisible('usage')" class="dock-panel" :class="{ 'is-active': tab === 'usage' }">
        <h4>用量信息</h4>
        <div class="card">
          <!-- 这四格是**单个回合**的 token 明细（第七十四轮起随消息落库，所以刷新、切回来都还在）：
               没在跑的时候显示的是上一轮的数字，标错成「本轮」就是假话，所以跟着 busy 换词。 -->
          <div class="row" :title="turnNote"><span class="muted">{{ turnWord }}输入</span><span>{{ turnTokens('prompt_tokens') }}</span></div>
          <div class="row" :title="turnNote"><span class="muted">{{ turnWord }}输出</span><span>{{ turnTokens('completion_tokens') }}</span></div>
          <div class="row" :title="turnNote"><span class="muted">缓存</span><span>{{ turnTokens('cached_tokens') }}</span></div>
          <div class="row" :title="turnNote"><span class="muted">思考</span><span>{{ turnTokens('reasoning_tokens') }}</span></div>
          <div class="row" :title="ctxTitle"><span class="muted">上下文</span><span>{{ fmt(contextUsed) }} / {{ fmt(contextLimit) || '—' }}</span></div>
          <div class="actions ctx-actions">
            <button
              class="btn"
              type="button"
              :title="pressing ? '取消压缩（历史保留）' : '压缩较早的历史'"
              @click="$emit(pressing ? 'cancel-press' : 'press')"
            >
              <i class="fas" :class="pressing ? 'fa-xmark' : 'fa-compress'"></i>
              {{ pressing ? '取消压缩' : '压缩上下文' }}
            </button>
            <button class="btn" type="button" @click="ctxOpen = true">设定窗口</button>
          </div>
        </div>
        <!-- 上下文体检 / 修复：针对历史上几个 bug 留下的库内损伤（半截摘要、归档半套、工具回执缺失）。
             体检只读；修复必须用户点按钮，且按钮是两段式（点一下变成「再点一次确认」），不弹原生 confirm。 -->
        <h4>上下文修复</h4>
        <div class="card">
          <div class="actions ctx-actions">
            <button class="btn" type="button" :disabled="cuHealthLoading" @click="runContextHealth">
              <BusyIcon v-if="cuHealthLoading" :size="12" />
              <i v-else class="fas fa-stethoscope"></i>
              {{ cuHealthLoading ? '体检中…' : '上下文体检' }}
            </button>
          </div>
          <div v-if="cuHealthError" class="ck-bad">{{ cuHealthError }}</div>
          <template v-if="cuHealth">
            <div class="row"><span class="muted">消息</span><span>{{ cuHealth.total }} 条（归档 {{ cuHealth.archived }}）</span></div>
            <div class="row"><span class="muted">摘要</span><span>{{ cuHealth.summary_len ? cuHealth.summary_len + ' 字' : '无' }}</span></div>
            <div v-for="(f, fi) in cuHealth.findings" :key="fi" class="row" :class="{ 'ck-bad': f.type !== 'ok' }">
              <span class="muted">{{ f.type }}</span><span>{{ f.message }}</span>
            </div>
            <div v-if="cuHealth.findings.some((f) => f.type !== 'ok')" class="actions ctx-actions">
              <button class="btn" type="button" :class="{ warn: armedRepair === 'restore' }" @click="doContextRepair('restore')">
                {{ armedRepair === 'restore' ? '再次点击确认：恢复全部历史' : '恢复全部历史（清空摘要）' }}
              </button>
              <button v-if="cuHealth.dangling_tool_calls" class="btn" type="button" :class="{ warn: armedRepair === 'fill-tool-results' }" @click="doContextRepair('fill-tool-results')">
                {{ armedRepair === 'fill-tool-results' ? '再次点击确认：补齐缺失回执' : '补齐缺失工具回执' }}
              </button>
              <button class="btn" type="button" :class="{ warn: armedRepair === 'restore-press' }" @click="doContextRepair('restore-press')">
                {{ armedRepair === 'restore-press' ? '再次点击确认：恢复并重新压缩' : '恢复并重新压缩' }}
              </button>
            </div>
            <p class="field-note" title="取消全部归档并清空摘要，原始对话将完整回到上下文；建议随后重新压缩。">恢复后会清空摘要并取消归档，上下文用量随之上升；建议随后重新压缩。</p>
          </template>
        </div>
      </section>

      <!-- 参数 -->
      <section v-if="tabVisible('usage')" class="dock-panel" :class="{ 'is-active': tab === 'usage' }">
        <h4>会话参数</h4>
        <div class="card">
          <div class="row"><span class="muted">模型</span><span>{{ modelName || '未选择' }}</span></div>
          <div class="row"><span class="muted">Agent</span><span>{{ agentMode ? '开' : '关' }}</span></div>
          <div class="row"><span class="muted">Plan</span><span>{{ planMode ? '开' : '关' }}</span></div>
          <div class="row"><span class="muted">只读</span><span>{{ readonlyMode ? '开' : '关' }}</span></div>
          <div class="row"><span class="muted">审批</span><span>{{ approvalLabel }}</span></div>
          <div class="row"><span class="muted">目录</span><span class="mono">{{ cwd || '—' }}</span></div>
        </div>
        <h4>已加载技能</h4>
        <div class="card chips">
          <span v-if="!loadedSkills.length" class="muted">无</span>
          <span v-for="s in loadedSkills" :key="s" class="chip">{{ s }}</span>
        </div>
        <h4>待注入提示词</h4>
        <div class="card">
          <div v-if="!insertItems.length" class="muted">{{ txt('chat.dock.insertEmpty1') }}<code>/insert</code>{{ txt('chat.dock.insertEmpty2') }}</div>
          <!-- 每条一颗删除键：写错一条不该把整堆清掉（他要的「单条删除」） -->
          <div v-for="(it, i) in insertItems" :key="`${i}-${it}`" class="insert-item">
            <span class="insert-text">{{ it }}</span>
            <button class="insert-x" type="button" title="只删这一条" @click="$emit('remove-insert', i)">×</button>
          </div>
          <button v-if="insertItems.length" class="btn" type="button" @click="$emit('clear-insert')">
            全部清空
          </button>
        </div>
      </section>

      </div>
    </div>

    <KModal :open="ctxOpen" title="设定上下文窗口" @close="ctxOpen = false">
      <KInput v-model="ctxLimit" label="context limit（token）" type="number" block />
      <template #footer>
        <KButton variant="ghost" @click="ctxOpen = false">取消</KButton>
        <KButton variant="primary" @click="saveCtx">确定</KButton>
      </template>
    </KModal>

    <!-- 标签条的右键菜单：勾哪些页就显示哪些页，点一下即时生效并写回本地 -->
    <Teleport to="body">
      <div v-if="tabsMenu" class="ctx-mask" @mousedown="tabsMenu = false" @contextmenu.prevent="tabsMenu = false"></div>
      <div v-if="tabsMenu" class="ctx-menu dock-tabs-menu" :style="{ left: tabsPos.x + 'px', top: tabsPos.y + 'px' }" @contextmenu.prevent="tabsMenu = false">
        <div class="dtm-hint">在标签条显示</div>
        <button v-for="t in visibleTabs" :key="t.id" type="button" @click="toggleTabShown(t.id)">
          <i class="fas" :class="shownTabs.includes(t.id) ? 'fa-square-check' : 'fa-square'"></i>
          <span class="grow">{{ t.label }}</span>
        </button>
        <div class="dtm-sep"></div>
        <button type="button" @click="resetTabsShown"><i class="fas fa-rotate-left"></i> 恢复默认</button>
      </div>
    </Teleport>

    <!-- 子智能体卡片的右键菜单：一行一路，卡片上不放按钮（几路并排时太挤），停止/删除收在这里 -->
    <Teleport to="body">
      <div v-if="agMenu" class="ctx-mask" @mousedown="agMenu = null" @contextmenu.prevent="agMenu = null"></div>
      <div
        v-if="agMenu"
        class="ctx-menu ag-menu"
        :style="{ left: agPos.x + 'px', top: agPos.y + 'px' }"
        @contextmenu.prevent="agMenu = null"
      >
        <div class="dtm-hint ellip">{{ agMenu.name || agMenu.id }}</div>
        <button v-if="agMenu.running" type="button" @click="stopFromMenu">
          <i class="fas fa-stop"></i> <span class="grow">{{ txt('chat.agent.stop') }}</span>
        </button>
        <button type="button" @click="removeFromMenu">
          <i class="fas fa-trash"></i> <span class="grow">{{ txt('chat.agent.remove') }}</span>
        </button>
      </div>
    </Teleport>

    <!-- 修改历史的「审阅」弹窗由 ChatPage 挂那一份（消息流里的编辑卡也开同一个），这里只把要审阅的那条递上去 -->
  </aside>
</template>

<script setup>
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { txt } from '../../copy';
import { approvalLabels } from '../../utils/approval-modes';
import KTabs from '../../ui/KTabs.vue';
import KModal from '../../ui/KModal.vue';
import BusyIcon from '../../ui/BusyIcon.vue';
import KButton from '../../ui/KButton.vue';
import KInput from '../../ui/KInput.vue';
import KDropdown from '../../ui/KDropdown.vue';
import ComputerUsePanel from './ComputerUsePanel.vue';
import { useEdgePeek } from '../../ui/useEdgePeek';
import { baseName } from '../../utils/diffview';
import { formatTokens } from '../../utils/format';
import { aiApi } from '../../api';
import { uiPrefs } from '../../stores/prefs';
import { useChatStore } from './chatStore';
import { toast } from '../../stores/toast';
import { confirmDialog } from '../../stores/confirm';
import { isImeComposing } from '../../utils/ime';

const store = useChatStore();

const TASK_STATUS = [
  { value: 'pending', label: '待办' },
  { value: 'doing', label: '进行' },
  { value: 'done', label: '完成' },
  { value: 'failed', label: '失败' },
];

const props = defineProps({
  tasks: { type: Array, default: () => [] },
  history: { type: Array, default: () => [] },
  files: { type: Array, default: () => [] },
  usage: { type: Object, default: () => ({}) },
  cwd: { type: String, default: '' },
  planMode: Boolean,
  agentMode: Boolean,
  readonlyMode: Boolean,
  approvalMode: { type: String, default: 'default' },
  modelName: { type: String, default: '' },
  loadedSkills: { type: Array, default: () => [] },
  insertItems: { type: Array, default: () => [] },
  contextUsed: { type: Number, default: 0 },
  // 下一发真正要发的那一包（不含本轮工具结果）：用来解释「峰值」与真实值的差
  contextNext: { type: Number, default: 0 },
  contextLive: { type: Number, default: 0 },
  contextLimit: { type: Number, default: 0 },
  /** 用户亲手设的那个窗口：分母可能是 min(设定, 实测能力)，两者不同时 title 里说清楚 */
  contextConfigured: { type: Number, default: 0 },
  /** 手动压缩在跑：那颗按钮要禁用 + 转圈（一次摘要要等上游几十秒，没反馈就像点死了） */
  pressing: { type: Boolean, default: false },
  /** 实验室「Git 版本预览」开关（来自 localStorage，随请求一起发给后端） */
  labGit: { type: Boolean, default: false },
  /** 展开态的栏宽（父组件拖分栏那个值）：贴边临时展开时按它判断指针是否已离开栏体 */
  dockW: { type: Number, default: 300 },
});

const emit = defineEmits(['undo', 'update-task', 'press', 'cancel-press', 'set-context', 'clear-insert', 'remove-insert', 'git-action', 'open-agent', 'review']);

/* ---- 工作区变更预览 ---- */
const chg = ref({ is_repo: false, branch: '', files: [], stat: '' });
const chgErr = ref('');

function flagClass(s) {
  const v = String(s || '');
  if (v.includes('D')) return 'del';
  if (v.includes('A') || v === '??') return 'add';
  if (v.includes('M') || v.includes('R')) return 'mod';
  return '';
}

async function loadChanges() {
  if (!props.labGit) return;
  chgErr.value = '';
  try {
    const r = await aiApi.gitChanges({ path: props.cwd || undefined, chat_id: store.state.chatId || undefined });
    chg.value = {
      is_repo: !!r?.is_repo,
      branch: r?.branch || '',
      files: r?.files || [],
      stat: r?.stat || '',
      truncated: !!r?.truncated,
    };
  } catch (e) {
    chgErr.value = e?.response?.data?.message || '变更读取失败';
  }
}

const ALL_TABS = [
  { id: 'plan', label: '计划', icon: 'fas fa-list-check' },
  { id: 'bg', label: '后台', icon: 'fas fa-gears' },
  { id: 'cu', label: '电脑', icon: 'fas fa-arrow-pointer' },   // 鼠标指针：「电脑操作」这一栏做的就是这个
  { id: 'agents', label: '子智能体', icon: 'fas fa-diagram-project' },
  { id: 'history', label: '历史', icon: 'fas fa-clock-rotate-left' },
  { id: 'files', label: '文件', icon: 'fas fa-folder-open' },
  { id: 'usage', label: '用量参数', icon: 'fas fa-chart-simple' },
];
// 默认显示：计划任务 / 后台任务 / 电脑操作 / 子智能体 / 文件列表 / 用量信息（修改历史默认不摆出来，右键标签条可勾）
const DEFAULT_SHOWN = ['plan', 'bg', 'cu', 'agents', 'files', 'usage'];
const SHOWN_KEY = 'kh.dock.tabs';
// 「电脑」是后加的一页：老清单里没有它，光靠 DEFAULT_SHOWN 对已经有存档的人没用。
// 补一次之后就记个标记，免得用户手动关掉后每次进来又被塞回去。
const CU_BACKFILL_KEY = 'kh.dock.tabs.cu_backfilled';

function loadShownTabs() {
  try {
    const raw = JSON.parse(localStorage.getItem(SHOWN_KEY) || 'null');
    if (!Array.isArray(raw)) return [...DEFAULT_SHOWN];
    // 只认已知 id，且顺序按 ALL_TABS 走：以后加页/调序都不会被老数据卡住
    let ok = ALL_TABS.filter((t) => raw.includes(t.id)).map((t) => t.id);
    if (!ok.includes('cu') && !localStorage.getItem(CU_BACKFILL_KEY)) {
      try { localStorage.setItem(CU_BACKFILL_KEY, '1'); } catch (e) { /* 写不进去就算了，大不了多补一次 */ }
      ok = ALL_TABS.filter((t) => t.id === 'cu' || ok.includes(t.id)).map((t) => t.id);
    }
    return ok.length ? ok : [...DEFAULT_SHOWN];
  } catch (e) {
    return [...DEFAULT_SHOWN];
  }
}

const shownTabs = ref(loadShownTabs());
const visibleTabs = computed(() => ALL_TABS);
const tabs = computed(() => visibleTabs.value.filter((t) => shownTabs.value.includes(t.id)));
/**
 * 右栏按需渲染：面板第一次被切到时才建，之后切走只隐藏（保留滚动位置、展开状态、输入内容）。
 * 以前全是 v-show —— 七个面板连同它们的表格/列表/图表一直在 DOM 里，
 * 每 5 秒那两处轮询还会连带触发重算，长会话里这就是「切个标签页也一顿」的来源。
 */
const tabsPos = ref({ x: 0, y: 0 });

function persistShownTabs() {
  try { localStorage.setItem(SHOWN_KEY, JSON.stringify(shownTabs.value)); } catch (e) { /* 隐私模式下写不进，不影响本次使用 */ }
}

function openTabsMenu(e) {
  // 菜单约 8 行 + 提示 + 分隔线，贴着光标往下长，底部放不下就往上收
  const h = ALL_TABS.length * 30 + 68;
  tabsPos.value = {
    x: Math.max(6, Math.min(e.clientX, window.innerWidth - 200)),
    y: Math.max(6, Math.min(e.clientY, window.innerHeight - h)),
  };
  tabsMenu.value = true;
}

function toggleTabShown(id) {
  const i = shownTabs.value.indexOf(id);
  if (i >= 0) {
    if (shownTabs.value.length === 1) {
      toast('至少要留一个面板', 'warn');
      return;
    }
    shownTabs.value = shownTabs.value.filter((x) => x !== id);
    if (tab.value === id) tab.value = shownTabs.value[0];
  } else {
    // 按 ALL_TABS 的顺序插回去，别把用户开出来的页堆到末尾乱了序
    shownTabs.value = ALL_TABS.filter((t) => t.id === id || shownTabs.value.includes(t.id)).map((t) => t.id);
    tab.value = id;
  }
  persistShownTabs();
}

function resetTabsShown() {
  shownTabs.value = [...DEFAULT_SHOWN];
  if (!shownTabs.value.includes(tab.value)) tab.value = 'plan';
  persistShownTabs();
  tabsMenu.value = false;
}

const tab = ref(shownTabs.value[0] || 'plan');

/**
 * 右栏按需渲染：面板第一次被切到时才建，之后切走只隐藏（保留滚动位置、展开状态、输入内容）。
 * 以前全是 v-show —— 七个面板连同它们的表格/列表/图表一直在 DOM 里。
 * 注意必须定义在 tab 之后：watch 的 immediate 会在建立时就求值，写在前面会踩 TDZ。
 */
const seenTabs = reactive(new Set([tab.value]));
watch(tab, (v) => { if (v) seenTabs.add(v); });
function tabVisible(t) { return tab.value === t || seenTabs.has(t); }
const collapsed = ref(false);
const dockEl = ref(null);
const toggleEl = ref(null);
// 收起时鼠标贴栏右边临时探出来；把手那条通道刻意排除（见 useEdgePeek 注释）
const { peek } = useEdgePeek({
  collapsed,
  side: 'right',
  hostEl: dockEl,
  toggleEl,
  widthOf: () => props.dockW || 300,
});

// 切页时把被藏起来的那页自动摆回标签条，否则会停在一个没有按钮、高亮框也量不到的页上
watch(tab, (v) => {
  if (shownTabs.value.includes(v)) return;
  shownTabs.value = ALL_TABS.filter((t) => t.id === v || shownTabs.value.includes(t.id)).map((t) => t.id);
  persistShownTabs();
});


const ctxOpen = ref(false);
const ctxLimit = ref(0);

/* ---------- 上下文体检 / 修复（用户手动触发） ---------- */
const cuHealth = ref(null);
const cuHealthLoading = ref(false);
const cuHealthError = ref('');
const armedRepair = ref('');
let armedTimer = null;

async function runContextHealth() {
  if (!store.state.chatId) { cuHealthError.value = '请先选择会话'; return; }
  cuHealthLoading.value = true;
  cuHealthError.value = '';
  try {
    cuHealth.value = await aiApi.contextHealth(store.state.chatId);
  } catch (e) {
    cuHealthError.value = String(e?.message || e);
  } finally { cuHealthLoading.value = false; }
}

function armRepair(mode) {
  armedRepair.value = mode;
  if (armedTimer) clearTimeout(armedTimer);
  armedTimer = setTimeout(() => { armedRepair.value = ''; }, 4000);   // 4 秒不点就解除
}

async function doContextRepair(mode) {
  // 两段式确认：第一下只武装按钮，第二下才真的执行 —— 修复会动库，不能一碰就动
  if (armedRepair.value !== mode) { armRepair(mode); return; }
  armedRepair.value = '';
  const chatId = store.state.chatId;
  if (!chatId) return;
  try {
    if (mode === 'restore-press') {
      const r = await aiApi.contextRepair({ chat_id: chatId, mode: 'restore' });
      toast(r?.message || '已恢复全部历史', 'success', 6000);
      await store.openChat(chatId);
      emit('press');   // 接着走流式压缩（看得见进度、能取消）
      return;
    }
    const r = await aiApi.contextRepair({ chat_id: chatId, mode });
    toast(r?.message || '已修复', 'success', 6000);
    armedRepair.value = '';
    cuHealth.value = null;      // 修复后旧体检结果作废，让用户重新体检
    await store.openChat(chatId);
  } catch (e) {
    toast(String(e?.message || e), 'error', 6000);
  }
}

/**
 * 上下文那一格的说明文字。
 *
 * 显示的那个数 = 「下一发真正要发的那一包」（不含本轮工具结果）：
 * 生成中不涨、回合结束不掉，始终是同一个数 —— 这就是「不再过山车」。
 * 而生成中那一发可能大得多（刚读进来的文件都在里面），压缩判定正是按它算的，
 * 所以整包明显更大时把那个数一并说出来，用户才不会在「才 9%」的时候被一次压缩搞懵。
 */
const ctxTitle = computed(() => {
  const conf = Number(props.contextConfigured) || 0;
  // 分母比设定值小只有一种原因：上游真的以「输入超长」拒过某一包（实测天花板），
  // 那是既成事实而不是推断（不再从「历史最大一发」反推能力）。
  const tail = (conf > 0 && conf > props.contextLimit)
    ? `
你设的窗口 ${fmt(conf)} tok，已被上游实测上限 ${fmt(props.contextLimit)} tok 封顶（撞过一次输入超长才会这样；改大不会再有第二次）`
    : '';
  return '当前上下文占用 / 窗口上限（按「下一次请求要发出去的那一包」计，含历史工具结果；和上面四格不是一把尺）' + tail;
});

/* 右栏这几栏都是窄条：标题/命令/日志默认只占一行，超出省略号，点一下看全文。
   三个 Set 各自独立 —— 一条任务想把命令摊开、日志还收着，互不影响。 */
const expandedPlan = reactive(new Set());
const expandedCmd = reactive(new Set());
const expandedTail = reactive(new Set());
function toggleExpand(set, id) {
  if (id == null) return;
  if (set.has(id)) set.delete(id); else set.add(id);
}

/* 后台任务：切到该页才拉，页内每 5s 自动刷新。
   按会话取（他第七十四轮报的「后台任务串会话」）：整张表所有会话共用时，
   A 起的 dev server 会列进 B 的面板、B 还能一颗键杀掉它。 */
const bgTasks = ref([]);
const bgLoading = ref(false);   // 首次拉取中：显示「加载中…」而不是空白
const bgHidden = ref(0);
const bgErr = ref('');
let bgTimer = null;

/* 用量那四格的说法：跑动中才是「本轮」，静止时展示的是上一轮落库的那份（数字来源不同，别糊弄） */
const turnWord = computed(() => (store.state.busy ? '本轮' : '上轮'));
function turnTokens(key) {
  if (!store.state.busy) return `${fmt(props.usage[key])} tok`;
  const current = store.state.messages.at(-1)?.usage;
  return current?.[key] != null ? `${fmt(current[key])} tok` : '待统计';
}
const turnNote = computed(() => (store.state.busy
  ? '这一回合的 token 明细（跑完随消息落库）'
  : '上一回合的 token 明细（从这条会话最近一条回复的落库记录读，刷新与切回来都还在）'));

function bgState(s) {
  return { running: '运行中', exited: '已退出', 'exited-error': '异常退出', killed: '已终止', failed: '启动失败' }[s] || s;
}

function fmtDur(ms) {
  const sec = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  if (sec < 60) return `${sec}s`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m${String(sec % 60).padStart(2, '0')}s`;
  return `${Math.floor(sec / 3600)}h${String(Math.floor((sec % 3600) / 60)).padStart(2, '0')}m`;
}

async function loadBg() {
  const chatId = store.state.chatId;
  if (!bgTasks.value.length) bgLoading.value = true;   // 首次拉取：显示「加载中…」而不是一片空白
  try {
    const res = await aiApi.getBackground(chatId || undefined);
    // 等回来时人可能已经切走了：别把上一条会话的清单写进这一条的页面
    if (store.state.chatId !== chatId) return;
    bgTasks.value = res?.tasks || [];
    bgHidden.value = res?.hidden || 0;
    bgErr.value = '';
  } catch (e) {
    if (store.state.chatId !== chatId) return;
    bgErr.value = e?.response?.data?.message || '后台任务列表读取失败';
  } finally {
    bgLoading.value = false;
  }
}

async function killBg(id) {
  try {
    await aiApi.killBackground(id, store.state.chatId || undefined);
    await loadBg();
  } catch (e) {
    bgErr.value = e?.response?.data?.message || '终止失败';
  }
}

watch(tab, (t) => {
  if (t === 'bg') loadBg();
  if (t === 'agents') loadAgents();
});
// 切会话：清单立刻换成空（等 loadBg 回来），不然会有几秒挂着上一条会话的任务
watch(() => store.state.chatId, () => {
  bgTasks.value = [];
  bgHidden.value = 0;
  agents.value = [];
  agMenu.value = null;
  ++agentsRequest;
  if (tab.value === 'bg') loadBg();
  if (tab.value === 'agents') loadAgents();
});
// 切到「文件」页或换工作目录时刷新变更预览
watch(
  () => [tab.value, props.cwd, props.labGit],
  () => {
    if (tab.value === 'files' && props.labGit) loadChanges();
  }
);

/* 子智能体：一行一路的紧凑清单。SSE 推来的实时进度合并进列表，
   所以主 Agent 正在派活时不用刷新也能看到步数在涨。
   卡片本身只承担两件事：点 = 看执行步骤弹窗，右键 = 停止/删除。人工下发已经撤掉
   （第七十六轮他定的：派发是 AI 的活，侧栏不再替人派）。 */
const agents = ref([]);
const agMenu = ref(null);
const agPos = ref({ x: 0, y: 0 });
let agTimer = null;

function agentState(s) {
  return { queued: '排队中', running: '运行中', done: '已交回', failed: '失败', killed: '已停止' }[s] || s;
}

function mergeLive(list) {
  const live = store.state.subagents || {};
  const byId = new Map(list.map((a) => [a.id, { ...a }]));
  for (const [id, l] of Object.entries(live)) {
    const row = byId.get(id) || { id, name: l.name, task: l.task || '', steps: 0, iter: 0, running: true };
    if (l.iter != null) row.iter = l.iter;
    if (l.phase) row.status = l.phase === 'tool' || l.phase === 'start' ? 'running' : l.phase;
    if (l.result) row.result_preview = String(l.result).slice(0, 160);
    if (l.error) row.error = l.error;
    row.running = row.status === 'running' || row.status === 'queued';
    byId.set(row.id, row);
  }
  return [...byId.values()].sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
}

let agentsRequest = 0;
async function loadAgents() {
  const chatId = store.state.chatId;
  const request = ++agentsRequest;
  try {
    const res = await aiApi.getSubagents(chatId || undefined);
    if (request !== agentsRequest || chatId !== store.state.chatId) return;
    agents.value = mergeLive(Array.isArray(res) ? res : []);
  } catch (e) {
    /* 列表读不到不影响其它面板，静默 */
  }
}

async function killAgent(id) {
  // chat_id 带上：归属在服务端判，别的会话的分身这颗键停不动（与后台任务同一口径）
  const r = await aiApi.killSubagent(id, store.state.chatId || undefined);
  toast(r?.message || '已请求停止', 'info');
  await loadAgents();
}

const runningAgents = computed(() => agents.value.filter((a) => a.running).length);

async function killAllAgents() {
  const n = runningAgents.value;
  if (!n) return;
  if (!(await confirmDialog(txt('chat.agent.stopAllConfirm', { n }), { okText: txt('chat.agent.stop'), danger: true }))) return;
  try {
    const r = await aiApi.killSubagentsByChat(store.state.chatId);
    toast(r?.message || `已请求停止 ${n} 个`, 'info');
  } catch (e) {
    /* 拦截器已提示 */
  }
  await loadAgents();
}

async function delAgent(id) {
  if (!(await confirmDialog('删除这个子智能体的记录？正在跑的会被停掉。'))) return;
  const r = await aiApi.deleteSubagent(id, store.state.chatId || undefined);
  toast(r?.message || '已删除', 'success');
  await loadAgents();
}

/** 右键菜单：贴着光标往下长，底部放不下就往上收（和标签条那份菜单同一算法） */
function openAgMenu(a, e) {
  agMenu.value = a;
  agPos.value = {
    x: Math.max(6, Math.min(e.clientX, window.innerWidth - 200)),
    y: Math.max(6, Math.min(e.clientY, window.innerHeight - 108)),
  };
}
async function stopFromMenu() {
  const a = agMenu.value;
  agMenu.value = null;
  if (a) await killAgent(a.id);
}
async function removeFromMenu() {
  const a = agMenu.value;
  agMenu.value = null;
  if (a) await delAgent(a.id);
}

// 主 Agent 派了新分身时立刻同步一次，避免等 5s 轮询
watch(
  () => Object.keys(store.state.subagents || {}).length,
  () => { if (tab.value === 'agents') loadAgents(); }
);

onMounted(() => {
  if (tab.value === 'agents') loadAgents();
  bgTimer = setInterval(() => { if (tab.value === 'bg' && !collapsed.value) loadBg(); }, 5000);
  agTimer = setInterval(() => { if (tab.value === 'agents' && !collapsed.value) loadAgents(); }, 5000);
});
onUnmounted(() => {
  if (bgTimer) clearInterval(bgTimer);
  if (agTimer) clearInterval(agTimer);
});


const approvalLabel = computed(
  () => approvalLabels[props.approvalMode] || props.approvalMode
);

function taskStatusLabel(s) {
  return TASK_STATUS.find((x) => x.value === s)?.label || s || '待办';
}

function taskIcon(status) {
  return {
    pending: 'fas fa-circle',
    doing: 'fas fa-circle',   // 实际渲染用 BusyIcon（会转的点阵环），这里只是兜底
    done: 'fas fa-circle-check',
    failed: 'fas fa-circle-xmark',
  }[status] || 'fas fa-circle';
}

function fmt(n) {
  return formatTokens(n || 0);
}

// 打开「设定窗口」时回填**你自己设的那个数**（props.contextConfigured），不是分母。
// 分母可能是被上游实测天花板封顶后的值（撞过超长才会），拿它回填等于把你的设置
// 悄悄改小 —— 用户一按确定就丢掉了原来那个数。
watch(ctxOpen, (v) => {
  if (v) ctxLimit.value = Number(props.contextConfigured) || Number(props.contextLimit) || 0;
});

function saveCtx() {
  emit('set-context', Number(ctxLimit.value) || 0);
  ctxOpen.value = false;
}
</script>

<style scoped>
/* 右栏：对齐参考图环境信息/任务清单面板 */
/* 面板切换动画：DOM 保留（懒渲染 + 状态不丢），显示交给 is-active，
   切过来时淡入并向上 4px 收位 —— 之前是硬切，切标签时视觉上会「跳」一下。 */
.dock-panel { display: none; }
.dock-panel.is-active { display: block; animation: dock-panel-in 0.16s var(--ease, ease-out) both; }
@keyframes row-in {
  from { opacity: 0; transform: translateY(3px); }
  to { opacity: 1; transform: none; }
}
@keyframes dock-panel-in {
  from { opacity: 0; transform: translateY(4px); }
  to { opacity: 1; transform: none; }
}
html[data-motion='off'] .dock-panel.is-active,
html[data-motion='off'] .bg-item,
html[data-motion='off'] .task { animation: none; }

.dock {
  width: var(--dock-w, 300px);
  flex-shrink: 0;
  border-left: 0;
  background: transparent;
  display: flex;
  flex-direction: column;
  min-height: 0;
  padding: 10px 10px 10px 0;
  position: relative;
  transition: width var(--dur) var(--ease);
}
.dock.collapsed { width: 36px; padding-right: 0; }
/* 贴边临时探出：占排版位置把消息区推过去（浮层盖法在半透明主题下会让两层文字叠在一起） */
.dock.collapsed.peek { width: var(--dock-w, 300px); padding: 10px; }
.dock.collapsed.peek .dock-toggle { left: -14px; }
.dock-inner {
  display: flex;
  flex-direction: column;
  min-height: 0;
  flex: 1;
  background: var(--bg-elev);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  box-shadow: var(--shadow-soft);
  overflow: hidden;
}
.dock-toggle {
  position: absolute;
  left: -14px;
  top: 18px;
  z-index: 5;
  width: 28px;
  height: 28px;
  border-radius: 50%;
  border: 1px solid var(--border);
  background: var(--bg-panel);
  color: var(--text-2);
  display: grid;
  place-items: center;
}
.dock-toggle:hover { color: var(--text); background: var(--bg-hover); }
.dock.collapsed .dock-toggle { left: 2px; }
.dock-body {
  flex: 1;
  overflow: auto;
  padding: 12px;
}
h4 {
  margin: 0 0 8px;
  font-size: 11px;
  color: var(--text-3);
  font-weight: 600;
}
section + section,
section h4 + .card { margin-bottom: 14px; }
section h4 + h4 { margin-top: 14px; }
.card {
  background: var(--bg-panel);
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-sm);
  padding: 10px;
}
.muted { color: var(--text-3); font-size: 12px; }
.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 0;
  border-bottom: 1px solid var(--border-soft);
  font-size: 12px;
}
.row:last-child { border-bottom: 0; }
.grow { flex: 1; min-width: 0; }
/* 标签条右键菜单：勾选态用对勾方块，未选用空方块 */
.dock-tabs-menu { min-width: 168px; }
.dtm-hint { padding: 6px 10px 4px; font-size: 11px; color: var(--text-3); }
.dtm-sep { height: 1px; margin: 4px 2px; background: var(--border-soft); }
.dock-tabs-menu i.fa-square-check { color: var(--accent); }
.dock-tabs-menu i.fa-square { color: var(--text-3); }
.mono {
  font-family: var(--mono);
  font-size: 11px;
  word-break: break-all;
}
/* 后台任务列表 */
section h4 .refresh { margin-left: auto; }
.loading-row { display: flex; align-items: center; gap: 6px; padding: 8px 0; }
.bg-item {
  animation: row-in 0.16s var(--ease, ease-out) both;
  padding: 8px 0; border-bottom: 1px solid var(--border-soft); }
.bg-item:last-child { border-bottom: 0; }
.bg-item .row { border-bottom: 0; padding: 2px 0; }
.bg-item .small { font-size: 11px; gap: 10px; justify-content: flex-start; }
/* 后台命令：和计划标题一样，单行省略、点了摊开（窄栏里长命令会把整行挤爆） */
.bg-item .cmd {
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
}
.bg-item .cmd.open { white-space: normal; overflow: visible; word-break: break-all; }
/* 返回日志：默认只有一行（多出来用省略号），点一下整段铺开；再点收回。
   以前是 140px 的滚动框 —— 一条任务就把面板占掉一半，几条叠起来谁也看不清。 */
.bg-tail {
  margin: 6px 0 0;
  padding: 6px 8px;
  max-height: 1.6em;
  overflow: hidden;
  background: var(--bg-elev);
  border-radius: var(--radius-sm);
  font-family: var(--mono);
  font-size: 11px;
  color: var(--text-3);
  white-space: pre;
  text-overflow: ellipsis;
  cursor: pointer;
}
.bg-tail.open { max-height: 320px; overflow: auto; white-space: pre-wrap; }
/* 子智能体：一行一路。名称不换行、超出省略号；状态只留一颗红/绿点（红=还在跑，绿=已停下）。
   整行可点（开执行步骤弹窗），右键出停止/删除，所以这里不放按钮 —— 几路并排时一排键比名字还长。 */
.ag-row {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 6px 8px;
  border-radius: var(--radius-sm);
  cursor: pointer;
  min-width: 0;
}
.ag-row + .ag-row { margin-top: 2px; }
.ag-row:hover { background: var(--bg-elev); }
.ag-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; }
.ag-dot { width: 8px; height: 8px; border-radius: 50%; flex: none; }
.ag-dot.run { background: var(--danger); }
.ag-dot.stop { background: var(--success, var(--diff-add)); }
/* 修改历史：标题是文件名，下面那行才是路径，两行都不换行 */
.hist-name { font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.hist-path { font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bg-tail.err-text { color: var(--danger); }
.badge.err {
  color: var(--danger);
  border-color: var(--danger-line);
}
.badge {
  font-size: 10px;
  padding: 1px 7px;
  border-radius: 999px;
  border: 1px solid var(--border-strong);
  color: var(--text-3);
}
.badge.on {
  color: var(--ok);
  border-color: var(--ok);
  background: var(--ok-soft);
}
/* 工作区变更预览 */
.sub-head { display: flex; align-items: center; gap: 8px; margin: 14px 0 6px; font-size: 13px; }
.sub-head button { margin-left: auto; }
.chg-row { padding: 4px 0; }
.chg-flag {
  font-family: var(--mono);
  font-size: 10px;
  min-width: 22px;
  text-align: center;
  color: var(--text-3);
}
.chg-flag.add { color: var(--ok); }
.chg-flag.del { color: var(--danger); }
.chg-flag.mod { color: var(--gold); }
.ellip { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.chg-stat {
  font-family: var(--mono);
  font-size: 11px;
  color: var(--text-3);
  white-space: pre-wrap;
  max-height: 120px;
  overflow: auto;
  padding: 6px 8px;
  background: var(--bg-elev);
  border-radius: var(--radius-sm);
}
.actions { display: flex; gap: 8px; margin-top: 8px; }
.tip { margin: 6px 0 0; font-size: 11px; opacity: 0.8; }
.task {
  animation: row-in 0.16s var(--ease, ease-out) both;
  display: flex;
  gap: 8px;
  align-items: center;      /* 图标和文字上下对齐（原来顶对齐，图标比文字高半行） */
  padding: 8px 0;
  border-bottom: 1px solid var(--border-soft);
  font-size: 12px;
}
.task:last-child { border-bottom: 0; }
.task .task-icon {
  width: 14px;
  height: 14px;
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  line-height: 1;
}
.task .t {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;             /* 点一下摊开全文，再点收起 */
}
.task .t.open { white-space: normal; overflow: visible; word-break: break-word; }
.task.is-done .t {
  color: var(--text-3);
  text-decoration: line-through;
}
.task.is-failed .t { color: var(--danger); }
.file {
  display: flex;
  gap: 8px;
  align-items: center;
  padding: 6px 4px;
  font-size: 11px;
  color: var(--text-2);
}
.file .mono {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.chip {
  background: var(--bg-hover);
  border: 1px solid var(--border-soft);
  border-radius: 999px;
  padding: 3px 8px;
  font-size: 11px;
}
.insert-item {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  font-family: var(--mono);
  font-size: 11px;
  color: var(--text-2);
  padding: 4px 0;
  border-bottom: 1px solid var(--border-soft);
}
.insert-item .insert-text {
  flex: 1 1 auto;
  min-width: 0;
  white-space: pre-wrap;
  word-break: break-word;
}
.insert-item .insert-x {
  flex: 0 0 auto;
  border: 0;
  background: none;
  color: var(--text-3);
  font-size: 14px;
  line-height: 1;
  padding: 0 2px;
  cursor: pointer;
  border-radius: 4px;
}
.insert-item .insert-x:hover {
  color: var(--danger);
  background: var(--bg-2);
}
.actions {
  display: flex;
  gap: 8px;
  margin-top: 10px;
}
.btn {
  border: 1px solid var(--border);
  background: var(--bg-hover);
  color: var(--text);
  border-radius: var(--radius-xs);
  padding: 6px 12px;
  font-size: 12px;
}
.btn:disabled { opacity: 0.45; }
.mini-select {
  background: var(--bg-elev);
  border: 1px solid var(--border);
  color: var(--text-2);
  border-radius: 4px;
  font-size: 11px;
  padding: 2px 4px;
}

/* 监工页 */
.ck-tpl {
  margin: 8px 0 0;
  padding: 8px;
  max-height: 220px;
  overflow: auto;
  border: 1px dashed var(--border-strong);
  border-radius: var(--radius-xs);
  background: var(--bg-panel);
  font-family: var(--mono);
  font-size: 11px;
  line-height: 1.6;
  white-space: pre-wrap;
  color: var(--text-2);
}
.ck-file { font-family: var(--mono); font-size: 11px; word-break: break-all; margin-bottom: 6px; }
.ck-case { padding: 6px 0; border-top: 1px solid var(--border-soft); }
.ck-case:first-of-type { border-top: 0; }
.ck-name { font-size: 12.5px; }
.ck-asserts { font-size: 11px; line-height: 1.6; margin-top: 2px; }
.ck-errs { margin-top: 8px; display: flex; flex-direction: column; gap: 3px; }
.ck-bad { color: var(--danger); font-size: 11.5px; }
.ck-run { padding: 6px 0; border-top: 1px solid var(--border-soft); }
.ck-run:first-child { border-top: 0; }
.ck-hd { display: flex; align-items: center; gap: 6px; font-size: 12.5px; }
.ck-hd .nm { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ck-run.is-pass i { color: var(--ok, #3fb950); }
.ck-run.is-fail i { color: var(--danger); }
.ck-run.is-run i { color: var(--accent); }
.ck-line { font-size: 11.5px; line-height: 1.6; padding-left: 18px; word-break: break-word; }
.ck-line.bad { color: var(--danger); }
.ck-acts { margin-top: 8px; }

/* ---------------- 监工控制台 ---------------- */
.sup-console { display: flex; flex-direction: column; gap: 8px; margin-bottom: 10px; }
.sup-input {
  width: 100%;
  resize: vertical;
  min-height: 62px;
  padding: 8px 10px;
  border: 1px solid var(--border-soft);
  border-radius: 10px;
  background: var(--surface-2, transparent);
  color: var(--text);
  font: inherit;
  font-size: 12.5px;
  line-height: 1.6;
}
.sup-input:focus { outline: none; border-color: var(--accent); }
.sup-acts { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.sup-hint { font-size: 11px; color: var(--text-3); margin-left: auto; }
.sup-status { font-size: 11.5px; color: var(--text-3); line-height: 1.6; }
.sup-status i { margin-right: 5px; color: var(--accent); }
.sup-turns { display: flex; flex-direction: column; gap: 8px; }
.sup-turn { font-size: 12.5px; line-height: 1.65; word-break: break-word; }
.sup-turn.is-user {
  align-self: flex-end;
  max-width: 92%;
  padding: 6px 10px;
  border-radius: 10px;
  background: var(--surface-2, rgba(255, 255, 255, .06));
  color: var(--text-2);
}
.sup-turn.is-sup { padding: 2px 0 2px 9px; border-left: 2px solid var(--accent); }
.sup-turn.is-cmd { color: var(--text-2); }
.sup-turn.is-cmd .t { font-size: 11.5px; color: var(--text-3); }
.sup-turn.is-cmd pre {
  margin: 4px 0 0;
  padding: 6px 8px;
  max-height: 132px;
  overflow: auto;
  border-radius: 8px;
  background: var(--surface-2, rgba(255, 255, 255, .04));
  font-size: 11.5px;
  white-space: pre-wrap;
}
.sup-turn.is-note { font-size: 11.5px; color: var(--text-2); line-height: 1.7; }
.sup-turn.is-ok { color: var(--ok); }
.sup-turn.is-bad { color: var(--danger); }
.s-steps { display: flex; flex-wrap: wrap; gap: 4px; margin-bottom: 4px; }
.s-chip {
  padding: 1px 6px;
  border: 1px solid var(--border-soft);
  border-radius: 999px;
  font-size: 11px;
  color: var(--text-3);
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.s-chip.bad { color: var(--danger); border-color: var(--danger); }
.s-chip.note { border-style: dashed; }
.s-text { color: var(--text); }
.s-caret { color: var(--accent); animation: sup-blink 1s steps(2) infinite; }
@keyframes sup-blink { 0%, 49% { opacity: 1; } 50%, 100% { opacity: 0; } }
.sup-manual { margin-top: 12px; border-top: 1px solid var(--border-soft); padding-top: 8px; }
.sup-manual > summary { cursor: pointer; font-size: 11.5px; color: var(--text-3); }
 html[data-motion='off'] .s-caret{ animation: none; } 
</style>
