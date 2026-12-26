<template>
  <div class="msg" :class="['role-' + role, spkClass, { busy }]">
    <div class="meta">
      <span class="who">{{ whoLabel }}</span>
      <span v-if="promptBypass" class="bypass-mark" title="此条消息不含系统提示词">
        <i class="fas fa-circle-exclamation" aria-hidden="true"></i><span>不含系统提示词</span>
      </span>
      <span v-if="model_name" class="dim">{{ model_name }}</span>
      <span v-if="usage" class="dim">入 {{ usage.prompt_tokens || 0 }} · 出 {{ usage.completion_tokens || 0 }}</span>
      <button class="link-btn" type="button" @click="copyBody">复制</button>
      <button
        v-if="role === 'user' && canRetract"
        class="link-btn"
        type="button"
        title="删除此后消息（不改动文件）"
        @click="$emit('retract', { id: msgId, content, index })"
      >撤回</button>
      <button
        v-if="role === 'user' && canRetract"
        class="link-btn"
        type="button"
        title="回退此后文件改动（保留消息）"
        @click="$emit('revert-from', { id: msgId })"
      >从此回退</button>
    </div>

    <details v-if="role !== 'user' && turnContext?.length" class="turn-context">
      <summary>已注入上下文 <span>{{ turnContext.length }} 项</span></summary>
      <div class="turn-context-items">
        <section v-for="(entry, i) in turnContext" :key="i">
          <div>{{ entry.label }}</div>
          <pre v-if="entry.content">{{ entry.content }}</pre>
          <small v-if="entry.truncated">仅显示部分内容</small>
        </section>
      </div>
    </details>
    <!-- 时间线：工具 / 思考 / 正文交错 -->
    <template v-if="role !== 'user'">
      <!-- 老消息的轨迹在打开会话时是折叠的（一条会话几百条 × 几十 KB，全量回传要十几兆）。
           数据仍在库里，点这里单独取回来，不用为了看一个旧回合的轨迹把整条会话重载。 -->
      <div v-if="stepsFolded && !(steps || []).length" class="step fold step-folded">
        <i class="fas fa-box-archive"></i>
        <span>这一段的历史轨迹已折叠以加快加载</span>
        <button class="link-btn" type="button" :disabled="loadingSteps" @click="$emit('load-steps')">
          {{ loadingSteps ? '加载中…' : '加载轨迹' }}
        </button>
      </div>
      <!-- 完全折叠：固定一行只显示当前动作；完成后显示这段已完成与用时，不随步骤变长、不滚动 -->
      <template v-if="detailMode === 'minimal'">
        <div v-if="hasWorkSteps" class="work-mini" :class="{ done: !busy }" aria-live="polite">
          <BusyIcon v-if="busy" :size="12" />
          <i v-else class="fas fa-circle-check" aria-hidden="true"></i>
          <span class="work-mini-text">{{ minimalStatusText }}</span>
        </div>
        <template v-for="(item, i) in timeline" :key="'min-' + i">
          <div v-if="item.kind === 'text' && item.text" class="body-wrap">
            <div
              class="body md ef-bubble"
              :class="{ clamped: prefs.longCollapse && !textOpen[i] && isLongText(item.text) }"
              @mousedown="stopReplyPathSelection" @click="onMdClick"
              v-rich-markdown
              v-stream-tail="liveReady(i) ? liveSrc : null"
              v-html="caret(renderMarkdownCached(liveReady(i) ? liveSrc : item.text), caretAt('text', i))"
            ></div>
            <button
              v-if="prefs.longCollapse && isLongText(item.text)"
              class="link-btn unfold"
              type="button"
              @click="textOpen[i] = !textOpen[i]"
            >{{ textOpen[i] ? '收起' : `展开回复（${lineCount(item.text)} 行）` }}</button>
          </div>
        </template>
        <div v-if="!timeline.length" class="body md ef-bubble" @mousedown="stopReplyPathSelection" @click="onMdClick" v-rich-markdown v-html="renderMarkdownCached(content)"></div>
      </template>

      <!-- 默认折叠：每步一行「工具名 · 参数」，过长省略、无卡片底栏；点击可在下方展开详情 -->
      <template v-else-if="detailMode === 'compact'">
        <template v-for="(item, i) in timeline" :key="'cmp-' + i">
          <template v-if="!item.hide">
            <div v-if="item.kind === 'text' && item.text" class="body-wrap">
              <div
                class="body md ef-bubble"
                :class="{ clamped: prefs.longCollapse && !textOpen[i] && isLongText(item.text) }"
                @mousedown="stopReplyPathSelection" @click="onMdClick"
                v-rich-markdown
                v-stream-tail="liveReady(i) ? liveSrc : null"
                v-html="caret(renderMarkdownCached(liveReady(i) ? liveSrc : item.text), caretAt('text', i))"
              ></div>
              <button
                v-if="prefs.longCollapse && isLongText(item.text)"
                class="link-btn unfold"
                type="button"
                @click="textOpen[i] = !textOpen[i]"
              >{{ textOpen[i] ? '收起' : `展开回复（${lineCount(item.text)} 行）` }}</button>
            </div>
            <div v-else-if="item.kind === 'reason' || item.kind === 'step'" class="step-line-wrap">
              <button
                class="step-line"
                type="button"
                :aria-expanded="!!compactOpen[i]"
                @click="toggleCompact(i)"
              >
                <BusyIcon v-if="compactPending(item, i)" :size="12" />
                <ThinkIcon v-else-if="item.kind === 'reason'" :size="13" />
                <i v-else :class="iconOf(item)" aria-hidden="true"></i>
                <span class="step-line-name">{{ compactName(item) }}</span>
                <template v-if="compactSummary(item)">
                  <span class="step-line-sep" aria-hidden="true">·</span>
                  <span class="step-line-summary" :title="compactSummary(item)">{{ compactSummary(item) }}</span>
                </template>
              </button>
              <div v-if="compactOpen[i]" class="step-line-detail">
                <template v-if="item.kind === 'reason'">
                  <div
                    v-if="prefs.reasonMarkdown"
                    class="reason-md md"
                    @mousedown="stopReplyPathSelection" @click="onMdClick"
                    v-rich-markdown
                    v-html="renderMarkdownCached(item.text)"
                  ></div>
                  <pre v-else class="compact-pre">{{ item.text }}</pre>
                </template>
                <template v-else>
                  <div v-if="item.type === 'note' || item.type === 'insert' || item.type === 'question'" class="compact-note">
                    {{ item.message || item.question || (item.items ? item.items.join('；') : '') }}
                  </div>
                  <div v-else-if="item.type === 'compress'" class="compact-note">{{ compressLine(item) }}</div>
                  <template v-else>
                    <CodeDiff v-if="item.diff?.length" :rows="item.diff" :path="pathOf(item)" compact />
                    <template v-else-if="stepView(item)">
                      <pre class="step-body compact-pre"><code class="hl" v-html="stepView(item).html"></code></pre>
                      <div v-if="stepView(item).truncated" class="step-more">
                        <i class="fas fa-circle-info" aria-hidden="true"></i>
                        <span>预览已截断（{{ stepView(item).text.length }} / {{ stepView(item).total }} 字），完整结果可点上方复制</span>
                      </div>
                    </template>
                    <div v-if="item.image_token" class="step-shot compact-shot">
                      <img v-if="!deadShots[item.image_token]" :src="`/api/ai/chat/image/${item.image_token}`" alt="" decoding="async" @error="deadShots[item.image_token] = true" />
                      <span v-else class="shot-dead">图片已被清理</span>
                    </div>
                  </template>
                </template>
              </div>
            </div>
          </template>
        </template>
        <div v-if="!timeline.length" class="body md ef-bubble" @mousedown="stopReplyPathSelection" @click="onMdClick" v-rich-markdown v-html="renderMarkdownCached(content)"></div>
      </template>

      <template v-else>
      <!-- 长回合折叠的是**上面**那段：最近几段一直留在眼前，流式时这个数跟着长，不用手动往下翻 -->
      <button
        v-if="foldFrom > 0"
        class="link-btn fold-top"
        type="button"
        @click="roundOpen = true"
      ><i class="fas fa-angle-double-up"></i> 展开这一轮更早的 {{ foldFrom }} 段</button>
      <template v-for="(item, i) in timeline" :key="i">
        <!-- 折起来的那些根本不进 DOM：v-show 只是 display:none，节点照建、markdown 照跑一遍
             marked + DOMPurify + hljs（实测一轮 30 段渲染 30 次），「收起」不等于「没加载」。
             外面这层 template 带着下标 i 走，里面的 v-else-if 链仍然按整条时间线判，位置不会串。 -->
        <template v-if="!hiddenByFold(i)">
        <!-- 思考卡在流式期间也不再自动摊开：以前 :open 里挂着 busy，所以「思考默认展开」没勾也照样展开。
             折叠只是不显示，内容仍在收、仍入库、仍进上下文；卡片只留一个标题（跑的时候带转圈 +「思考中…」）。
             「思考中」只给**还在输出的那一段**：以前用的是整条消息级别的 busy，一轮里交错出的好几段思考
             全都显示「思考中…」，直到整个回合结束才一起变「思考过程」（他第七十四轮报的那条）。 -->
        <details v-if="item.kind === 'reason' && item.text" class="reason" :open="!!(item.open || prefs.reasonOpen)">
          <summary>
            <BusyIcon v-if="reasonLive(i)" :size="13" />
            <ThinkIcon v-else :size="14" />
            {{ reasonLive(i) ? '思考中…' : '思考过程' }}
          </summary>
          <!-- 光标进思考框：正在输出的那段思考，圆点就跟在它的字后面。
               折叠时这段 <pre> 不可见，圆点自然也就看不见了 —— 这正是「折叠则不显示」的实现方式
               （所以**绝不能**把圆点放进 <summary>：那是折叠时唯一还露在外面的地方）。 -->
          <div
            v-if="prefs.reasonMarkdown"
            class="reason-md md"
            @mousedown="stopReplyPathSelection" @click="onMdClick"
            v-rich-markdown
            v-html="renderMarkdownCached(item.text)"
          ></div>
          <pre v-else>{{ item.text }}<span v-if="caretAt('reason', i)" class="caret-dot"></span></pre>
        </details>

        <!-- 一整组工具调用折叠成的一行（点开才铺开，正文之前不打扰） -->
        <div
          v-else-if="isFoldHead(i)"
          class="step fold"
          role="button"
          tabindex="0"
          @click="toggleGroup(i)"
          @keydown.enter.prevent="toggleGroup(i)"
        >
          <i class="fas fa-screwdriver-wrench"></i>
          <span>{{ isFoldHead(i).len }} 步工具调用</span>
          <button class="link-btn" type="button" @click.stop="toggleGroup(i)">展开</button>
        </div>

        <div
          v-else-if="item.kind === 'step' && !item.hide && !stepsHidden(i)"
          class="step"
          :class="['t-' + (item.type || 'tool'), { edit: isEdit(item) && item.type === 'result', err: !!item.error }]"
        >
          <div class="step-head" :class="{ clickable: isEdit(item) && item.diff?.length }"
               @click="isEdit(item) && item.diff?.length ? toggleDiff(i) : null">
            <BusyIcon v-if="iconBusy(item)" :size="12" />
            <i v-else :class="iconOf(item)"></i>
            <span v-if="isEdit(item) && item.type === 'result'" class="verb">{{ verbOf(item) }}</span>
            <code v-else>{{ prettyToolName(item.name) || (item.type === 'note' ? 'note' : item.type === 'compress' ? '压缩上下文' : 'step') }}</code>
            <span v-if="pathOf(item)" class="path" :title="pathOf(item)">{{ pathOf(item) }}</span>
            <!-- 实际请求内容：命令原文 / 网址 / 短参数（结果卡已经从调用行并进了 args，见 timeline 那段配对） -->
            <code v-if="argsLine(item)" class="args" :title="argsLine(item)">{{ argsLine(item) }}</code>
            <span v-if="item.type === 'result' && item.new_file" class="badge">新建</span>
            <span v-if="item.diff?.length" class="nums">
              <span class="num-pos">+{{ countsOf(item).added }}</span>
              <span class="num-neg">-{{ countsOf(item).removed }}</span>
            </span>
            <button
              v-if="item.undo_id"
              class="link-btn"
              type="button"
              :disabled="item.undone"
              @click.stop="$emit('undo', item.ref || item)"
            >{{ item.undone ? '已撤销' : '撤销 ↺' }}</button>
            <button
              v-if="!flat && isEdit(item) && item.diff?.length"
              class="link-btn review"
              type="button"
              @click.stop="$emit('review', item.ref || item)"
            >{{ txt('chat.hist.review') }}</button>
            <!-- 子智能体那张卡：点它是为了看它到底跑了哪些步（第七十五轮他点名的缺口） -->
            <button
              v-if="item.subagentId"
              class="link-btn"
              type="button"
              @click.stop="$emit('open-subagent', item.subagentId)"
            >{{ txt('chat.agent.steps') }}</button>
            <!-- 展开之后要能收回去：以前那行「N 步工具调用」点开了就回不来，只能重进会话 -->
            <button
              v-if="isFoldTail(i)"
              class="link-btn"
              type="button"
              title="收起这组调用"
              @click.stop="toggleGroup(i)"
            >收起</button>
          </div>
          <div
            v-if="item.type === 'note'"
            class="step-note"
            :class="{ clickable: !!item.subagentId }"
            @click="item.subagentId ? $emit('open-subagent', item.subagentId) : null"
          >{{ item.message }}</div>
          <!-- 压缩上下文：一条卡看完「为什么压、压掉多少、压完剩多少」，摘要原文折叠在里面可展开 -->
          <div v-else-if="item.type === 'compress'" class="step-note">
            {{ compressLine(item) }}
            <div v-if="item.retry" class="cp-retry">{{ item.note || '正在重写摘要' }}</div>
            <!-- 实时输出：压缩本身要跑几分钟，展开就能看到摘要正在被写出来 ——
                 用来分辨「还在慢慢生成」还是「进程已经卡死」。写完（done）就自动收起来，
                 最终结果看上面那行 + 下面的「摘要原文」。 -->
            <details
              v-if="item.streaming && item.out"
              class="cp-detail"
              :open="item.phase === 'start' || item.phase === 'running'"
            >
              <summary>
                压缩输出（实时 {{ item.out.length }} 字<template v-if="Number(item.elapsed_ms) > 0">，已用 {{ Math.round(Number(item.elapsed_ms) / 1000) }}s</template>）
              </summary>
              <pre class="step-body cp-summary">{{ item.out }}</pre>
            </details>
            <details v-if="item.summary" class="cp-detail">
              <summary>摘要原文（{{ item.chars || item.summary.length }} 字）</summary>
              <pre class="step-body cp-summary">{{ item.summary }}</pre>
            </details>
          </div>
          <CodeDiff v-else-if="diffOpen(i) && item.diff?.length" :rows="item.diff" :path="pathOf(item)" :compact="!flat" />
          <div v-else-if="item.kind === 'step' && (stepView(item) || item.image_token)" class="step-body-wrap">
            <!-- 截图类工具：图直接显示在这条回执里（模型看到的和用户看到的是同一张）。
                 双击走内置查看器（缩放/拖拽看细节）；这里不再挂 <a> —— 图的地址是内存里的
                 30 分钟 token，开新标签页多半只会拿到一张过期的「图片已销毁」。 -->
            <div
              v-if="item.image_token"
              class="step-shot"
              :class="{ dead: deadShots[item.image_token] }"
              :role="deadShots[item.image_token] ? null : 'button'"
              :tabindex="deadShots[item.image_token] ? -1 : 0"
              :title="deadShots[item.image_token] ? '' : '双击放大'"
              @dblclick="deadShots[item.image_token] || iv.openViewer({ url: `/api/ai/chat/image/${item.image_token}`, title: `${item.name || '截图'} · 双击缩放` })"
              @keydown.enter="deadShots[item.image_token] || iv.openViewer({ url: `/api/ai/chat/image/${item.image_token}`, title: item.name || '截图' })"
            >
              <!-- 图片地址是服务端内存里的 30 分钟 token：重启或超时之后 <img> 会拿到 404。
                   以前留一个破图图标 + 「截图」两个字，看着像「AI 截了张打不开的图」；
                   现在直接说明这张已被清理（他要的口径），也不再让它可点/可双击。
                   这里**不写 loading="lazy"**（与下面用户附图同一口径）：懒加载的图在滚到附近之前
                   尺寸是 0，一进视口才开始请求、解码、再把布局撑高；那一刻视口已经被顶上去，
                   而原生懒加载的加载时机由浏览器决定，跟随底部根本抓不住它。
                   改成进 DOM 就请求（decoding="async" 只让解码不阻塞主线程，不影响请求时机）。 -->
              <img
                v-if="!deadShots[item.image_token]"
                :src="`/api/ai/chat/image/${item.image_token}`"
                alt=""
                decoding="async"
                @error="deadShots[item.image_token] = true"
              />
              <span v-else class="shot-dead">图片已被清理</span>
            </div>
            <button v-if="stepView(item)" class="copy-code" type="button" title="复制完整结果" @click.stop="copyText(stepView(item).full)">
              <i class="fas fa-copy"></i>
            </button>
            <template v-if="stepView(item)">
              <pre class="step-body" :title="stepView(item).truncated ? `仅预览前 ${stepView(item).text.length} 字，共 ${stepView(item).total} 字` : ''"><code class="hl" v-html="stepView(item).html"></code></pre>
              <div v-if="stepView(item).truncated" class="step-more">
                <i class="fas fa-circle-info" aria-hidden="true"></i>
                <span>预览已截断（{{ stepView(item).text.length }} / {{ stepView(item).total }} 字），完整结果可点右上角复制</span>
              </div>
            </template>
          </div>
        </div>

        <div
          v-else-if="item.kind === 'text' && item.text"
          class="body-wrap"
        >
          <div
            class="body md ef-bubble"
            :class="{ clamped: prefs.longCollapse && !textOpen[i] && isLongText(item.text) }"
            @mousedown="stopReplyPathSelection" @click="onMdClick"
            v-rich-markdown
            v-stream-tail="liveReady(i) ? liveSrc : null"
            v-html="caret(renderMarkdownCached(liveReady(i) ? liveSrc : item.text), caretAt('text', i))"
          ></div>
          <button
            v-if="prefs.longCollapse && isLongText(item.text)"
            class="link-btn unfold"
            type="button"
            @click="textOpen[i] = !textOpen[i]"
          >{{ textOpen[i] ? '收起' : `展开回复（${lineCount(item.text)} 行）` }}</button>
        </div>
        </template>
      </template>
      <div v-if="!timeline.length" class="body md ef-bubble" @mousedown="stopReplyPathSelection" @click="onMdClick" v-rich-markdown v-html="renderMarkdownCached(content)"></div>
      <ChatPhase v-if="busy && timeline.length" :phase="phase" />
      </template>
    </template>
    <div v-else class="body user-body ef-bubble ef-bubble--self">
      <template v-for="(sg, i) in userSegments" :key="i">
        <button
          v-if="sg.at"
          class="at-chip"
          type="button"
          :title="sg.session ? `复制会话引用 · ${sg.session}` : `点击复制：${sg.abs}${sg.hint || ''}`"
          @click="copyMention(sg.abs)"
        >{{ sg.name }}<small v-if="sg.session" class="chip-session-id">{{ sg.session.slice(0, 8) }}…{{ sg.session.slice(-4) }}</small></button>
        <div
          v-else-if="sg.img"
          class="step-shot user-shot"
          :class="{ dead: deadShots[sg.img] }"
          :role="deadShots[sg.img] ? null : 'button'"
          :tabindex="deadShots[sg.img] ? -1 : 0"
          :title="deadShots[sg.img] ? '' : '双击放大'"
          @dblclick="openShot(sg.img)"
          @keydown.enter="openShot(sg.img)"
        >
          <!-- 地址是服务端内存里的 token（30 分钟、重启即清）：取不到就一句人话，别留破图。
               不写 loading="lazy"：图就在自己那条消息里，且服务端是内存 token，懒加载省不下什么。 -->
          <img
            v-if="!deadShots[sg.img]"
            :src="`/api/ai/chat/image/${sg.img}`"
            alt=""
            @error="deadShots[sg.img] = true"
          />
          <span v-else class="shot-dead">图片已被清理</span>
        </div>
        <span v-else-if="sg.source" class="paste-chip" :title="sg.source"><DocFileIcon :size="18" /> {{ sg.source.split(/[\/]/).at(-1) }}</span>
        <span v-else-if="sg.doc" class="paste-chip" title="临时文档只在本轮可读"><DocFileIcon :size="18" /> 粘贴文本 {{ sg.doc }}.txt</span>
        <span v-else>{{ sg.text }}</span>
      </template>
    </div>
  </div>
</template>

<script setup>
import { computed, reactive, ref, watch, onUnmounted } from 'vue';
import { highlightCode, langFromPath, escapeHtml } from '../../utils/format';
import { diffStats } from '../../utils/diffview';
import CodeDiff from './CodeDiff.vue';
import ChatPhase from './ChatPhase.vue';
import { txt } from '../../copy';
import { renderMarkdownCached } from '../../utils/mdcache';

onUnmounted(() => { if (liveTimer) { clearTimeout(liveTimer); liveTimer = null; } });
import { withCaret } from '../../utils/caret';
import { streamReveal } from '../../utils/stream-reveal';
import { renderMermaid } from '../../utils/mermaid';
import { renderMath } from '../../utils/math';
import { decorateReplyLinks, replyPathOf, stopReplyPathSelection } from '../../utils/reply-links';
import { decodeSource } from '../../utils/dropped-files';
import { PASTE_MARKER } from '../../utils/paste-documents';
import { readMentions } from '../../utils/mentions';
import BusyIcon from '../../ui/BusyIcon.vue';
import ThinkIcon from '../../ui/ThinkIcon.vue';
import DocFileIcon from '../../ui/DocFileIcon.vue';
import { toast } from '../../stores/toast';
import { uiPrefs } from '../../stores/prefs';
import { imageViewer as iv } from '../../stores/viewer';

const prefs = uiPrefs.state;

const phase = computed(() => {
  const last = props.steps?.at(-1);
  if (last?.type === 'tool') {
    return last.name === 'write_file' || last.name === 'edit_file' ? 'editing' : 'working';
  }
  return 'thinking';
});

/** 光标只有一个来源：utils/caret 那一份，插到最后一个实义字符之后（详见该文件注释） */
function caret(html, on) {
  return on ? withCaret(html) : html;
}

const props = defineProps({
  role: { type: String, default: 'assistant' },
  content: { type: String, default: '' },
  /** 当前会话的工作目录：用来把 @path 里的相对路径补成可复制的绝对路径 */
  cwd: { type: String, default: '' },
  /** 这条会话在远端：路径按 posix 拼，否则按 Windows 的分隔符拼 */
  remote: { type: Boolean, default: false },
  reasoning: { type: String, default: '' },
  steps: { type: Array, default: () => [] },
  /** 服务端把这段的轨迹折叠了（老消息）：界面显示「加载轨迹」，由父组件补取 */
  stepsFolded: { type: Boolean, default: false },
  loadingSteps: { type: Boolean, default: false },
  timeline: { type: Array, default: null },
  usage: { type: Object, default: null },
  turnContext: { type: Array, default: null },
  model_name: { type: String, default: '' },
  // 托管模式：同一条会话里监工与工作者各说各的，空 = 普通对话
  speaker: { type: String, default: '' },
  /** /prompt-bypass 发出的消息：气泡旁标黄色感叹号，提醒不含系统提示词 */
  promptBypass: { type: Boolean, default: false },
  index: { type: Number, default: -1 },
  msgId: { type: Number, default: null },
  canRetract: { type: Boolean, default: false },
  busy: { type: Boolean, default: false },
  /** 本轮从开始到完成的工作耗时（ms）；老记录没有就显示「该段已完成」 */
  workMs: { type: Number, default: 0 },
  /** 子智能体步骤弹窗那一路：每一步都摊开。那个窗口存在的意义就是「它到底做了什么」，
   *  把工具组折成一行「N 步工具调用」等于把这扇窗要答的问题又藏回去了。 */
  flat: { type: Boolean, default: false },
});

defineEmits(['undo', 'review', 'retract', 'revert-from', 'open-subagent', 'load-steps']);

/* mermaid 出图的接线在 timeline 之后（见该 computed 下面）：签名要读它，写在它前面会在 setup 里踩 TDZ。 */

/**
 * 用户消息里的 @路径 芯片化。
 * 与输入框那边同一套记号：@ 必须在行首或空白后，token 到下一个空白/中文标点为止。
 * 一律走文本分段（不 v-html），所以模型或用户写的 HTML 仍然不可能被注入。
 */

function joinPath(base, rel) {
  const b = String(base || '');
  const win = !props.remote && /^[A-Za-z]:/.test(b);
  const sep = win ? '\\' : '/';
  const clean = String(rel || '').replace(/^\.\/+/, '');
  if (!b) return clean;
  if (/^[A-Za-z]:[\\/]/.test(clean) || clean.startsWith('/') || clean.startsWith('\\')) {
    // 绝对路径：Windows 下 '/x/y' 这种盘相对写法补上当前盘符，其余原样
    return win && clean.startsWith('/') && b ? b.slice(0, 2) + clean.replace(/\//g, sep) : clean;
  }
  const head = b.replace(/[\\/]+$/, '');
  const out = `${head}${sep}${clean.replace(/[\\/]/g, sep)}`;
  // 折叠 ./ 与 a/../（够用即可；这是给人看的绝对路径，不是解析器）
  const parts = out.split(sep);
  const stack = [];
  for (const p of parts) {
    if (!p || p === '.') continue;
    if (p === '..' && stack.length && !/^[A-Za-z]:$/.test(stack[stack.length - 1])) stack.pop();
    else stack.push(p);
  }
  return (win ? `${stack.shift() || ''}${stack.length ? sep : ''}` : sep) + stack.join(sep);
}

function mentionSegments(text) {
  const segs = [];
  let last = 0;
  for (const mention of readMentions(text)) {
    if (mention.start > last) segs.push({ text: text.slice(last, mention.start) });
    if (mention.session) {
      const suffix = mention.sessionParam ? `:${mention.sessionParam}` : '';
      segs.push({ at: true, name: '@' + mention.value + suffix, abs: text.slice(mention.start, mention.end), session: mention.session });
      last = mention.end;
      continue;
    }
    const token = mention.tool ? mention.value.slice(5) : mention.value;
    const abs = mention.tool ? token : mention.skill ? `@${token}` : joinPath(props.cwd, token);
    segs.push({ at: true, name: '@' + token, abs, tool: mention.tool,
      hint: !mention.tool && !mention.skill && abs === token ? '（相对会话目录）' : '' });
    last = mention.end;
  }
  if (last < text.length) segs.push({ text: text.slice(last) });
  return segs.length ? segs : [{ text }];
}

/**
 * 附图标记 [[img:token]]。发送时拼进正文（ChatPage.onSend），服务端 buildUpstreamContent 认它、
 * 模型真收到图 —— 但显示侧以前没人认，所以你发出去的图在自己气泡里只剩一对方括号。
 * 这里按同一串正则把正文切开，图片段直接画成缩略图（地址和工具截图共用那颗内存 token）。
 */

function splitImageMarkers(text) {
  const out = [];
  let last = 0;
  let m;
  PASTE_MARKER.lastIndex = 0;
  while ((m = PASTE_MARKER.exec(text))) {
    const before = text.slice(last, m.index).replace(/\s+$/, '');
    if (before) out.push(...mentionSegments(before));
    out.push(m[1] ? { img: m[1] } : m[2] ? { doc: m[2] } : { source: decodeSource(m[3]) });
    last = m.index + m[0].length;
  }
  const tail = text.slice(last).replace(/^\s+/, '');
  if (tail) out.push(...mentionSegments(tail));
  return out;
}

const userSegments = computed(() => {
  const text = String(props.content || '');
  return text.includes('[[img:') || text.includes('[[paste:') || text.includes('[[source:') ? splitImageMarkers(text) : mentionSegments(text);
});

function openShot(token) {
  if (deadShots[token]) return;
  iv.openViewer({ url: `/api/ai/chat/image/${token}`, title: '附图 · 双击缩放' });
}

async function copyMention(abs) {
  try {
    await navigator.clipboard.writeText(abs);
    toast(`已复制路径：${abs}`, 'success');
  } catch (e) {
    toast(`复制失败，路径是：${abs}`, 'warn', 6000);
  }
}

const openDiff = reactive({});
const textOpen = reactive({});
// 加载失败的截图 token（内存表 30 分钟就清，重启也清）：标出来换成一句人话，别留破图标
const deadShots = reactive({});

/** 托管模式下的说话人标签：普通对话仍是「你 / AI」，载荷一字不变 */
const whoLabel = computed(() => {
  // 监工替用户下发的命令也是一条 user 消息，得标出来，不然用户以为是自己说的
  if (props.speaker === 'supervisor') return '监工';
  if (props.role === 'user') return '你';
  if (props.speaker === 'worker') return '执行';
  return 'AI';
});
const spkClass = computed(() => (props.speaker ? 'spk-' + props.speaker : ''));

/** diff 默认展开（参考图：编辑卡一眼看到改动），用户点「收起」后记住 */
function diffOpen(i) {
  return i in openDiff ? openDiff[i] : true;
}

/** 时间线：优先用流式顺序（timeline），否则 steps+正文 */
const timeline = computed(() => {
  let items;
  if (Array.isArray(props.timeline) && props.timeline.length) {
    // 关键：step 的展示字段从 ref（steps 里的活对象）取，撤销等状态变化才会即时回写。
    // 条目自己没带 ref 时退回它本身 —— 不然一条没有 ref 的 step 会被展成空对象（type 全丢，整条渲染不出来）
    items = props.timeline.map((item) =>
      item.kind === 'step' ? { kind: 'step', ...(item.ref || item), ref: item.ref || item } : item
    );
  } else {
    /* 重进会话这一路：库里只有 content / reasoning / steps 三份。
       顺序全靠 steps —— 从 #241 起正文段落存 `type:'text'`，从 #251 起思考也存
       `type:'reason'` 并占它真实出现的位置，于是「思考 ↔ 正文」的交错可以原样还原。
       `reasoning` 列是全回合拼成的一整块，只在 steps 里连一条 reason 段都没有时才拿来兜底
       （老消息、或整回合只思考没正文的回合），否则它会以「整块顶在最前面」的形式
       把前后两段正文强行分开 —— 他报的就是这个。 */
    const out = [];
    let hasSeg = false;
    let hasReasonSeg = false;
    for (const s of props.steps || []) {
      if (s && s.type === 'reason') {
        hasReasonSeg = true;
        if (s.text) out.push({ kind: 'reason', text: String(s.text) });
        continue;
      }
      if (s && s.type === 'text') {
        hasSeg = true;
        if (s.text) out.push({ kind: 'text', text: String(s.text) });
        continue;
      }
      out.push({ kind: 'step', ...s, ref: s });
    }
    if (!hasReasonSeg && props.reasoning && String(props.reasoning).trim()) {
      out.unshift({ kind: 'reason', text: String(props.reasoning) });
    }
    if (!hasSeg && props.content) out.push({ kind: 'text', text: props.content });
    items = out;
  }
  // 旧版本写入的历史压缩跳过卡不再展示；手动压缩与达线触发都会直接执行压缩。
  items = items.filter((item) => !(item.kind === 'step' && item.type === 'compress' && item.phase === 'skipped'));
  // 工具调用行与它的结果行成对出现时，只留结果行（编辑卡一张就够）——
  // 但**调用参数不能跟着一起消失**：run_command 的卡片以前只剩「run_command + 输出」，
  // 命令原文（ls）压根没地方看，刷新后也一样（他第七十四轮报的那条）。这里把 args 并进结果卡。
  for (let i = 0; i < items.length; i++) {
    const cur = items[i];
    const next = items[i + 1];
    if (
      cur.kind === 'step' && cur.type === 'tool' &&
      next?.kind === 'step' && next.type === 'result' && next.name === cur.name
    ) {
      if (next.args == null) next.args = cur.args;
      items[i] = { ...cur, hide: true };
    }
  }
  return items;
});

/* ── 工作步骤详细程度：只影响显示，不影响时间线数据 ────────────────
   full = 当前完整卡片；compact = 每步一行摘要（无卡片底栏，可点开详情）；
   minimal = 固定一行只显示当前动作，完成后只显示「该段已完成…」。 */
const detailMode = computed(() => {
  if (props.flat) return 'full';
  const v = prefs.stepDetail;
  return v === 'compact' || v === 'minimal' ? v : 'full';
});
const compactOpen = reactive({});
function toggleCompact(i) {
  if (compactOpen[i]) delete compactOpen[i];
  else compactOpen[i] = true;
}
function compactPending(item, i) {
  return (item.kind === 'reason' && reasonLive(i)) || (item.kind === 'step' && iconBusy(item));
}
const COMPACT_NAMES = {
  write_file: '写入', edit_file: '编辑', read_file: '读取', view_image: '读取图片',
  run_command: '运行命令', run_background: '后台运行', list_dir: '列出目录',
  grep: '搜索', glob: '查找文件', delete_file: '删除', delete_dir: '删除目录',
  rename_file: '重命名', create_dir: '新建目录',
};
function oneLineText(value, max = 600) {
  const t = String(value ?? '').replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max) + '…' : t;
}
function compactName(item) {
  if (!item) return '';
  if (item.kind === 'reason') return '思考';
  if (item.kind === 'text') return '回复';
  const n = item.name || '';
  if (COMPACT_NAMES[n]) return COMPACT_NAMES[n];
  if (n) return prettyToolName(n);
  if (item.type === 'note') return '提示';
  if (item.type === 'compress') return '压缩上下文';
  if (item.type === 'question') return '提问';
  return item.type || '步骤';
}
function compactSummary(item) {
  if (!item) return '';
  if (item.kind === 'reason') return oneLineText(item.text, 600);
  if (item.kind !== 'step') return '';
  if (item.type === 'note' || item.type === 'insert') return oneLineText(item.message || (item.items ? item.items.join('；') : ''), 600);
  if (item.type === 'question') return oneLineText(item.question || item.message || '', 600);
  if (item.type === 'compress') return oneLineText(compressLine(item), 600);
  const parts = [];
  const path = pathOf(item);
  if (path) parts.push(path);
  else {
    const args = argsLine(item);
    if (args) parts.push(args);
  }
  if (item.diff?.length) {
    const c = countsOf(item);
    parts.push(`+${c.added} -${c.removed}`);
  }
  if (!parts.length && item.error) parts.push(item.error);
  if (!parts.length && item.output != null) {
    parts.push(typeof item.output === 'string' ? item.output : JSON.stringify(item.output));
  }
  return oneLineText(parts.join(' '), 600);
}
const hasWorkSteps = computed(() => timeline.value.some((it) =>
  it.kind === 'reason' || (it.kind === 'step' && !(it.type === 'compress' && it.phase === 'skipped'))));
function formatWorkDuration(ms) {
  const total = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  return `${Math.floor(total / 60)}分${total % 60}秒`;
}
const minimalStatusText = computed(() => {
  if (!props.busy) {
    const ms = Number(props.workMs) || 0;
    return ms > 0 ? `该段已完成，用时${formatWorkDuration(ms)}` : '该段已完成';
  }
  const tl = timeline.value || [];
  for (let i = tl.length - 1; i >= 0; i--) {
    const it = tl[i];
    if (!it) continue;
    if (it.kind === 'text') {
      if (String(it.text || '').trim()) return '输出中…';
      continue;
    }
    if (it.kind === 'reason') return '思考中…';
    if (it.kind === 'step') {
      if (it.type === 'note') return oneLineText(it.message || '处理中…', 48) || '处理中…';
      if (it.type === 'compress') return '压缩上下文中…';
      if (it.type === 'question') return '等待回答…';
      if (it.type === 'insert') return '正在插入提示词…';
      const name = prettyToolName(it.name) || '工具';
      return it.type === 'result' ? `调用 ${name} 已完成 · 思考中…` : `调用 ${name}…`;
    }
  }
  return '思考中…';
});

/**
 * 流式正文的渲染节流。
 *
 * 流式时 content 每 30ms 变一次，每变一次都整段 marked + DOMPurify + hljs 重跑一遍 ——
 * 一条长回复（几千字、带代码块）光这一项就能把主线程占满，表现就是「打字像在拖」。
 * 这里只对**最后一段正在流式的正文**做 100ms 节流（约 10 次/秒）：
 * 视觉上仍然连贯，CPU 掉一个数量级；已经定稿的段落走缓存，不受影响。
 */
const liveSrc = ref('');
let liveLatest = '';
let liveTimer = null;
const liveIdx = computed(() => {
  if (!props.busy) return -1;
  const list = timeline.value;
  const last = list.length - 1;
  return last >= 0 && list[last] && list[last].kind === 'text' ? last : -1;
});
watch([
  liveIdx,
  () => liveIdx.value < 0 ? '' : String(timeline.value[liveIdx.value].text || ''),
], ([index, text], [previousIndex]) => {
  liveLatest = text;
  // 节流同一段的增量，不把上一段的正文短暂显示到新段里。
  if (index !== previousIndex || index < 0) {
    clearTimeout(liveTimer);
    liveTimer = null;
    liveSrc.value = text;
    return;
  }
  if (liveTimer) return;
  liveTimer = setTimeout(() => {
    liveTimer = null;
    liveSrc.value = liveLatest;
  }, 100);
}, { immediate: true });
function liveReady(i) { return i >= 0 && i === liveIdx.value; }

/**
 * 生成中那枚圆点该落在哪 —— **只有一个位置**：正在输出的那一段。
 *
 * 三个分支（他第八十三轮重新拍的口径，替换掉之前「钉在最后一段正文上」那套）：
 *   · 尾部是正文 → 挂在它末尾（正常在写字）
 *   · 尾部是思考 → 挂进思考框的内容末尾；思考框折叠着就看不见（＝不显示）
 *   · 尾部是工具卡 / note / 压缩卡 → **不放**（那时模型在干活、不在写字），由下面那行 `.phase` 表示在跑
 *
 * 为什么把旧口径换掉：旧的是「时间线里最后一条**正文**」，本意是「工具执行期间也得有个光标」。
 * 但它的实际形状是他天天看到的那样 —— 一段话说完了、接着去调工具，那枚圆点还粘在已经说完的
 * 那句话末尾，看上去像卡住了（他报的「光标会卡在那」）。他明确要求：这种情况应该消失，
 * 或者在思考时进思考框。所以判据从「最后一条正文」改成「最后一个可见条目」。
 *
 * 「可见」= 没被 hide（调用行与结果行配对后调用行隐藏）、也没被长回合的向上折叠藏起来。
 */
const caretSlot = computed(() => {
  if (!props.busy) return null;
  // 只有正在流式输出的那条消息才带 timeline（chatStore 实时往 in push）；重进会话走的是
  // content/reasoning/steps 重建那条路，timeline 是 null，天然不该有光标在闪。
  if (!Array.isArray(props.timeline) || !props.timeline.length) return null;
  const tl = timeline.value || [];
  for (let i = tl.length - 1; i >= 0; i--) {
    const it = tl[i];
    if (!it) continue;
    if (it.kind === 'step' && it.hide) continue;   // 与结果配对的调用行：不渲染
    if (hiddenByFold(i)) continue;                 // 折起来的那些根本不进 DOM
    // 工具卡 / note / 压缩卡：模型在干活不在写字 —— 光标退场，交给 .phase 那行
    if (it.kind === 'step') return null;
    if (it.kind === 'text') return it.text ? { kind: 'text', i } : null;
    if (it.kind === 'reason') return String(it.text || '').trim() ? { kind: 'reason', i } : null;
  }
  return null;
});

/** 该给这一条挂光标吗（模板里两处共用同一个判据，免得两条路各判各的） */
function caretAt(kind, i) {
  const s = caretSlot.value;
  return !!s && s.kind === kind && s.i === i;
}

/**
 * 「这一段思考还在输出吗」。
 * busy 是整条消息级别的（这条会话有流在跑），一轮里可以交错出好几段思考，
 * 所以还得问一句：它是时间线尾部那一段吗？后面一旦落了工具卡或正文，这段就已经过去了。
 * note（限流/重试那类过程提示）不算交棒 —— 与 chatStore 里 tailReason 同一套走法。
 *
 * 还有一个必要条件：只有**正在流式输出**的那条消息才带 timeline（chatStore 实时往里 push，
 * 落库后重进会话走的是 content / reasoning / steps 那份重建路径，timeline 是 null）。
 * 不问这一句会漏两种真的错：重建出来的那段思考天然坐在时间线尾部（后面没有 type:'text' 的
 * 正文条目，整段正文只在老消息没分段时才补在末尾），于是历史消息被标成「思考中…」一直转圈；
 * 切回正在生成的会话时那一瞬也是这条路（openChat 先从库里重建，timeline 还没长出来）。
 */
function reasonLive(i) {
  if (!props.busy) return false;
  if (!Array.isArray(props.timeline) || !props.timeline.length) return false;
  const tl = timeline.value || [];
  for (let k = tl.length - 1; k >= 0; k--) {
    const it = tl[k];
    if (it.kind === 'reason' && it.text) return k === i;
    if (it.kind === 'text' && String(it.text || '').trim()) return false;
    if (it.kind === 'step' && it.type !== 'note' && !it.hide) return false;
  }
  return false;
}

/**
 * 卡片上那行「实际请求内容」。命令/网址类给原文（那就是他要看的 ls），
 * 其余把短参数摊成 k=v；正文、diff、路径这类已经有自己的位置（编辑卡/路径位），不在这儿重复。
 */
const ARGS_QUIET_KEYS = new Set(['path', 'new_path', 'content', 'text', 'diff', 'old_string', 'new_string', 'questions', 'options']);
const ARGS_LINE_CAP = 2000;
const argsLineCache = new WeakMap();
/** 一行摘要：命令原文 / 网址 / 短参数。
 *  参数按业界习惯写成 `key: "value"`（逗号分隔），不是 `key=value key=value` ——
 *  后者在只有一个参数时看着像「一行一个」，在 MCP 工具上尤其别扭。
 *  参数原文可能很长（例如一整段脚本），这里只留前 2000 字并缓存，避免每次渲染都重复拼接/塞进 DOM 和 title。
 */
function buildArgsLine(item) {
  const a = item && item.args;
  if (!a || typeof a !== 'object') return '';
  if (typeof a.command === 'string' && a.command) return a.command;
  if (typeof a.url === 'string' && a.url) return a.url;
  if (typeof a.query === 'string' && a.query) return a.query;
  const kv = Object.entries(a)
    .filter(([k, v]) => !ARGS_QUIET_KEYS.has(k) && (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'))
    .map(([k, v]) => `${k}: ${typeof v === 'string' ? JSON.stringify(v) : v}`);
  return kv.join(', ');
}
function argsLine(item) {
  if (!item) return '';
  const key = item.ref || item;
  const cached = argsLineCache.get(key);
  if (cached && cached.args === item.args) return cached.value;
  const raw = buildArgsLine(item);
  const value = raw.length > ARGS_LINE_CAP ? raw.slice(0, ARGS_LINE_CAP) + `…（共 ${raw.length} 字）` : raw;
  argsLineCache.set(key, { args: item.args, value });
  return value;
}

// v-html may change after a throttled stream tick. Run only on the actual Markdown node.
const checkReplyPaths = (paths, cwd) => window.khDesktop.checkReplyPaths(paths, cwd);
const drawRichMarkdown = (el) => {
  decorateReplyLinks(el, { cwd: props.cwd, check: !props.remote && window.khDesktop?.checkReplyPaths ? checkReplyPaths : undefined });
  renderMath(el);
  renderMermaid(el);
};
const vRichMarkdown = { mounted: drawRichMarkdown, updated: drawRichMarkdown };
const vStreamTail = { mounted: (el, binding) => streamReveal(el,binding.value),
  updated: (el, binding) => streamReveal(el,binding.value) };

/* 长回合向上折叠（#231 三条里的第二条）：一轮里段落一多，就把**上面**那些折起来，只留最近 ROUND_KEEP 段。
   流式时 foldFrom 跟着数组长度往前推，所以「最新那一段永远在眼前」，不必手动下翻；
   方向特意选向上而不是向下 —— 向下折会把刚吐出来的结论藏掉（原来长回复的 clamped 就是折下面，只适合单段正文）。
   隐藏用 v-if 而不是切数组：时间线的下标被审阅/折叠组/光标到处用着，切一刀就会串位。
   已知遮蔽（他这轮说先不修）：整组落在 foldFrom 之上时连组头也不渲染，于是看不出「工具调用自动折叠」勾选的差别。 */
const ROUND_KEEP = 14;
const roundOpen = ref(false);
const foldFrom = computed(() => (roundOpen.value ? 0 : Math.max(0, timeline.value.length - ROUND_KEEP)));
const hiddenByFold = (i) => {
  if (props.flat || roundOpen.value || i >= foldFrom.value) return false;
  // 折叠组跨过界线时不能只藏头：藏了头、成员又因为「在组里」不渲染，整组就凭空消失了
  // 判的是组**实际占到的那一段**（end），不是可见步数 len —— 中间夹了思考段时两者不等长
  const g = foldedGroup(i);
  if (g && g.end + 1 > foldFrom.value) return false;
  return true;
};

/* ── 连续的工具调用归成一组 ────────────────────────────────────────────
   开了「工具调用自动折叠」（设置 → 常规）且这一轮已经跑完时，整组收成一行
   「N 步工具调用 · 展开」；正在流式输出时永远不折（他这轮拍的：流式不折，只折历史），
   否则用户看不见 AI 在干嘛。只有一步不成组 —— 收成一行反而更难看。 */
const foldOpen = reactive({});
/* 只有真的工具调用才算「一步」。note（429 限流重试、越界说明、注入提示这些过程消息）、
   question、insert、compress 都不是模型在动手 —— 以前只排了 compress，
   结果两条连排的 note 就能自成一组「N 步工具调用」，把步数虚报出来。 */
const isToolStep = (it) => !!it && it.kind === 'step' && !it.hide && (it.type === 'tool' || it.type === 'result');
/* 调用行与结果行成对时调用行被 hide 掉了（上面那个配对循环），但它仍在数组里占位：
   连排判断必须把它算进同一段，否则 [调用,结果,调用,结果] 这种最常见的形状会被拆成一堆长度 1 的段，
   「N 步工具调用」这个折叠永远出不来。步数只数可见的那几张卡（一次调用一张结果）。 */
const isGluedToolLine = (it) => !!it && it.kind === 'step' && it.hide;
/**
 * 「不打断组」的条目：思考段与 note。
 * 这一条才是他报「勾选看不出区别」的主因：流式时 chatStore 每换一次产物就 push 一条新 reason
 * （见 chatStore 的 tailReason 走法），于是时间线长这样 —— 思考, 调用, 结果, 思考, 调用, 结果…
 * 按「必须严格连排」判组，每一段都只有 1 步，`len < 2` 永远不成立；
 * 而重进会话那条路是从 steps 重建的（思考不插在中间），组反倒成立。
 * 结果就是「刚跑完那会儿不折，重开这个会话才折」，看着像这个勾没接线。
 * 它们只是不把组切断，自己照常显示，也不算进步数。
 */
const isGroupGapLine = (it) => !!it && (it.kind === 'reason' || (it.kind === 'step' && it.type === 'note'));
const stepGroup = computed(() => {
  const map = new Map();
  const tl = timeline.value || [];
  let members = [];
  let count = 0;
  const flush = () => {
    if (count > 0) {
      // tail = 组里最后一张**看得见**的卡：「收起」那颗键挂它身上（挂隐藏行上就点不着）
      const tail = members.filter((j) => isToolStep(tl[j])).pop();
      for (const j of members) map.set(j, { start: members[0], end: members[members.length - 1], len: count, tail });
    }
    members = [];
    count = 0;
  };
  for (let i = 0; i < tl.length; i++) {
    const it = tl[i];
    if (isToolStep(it) || isGluedToolLine(it)) {
      members.push(i);
      if (isToolStep(it)) count += 1;
      continue;
    }
    if (isGroupGapLine(it)) continue;
    flush();
  }
  flush();
  return map;
});
function foldedGroup(i) {
  const g = stepGroup.value.get(i);
  if (!g || g.len < 2 || props.flat || !prefs.toolCollapse || props.busy) return null;
  return foldOpen[g.start] ? null : g;
}
function isFoldHead(i) {
  const g = foldedGroup(i);
  return g && g.start === i ? g : null;
}
function stepsHidden(i) {
  const g = foldedGroup(i);
  return !!g && g.start !== i;
}
/** 展开状态下组尾那张卡上的「收起」键（收回去就又是那一行「N 步工具调用」） */
function isFoldTail(i) {
  const g = stepGroup.value.get(i);
  if (!g || g.len < 2 || props.flat || !prefs.toolCollapse || props.busy) return null;
  return foldOpen[g.start] && g.tail === i ? g : null;
}
function toggleGroup(i) {
  const g = stepGroup.value.get(i);
  if (!g) return;
  if (foldOpen[g.start]) delete foldOpen[g.start];
  else foldOpen[g.start] = true;
}

/* MCP 工具名在界面上显示成 `server · tool`，而不是内部注册名 `mcp__server__tool`。
 * 那个双下划线前缀是给上游 function calling 用的（只收 [A-Za-z0-9_-]），
 * 人看的时候没必要带着；设置页仍然显示真实注册名，方便排查。 */
function prettyToolName(name) {
  const n = String(name || '');
  const m = /^mcp__(.+?)__(.+)$/.exec(n);
  return m ? `${m[1]} · ${m[2]}` : n;
}

function isEdit(s) {
  const n = s.name || '';
  return n === 'write_file' || n === 'edit_file' || !!s.diff;
}

/** 卡片动词：对齐参考图「已编辑 / 已创建 / 已删除」 */
function verbOf(s) {
  const n = s.name || '';
  if (n === 'write_file') return s.new_file ? '已创建' : '已重写';
  if (n === 'edit_file') return '已编辑';
  if (n === 'delete_file') return '已删除';
  if (n === 'delete_dir') return '已删除目录';
  if (n === 'create_dir') return '已建目录';
  if (n === 'rename_file') return '已改名';
  return n || '已改动';
}

function pathOf(s) {
  return s.path || s.args?.path || s.args?.new_path || '';
}

function lineCount(t) {
  return String(t || '').split('\n').length;
}
function isLongText(t) {
  const s = String(t || '');
  if (s.split('\n').length > 8) return true;
  return s.length > 1400;
}

// 同一条差异的增删统计只遍历一次。轨迹更新时会替换整个 diff 数组。
const diffCountCache = new WeakMap();
const emptyDiffStats = { added: 0, removed: 0 };
function countsOf({ diff }) {
  if (!Array.isArray(diff)) return emptyDiffStats;
  let counts = diffCountCache.get(diff);
  if (!counts) {
    counts = diffStats(diff);
    diffCountCache.set(diff, counts);
  }
  return counts;
}
function toggleDiff(i) {
  openDiff[i] = !diffOpen(i);
}

async function copyBody() {
  await copyText(props.content || '');
}
async function copyText(t) {
  try {
    await navigator.clipboard.writeText(t);
    toast('已复制', 'success');
  } catch {
    toast('复制失败', 'error');
  }
}

async function onMdClick(e) {
  const path = replyPathOf(e.target);
  if (path && (e.ctrlKey || e.shiftKey)) {
    e.preventDefault();
    if (props.remote) return toast('远端会话的路径不能在本机打开。', 'warn');
    if (!window.khDesktop?.openLocalPath) return toast('请在桌面版打开本机路径。', 'warn');
    try {
      const result = await window.khDesktop.openLocalPath(path, e.shiftKey, props.cwd);
      if (!result?.ok) toast(result?.error || '无法打开路径', 'warn');
    } catch (err) { toast(err.message || '无法打开路径', 'warn'); }
    return;
  }
  const btn = e.target.closest?.('.md-copy');
  if (!btn) return;
  const pre = btn.closest('.md-code')?.querySelector('pre');
  copyText(pre?.innerText || '');
}

function guessLang(s) {
  return langFromPath(s?.path || s?.args?.path || s?.args?.new_path || '');
}

/** 哪些步骤用状态圆环而不是静态图标（压缩进行中） */
function iconBusy(s) {
  return s && s.type === 'compress' && s.phase === 'start';
}

function iconOf(s) {
  if (s.type === 'note') return 'fas fa-circle-info';
  if (s.type === 'compress') {
    if (s.phase === 'failed') return 'fas fa-triangle-exclamation';
    if (s.phase === 'cancelled') return 'fas fa-ban';
    if (s.phase === 'start') return 'fas fa-compress';   // 进行中实际用 BusyIcon，这里只是兜底
    return 'fas fa-compress';
  }
  if (s.type === 'result') return s.error ? 'fas fa-circle-xmark' : 'fas fa-circle-check';
  return 'fas fa-wrench';
}

const fmtTok = (n) => (Number(n) >= 1000 ? `${(Number(n) / 1000).toFixed(1)}k` : String(Number(n) || 0));

/** 压缩卡的一行话：进行中 / 完成（前后对比）/ 跳过 / 失败（带原因）/ 已取消 */
function compressLine(s) {
  const pct = s.percent != null ? `${s.percent}%` : '';
  if (s.phase === 'start') {
    const src = s.from ? `，窗口来自${s.from}` : '';
    // 手动压缩没有「80% 这条线」，写成已达 80% 就是假话；自动压缩才用下面那句。
    const base = s.manual
      ? txt('chat.msg.compressManual', { used: fmtTok(s.used), limit: fmtTok(s.limit), pct, src })
      : (!s.threshold
        ? txt('chat.msg.compressAutoNoThr', { used: fmtTok(s.used), limit: fmtTok(s.limit), pct, src })
        : txt('chat.msg.compressAuto', {
          used: fmtTok(s.used), limit: fmtTok(s.limit), pct, src,
          thr: s.threshold,
        }));
    // 已用时：摘要是一发「发出去就等」的请求，没有这个数字，界面上分不出「在跑」还是「卡死」
    const secs = Number(s.elapsed_ms) > 0 ? Math.round(Number(s.elapsed_ms) / 1000) : 0;
    return secs >= 2 ? `${base} · 已用时 ${secs}s（可取消）` : base;
  }
  if (s.phase === 'cancelled') return `已取消压缩：${s.message || '历史保持原样'}`;
  if (s.phase === 'done') {
    // 「压完是多少」现在直接就是库里量得出来的下一发大小（摘要 + 保留的消息 + 固定开销），
    // 不需要像以前那样标「待下一轮校准」—— 那是「锚点 + 之后新增」那套口径的遗留，
    // 而那个数在锚点还没被回执校准过时只是正文口径，才需要提醒。
    return `已压缩：归档 ${s.archived || 0} 条消息、摘要 ${s.chars || 0} 字，上下文 ${fmtTok(s.used)} → ${fmtTok(s.after)} tok（窗口 ${fmtTok(s.limit)}）`;
  }
  if (s.phase === 'skipped') return `无需压缩：${s.message || '最近交互已保留'}`;
  return `压缩失败：${s.message || '未知错误'}（继续用原上下文回答）`;
}

/* 工具回执的性能闸：一条输出可能有几十万字（grep / read_file / 命令回执）。
   即使 pre 只露出 180px，以前也把整段字符串全量高亮（无后缀时 hljs.highlightAuto 还会逐语言扫全文）
   再塞进 DOM 与 title，流式一重渲染就全量重跑；这页只渲染/高亮前一段，完整原文只在点「复制」时取。 */
const STEP_PREVIEW_CHARS = 12000;
const STEP_PREVIEW_LINES = 240;
const stepViewCache = new WeakMap();

function clipStepPreview(full, maxChars, maxLines) {
  let end = Math.min(full.length, maxChars);
  let lines = 0;
  for (let i = 0; i < end; i++) {
    if (full.charCodeAt(i) === 10) {
      lines += 1;
      if (lines >= maxLines) { end = i; break; }
    }
  }
  if (end > 0 && end < full.length) {
    const code = full.charCodeAt(end - 1);
    if (code >= 0xD800 && code <= 0xDBFF) end -= 1;   // 不把代理对劈成两半
  }
  return { text: full.slice(0, end), truncated: end < full.length };
}

function stepView(s) {
  if (!s || s.kind !== 'step' || (s.type !== 'result' && s.type !== 'tool')) return null;
  const key = s.ref || s;
  const cached = stepViewCache.get(key);
  if (cached && cached.type === s.type && cached.error === s.error && cached.output === s.output
      && cached.args === s.args && cached.path === s.path) return cached.view;
  let full = '';
  if (s.type === 'result') {
    const v = s.error || s.output;
    if (v == null) full = s.path ? String(s.path) : '';
    else if (typeof v === 'string') full = v;
    else {
      try { full = JSON.stringify(v, null, 2); } catch { full = String(v); }
    }
  } else {
    try { full = JSON.stringify(s.args ?? {}, null, 2); } catch { full = ''; }
  }
  let view = null;
  if (full) {
    const maxChars = s.type === 'result' ? STEP_PREVIEW_CHARS : 400;
    const maxLines = s.type === 'result' ? STEP_PREVIEW_LINES : Number.POSITIVE_INFINITY;
    const clip = clipStepPreview(full, maxChars, maxLines);
    // 有明确文件后缀才做语法高亮；没有就纯转义，绝不为了普通命令回执跑 highlightAuto 扫全文。
    const lang = s.type === 'result' ? guessLang(s) : '';
    const html = lang ? highlightCode(clip.text, lang) : escapeHtml(clip.text);
    view = { full, text: clip.text, html, lang, truncated: clip.truncated, total: full.length };
  }
  stepViewCache.set(key, { type: s.type, error: s.error, output: s.output, args: s.args, path: s.path, view });
  return view;
}
</script>

<style scoped>
.turn-context { margin: 0 0 8px; color: var(--text-2); font-size: 12px; }
.turn-context summary { width: fit-content; cursor: pointer; }
.turn-context summary span, .turn-context small { margin-left: 4px; color: var(--text-3); }
.turn-context-items { margin-top: 8px; padding-inline-start: 12px; border-inline-start: 1px solid var(--border); }
.turn-context-items section + section { margin-top: 8px; }
.turn-context-items pre { margin: 4px 0 0; padding: 8px; max-height: 200px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; background: var(--bg-panel); }
.msg {
  /* 布局隔离：一条消息内部的重排/重绘不外溢（流式时每条都在长，这一步省下大量整页 reflow）。
     刻意只隔离 layout/style，不用 contain-size / content-visibility —— 那会把屏外高度估错，
     滚动条与「回到底部」都会跟着抖。 */
  contain: layout style;
  margin-bottom: 28px;
  padding-bottom: 8px;
  border-bottom: 1px dashed var(--border-soft);
  animation: msg-rise 0.2s var(--ease) both;
}
.msg:last-child { border-bottom: 0; }
.msg.role-user {
  padding-left: 12%;
}
.msg.role-assistant {
  padding-right: 4%;
}
.msg.role-user .who { color: var(--accent); }
.msg.role-assistant .who { color: var(--ok); }
/* 托管：监工与执行同屏。只靠标签配色 + 执行者略微缩进来表示从属，不加色条那种花活 */
.msg.spk-supervisor .who { color: var(--accent); }
.msg.spk-worker { margin-left: 18px; }
.msg.spk-worker .who { color: var(--text-3); }
.bubble-wrap {
  border-radius: 14px;
  padding: 10px 14px;
  background: transparent;
}
.msg.role-user .bubble-wrap {
  background: var(--bg-bubble);
  border: 1px solid var(--border);
}
.msg.role-assistant .bubble-wrap {
  background: var(--bg-panel);
  border: 1px solid var(--border-soft);
}
@keyframes msg-rise {
  from { opacity: 0; transform: translateY(6px); }
  to { opacity: 1; transform: translateY(0); }
}
.meta {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11px;
  color: var(--text-3);
  margin-bottom: 6px;
}
.who { color: var(--text-2); font-weight: 600; }
.bypass-mark { display: inline-flex; align-items: center; gap: 4px; color: var(--warn); font-size: 11px; }
.bypass-mark i { font-size: 12px; }
.dim { opacity: 0.85; }
.link-btn {
  margin-left: 4px;
  color: var(--text-3);
  font-size: 11px;
}
.link-btn:first-of-type { margin-left: auto; }
.link-btn:hover { color: var(--text-2); }
.user-body {
  background: var(--bg-bubble);
  border: 1px solid var(--border-soft);
  border-radius: 18px;
  padding: 12px 16px;
  white-space: pre-wrap;
  word-break: break-word;
  /* 用户输入文本的专属字体：只改用户消息与输入框，不动界面字体/附件/芯片。 */
  font-family: var(--kh-font-input, var(--font));
}
/* @文件提及的芯片：点一下复制绝对路径，悬停 title 里先看解析结果 */
.at-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  margin: 0 2px;
  padding: 1px 8px 1px 6px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--bg-panel);
  color: var(--text);
  font-family: var(--mono);
  font-size: 0.92em;
  vertical-align: baseline;
  cursor: pointer;
}
.chip-session-id { color: var(--text-3); font-size: 10px; }
.at-chip i { font-size: 10px; color: var(--text-3); }
.at-chip:hover { background: var(--bg-hover); border-color: var(--border-strong, var(--border)); }
.at-chip:hover i { color: var(--text-2); }
.body { word-break: break-word; }
.role-assistant .body.md { font-family: var(--kh-font-reply, var(--font)); }
.msg .reason pre { font-family: var(--kh-font-reason, var(--mono)); }
.msg .step-body, .msg .step-body code { font-family: var(--kh-font-tool, var(--mono)); }
.paste-chip { display: inline-flex; align-items: center; gap: 8px; padding: 7px 10px; margin: 4px 6px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-elev); color: var(--text); }
/* 生成中的那枚小圆点**只有一个来源**：withCaret() 往「本轮最后一个条目」的正文里插的 .caret-dot。
   这里原来还有一条纯 CSS 的 `.msg.busy .body.md::after` —— 它给 busy 消息里**每一条**正文都补一个
   闪烁点（第二条规则才带 :last-of-type，第一条不带），于是「说完一段话去调工具」时，
   上面那段正文尾巴还挂着一个点、末尾又点一个，看着就是两根光标一起闪（他报的那条）。 */
/* 光标的样式和闪烁曲线在 styles/tokens.css（全局）。别挪回这里：
   .caret-dot 是 v-html 注进正文的节点，作用域样式给它编出的选择器带 [data-v-xxx]，永远匹配不上，
   结果是「HTML 里有点、屏幕上没有」—— 第七十七轮「圆形光标没了」的第二层原因。 */
.reason {
  margin-bottom: 8px;
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-sm);
  background: var(--bg-panel);
}
.reason summary {
  cursor: pointer;
  padding: 8px 10px;
  color: var(--text-3);
  font-size: 12px;
}
.reason pre {
  margin: 0;
  padding: 0 10px 10px;
  color: var(--text-2);
  font-family: var(--mono);
  font-size: 11px;
  white-space: pre-wrap;
}
.reason-md {
  margin: 0;
  padding: 0 10px 10px;
  color: var(--text-2);
  font-family: var(--kh-font-reason, var(--mono));
  font-size: 11px;
  line-height: 1.65;
  overflow-wrap: anywhere;
}
.reason-md > :last-child { margin-bottom: 0; }
.reason-md pre { margin: 0 0 0.6em; padding: 8px; font-size: 11px; }
.step {
  margin: 8px 0;
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-sm);
  background: var(--bg-panel);
  overflow: hidden;
}
/* 折叠成的一行：比正常步骤更轻，鼠标过去才提亮，看着就是「这里收着东西」 */
.step.fold {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  font-size: 12px;
  color: var(--text-3);
  border-style: dashed;
  background: transparent;
  cursor: pointer;
  transition: color 0.16s var(--ease), border-color 0.16s var(--ease), transform 0.16s var(--ease);
}
.step.fold:hover { color: var(--text); border-color: var(--border); transform: translateX(2px); }
.step.fold i { font-size: 11px; }
.step-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  font-size: 12px;
  color: var(--text-2);
  flex-wrap: wrap;
}
.step-head code { font-family: var(--mono); }
/* 截图类工具回执里的图：限高显示，点开看原图（整页截图可能几千像素高） */
.step-shot {
  display: block;
  margin: 0 0 8px;
  max-width: 300px;
  line-height: 0;
}
.step-shot img {
  display: block;
  max-width: 100%;
  max-height: 220px;
  object-fit: contain;
  border: 1px solid var(--border);
  border-radius: var(--radius-xs);
  background: var(--bg-sunken);
}
/* 图已经不在内存里：给一句说明，不再给破图标，也不再响应双击 */
.step-shot.dead {
  line-height: 1.5;
  cursor: default;
}
.shot-dead {
  display: inline-block;
  padding: 8px 10px;
  border: 1px dashed var(--border);
  border-radius: var(--radius-xs);
  background: var(--bg-sunken);
  color: var(--text-3);
  font-size: 11px;
}
.shot-dead i { margin-right: 6px; }
.path {
  font-family: var(--mono);
  font-size: 11px;
  color: var(--text-3);
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* 工具卡那行「实际请求内容」：命令能很长，所以给到 460px 再省略，全文在 title 里 */
.step-head .args {
  font-family: var(--mono);
  font-size: 11px;
  color: var(--text-2);
  background: var(--state-layer);
  border-radius: var(--radius-xs);
  padding: 1px 6px;
  max-width: 460px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.badge {
  font-size: 10px;
  border: 1px solid var(--border-strong);
  border-radius: 999px;
  padding: 1px 6px;
  color: var(--text-3);
}
.plus { font-size: 11px; }
.minus { font-size: 11px; }
/* 编辑卡：动词 + 路径 + 增删计数分开放，避免「+5-1」挤成一团 */
.step.edit {
  border-color: var(--border);
  background: var(--bg-elev);
}
.step.err { border-color: var(--danger-line); }
.step-head.clickable { cursor: pointer; }
.step-head.clickable:hover { background: var(--state-layer); }
.verb { font-weight: 600; color: var(--text); }
.nums {
  display: inline-flex;
  gap: 6px;
  font-family: var(--mono);
  font-size: 11px;
}
.body-wrap { position: relative; }
.body.md.clamped {
  max-height: 168px;
  overflow: hidden;
  -webkit-mask-image: linear-gradient(180deg, #000 62%, transparent 100%);
  mask-image: linear-gradient(180deg, #000 62%, transparent 100%);
}
.link-btn.unfold {
  display: block;
  margin: 4px 0 0;
}
/* 长回合向上折叠的那颗按钮：居中、上面一道虚线，一眼看出「这以上是收起来的」 */
.link-btn.fold-top {
  display: block;
  margin: 0 auto 10px;
  padding: 3px 10px;
  border: 1px dashed var(--border-soft);
  border-radius: 999px;
  font-size: 11px;
}
.link-btn.fold-top i { margin-right: 5px; }
.step-note {
  padding: 0 10px 8px;
  color: var(--text-3);
  font-size: 12px;
}
/* 子智能体那张卡：整行都是入口（他说「点击 subagent 的 card」要看步骤），别只留那颗小键 */
.step-note.clickable { cursor: pointer; }
.step-note.clickable:hover { color: var(--text-2); text-decoration: underline; text-underline-offset: 3px; }
/* 压缩上下文卡里的摘要原文：默认折起，点开才占地方 */
.cp-detail { margin-top: 4px; }
.cp-retry { margin-top: 4px; color: var(--warn, #d09a2e); }
.cp-detail > summary { cursor: pointer; color: var(--text-3); }
.cp-detail > summary:hover { color: var(--text); }
.cp-summary {
  margin: 6px 0 0;
  max-height: 240px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-word;
}
.step-body-wrap { position: relative; }
.step-more {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 0 10px 8px;
  color: var(--text-3);
  font-size: 11px;
  line-height: 1.5;
}
.step-more i { margin-top: 2px; font-size: 10px; }
.copy-code {
  position: absolute;
  top: 6px;
  right: 8px;
  color: var(--text-3);
  z-index: 1;
}
.copy-code:hover { color: var(--text); }
.step-body {
  margin: 0;
  padding: 0 10px 8px;
  font-family: var(--mono);
  font-size: 11px;
  color: var(--text-3);
  white-space: pre-wrap;
  word-break: break-all;
  max-height: 180px;
  overflow: auto;
}

/* 工作步骤：完全折叠的固定一行状态区 */
.work-mini {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 24px;
  line-height: 24px;
  margin: 0 0 4px;
  color: var(--text-3);
  font-size: 12px;
  overflow: hidden;
  white-space: nowrap;
}
.work-mini > i, .work-mini > .kh-busy { flex: none; }
.work-mini.done { color: var(--text-2); }
.work-mini-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* 工作步骤：默认折叠的单行摘要（无卡片、无底栏），点开才在下方给详情 */
.step-line-wrap { margin: 0; }
.step-line {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  padding: 2px 0;
  border: 0;
  background: transparent;
  color: var(--text-2);
  font-size: 12px;
  line-height: 1.65;
  text-align: left;
  cursor: pointer;
}
.step-line:hover { color: var(--text); }
.step-line:focus-visible { outline: 2px solid var(--ring); outline-offset: 2px; border-radius: 4px; }
.step-line > i, .step-line > .kh-busy { flex: none; width: 12px; font-size: 11px; color: var(--text-3); text-align: center; }
.step-line-name { flex: none; color: var(--text); }
.step-line-sep { flex: none; color: var(--text-3); }
.step-line-summary {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-2);
}
.step-line-detail { margin: 2px 0 8px 19px; color: var(--text-2); font-size: 12px; }
.compact-note { white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.6; color: var(--text-2); }
.compact-pre {
  margin: 4px 0 0;
  padding: 6px 0;
  background: transparent;
  border: 0;
  font-size: 11px;
  line-height: 1.55;
  color: var(--text-3);
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 260px;
  overflow: auto;
}
.compact-shot { margin-top: 6px; }
</style>