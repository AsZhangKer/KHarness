<template>
  <div class="composer" :class="{ dock: ef }">
    <Transition name="pop">
      <div v-if="apHead" class="approval" :class="apHead.level">
        <div class="ap-head">
          <strong>{{ apHead.level === 'red' ? '危险操作审批' : '越界访问审批' }}</strong>
          <code>{{ apHead.tool }}</code>
          <span class="ap-timer" :class="{ warn: apLeft <= 30 }">剩余 {{ apLeft }}s</span>
          <span v-if="approvals.length > 1" class="ap-queue">另有 {{ approvals.length - 1 }} 条待处理</span>
        </div>
        <div v-if="apHead._background" class="ap-from">
          <i class="fas fa-arrow-right-arrow-left" aria-hidden="true"></i>
          来自其他会话：{{ apHead._chat_title || ('#' + apHead.chat_id) }}
        </div>
        <div class="ap-reason">{{ apHead.reason }}</div>
        <pre v-if="!apHead.preview" class="ap-args">{{ pretty(apHead.args) }}</pre>
        <div class="ap-actions">
          <button class="k-btn sm danger" type="button" @click="$emit('approve', false, apHead.id)">拒绝</button>
          <button
            v-if="apHead.target"
            class="k-btn sm"
            type="button"
            title="同一目标不再询问"
            @click="$emit('approve', 'always', apHead.id)"
          >始终允许</button>
          <button
            v-if="apHead.preview"
            class="k-btn sm"
            type="button"
            title="请先确认改动内容"
            @click="onApprovalReview"
          >{{ apOpen && !apHead._background ? '收起审阅' : '审阅' }}</button>
          <button class="k-btn sm primary" type="button" @click="$emit('approve', true, apHead.id)">批准</button>
        </div>

        <!-- 审阅：参数这时已经生成完整，服务端顺手算好了真 diff / 命令原文，
             让用户心中有数再决定，而不是靠一句 reason 猜。 -->
        <div v-if="apOpen && apHead.preview" class="ap-preview">
          <div class="ap-sum">
            <code class="ap-path">{{ apHead.preview.path || apHead.preview.from || apHead.preview.cwd || apHead.preview.tool || '' }}</code>
            <span v-if="apHead.preview.isNew" class="ap-tag">新建文件</span>
            <span v-if="apHead.preview.added != null" class="ap-plus">+{{ apHead.preview.added }}</span>
            <span v-if="apHead.preview.removed != null" class="ap-minus">-{{ apHead.preview.removed }}</span>
          </div>
          <p v-if="apHead.preview.note" class="ap-warn">{{ apHead.preview.note }}</p>

          <div v-if="apHead.preview.kind === 'diff'" class="ap-diff">
            <div
              v-for="(row, i) in apHead.preview.diff"
              :key="i"
              class="ap-line"
              :class="row.kind"
            ><span class="ap-ln">{{ row.line || '' }}</span><span class="ap-tx">{{ row.kind === 'add' ? '+ ' : row.kind === 'del' ? '- ' : '  ' }}{{ row.text }}</span></div>
            <p v-if="apHead.preview.truncated" class="ap-warn">仅预览前 600 行，批准后全部执行。</p>
            <details class="ap-raw">
              <summary>看原始参数</summary>
              <pre class="ap-args">{{ pretty(apHead.args) }}</pre>
            </details>
          </div>

          <template v-else-if="apHead.preview.kind === 'command'">
            <pre class="ap-cmd">{{ apHead.preview.command }}</pre>
            <p class="ap-warn">
              工作目录 {{ apHead.preview.cwd }} · Shell {{ apHead.preview.shell }}
              <template v-if="apHead.preview.paths && apHead.preview.paths.length">
                <br />命令里出现的路径：{{ apHead.preview.paths.join('、') }}
              </template>
            </p>
          </template>

          <p v-else-if="apHead.preview.kind === 'rename'" class="ap-warn">
            {{ apHead.preview.from }}
            <br />→ {{ apHead.preview.to }}
          </p>
        </div>
      </div>
    </Transition>

    <MessageQueue
      :items="queueItems"
      @clear="$emit('clear-queue')"
      @remove="$emit('queue-remove', $event)"
      @move="$emit('queue-move', $event)"
      @update="$emit('queue-update', $event)"
      @interject="$emit('queue-interject', $event)"
    />

    <Transition name="pop">
      <div v-if="question" class="ask">
        <div class="ask-title">
          AI 提问
          <!-- 一次问多题时服务端会把序号发过来：让人知道答完还有几题，而不是以为答一题就完了 -->
          <span v-if="question.q_total > 1" class="ask-idx">第 {{ question.q_index }}/{{ question.q_total }} 题</span>
        </div>
        <div class="ask-q">{{ question.question }}</div>
        <div class="ask-options">
          <button
            v-for="(opt, i) in question.options"
            :key="i"
            class="k-btn sm"
            type="button"
            @click="sendAsk(opt)"
          >{{ opt }}</button>
        </div>
        <input
          v-model="askText"
          class="ask-input"
          placeholder="输入回答"
          @keydown="imeEnterAsk"
        />
        <div class="ask-actions">
          <button class="k-btn sm ghost" type="button" @click="$emit('answer', { cancelled: true })">取消</button>
          <button class="k-btn sm primary" type="button" @click="sendAsk(askText)">提交</button>
        </div>
      </div>
    </Transition>

    <!-- 运行信息横条：常驻一行，没数据也写 0.0（以前一为空整条就消失，看着像功能坏了）。
         顺带显示当前模型的「提供商 / 模型真实 ID」—— 与下拉里那个展示名区分开，
         出问题时一眼能看出到底在调哪个上游、请求体里发的到底是哪个 model_id。 -->
    <div class="meta-bar" :class="{ info: ef }">
      <span class="mb-item mb-model">{{ modelTag }}</span>
      <span class="mb-item mb-ttft" :title="txt('chat.meta.ttft.note')">TTFT:{{ firstTokenText }}</span>
      <span class="mb-item mb-speed" :title="txt('chat.meta.speed.note')">{{ tokPerSecText }} tok/s</span>
    </div>

    <!-- 终末地：这一层只当「五段外框」（.ef-chat-frame：1.5px 框线 + 顶边缺口 + 三色条），
         卡片本身交给里面的 .comp（母本 ai/WINDOW/整体 · hk设计.html 第 129–131 行）；
         其余六套主题仍是 .ui-chat-input 那一层卡片。 -->
    <div ref="inputBox" class="box" :class="[ef ? 'ef-chat-frame' : 'ui-chat-input', { 'layout-editing': layoutEditing }]" :style="popupStyle" @contextmenu="onBoxContextMenu">
      <!-- 五段外框的三色条：三条 64×2（品红/青/黄，两条带切角、各带同色辉光）。
           值与画法出处 = 样式库 design/endfield/tokens.css §⑪ 第 618–634 / 653–701 行，
           由 D:/tmp/ef_port.js 按行号切进 endfield-masters.css（.ef-chat-frame / .ef-tri-bars）。
           六套原主题里这个 span 没有任何样式规则 ⇒ 零尺寸、不可见，只有终末地会画出来。
           （母本那条 232×10 的下沉折线要一段 svg，样式库里也只留了令牌没落画法 ⇒ 暂不画。） -->
      <span class="ef-tri-bars" aria-hidden="true"><i></i><i></i><i></i></span>
      <div v-if="layoutEditing" class="layout-tip" role="status">
        <span><i class="fas fa-wand-magic-sparkles" aria-hidden="true"></i> 排版模式：拖动控件调整顺序，右键控件可删除，右键空白处可添加或恢复默认</span>
        <button type="button" class="k-btn sm primary" @click="exitLayoutEditing">完成</button>
      </div>
      <!-- 上边缘的调高把手：平时不占地方，鼠标进了输入框才显出这条小横条 -->
      <div
        class="c-grip"
        :class="{ on: taDragging }"
        title="拖动调整高度（双击恢复）"
        @mousedown.prevent="startTaGrip"
        @dblclick="resetTaHeight"
      ></div>
      <!-- / 命令提示 -->
      <Transition name="pop">
        <div v-if="cmdVisible" ref="cmdPopEl" class="cmd-pop slash-pop" role="listbox" aria-label="命令">
          <div
            v-for="(c, i) in cmdMatches"
            :key="c.name"
            class="cmd-item"
            :class="{ on: i === cmdIdx }"
            role="option"
            :aria-selected="i === cmdIdx"
            @mousedown.prevent="pickCmd(c)"
            @mouseenter="cmdIdx = i"
          >
            <code class="cmd-name">/{{ c.name }}</code>
            <span class="cmd-desc">{{ c.desc }}</span>
          </div>
        </div>
      </Transition>

      <!-- @文件提及：逐层下钻列当前会话所在目录（本地列 fs，远程列 SFTP） -->
      <Transition name="pop">
        <div v-if="menVisible" ref="menPopEl" class="cmd-pop men-pop" role="listbox" aria-label="引用">
          <div class="men-dir">
            <ServerOutlineIcon v-if="menRemote" />
            <i v-else class="fas fa-hard-drive" aria-hidden="true"></i>
            <code :title="menShown">{{ menShown || '…' }}</code>
            <span class="men-tip">Tab或Enter 选中，Esc 收起</span>
          </div>
          <div
            v-for="(it, i) in menItems"
            :key="it.session || it.name + i"
            class="cmd-item men-item"
            :class="{ on: i === menIdx }"
            role="option"
            :aria-selected="i === menIdx"
            @mousedown.prevent="pickMention(it)"
            @mouseenter="chooseMentionIndex(i)"
          >
            <i class="fas men-ico" :class="it.session ? 'fa-comments' : it.skill ? 'fa-book' : it.tool ? 'fa-wrench' : it.dir ? 'fa-folder' : 'fa-file-lines'" aria-hidden="true"></i>
            <code class="cmd-name" :title="it.label || it.name">{{ it.label || it.name }}{{ it.dir ? '/' : '' }}</code>
            <small v-if="it.session" class="men-session-id" :title="`${it.project ? it.project + ' · ' : ''}${it.session}`">{{ it.session.slice(0, 8) }}…{{ it.session.slice(-4) }}</small>
            <span v-if="it.session" class="men-tag">会话</span>
            <span v-else-if="it.skill || it.tool" class="men-tag">{{ it.tool ? '工具' : '@$ 技能' }}</span>
          </div>
          <div v-if="menLoading && !menItems.length" class="men-empty">查找引用中…</div>
          <div v-else-if="menErr" class="men-empty men-bad">{{ menErr }}</div>
          <div v-else-if="!menItems.length" class="men-empty">未找到匹配项</div>
        </div>
      </Transition>

      <!-- 母本的输入卡片：.comp = 白卡（2px 白边 / r24 / #f1efef / focus 一圈黄），
           里面依次是 .chips（附件）、textarea、.cbar（工具行）。
           六套原主题下这层只是个无样式的块级 div，排布与改前一致。 -->
      <div class="comp-wrap" :class="{ comp: ef }">
      <div v-if="attachments?.length" class="attach-row" :class="{ chips: ef }">
        <div v-for="(a, i) in attachments" :key="a.token || i" class="attach" :class="{ chip: ef }">
          <img
            v-if="a.isImage && !a.broken"
            :src="a.url"
            :alt="a.name"
            class="attach-img"
            title="双击放大查看"
            @dblclick="iv.openViewer({ url: a.url, title: a.name })"
            @error="a.broken = true"
          />
          <!-- 图片 token 有 30 分钟 TTL：过期/服务重启后缩略图会 404，
               明确告诉用户「这张没了」比让浏览器显示一个裂图更清楚 -->
          <span v-else-if="a.isImage" class="attach-file bad" title="图片已失效">
            <i class="fas fa-triangle-exclamation"></i> 图片已失效
          </span>
          <span
            v-else-if="a.kind === 'paste' || a.kind === 'source'"
            class="attach-doc"
            role="img"
            :title="a.path || `${a.name} · ${String(a.text || '').length} 字`"
            :aria-label="a.path || `${a.name}，${String(a.text || '').length} 字`"
          ><DocFileIcon :size="40" /></span>
          <span v-else class="attach-file"><i class="fas fa-file"></i> {{ a.name }}</span>
          <button class="attach-x" type="button" :aria-label="`移除 ${a.name || '附件'}`" @click="$emit('remove-attach', i)">×</button>
        </div>
      </div>
      <div class="caret-field" :class="{ 'smooth-caret': caretPosition, 'height-reset': taResetting }">
      <textarea
        :class="ef ? 'ta' : ['ui-chat-input__field', { 'is-grown': taGrown }]"
        ref="ta"
        v-model="draft"
        rows="1"
        :style="{ minHeight: taMin, maxHeight: taMaxHeight }"
        :placeholder="shownPlaceholder"
        :title="composerTitle"
        @keydown="onKeydown"
        @input="onEdit"
        @click="syncMention"
        @keyup="onMentionCaretKey"
        @select="onMentionSelection"
        @paste="onPaste"
        @compositionstart="composeInput(true)"
        @compositionend="composeInput(false)"
        @transitionend.self="onTaTransition"
      ></textarea>
      <div ref="mentionOverlay" class="mention-overlay" aria-hidden="true" hidden><div class="mention-mirror"></div></div>
      <span v-if="caretPosition" class="typing-caret" :class="{ idle:caretIdle }" aria-hidden="true"
        :style="{ transform:`translate3d(${caretPosition.x}px,${caretPosition.y}px,0)`,height:`${caretPosition.line}px` }" />
      </div>
      <div
        ref="barEl"
        class="bar"
        :class="[ef ? 'cbar' : '', { tight, 'ultra-tight': ultraTight, 'layout-editing': layoutEditing }]"
      >
        <button
          v-if="ctlShown('upload')"
          class="ctl-item"
          data-ctl="upload"
          :class="[ef ? 'rnd' : ['icon-btn', 'ui-chat-input__btn'], ctlCls('upload')]"
          :style="ctlStyle('upload')"
          :draggable="layoutEditing"
          type="button"
          title="上传文件"
          @click.capture="onCtlClickCapture"
          @click="onCtlAction($event, () => $emit('upload'))"
          @contextmenu.capture="onCtlContextMenu('upload', $event)"
          @dragstart="onCtlDragStart('upload', $event)"
          @dragover="onCtlDragOver('upload', $event)"
          @drop="onCtlDrop('upload', $event)"
          @dragend="onCtlDragEnd"
        >
          <i class="fas fa-plus"></i>
        </button>
        <button
          v-if="ctlShown('voice')"
          class="ctl-item"
          data-ctl="voice"
          :class="[ef ? 'rnd' : ['icon-btn', 'ui-chat-input__btn'], 'voice-btn', { recording: voiceState === 'recording' }, ctlCls('voice')]"
          :style="ctlStyle('voice')"
          :draggable="layoutEditing"
          type="button"
          :disabled="!layoutEditing && (voiceState === 'starting' || voiceState === 'transcribing')"
          :title="voiceTitle"
          :aria-label="voiceTitle"
          :aria-pressed="voiceState === 'recording'"
          @click.capture="onCtlClickCapture"
          @click="toggleVoice"
          @contextmenu.capture="onCtlContextMenu('voice', $event)"
          @dragstart="onCtlDragStart('voice', $event)"
          @dragover="onCtlDragOver('voice', $event)"
          @drop="onCtlDrop('voice', $event)"
          @dragend="onCtlDragEnd"
        >
          <BusyIcon v-if="voiceState === 'starting' || voiceState === 'transcribing'" :size="13" />
          <i v-else class="fas" :class="voiceState === 'recording' ? 'fa-stop' : 'fa-microphone'"></i>
        </button>
        <span v-if="ctlShown('voice') && voiceState === 'recording'" class="voice-live" :style="{ order: ctlOrder('voice') }" role="status" aria-live="polite">
          <i class="voice-dot" aria-hidden="true"></i>{{ formatVoiceTime(voiceElapsed) }}
        </span>
        <KDropdown
          v-if="ctlShown('approval')"
          class="ctl-item"
          data-ctl="approval"
          :class="ctlCls('approval')"
          :style="ctlStyle('approval')"
          :draggable="layoutEditing"
          :items="approvalItems"
          :model-value="approvalMode"
          :label="approvalShort"
          :aria-label="`审批：${approvalShort}`"
          width="160px"
          :disabled="busy && !layoutEditing"
          :title="approvalMode === 'fullsend'
            ? approvalHelp.fullsend
            : `审批：${approvalShort}（${approvalExplicit ? '本会话覆盖' : '跟随全局'}）`"
          @change="(v) => $emit('set-approval', v)"
          @click.capture="onCtlClickCapture"
          @contextmenu.capture="onCtlContextMenu('approval', $event)"
          @dragstart="onCtlDragStart('approval', $event)"
          @dragover="onCtlDragOver('approval', $event)"
          @drop="onCtlDrop('approval', $event)"
          @dragend="onCtlDragEnd"
        >
          <template #trigger>
            <span :class="{ 'ap-fs': approvalMode === 'fullsend' }">{{ ultraTight ? approvalShort.replace(/审批$/, '') || '审批' : approvalShort }}</span>
          </template>
        </KDropdown>

        <KDropdown
          v-if="ctlShown('thinking')"
          class="ctl-item"
          data-ctl="thinking"
          :class="ctlCls('thinking')"
          :style="ctlStyle('thinking')"
          :draggable="layoutEditing"
          :items="thinkingItems"
          :model-value="thinkingSel"
          :label="thinkingLabel"
          :aria-label="`思考：${thinkingShort}`"
          width="180px"
          :disabled="busy && !layoutEditing"
          :title="`思考： ${thinkingShort}`"
          @change="(v) => $emit('set-thinking', v)"
          @click.capture="onCtlClickCapture"
          @contextmenu.capture="onCtlContextMenu('thinking', $event)"
          @dragstart="onCtlDragStart('thinking', $event)"
          @dragover="onCtlDragOver('thinking', $event)"
          @drop="onCtlDrop('thinking', $event)"
          @dragend="onCtlDragEnd"
        >
          <!-- 这一颗即使收窄也留着强度档位（去掉「思考 ·」前缀），用户要看的就是当前档 -->
          <template #trigger>
            <ThinkIcon :size="13" />
            <span v-if="!ultraTight">{{ tight ? thinkingShort : thinkingLabel }}</span>
          </template>
        </KDropdown>

        <KDropdown
          v-if="ctlShown('git') && gitEnabled"
          class="ctl-item"
          data-ctl="git"
          :class="ctlCls('git')"
          :style="ctlStyle('git')"
          :draggable="layoutEditing"
          :items="gitItems"
          :model-value="''"
          label="Git"
          aria-label="Git 分支与操作"
          width="220px"
          :disabled="busy && !layoutEditing"
          :title="`分支： ${gitBranch || 'Git'}`"
          @change="(v) => $emit('git-action', v)"
          @click.capture="onCtlClickCapture"
          @contextmenu.capture="onCtlContextMenu('git', $event)"
          @dragstart="onCtlDragStart('git', $event)"
          @dragover="onCtlDragOver('git', $event)"
          @drop="onCtlDrop('git', $event)"
          @dragend="onCtlDragEnd"
        >
          <template #trigger>
            <i class="fas fa-code-branch"></i>
            <span v-if="!tight">{{ gitBranch || 'Git' }}</span>
          </template>
        </KDropdown>

        <span class="sp bar-spacer" :style="{ order: ctlOrder('spacer') }" aria-hidden="true"></span>

        <!-- 用量环：终末地用母本那颗（.ring = conic-gradient 圆盘 + 内缩 3px 的同色心 + 8.5px 百分数），
             其余六套仍是我们自己那对 SVG circle。 -->
        <button
          v-if="ctlShown('usage') && ef"
          class="ctl-item ring ring-btn"
          data-ctl="usage"
          :class="ctlCls('usage')"
          :style="[ctlStyle('usage'), { '--p': ctxPct }]"
          :draggable="layoutEditing"
          type="button"
          :title="ctxMetaText + '｜点开看各项占比'"
          aria-label="上下文用量（点开看明细）"
          @click.capture="onCtlClickCapture"
          @click="onCtlAction($event, () => ctxOpen = true)"
          @contextmenu.capture="onCtlContextMenu('usage', $event)"
          @dragstart="onCtlDragStart('usage', $event)"
          @dragover="onCtlDragOver('usage', $event)"
          @drop="onCtlDrop('usage', $event)"
          @dragend="onCtlDragEnd"
        ><span>{{ ctxRingText }}</span></button>
        <button
          v-else-if="ctlShown('usage')"
          class="ctl-item ctx-ring ring-btn"
          data-ctl="usage"
          :class="ctlCls('usage')"
          :style="ctlStyle('usage')"
          :draggable="layoutEditing"
          type="button"
          :title="ctxMetaText + '｜点开看各项占比'"
          aria-label="上下文用量（点开看明细）"
          @click.capture="onCtlClickCapture"
          @click="onCtlAction($event, () => ctxOpen = true)"
          @contextmenu.capture="onCtlContextMenu('usage', $event)"
          @dragstart="onCtlDragStart('usage', $event)"
          @dragover="onCtlDragOver('usage', $event)"
          @drop="onCtlDrop('usage', $event)"
          @dragend="onCtlDragEnd"
        >
          <svg viewBox="0 0 36 36" class="ring">
            <circle class="ring-bg" cx="18" cy="18" r="15" />
            <circle class="ring-fg" cx="18" cy="18" r="15" :style="ringStyle" />
          </svg>
          <span class="ring-num">{{ ctxRingText }}</span>
        </button>

        <!-- 模型：左半是原来的胶囊（就地换模型），右半是三点 —— 点开完整的选择窗口，
             和 /model 弹出的那一扇同一个（选择器在长清单里比就地下拉开合更清楚）。 -->
        <span
          v-if="ctlShown('model')"
          class="model-seg ctl-item"
          data-ctl="model"
          :class="ctlCls('model')"
          :style="ctlStyle('model')"
          :draggable="layoutEditing"
          @click.capture="onCtlClickCapture"
          @contextmenu.capture="onCtlContextMenu('model', $event)"
          @dragstart="onCtlDragStart('model', $event)"
          @dragover="onCtlDragOver('model', $event)"
          @drop="onCtlDrop('model', $event)"
          @dragend="onCtlDragEnd"
        >
          <KDropdown
            ref="modelDropdown"
            :items="modelItems"
            :model-value="currentModelId"
            :label="modelName || '模型'"
            :aria-label="`模型：${modelName || '未选择'}`"
            width="260px"
            :searchable="true"
            search-placeholder="搜索模型"
            :disabled="busy && !layoutEditing"
            :title="`${modelName || '模型'} · 右键打开模型设置`"
            @contextmenu.prevent="openModelMenu"
            @change="(v) => $emit('select-model', v)"
          >
            <template #trigger>
              <BusyIcon v-if="busy" :size="12" />
              <i v-if="ultraTight && !busy" class="fas fa-cube" aria-hidden="true"></i>
              <span v-if="!ultraTight" class="bar-txt">{{ modelName || '模型' }}</span>
            </template>
          </KDropdown>
          <button
            class="model-more"
            type="button"
            title="全部模型"
            :disabled="busy"
            @click="$emit('open-models')"
          >
            <i class="fas fa-ellipsis" aria-hidden="true"></i>
          </button>
        </span>

        <button
          class="ctl-item"
          data-ctl="send"
          :class="[ef ? 'rnd' : ['send', 'ui-chat-input__btn', { 'ui-chat-input__btn--stop': busy }], ctlCls('send')]"
          :style="ctlStyle('send')"
          :draggable="layoutEditing"
          type="button"
          :disabled="!layoutEditing && !busy && !draft.trim() && !attachments?.length"
          :title="busy ? '停止' : '发送'"
          @click.capture="onCtlClickCapture"
          @click="onCtlAction($event, () => busy ? $emit('stop') : submit())"
          @contextmenu.capture="onCtlContextMenu('send', $event)"
          @dragstart="onCtlDragStart('send', $event)"
          @dragover="onCtlDragOver('send', $event)"
          @drop="onCtlDrop('send', $event)"
          @dragend="onCtlDragEnd"
        >
          <i class="fas" :class="busy ? 'fa-stop' : 'fa-paper-plane'"></i>
        </button>
      </div>
      </div><!-- /.comp-wrap（终末地下即母本的 .comp 白卡；六套原主题无样式） -->
    </div>

    <Teleport to="body">
      <template v-if="layoutMenu">
        <div class="ctx-mask composer-layout-mask" @mousedown="closeComposerLayoutMenu" @contextmenu.prevent="closeComposerLayoutMenu"></div>
        <div
          v-if="layoutMenu.kind === 'bg'"
          class="ctx-menu composer-layout-menu"
          :style="{ left: layoutMenu.x + 'px', top: layoutMenu.y + 'px' }"
          role="menu"
          @contextmenu.prevent
          @click.stop
        >
          <button type="button" role="menuitem" @click="enterLayoutEditing"><i class="fas fa-sliders"></i> 排版...</button>
        </div>
        <div
          v-else-if="layoutMenu.kind === 'bg-edit'"
          class="ctx-menu composer-layout-menu"
          :style="{ left: layoutMenu.x + 'px', top: layoutMenu.y + 'px' }"
          role="menu"
          @contextmenu.prevent
          @click.stop
        >
          <button ref="addItemBtn" type="button" role="menuitem" class="composer-add-trigger" @mouseenter="openAddSub" @mouseleave="scheduleCloseAddSub" @click="openAddSub">
            <i class="fas fa-plus"></i><span>添加</span><i class="fas fa-chevron-right arrow"></i>
          </button>
          <button type="button" role="menuitem" @click="resetLayoutFromMenu"><i class="fas fa-rotate-left"></i> 恢复默认</button>
          <button type="button" role="menuitem" @click="exitLayoutEditing"><i class="fas fa-check"></i> 退出排版</button>
        </div>
        <div
          v-else
          class="ctx-menu composer-layout-menu"
          :style="{ left: layoutMenu.x + 'px', top: layoutMenu.y + 'px' }"
          role="menu"
          @contextmenu.prevent
          @click.stop
        >
          <button v-if="layoutMenu.ctl !== 'send'" type="button" role="menuitem" class="danger" @click="removeCtl(layoutMenu.ctl)">
            <i class="fas fa-trash"></i> 删除控件
          </button>
          <button v-else type="button" role="menuitem" disabled>
            <i class="fas fa-lock"></i> 发送按钮不可删除
          </button>
        </div>
      </template>
      <div
        v-if="layoutMenu?.kind === 'bg-edit' && addSubOpen"
        class="ctx-menu composer-add-menu"
        :style="addSubStyle"
        role="menu"
        @contextmenu.prevent
        @mouseenter="cancelCloseAddSub"
        @mouseleave="scheduleCloseAddSub"
        @click.stop
      >
        <button v-for="c in addableControls" :key="c.id" type="button" role="menuitem" @click="restoreCtl(c.id)">
          <i :class="c.icon"></i> {{ c.label }}
        </button>
        <div v-if="!addableControls.length" class="add-empty">没有已删除的控件</div>
      </div>
    </Teleport>

    <Teleport to="body">
      <template v-if="modelMenu">
        <div class="ctx-mask" @mousedown="closeModelMenu()" @contextmenu.prevent="closeModelMenu()"></div>
        <div ref="modelMenuEl" class="ctx-menu composer-model-menu" role="menu" aria-label="模型操作"
          :style="{ left: modelMenu.x + 'px', top: modelMenu.y + 'px' }"
          @keydown.esc.stop.prevent="closeModelMenu(true)" @keydown.tab="closeModelMenu(true)">
          <button role="menuitem" type="button" @click="showModelSettings">模型设置</button>
        </div>
      </template>
    </Teleport>

    <!-- 上下文用量环点开的明细：各来源占多少、各占百分之几 -->
    <ContextUsageModal
      :open="ctxOpen"
      :chat-id="chatId"
      :fallback-total="contextUsed"
      :fallback-limit="contextLimit"
      @close="ctxOpen = false"
    />
  </div>
</template>

<script setup>
import { APPROVAL_MODES, approvalLabels, approvalHelp } from '../../utils/approval-modes';
import { shouldAttachPaste } from '../../utils/paste-documents';
import { mentionAt, insertMention } from '../../utils/mentions';
import { composerPopupHeight, revealPopupItem } from '../../utils/composer-popup';
import { computed, nextTick, onBeforeUnmount, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import KDropdown from '../../ui/KDropdown.vue';
import ContextUsageModal from './ContextUsageModal.vue';
import MessageQueue from './MessageQueue.vue';
import DocFileIcon from '../../ui/DocFileIcon.vue';
import BusyIcon from '../../ui/BusyIcon.vue';
import ThinkIcon from '../../ui/ThinkIcon.vue';
import ServerOutlineIcon from '../../ui/ServerOutlineIcon.vue';
import { motionState } from '../../stores/motion';
import { useSmoothCaret } from '../../ui/useSmoothCaret';
import { useMentionHighlight } from '../../ui/useMentionHighlight';
import { useBarOverflow, rowNeed } from '../../ui/useBarOverflow.js';
import { aiApi, voiceApi } from '../../api';
import { uiPrefs } from '../../stores/prefs';
import { themeState } from '../../stores/theme';
import { imeKey, isImeComposing } from '../../utils/ime';
import { imageViewer as iv } from '../../stores/viewer';
import { toast } from '../../stores/toast';
import { toastErr } from '../../utils/errText';
import { createVoiceRecorder, buildVoiceForm, voiceInputError, formatVoiceTime } from '../../utils/voice-input';
import { txt } from '../../copy';
import {
  COMPOSER_CONTROL_MAP,
  loadComposerLayout,
  resetComposerLayout,
  saveComposerLayout,
} from '../../utils/composer-layout';

const props = defineProps({
  modelValue: { type: String, default: '' },
  busy: Boolean,
  /** 繁忙（回复中）按哪个键加入队列：'enter' 或 'ctrl-enter'；另一个键用于立即插话 */
  queueShortcut: { type: String, default: 'enter' },
  interjectShortcut: { type: String, default: 'ctrl-enter' },
  attachments: { type: Array, default: () => [] },
  /** 当前会话的工作目录：@ 提及的相对路径按它解析（远程会话即远端目录） */
  cwd: { type: String, default: '' },
  /** 当前会话 id：后端靠它区分这条会话在本机还是在那台远端机器上 */
  chatId: { type: Number, default: null },
  modelName: { type: String, default: '' },
  models: { type: Array, default: () => [] },
  currentModelId: { type: Number, default: null },
  thinkingLevel: { type: String, default: '' },
  thinkingLevels: { type: Array, default: () => [] },
  gitBranch: { type: String, default: '' },
  gitBranches: { type: Array, default: () => [] },
  gitRemoteBranches: { type: Array, default: () => [] },
  gitDirty: { type: Number, default: 0 },
  gitAhead: { type: Number, default: 0 },
  gitBehind: { type: Number, default: 0 },
  gitEnabled: { type: Boolean, default: false },
  approvalMode: { type: String, default: 'default' },
  /** 这条会话是否显式覆盖过审批模式（决定要不要给「跟随全局」出口，也写进 title 说明来源） */
  approvalExplicit: { type: Boolean, default: false },
  /** 可用技能列表（{name,title,description}）：@ 补全框里和文件一起列，选中即「本轮临时加载」 */
  skills: { type: Array, default: () => [] },
  planMode: { type: Boolean, default: false },
  /** 当前会话挂起的审批队列（队首即待处理） */
  approvals: { type: Array, default: () => [] },
  question: { type: Object, default: null },
  queueLength: { type: Number, default: 0 },
  queueItems: { type: Array, default: () => [] },
  contextUsed: { type: Number, default: 0 },
  // 下一发真正要发的那一包（不含本轮工具结果）。显示的是峰值保持口径，
  // 两者差得明显时要把真实值一并说出来 —— 否则看起来就像「百分比自己掉了」。
  contextNext: { type: Number, default: 0 },
  contextLive: { type: Number, default: 0 },
  contextLimit: { type: Number, default: 0 },
  /** 用户亲手设的那个窗口（分母可能是 min(设定, 实测能力)，两者不同时 title 里要说清楚） */
  contextConfigured: { type: Number, default: 0 },
  /** 首个正文字节的延迟（ms）：圆环旁边那个时间显示的就是它（不是整轮耗时） */
  firstTokenMs: { type: Number, default: 0 },
  tokPerSec: { type: Number, default: 0 },
  placeholder: {
    type: String,
    // 输入框里给一行最必要的提示：空着输入框什么都看不出来，/ 与 @ 这两个入口尤其难被发现。
    // 更细的说明（可拖入图片或文件、会附哪些附件）仍挂在 title 上；立即插话的键位随设置实时变。
    default: '输入内容，/ 指令，@ 引用文件',
  },
});

const interjectKeyLabel = computed(() => (props.interjectShortcut === 'enter' ? 'Enter' : 'Ctrl + Enter'));
const shownPlaceholder = computed(() => {
  const base = String(props.placeholder || '').replace(/[；;]?\s*(?:Ctrl \+ Enter|Enter)\s*立即插话\s*$/u, '').trimEnd();
  return base ? `${base}；${interjectKeyLabel.value} 立即插话` : '';
});
const composerTitle = computed(
  () => `用 / 执行指令，用 @ 引用文件、技能、会话或工具；${interjectKeyLabel.value} 立即插话`,
);

const emit = defineEmits([
  'update:modelValue',
  'open-models',
  'send',
  'interject',
  'stop',
  'cycle-model',
  'cycle-approval',
  'select-model',
  'set-approval',
  'set-thinking',
  'approve',
  'review-approval',
  'answer',
  'upload',
  'model-settings',
  'git-action',
  'files',
  'remove-attach',
  'paste-document',
  'clear-queue',
  'queue-remove',
  'queue-move',
  'queue-update',
  'queue-interject',
  'open-voice-models',
]);

/** 终末地主题下这一整块换成母本 ai/WINDOW/「整体 · hk设计」的 .dock 皮（其余六套主题不动）。 */
const ef = computed(() => themeState.id === 'endfield');

/**
 * 工具行（.bar）的窄屏降级：整行放不下时把文字收掉只剩图标（tight）。
 * 判定按「这一行实际需要多宽 vs 现在有多宽」实测，不用视口断点 ——
 * 模型名长短、有没有分支按钮都会改变需要的宽度，断点猜不准。见 ui/useBarOverflow.js。
 */
const barEl = ref(null);
const ultraTight = ref(false);
let barObserver;
onMounted(() => {
  if (typeof ResizeObserver === 'undefined' || !barEl.value) return;
  barObserver = new ResizeObserver(([entry]) => { ultraTight.value = entry.contentRect.width < 310; });
  barObserver.observe(barEl.value);
});
onBeforeUnmount(() => barObserver?.disconnect());
/**
 * 这一排「真正需要多宽」。
 * 为什么不能直接用 rowNeed：模型那颗胶囊现在允许被压窄（终末地 `.bar > .k-dropdown`
 * 是 flex:0 1 auto），压窄后它的 offsetWidth 就不再是「它需要多宽」了 —— 直接求和会漏报，
 * 于是明明挤不下却判定放得下：该让位的其他标签一个都不让，模型名被压成省略号，
 * 而别处还空着一大片（实测 1440 宽那档垫片空 174px 却把名字卡在 140px，就是这个死档位）。
 * 所以量的时候把那颗胶囊的「自然宽」还原回去：整行宽 − 标签现宽 + 标签内容宽（scrollWidth）。
 */
function barNeed(el) {
  const base = rowNeed(el);
  const span = el.querySelector('.bar-txt');
  if (!span) return base;
  // 只有「上限已经撤掉」的主题（终末地）才按自然宽算。
  // 其余六套的 .bar-txt 还钉着 220px 硬上限 —— 那是它们**能达到**的最大宽度，
  // 按文字自然宽（可能 300px+）去算会让它们误判成"放不下"、一直停在降级态，
  // 等于顺手改了另外六套的外观。它们维持原口径。
  const capped = getComputedStyle(span).maxWidth;
  if (capped && capped !== 'none') return base;
  return base - span.offsetWidth + span.scrollWidth;
}
const { compact: tight, remeasure: remeasureBar } = useBarOverflow(barEl, { need: barNeed });
watch(
  () => [props.modelName, props.gitBranch, props.gitEnabled, props.thinkingLevel, props.approvalMode],
  remeasureBar,
);

/* ---- 输入框控件自定义布局 ----
   右键输入框空白区 → 排版... → 进入编辑模式；控件可横向拖动排序、右键删除（发送按钮除外）。
   在编辑模式右键空白区可「添加」被删除的控件（悬浮展开二级菜单）或「恢复默认」。
   数据落 localStorage，顺序通过 flex order 生效，不改模板结构，避免破坏各主题对 .bar 子元素的样式。 */
const layout = reactive(loadComposerLayout());
const layoutEditing = ref(false);
const layoutMenu = ref(null);
const addSubOpen = ref(false);
const addSubStyle = ref({});
const addItemBtn = ref(null);
let addSubCloseTimer = null;
const dragCtl = ref('');
const dropCtl = ref('');
const dropSide = ref('');

const addableControls = computed(() => {
  const hidden = new Set(layout.hidden);
  const out = [];
  for (const id of layout.order) {
    if (hidden.has(id) && COMPOSER_CONTROL_MAP[id]) out.push(COMPOSER_CONTROL_MAP[id]);
  }
  return out;
});
function ctlShown(id) { return !layout.hidden.includes(id); }
function ctlOrder(id) {
  const idx = layout.order.indexOf(id);
  return idx < 0 ? 1000 : idx * 10;
}
function ctlStyle(id) { return { order: ctlOrder(id) }; }
function ctlCls(id) {
  return {
    'ctl-edit': layoutEditing.value,
    'ctl-dragging': dragCtl.value === id,
    'ctl-drop-before': dropCtl.value === id && dropSide.value === 'before',
    'ctl-drop-after': dropCtl.value === id && dropSide.value === 'after',
  };
}
function persistComposerLayout(next = layout) {
  const clean = saveComposerLayout(next);
  layout.order = clean.order;
  layout.hidden = clean.hidden;
  nextTick(() => remeasureBar());
}
function closeComposerLayoutMenu() {
  layoutMenu.value = null;
  addSubOpen.value = false;
  if (addSubCloseTimer) { clearTimeout(addSubCloseTimer); addSubCloseTimer = null; }
}
function clampMenuPoint(x, y, w = 196, h = 172) {
  const vw = (typeof window !== 'undefined' && window.innerWidth) || 1024;
  const vh = (typeof window !== 'undefined' && window.innerHeight) || 768;
  return { x: Math.max(6, Math.min(Number(x) || 0, vw - w)), y: Math.max(6, Math.min(Number(y) || 0, vh - h)) };
}
function openLayoutMenuAt(e, payload) {
  const p = clampMenuPoint(e?.clientX, e?.clientY);
  closeComposerLayoutMenu();
  layoutMenu.value = { ...payload, ...p };
}
function enterLayoutEditing() {
  closeComposerLayoutMenu();
  layoutEditing.value = true;
  nextTick(() => remeasureBar());
}
function exitLayoutEditing() {
  closeComposerLayoutMenu();
  layoutEditing.value = false;
  dragCtl.value = '';
  dropCtl.value = '';
  dropSide.value = '';
  nextTick(() => remeasureBar());
}
function resetLayoutFromMenu() {
  const clean = resetComposerLayout();
  layout.order = clean.order;
  layout.hidden = clean.hidden;
  closeComposerLayoutMenu();
  nextTick(() => remeasureBar());
  toast('已恢复默认控件布局', 'success', 2200);
}
function removeCtl(id) {
  if (!id || id === 'send' || id === 'spacer' || !COMPOSER_CONTROL_MAP[id]) return;
  if (!layout.hidden.includes(id)) {
    layout.hidden = [...layout.hidden, id];
    persistComposerLayout();
  }
  closeComposerLayoutMenu();
  const label = COMPOSER_CONTROL_MAP[id]?.label || id;
  toast(`已删除控件：${label}`, 'info', 2200);
}
function restoreCtl(id) {
  if (!COMPOSER_CONTROL_MAP[id]) return;
  layout.hidden = layout.hidden.filter((x) => x !== id);
  persistComposerLayout();
  closeComposerLayoutMenu();
}
function placeAddSub() {
  const r = addItemBtn.value?.getBoundingClientRect?.();
  if (!r) {
    addSubStyle.value = { left: `${(layoutMenu.value?.x || 6) + 190}px`, top: `${layoutMenu.value?.y || 6}px` };
    return;
  }
  const w = 196;
  const vw = (typeof window !== 'undefined' && window.innerWidth) || 1024;
  const vh = (typeof window !== 'undefined' && window.innerHeight) || 768;
  const left = r.right + 2 + w <= vw - 6 ? r.right + 2 : Math.max(6, r.left - w - 2);
  addSubStyle.value = { left: `${left}px`, top: `${Math.max(6, Math.min(r.top - 4, vh - 240))}px` };
}
function openAddSub() {
  if (addSubCloseTimer) { clearTimeout(addSubCloseTimer); addSubCloseTimer = null; }
  placeAddSub();
  addSubOpen.value = true;
  nextTick(() => placeAddSub());
}
function scheduleCloseAddSub() {
  if (addSubCloseTimer) clearTimeout(addSubCloseTimer);
  addSubCloseTimer = setTimeout(() => { addSubOpen.value = false; addSubCloseTimer = null; }, 180);
}
function cancelCloseAddSub() {
  if (addSubCloseTimer) { clearTimeout(addSubCloseTimer); addSubCloseTimer = null; }
}
function onCtlClickCapture(e) {
  if (!layoutEditing.value) return;
  e.preventDefault();
  e.stopPropagation();
  if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
}
function onCtlAction(e, fn) {
  if (layoutEditing.value) {
    e?.preventDefault?.();
    e?.stopPropagation?.();
    return;
  }
  fn();
}
function onCtlContextMenu(id, e) {
  if (!layoutEditing.value) return;
  e.preventDefault();
  e.stopPropagation();
  openLayoutMenuAt(e, { kind: 'ctl', ctl: id });
}
function onBoxContextMenu(e) {
  const t = e.target;
  if (!(t instanceof Element)) return;
  if (t.closest('textarea, input, select, [contenteditable=""], [contenteditable="true"], button, .k-dropdown, .k-dd-menu, .ctl-item, .attach-row, .cmd-pop, .layout-tip, .composer-layout-menu, .composer-add-menu, .ctx-menu, .composer-model-menu')) return;
  if (inputBox.value && !inputBox.value.contains(t)) return;
  e.preventDefault();
  openLayoutMenuAt(e, { kind: layoutEditing.value ? 'bg-edit' : 'bg' });
}
function onCtlDragStart(id, e) {
  if (!layoutEditing.value) { e.preventDefault?.(); return; }
  closeComposerLayoutMenu();
  dragCtl.value = id;
  dropCtl.value = '';
  dropSide.value = '';
  if (e.dataTransfer) {
    e.dataTransfer.effectAllowed = 'move';
    try { e.dataTransfer.setData('text/plain', id); } catch { /* IE 兼容 */ }
  }
}
function onCtlDragOver(id, e) {
  if (!layoutEditing.value || !dragCtl.value || dragCtl.value === id) return;
  e.preventDefault();
  e.stopPropagation();
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
  const rect = e.currentTarget?.getBoundingClientRect?.() || { left: 0, width: 0 };
  dropCtl.value = id;
  dropSide.value = e.clientX < rect.left + rect.width / 2 ? 'before' : 'after';
}
function moveCtl(dragId, targetId, side) {
  if (!dragId || !targetId || dragId === targetId) return;
  const order = layout.order.slice();
  const from = order.indexOf(dragId);
  if (from < 0) return;
  order.splice(from, 1);
  let to = order.indexOf(targetId);
  if (to < 0) to = order.length;
  else if (side === 'after') to += 1;
  order.splice(to, 0, dragId);
  layout.order = order;
  persistComposerLayout();
}
function onCtlDrop(id, e) {
  if (!layoutEditing.value || !dragCtl.value) return;
  e.preventDefault();
  e.stopPropagation();
  const dragged = dragCtl.value;
  if (dragged === id) { onCtlDragEnd(); return; }
  const rect = e.currentTarget?.getBoundingClientRect?.() || { left: 0, width: 0 };
  const side = dropCtl.value === id && dropSide.value
    ? dropSide.value
    : (e.clientX < rect.left + rect.width / 2 ? 'before' : 'after');
  moveCtl(dragged, id, side);
  onCtlDragEnd();
}
function onCtlDragEnd() {
  dragCtl.value = '';
  dropCtl.value = '';
  dropSide.value = '';
}
function onLayoutKey(e) {
  if (e.key !== 'Escape') return;
  if (layoutMenu.value) {
    e.preventDefault();
    e.stopPropagation();
    closeComposerLayoutMenu();
    return;
  }
  if (layoutEditing.value) {
    e.preventDefault();
    exitLayoutEditing();
  }
}
function onLayoutViewportChange() {
  if (layoutMenu.value) closeComposerLayoutMenu();
}
onMounted(() => {
  window.addEventListener('keydown', onLayoutKey, true);
  window.addEventListener('resize', onLayoutViewportChange);
});
onUnmounted(() => {
  window.removeEventListener('keydown', onLayoutKey, true);
  window.removeEventListener('resize', onLayoutViewportChange);
  if (addSubCloseTimer) clearTimeout(addSubCloseTimer);
});
watch(
  () => [layout.order.join(','), layout.hidden.join(',')],
  () => nextTick(() => remeasureBar()),
);

function onPaste(e) {
  const files = [...(e.clipboardData?.items || [])]
    .filter((it) => it.kind === 'file')
    .map((it) => it.getAsFile())
    .filter(Boolean);
  if (files.length) {
    e.preventDefault();
    emit('files', files);
    return;
  }
  const text = e.clipboardData?.getData('text/plain');
  if (pasteDocumentEnabled() && shouldAttachPaste(text)) {
    e.preventDefault();
    emit('paste-document', text);
  }
}

function pasteDocumentEnabled() { return uiPrefs.state.pasteAsDocument; }

/**
 * Git 菜单。以前只有「12 条本地分支 + 提交/推送/提交并推送」，两处真的没法用：
 *   · 工作区有未提交改动时 `git checkout` 必被 git 拒绝，而错误原样抛出来 —— AI 会话的工作区
 *     几乎总是脏的，等于「切分支永远失败」。现在菜单里直接标明「有改动，切前先提交」，后端也会先拦。
 *   · 只列本地分支 → 别人刚推上来的分支看不到，更没法从它建本地跟踪分支。现在远端分支单独一组。
 * 另外补了新建分支与拉取（不先拉就推，很容易被 non-fast-forward 顶回来）。
 */
const gitItems = computed(() => {
  const cur = props.gitBranch || '';
  const locals = props.gitBranches || [];
  const dirty = Number(props.gitDirty) || 0;
  const ahead = Number(props.gitAhead) || 0;
  const behind = Number(props.gitBehind) || 0;
  const ab = [ahead ? `领先 ${ahead}` : '', behind ? `落后 ${behind}` : ''].filter(Boolean).join(' · ');
  const dirtyHint = dirty ? `${dirty} 处改动` : '';
  const items = [];
  // 当前分支：置灰只作参照，右侧顺手把「领先/落后」摆出来（推送前该不该先拉一眼就知道）
  if (cur) items.push({ value: 'cur', label: `当前：${cur}`, disabled: true, hint: ab || undefined });
  const others = locals.filter((b) => b && b !== cur);
  // 远端分支：已经有同名本地分支的就不重复列（那条已经能直接切）
  const remoteOnly = (props.gitRemoteBranches || [])
    .filter((b) => b && !/\/HEAD$/.test(b))
    .filter((r) => !locals.includes(r.replace(/^[^/]+\//, '')));
  if (others.length || remoteOnly.length) {
    items.push({ sep: true, value: 'sep-branch' });
    for (const b of others.slice(0, 20)) {
      items.push({ value: `checkout:${b}`, label: b, hint: dirty ? '有改动' : undefined });
    }
    for (const r of remoteOnly.slice(0, 10)) {
      items.push({ value: `checkout-remote:${r}`, label: r, hint: '从远端建本地分支' });
    }
  }
  items.push({ sep: true, value: 'sep-act' });
  items.push({ value: 'new-branch', label: '新建分支…' });
  items.push({ value: 'commit', label: '提交', disabled: !dirty, hint: dirtyHint || '没有改动' });
  items.push({ value: 'commit-push', label: '提交并推送', disabled: !dirty, hint: dirtyHint || '没有改动' });
  items.push({ value: 'pull', label: '拉取', hint: behind ? `落后 ${behind}` : undefined });
  items.push({ value: 'push', label: ahead ? `推送（${ahead} 个提交）` : '推送', hint: cur && !ab ? '首次推送会自动设为跟踪' : undefined });
  return items;
});

const approvalItems = computed(() => [
  ...APPROVAL_MODES.map(value => ({ value, label: approvalLabels[value], danger: value === 'fullsend' })),
  // 只有这条会话真被覆盖过才给出口，否则菜单里多一项没意义的「跟随全局」
  ...(props.approvalExplicit ? [{ value: 'follow', label: '跟随全局' }] : []),
]);

const thinkingItems = computed(() => {
  const fromModel = (props.thinkingLevels || []).map((lv) => String(lv).trim()).filter(Boolean);
  const base = ['auto', 'off', 'low', 'medium', 'high', 'xhigh', 'max'];
  // 每一项都必须带「真值」随请求发出去。之前第一项是空串、写着「medium（默认）」，
  // 但服务端把空串判成 default 档 = 一个思考参数都不发 → 界面显示 medium、实际根本没开思考。
  // 现在想跟随模型默认请选「自动」（值 auto，同样不发参数，但档位名实相符且能被会话记住）。
  const merged = [...new Set([...fromModel, ...base])];
  return merged.map((lv) => ({ value: lv, label: thinkName(lv) }));
});

/** 'auto'（含历史遗留空值）在界面上叫「自动」，其余档位按上游词表原样显示 */
function thinkName(v) {
  return !v || v === 'auto' ? '自动' : v;
}

const thinkingSel = computed(() => props.thinkingLevel || 'auto');

const thinkingLabel = computed(() => thinkName(props.thinkingLevel || 'auto'));

/** 收窄到只剩图标时也要看得见当前档位，所以只留强度本身（不带「思考 ·」前缀） */
const thinkingShort = computed(() => thinkName(props.thinkingLevel || 'auto'));

const modelItems = computed(() =>
  props.models.map((m) => ({
    value: m.id,
    label: m.display_name || m.model_id,
    // 搜索用：面板上不显示，但「OpenRouter / deepseek-v4」这类关键字要能搜到
    keywords: `${m.provider_name || ''} ${m.model_id || ''}`,
  }))
);

const apHead = computed(() => props.approvals[0] || null);
function onApprovalReview() {
  if (!apHead.value) return;
  if (apHead.value._background) {
    emit('review-approval', apHead.value.id);
    return;
  }
  apOpen.value = !apOpen.value;
}
function openApprovalReview() {
  if (apHead.value?.preview) apOpen.value = true;
}

// 审批 180s 由服务端超时自动拒绝；这里只做倒计时显示
const apLeft = ref(180);
// 「审阅」面板是手动展开的，换一条审批就收回去（免得上一条的 diff 还挂在那）
const apOpen = ref(false);
watch(
  () => apHead.value?.id,
  (id) => { apLeft.value = id ? 180 : 0; apOpen.value = false; }
);

// ask_user 没有倒计时（服务端已去掉超时：用户没答就一直挂着），横幅只留「取消」出口

const ticker = setInterval(() => {
  if (apHead.value && apLeft.value > 0) apLeft.value -= 1;
}, 1000);
onUnmounted(() => clearInterval(ticker));

/**
 * 有没有可用的窗口（= 分母）。
 * 没有分母就没有百分比可言 —— 界面不该假装一个 0%（那会让人以为「上下文空着」，
 * 而真实情况是「压根没设窗口，占用多少完全不知道」）。窗口来自
 * 「会话设定 → 模型上限 → 全局默认 → 上游实测天花板」，由服务端解析后随 usage 帧下来。
 */
/** 上下文用量环点开后的明细弹窗（用户要的：点一下看各项占比） */
const ctxOpen = ref(false);
const hasCtxWindow = computed(() => Number(props.contextLimit) > 0);
const ctxPct = computed(() => {
  if (!hasCtxWindow.value) return 0;
  return Math.min(100, Math.round((props.contextUsed / props.contextLimit) * 100));
});
/** 环里那个数字：没窗口时给「—」，不写 0% */
const ctxRingText = computed(() => (hasCtxWindow.value ? `${ctxPct.value}%` : '—'));
/** 信息横条那一格（有窗口给「x%（已用 / 窗口）」，没窗口只报已用） */
const ctxMetaText = computed(() => {
  if (!hasCtxWindow.value) return `上下文 未设窗口（已用 ${ctxUsedText.value} tok）`;
  const head = `上下文 ${ctxPct.value}%（${ctxUsedText.value} / ${ctxLimitText.value} tok）`;
  // 分母被压到比设定值小，只有一种原因：上游真的以「输入超长」拒过某一包（实测天花板）。
  // 这是既成事实，不是推断 —— 所以要写明，否则会以为「我设的 100 万去哪了」。
  //
  // ⚠ 118 轮起后端**不再**用实测天花板压低分母（改成「窗口只认你设的数，溢出靠 force 压缩」，
  //   与 opencode / DSH 一致），所以 tightened 现在恒为 false、下面那句「已按上游实测上限封顶」
  //   不会再出现。逻辑留着不删（万一以后恢复封顶语义，这段就是现成的），只是别把它当成
  //   “现在会发生的事”去排查。
  const conf = Number(props.contextConfigured) || 0;
  const tightened = conf > 0 && conf > props.contextLimit;
  return tightened ? `${head}｜已按上游实测上限封顶（设定 ${conf.toLocaleString('en-US')}）` : head;
});

/* ---- 输入框上方只留「提供商 / 模型」与 TTFT（秒）；还没出过首字时显示「—」---- */
const firstTokenText = computed(() => {
  const ms = Number(props.firstTokenMs) || 0;
  if (!ms) return '—';
  return `${(Math.max(1, ms) / 1000).toFixed(1)} s`;
});
const tokPerSecText = computed(() => (Number(props.tokPerSec) || 0).toFixed(1));
const ctxUsedText = computed(() => Math.round(Number(props.contextUsed) || 0).toLocaleString('en-US'));
const ctxLimitText = computed(() => Math.round(Number(props.contextLimit) || 0).toLocaleString('en-US'));
/** 「提供商 / 模型真实 ID」：下拉里那个是展示名，这里给的是发请求时真正用的 model_id */
const modelTag = computed(() => {
  const m = (props.models || []).find((x) => x.id === props.currentModelId);
  if (!m) return props.modelName ? `${props.modelName}（未匹配到模型行）` : '未选模型';
  return `${m.provider_name || '未分组'}/${m.model_id}`;
});

const ringStyle = computed(() => {
  const c = 2 * Math.PI * 15;
  const off = c * (1 - ctxPct.value / 100);
  return { strokeDasharray: `${c}`, strokeDashoffset: `${off}` };
});

const SLASH_COMMANDS = [
  { name: 'model', desc: '切换模型  /model <ID|名称>' },
  { name: 'mode', desc: 'plan|agent|readonly|default|strict|auto|exempt|fullsend' },
  { name: 'dir', desc: '切换工作目录  /dir <路径>' },
  { name: 'insert', desc: '插话提示词  /insert <内容> 或 --clear' },
  { name: 'prompt-bypass', desc: '忽略系统提示词发送  /prompt-bypass <内容>' },
  { name: 'pb', desc: '同 /prompt-bypass  /pb <内容>' },
  { name: 'skills-load', desc: '勾选技能常驻本会话' },
  { name: 'unload-skill', desc: '取消技能常驻  /unload-skill <技能名称>' },
  { name: 'press', desc: '压缩上下文' },
  { name: 'context', desc: '设定会话上下文长度  /context <token>' },
  { name: 'exit', desc: '退出 Agent 模式' },
  { name: 'help', desc: '显示命令帮助' },
];

const COMMANDS = computed(() => SLASH_COMMANDS);

const ta = ref(null);
const inputBox = ref(null);
const popupStyle = ref(null);
const cmdIdx = ref(0);
const cmdDismissed = ref(false);

const draft = computed({
  get: () => props.modelValue,
  set: (v) => emit('update:modelValue', v),
});

watch(draft, () => {
  nextTick(sizeTa);
});
const { position: caretPosition, compose: composeCaret, caretIdle } = useSmoothCaret(ta, draft, () => motionState.on);
const mentionOverlay = ref(null);
const composeMention = useMentionHighlight(ta, mentionOverlay, draft, () => ef.value);
function composeInput(active) { composeCaret(active); composeMention(active); }

/* ---- 输入框自己调高：按住上边缘那条小横条往上拖（最多五倍初始值） ------------
   高度存服务端 settings（uiPrefs.composerHeight），不存 localStorage ——
   桌面端每次启动端口都可能变，origin 带端口，localStorage 跟着分家，等于每次回默认。
   0 = 没拖过，用样式里的初始值 56px。                                                        */
const TA_BASE = 56;
const TA_BASE_EF = 62;   // 终末地主题 textarea 的设计最小高度
const TA_MAX = TA_BASE * 5;
const taBase = computed(() => uiPrefs.state.composerHeight || (ef.value ? TA_BASE_EF : TA_BASE));
/** 自动延长上限：100% = 当前基准高度，最高 450%；关掉开关时只保留基准高度并内部滚动。 */
function growPercent() {
  const n = Number(uiPrefs.state.composerGrowMax);
  return Math.min(450, Math.max(100, Number.isFinite(n) ? n : 150));
}
const taMax = computed(() => Math.max(taBase.value, Math.round(taBase.value * growPercent() / 100)));
const taMaxHeight = computed(() => (uiPrefs.state.composerAutoGrow ? `${taMax.value}px` : 'none'));
/** 按当前内容和偏好算目标高度：内容变少时随 scrollHeight 缩回，不保留上次长高的高度。 */
function taTargetHeight(el, base = taBase.value) {
  if (!uiPrefs.state.composerAutoGrow) return base;
  const content = Number(el?.scrollHeight) || base;
  return Math.max(base, Math.min(taMax.value, content));
}
const taDragging = ref(false);
const taResetting = ref(false);
let resetTimer;
let cancelTaDrag;
function endTaReset() { clearTimeout(resetTimer); taResetting.value = false; }
function onTaTransition(event) { if (event.propertyName === 'height') endTaReset(); }
onBeforeUnmount(() => { endTaReset(); cancelTaDrag?.(); });
const taMin = computed(() => `${taBase.value}px`);

/**
 * 把 textarea 收/放到基准高度与「基准 × 最高自动延长值」之间：
 *   · 开关关着：固定基准高度，溢出在框内滚动；
 *   · 开关开着：先 height:auto 量 scrollHeight，再压到上限。内容变少时下一次重算自动缩回。
 */
function sizeTa() {
  const el = ta.value;
  if (!el) return;
  if (taResetting.value) return;
  const base = taBase.value;
  if (!uiPrefs.state.composerAutoGrow) {
    el.style.height = `${base}px`;
    return;
  }
  el.style.height = 'auto';
  el.style.height = `${taTargetHeight(el, base)}px`;
}

/* ---- 形状档：只有「单行」那一档才是胶囊，长高后必须是圆角矩形（他 2026-10-14 的裁决）------
   母本同一句话（baker-chat ChatInput.vue 的 &--grown 注释：胶囊圆角本来就是高度的一半，
   高度一变再按 999px 去夹就成了半圆跑道 ⇒ 改用固定圆角 = 单行时那个半径）。
   单行档的高度 = 终末地件表里那条 45px（8 + 22.4 + 8），超过它就算"长高了"。 */
const taGrown = ref(false);
let taRo = null;
onMounted(() => {
  const el = ta.value;
  if (!el || typeof ResizeObserver === 'undefined') return;
  taRo = new ResizeObserver(() => { taGrown.value = el.offsetHeight > 46; });
  taRo.observe(el);
});
onMounted(() => nextTick(sizeTa));
onBeforeUnmount(() => { taRo?.disconnect(); taRo = null; });

function startTaGrip(e) {
  if (e.button !== 0 || e.detail > 1) return;
  endTaReset();
  cancelTaDrag?.();
  const from = taBase.value;
  const startY = e.clientY;
  taDragging.value = true;
  // 拖的是 textarea 边上，不接管光标与选中的话，一路拖会变成一路选字
  document.body.style.cursor = 'ns-resize';
  document.body.style.userSelect = 'none';
  const move = (ev) => {
    uiPrefs.state.composerHeight = Math.min(TA_MAX, Math.max(TA_BASE, from + (startY - ev.clientY)));
    sizeTa();
  };
  const cleanup = () => {
    cancelTaDrag = null;
    taDragging.value = false;
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
    window.removeEventListener('mousemove', move);
    window.removeEventListener('mouseup', up);
    window.removeEventListener('blur', up);
  };
  const up = () => { cleanup(); uiPrefs.save({ composerHeight: uiPrefs.state.composerHeight }); };
  cancelTaDrag = cleanup;
  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', up);
  window.addEventListener('blur', up);
}

/** 双击把手：回到没调过时的默认高度 */
function resetTaHeight() {
  const el = ta.value;
  endTaReset();
  const oldHeight = el?.getBoundingClientRect().height || taBase.value;
  uiPrefs.state.composerHeight = 0;
  if (el && motionState.on && oldHeight > taBase.value) {
    const oldScroll = el.scrollTop;
    el.style.minHeight = `${taBase.value}px`;
    el.style.height = `${taBase.value}px`;
    const target = taTargetHeight(el);
    el.style.height = `${oldHeight}px`;
    el.scrollTop = oldScroll;
    void el.offsetHeight;
    taResetting.value = true;
    nextTick(() => { if (taResetting.value) el.style.height = `${target}px`; });
    resetTimer = setTimeout(endTaReset, 450);
  } else sizeTa();
  uiPrefs.save({ composerHeight: 0 });
}

// 服务端偏好回来的那一刻（启动后），以及自动延长开关 / 上限变化时，也按新规则重画一次
watch(
  () => [taBase.value, uiPrefs.state.composerAutoGrow, uiPrefs.state.composerGrowMax],
  () => nextTick(sizeTa),
);

const modelDropdown = ref(null);
const modelMenuEl = ref(null);
const modelMenu = ref(null);
let modelMenuTrigger;
async function openModelMenu(event) {
  if (layoutEditing.value) return;
  const trigger = event.target.closest?.('.k-dd-trigger') || event.currentTarget.querySelector?.('.k-dd-trigger');
  if (!trigger) return;
  modelDropdown.value?.close();
  modelMenuTrigger = trigger;
  const bounds = trigger.getBoundingClientRect();
  const x = event.clientX || bounds.left;
  const y = event.clientY || bounds.bottom;
  modelMenu.value = { x, y };
  await nextTick();
  const menu = modelMenuEl.value;
  if (!menu || !modelMenu.value) return;
  modelMenu.value = {
    x: Math.max(4, Math.min(x, window.innerWidth - menu.offsetWidth - 4)),
    // 共用菜单入场会从下方平移 16px，贴着窗口底边时也给动效留空间。
    y: Math.max(4, Math.min(y, window.innerHeight - menu.offsetHeight - 20)),
  };
  menu.querySelector('button')?.focus({ preventScroll: true });
}
function closeModelMenu(restore = false) {
  modelMenu.value = null;
  if (restore) modelMenuTrigger?.focus({ preventScroll: true });
  modelMenuTrigger = null;
}
function showModelSettings() {
  closeModelMenu();
  emit('model-settings');
}
watch(() => [props.chatId, props.busy], () => closeModelMenu());

const approvalShort = computed(
  () => approvalLabels[props.approvalMode] || '审批'
);

const cmdMatches = computed(() => {
  const s = draft.value;
  if (cmdDismissed.value) return [];
  if (!s.startsWith('/')) return [];
  const head = s.slice(1);
  // 已完成命令带参数时不再弹出
  if (head.includes(' ') && !head.endsWith(' ')) {
    const name = head.split(/\s+/)[0];
    if (COMMANDS.value.some((c) => c.name === name)) return [];
  }
  const q = head.trim().toLowerCase();
  return COMMANDS.value.filter((c) => !q || c.name.startsWith(q) || c.name.includes(q)).slice(0, 8);
});

const cmdVisible = computed(() => cmdMatches.value.length > 0);

// 补全之后不要把面板立刻弹回来（否则像「关不掉」）；用户再改文本才重新匹配
let pickedDraft = '';
watch(draft, (v) => {
  if (v === pickedDraft) return;
  pickedDraft = '';
  cmdIdx.value = 0;
  cmdDismissed.value = false;
});

function pickCmd(c) {
  const next = `/${c.name} `;
  pickedDraft = next;
  draft.value = next;
  cmdDismissed.value = true;
  ta.value?.focus();
}

const askText = ref('');

/**
 * @文件提及：在光标前找 @token，按「目录部分」列一层候选，前缀过滤在本地做
 * （缓存整个目录，边打边筛不再请求 —— 远端列目录要走 SFTP 往返，不能每敲一个字打一次）。
 * 只把 @路径 留在正文里，内容不进上下文：模型自己 read_file（远程会话即远端 read_file）。
 */
const menItems = ref([]);
const menIdx = ref(0);
const menOpen = ref(false);
const menLoading = ref(false);
const menShown = ref('');
const menRemote = ref(false);
const menCtx = ref(null);   // { start, end, dir, q }
const menErr = ref('');      // 越界被拒时的原文，直接显示在面板里
const dirCache = new Map(); // dir -> items（同一会话目录内不变；换会话/刷新时 clearMentionCache）
let menTimer = null;

/* ---- 上下键切换时让高亮项留在可视范围里 ----
   两个面板都是 max-height + overflow-y:auto，高亮循环到第 9 条时它已经在下面看不见了，
   原来一处 scrollIntoView 都没有（用户只能看见前几条在闪）。block:'nearest' 只在真出界时挪，
   且在面板内部滚，不会把整页带着走。 */
const cmdPopEl = ref(null);
const menPopEl = ref(null);
function keepActiveVisible(pop) {
  nextTick(() => {
    const on = pop.value && pop.value.querySelector('.cmd-item.on');
    if (on) revealPopupItem(pop.value, on);
  });
}
watch(cmdIdx, () => keepActiveVisible(cmdPopEl));
watch(menIdx, () => keepActiveVisible(menPopEl));

function clearMentionCache() {
  clearTimeout(menTimer);
  ++mentionRequest;
  dirCache.clear();
  menOpen.value = false;
  menLoading.value = false;
  menCtx.value = null;
}

const toolCache = new Map();
let mentionRequest = 0;
let mentionChosen = false;
function chooseMentionIndex(index) { mentionChosen = true; menIdx.value = index; }
function sameMention(a, b) {
  return !!a && !!b && a.start === b.start && a.end === b.end && a.queryValue === b.queryValue;
}
function activeMention() {
  const el = ta.value;
  return el && el.selectionStart === el.selectionEnd ? mentionAt(el.value, el.selectionStart) : null;
}
function onMentionSelection() {
  if (ta.value?.selectionStart !== ta.value?.selectionEnd) clearMentionCache();
}
function onMentionCaretKey(e) {
  if (isImeComposing(e) || !/^(?:Arrow(?:Left|Right|Up|Down)|Home|End|PageUp|PageDown)$/.test(e.key)) return;
  const active = activeMention();
  if (sameMention(active, menCtx.value) || (!active && !menCtx.value)) return;
  if (menTimer) clearTimeout(menTimer);
  ++mentionRequest;
  menOpen.value = false;
  menLoading.value = false;
  menCtx.value = active;
  if (active) menTimer = setTimeout(syncMention, 90);
}

function namesMatching(items, q) {
  const word = q.toLowerCase();
  return items.filter(it => it.name.toLowerCase().includes(word))
    .sort((a, b) => Number(b.name.toLowerCase() === word) - Number(a.name.toLowerCase() === word)
      || Number(b.name.toLowerCase().startsWith(word)) - Number(a.name.toLowerCase().startsWith(word)));
}

async function syncMention() {
  const request = ++mentionRequest;
  clearTimeout(menTimer);
  const t = activeMention();
  menCtx.value = t;
  menOpen.value = false;
  menLoading.value = false;
  if (!t) return;
  const { dir, q, tool } = t;
  const key = JSON.stringify([props.chatId, props.cwd, dir, t.fileQuery]);
  const shown = t.sessionOnly ? '会话' : tool ? '工具' : t.skill ? '技能' : dir || props.cwd || '文件、会话和工具';
  menIdx.value = 0;
  mentionChosen = false;
  menErr.value = '';
  menShown.value = shown;
  menRemote.value = false;
  const skills = dir || tool || t.quoted || t.sessionOnly ? [] : (props.skills || [])
    .map(s => ({ name: String(s?.name || s?.title || '').trim(), skill: true })).filter(x => x.name);
  menItems.value = [];
  let fileItems = [], toolItems = [], sessionItems = [];
  const publish = () => {
    if (request !== mentionRequest || !sameMention(t, activeMention())) return;
    const matched = namesMatching(fileItems, t.fileQuery);
    const chosen = mentionChosen && menItems.value[menIdx.value];
    const exact = t.fileQuery ? matched.filter(x => x.name.toLowerCase() === t.fileQuery.toLowerCase()) : [];
    const next = [...exact, ...sessionItems, ...matched.filter(x => !exact.includes(x)),
      ...namesMatching(skills, q).slice(0, 12), ...namesMatching(toolItems, q).slice(0, 12)];
    menItems.value = next;
    menOpen.value = next.length > 0;
    const idx = chosen && next.findIndex(x => x.session === chosen.session && x.name === chosen.name && x.skill === chosen.skill && x.tool === chosen.tool);
    menIdx.value = idx >= 0 ? idx : 0;
  };
  const sessions = async () => {
    if (tool || t.skill || typeof aiApi.mentionSessions !== 'function') return [];
    try {
      const rows = await aiApi.mentionSessions({ q: t.sessionQuery, chat_id: props.chatId || undefined, cwd: props.cwd || undefined });
      return Array.isArray(rows) ? rows.map(r => ({ name: r.title, session: r.uuid, project: r.project_name,
        label: r.project_name ? `${r.project_name}/${r.title}` : r.title })) : [];
    } catch {
      if (request === mentionRequest && t.sessionOnly) menErr.value = '暂时无法查找会话';
      return [];
    }
  };
  const ordinary = dirCache.get(key);
  const plan = !!props.planMode;
  const tools = async () => {
    if (dir || t.quoted || t.skill || t.sessionOnly || typeof aiApi.mentionTools !== 'function') return [];
    const cached = toolCache.get(plan);
    if (cached && Date.now() - cached.at < 30000) return cached.items;
    try {
      const names = await aiApi.mentionTools(plan);
      const items = Array.isArray(names) ? names.map(name => ({ name, tool: true })) : [];
      toolCache.set(plan, { at: Date.now(), items });
      return items;
    } catch { return []; }
  };
  const files = async () => {
    if (tool || t.skill || t.sessionOnly) return [];
    try {
      const r = ordinary || await aiApi.fsLs({ path: dir, q: t.fileQuery || undefined, chat_id: props.chatId || undefined, cwd: props.cwd || undefined, limit: 200 }, { silent: true });
      if (!ordinary && request === mentionRequest) {
        if (dirCache.size >= 20) dirCache.delete(dirCache.keys().next().value);
        dirCache.set(key, r);
      }
      if (request === mentionRequest) {
        menRemote.value = !!r?.remote;
        menShown.value = r?.path || shown;
      }
      return (r?.items || []).map(it => ({ name: it.name, dir: !!it.dir }));
    } catch (e) {
      if (request === mentionRequest && e?.response?.status === 403) menErr.value = String(e.response.data?.message || '无权访问该目录');
      return [];
    }
  };
  menLoading.value = true;
  publish();
  await Promise.all([
    files().then(items => { fileItems = items; publish(); }),
    tools().then(items => { toolItems = items; publish(); }),
    sessions().then(items => { sessionItems = items; publish(); }),
  ]);
  if (request === mentionRequest) menLoading.value = false;
}

function pickMention(it) {
  const el = ta.value;
  const ctx = activeMention();
  if (!it || !menOpen.value || !menItems.value.includes(it) || !sameMention(ctx, menCtx.value)) return false;
  const next = insertMention(el.value, ctx, it);
  ++mentionRequest;
  menOpen.value = false;
  menLoading.value = false;
  menCtx.value = null;
  draft.value = next.text;
  nextTick(() => {
    el.focus();
    el.setSelectionRange(next.caret, next.caret);
    if (it.dir) syncMention();
  });
  return true;
}

const menVisible = computed(() => menOpen.value);

watch(() => [cmdVisible.value, menVisible.value, ef.value], ([command, mention, endfield], _previous, onCleanup) => {
  const box = inputBox.value;
  if ((!command && !mention) || !box || endfield) return;
  // In a short window (or after dragging the input taller) keep the menu below the title bar.
  const header = box.closest('.chat-page')?.querySelector('.titlebar');
  const sync = () => {
    const top = box.getBoundingClientRect().top;
    if (top <= 0) return;
    popupStyle.value = { '--composer-popup-height': `${composerPopupHeight(top, header?.getBoundingClientRect().bottom)}px` };
  };
  sync();
  window.addEventListener('resize', sync);
  let observer;
  if (typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(sync);
    observer.observe(box);
    if (box.parentElement) observer.observe(box.parentElement);
    if (header) observer.observe(header);
  }
  onCleanup(() => {
    observer?.disconnect();
    window.removeEventListener('resize', sync);
    popupStyle.value = null;
  });
}, { flush: 'post' });

/** 打字时防抖刷新候选（一次列目录就够，前缀过滤在本地做） */
function onEdit() {
  if (menTimer) clearTimeout(menTimer);
  ++mentionRequest;
  menOpen.value = false;
  menLoading.value = false;
  menTimer = setTimeout(syncMention, 90);
}

// 换会话 / 换目录：缓存作废（同一目录名在两台机器上是两回事）
watch(() => [props.chatId, props.cwd], clearMentionCache);
onUnmounted(() => { if (menTimer) clearTimeout(menTimer); });

function onMentionKey(e) {
  // 正在打字（拼音合成中）不接管回车
  if (e.isComposing) return false;
  if (e.key === 'Escape' && (menOpen.value || menLoading.value)) {
    e.preventDefault();
    clearTimeout(menTimer);
    ++mentionRequest;
    menOpen.value = false;
    menLoading.value = false;
    return true;
  }
  if (!menOpen.value || !menItems.value.length) return false;
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    chooseMentionIndex((menIdx.value + 1) % menItems.value.length);
    return true;
  }
  if (e.key === 'ArrowUp') {
    e.preventDefault();
    chooseMentionIndex((menIdx.value - 1 + menItems.value.length) % menItems.value.length);
    return true;
  }
  if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
    if (!pickMention(menItems.value[menIdx.value])) return false;
    e.preventDefault();
    return true;
  }
  return false;
}

function sendAsk(val) {
  const t = String(val ?? '').trim();
  if (!t) return;
  askText.value = '';
  emit('answer', { text: t });
}

// 提问横幅那个自由输入框：Enter 提交，但合成中交给输入法（imeKey 的说明）
const imeEnterAsk = imeKey('enter', () => sendAsk(askText.value));

function onKeydown(e) {
  // 中文输入法合成期间（候选词还没上屏）一个字都不处理：这里一旦替浏览器吃掉 Enter，
  // compositionend 就丢了，v-model 从此对这个输入框失聪（详见 utils/ime.js）
  if (isImeComposing(e)) return;
  // Ctrl + Enter：默认用于立即插话；若设置在繁忙时把 Ctrl + Enter 分给「加入队列」，繁忙时走 submit（进队列）
  if (e.key === 'Enter' && !e.shiftKey && (e.ctrlKey || e.metaKey) && !e.altKey) {
    e.preventDefault();
    if (props.queueShortcut === 'ctrl-enter') submit();
    else emit('interject');
    return;
  }
  // @ 文件提及优先：开着的时候 Enter/Tab 是「选中」，不是发送
  if (onMentionKey(e)) return;
  const bare = draft.value.trim().startsWith('/') && !/\s/.test(draft.value.trim());
  if (cmdVisible.value && bare) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      cmdIdx.value = (cmdIdx.value + 1) % cmdMatches.value.length;
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      cmdIdx.value = (cmdIdx.value - 1 + cmdMatches.value.length) % cmdMatches.value.length;
      return;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      pickCmd(cmdMatches.value[cmdIdx.value]);
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      cmdDismissed.value = true;
      return;
    }
  }
  if (e.key === 'Enter' && e.shiftKey) {
    // 自己插入恰好一个换行符：不交给浏览器默认动作，避免输入法/组合键或旧 rows 基线造成多跳一行。
    e.preventDefault();
    insertLineBreak();
    return;
  }
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    // 繁忙时按「立即插话」的键位直接插话；否则 submit 由 store 决定发送或加入队列
    if (props.busy && props.interjectShortcut === 'enter') emit('interject');
    else submit();
  }
}

function insertLineBreak() {
  const el = ta.value;
  const cur = String(draft.value ?? '');
  const start = el && typeof el.selectionStart === 'number' ? Math.min(el.selectionStart, cur.length) : cur.length;
  const end = el && typeof el.selectionEnd === 'number' ? Math.min(el.selectionEnd, cur.length) : start;
  draft.value = `${cur.slice(0, start)}\n${cur.slice(end)}`;
  nextTick(() => {
    const box = ta.value;
    if (!box) return;
    box.focus();
    const caret = start + 1;
    try { box.setSelectionRange(caret, caret); } catch (e) { /* ignore */ }
    sizeTa();
  });
}

function pretty(obj) {
  try {
    return JSON.stringify(obj ?? {}, null, 2).substring(0, 600);
  } catch {
    return '';
  }
}

function submit() {
  // 生成中同样接受：store 会把这条放进队列，答完自动发送
  if (!draft.value.trim() && !props.attachments?.length) return;
  emit('send');
}

function focus() {
  ta.value?.focus();
}

/* ---- 语音输入：点击开始录音，再次点击结束并调用 /audio/transcriptions 转写，文字插入当前光标处 ---- */
const VOICE_MAX_SECONDS = 300;
const voiceState = ref('idle'); // idle | starting | recording | transcribing
const voiceElapsed = ref(0);
watch(voiceState, () => nextTick(() => remeasureBar()));
let voiceRec = null;
let voiceTimer = null;
let voiceStopping = false;
let voiceDisposed = false;

const voiceTitle = computed(() => {
  if (voiceState.value === 'recording') return `录音中 ${formatVoiceTime(voiceElapsed.value)}，点击停止并转写（Esc 取消）`;
  if (voiceState.value === 'starting') return '正在准备麦克风…';
  if (voiceState.value === 'transcribing') return '正在转写语音…';
  return uiPrefs.state.voiceModelId ? '语音输入（点击开始录音）' : '语音输入（未配置语音模型）';
});

function stopVoiceTimer() {
  if (voiceTimer) { clearInterval(voiceTimer); voiceTimer = null; }
}

function startVoiceTimer() {
  stopVoiceTimer();
  const startedAt = Date.now();
  voiceElapsed.value = 0;
  voiceTimer = setInterval(() => {
    voiceElapsed.value = Math.floor((Date.now() - startedAt) / 1000);
    if (voiceElapsed.value >= VOICE_MAX_SECONDS && voiceState.value === 'recording') {
      toast(`录音已达 ${VOICE_MAX_SECONDS / 60} 分钟，自动结束并转写`, 'info', 3000);
      finishVoiceRecording();
    }
  }, 250);
}

function cancelVoiceRecording() {
  if (voiceState.value !== 'recording') return;
  stopVoiceTimer();
  try { voiceRec?.cancel(); } catch (e) { /* ignore */ }
  voiceRec = null;
  voiceState.value = 'idle';
  voiceElapsed.value = 0;
  toast('已取消录音', 'info', 1800);
}

function onVoiceGlobalKey(e) {
  if (e.key === 'Escape' && voiceState.value === 'recording') {
    e.preventDefault();
    e.stopPropagation();
    cancelVoiceRecording();
  }
}

function insertTranscript(text) {
  const el = ta.value;
  const cur = String(draft.value ?? '');
  const start = el && typeof el.selectionStart === 'number' ? Math.min(el.selectionStart, cur.length) : cur.length;
  const end = el && typeof el.selectionEnd === 'number' ? Math.min(el.selectionEnd, cur.length) : start;
  const before = cur.slice(0, start);
  const after = cur.slice(end);
  const lead = before && !/\s$/.test(before) ? ' ' : '';
  const tail = after && !/^\s/.test(after) ? ' ' : '';
  const inserted = `${lead}${text}${tail}`;
  draft.value = before + inserted + after;
  nextTick(() => {
    const box = ta.value;
    if (!box) return;
    box.focus();
    const caret = before.length + inserted.length;
    try { box.setSelectionRange(caret, caret); } catch (e) { /* ignore */ }
    sizeTa();
  });
}

async function toggleVoice() {
  if (voiceState.value === 'recording') {
    await finishVoiceRecording();
    return;
  }
  if (voiceState.value !== 'idle') return;
  if (!uiPrefs.state.loaded) await uiPrefs.load();
  if (!uiPrefs.state.voiceModelId) {
    toast('还没有配置语音模型，请先在「模型 → 语音模型」添加并设为默认', 'warn', 4000);
    emit('open-voice-models');
    return;
  }
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    toast(voiceInputError({ code: 'unsupported' }), 'error', 5000);
    return;
  }
  voiceState.value = 'starting';
  const rec = createVoiceRecorder();
  voiceRec = rec;
  try {
    await rec.start();
    if (voiceDisposed) { rec.cancel(); voiceRec = null; return; }
    voiceState.value = 'recording';
    startVoiceTimer();
  } catch (e) {
    if (voiceRec === rec) voiceRec = null;
    if (!voiceDisposed) {
      voiceState.value = 'idle';
      toast(voiceInputError(e), 'error', 5000);
    }
  }
}

async function finishVoiceRecording() {
  if (!voiceRec || voiceStopping) return;
  voiceStopping = true;
  const rec = voiceRec;
  voiceRec = null;
  stopVoiceTimer();
  voiceState.value = 'transcribing';
  let blob;
  try {
    blob = await rec.stop();
  } catch (e) {
    if (!voiceDisposed) {
      voiceState.value = 'idle';
      voiceElapsed.value = 0;
      toast(voiceInputError(e), 'error', 5000);
    }
    voiceStopping = false;
    return;
  }
  if (voiceDisposed) { voiceStopping = false; return; }
  if (!blob || blob.size < 512) {
    voiceState.value = 'idle';
    voiceElapsed.value = 0;
    voiceStopping = false;
    toast('录音太短，请再试一次', 'warn', 2500);
    return;
  }
  try {
    const res = await voiceApi.transcribe(buildVoiceForm(blob));
    if (voiceDisposed) return;
    const text = String(res?.text ?? '').trim();
    if (!text) toast('没有识别到语音内容', 'warn', 3000);
    else insertTranscript(text);
  } catch (e) {
    if (!voiceDisposed) toastErr(e, '语音转写失败');
  } finally {
    voiceStopping = false;
    if (!voiceDisposed) {
      voiceState.value = 'idle';
      voiceElapsed.value = 0;
    }
  }
}

onMounted(() => window.addEventListener('keydown', onVoiceGlobalKey, true));
onUnmounted(() => {
  window.removeEventListener('keydown', onVoiceGlobalKey, true);
  voiceDisposed = true;
  stopVoiceTimer();
  try { voiceRec?.cancel(); } catch (e) { /* ignore */ }
  voiceRec = null;
});

function insertReferences(text) {
  const el = ta.value;
  if (!el) return;
  const from = el.selectionStart, to = el.selectionEnd;
  const prefix = from > 0 && !/\s$/.test(draft.value.slice(0,from)) ? ' ' : '';
  draft.value = draft.value.slice(0,from) + prefix + text + draft.value.slice(to);
  nextTick(() => { el.focus(); el.setSelectionRange(from + prefix.length + text.length, from + prefix.length + text.length); });
}
defineExpose({ focus, insertReferences, openApprovalReview });
</script>

<style scoped>
.composer { padding: 10px 22px 20px; }
.ap-queue {
  margin-left: auto;
  font-size: 11px;
  color: var(--text-3);
}
.ap-from {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0 0 6px;
  font-size: 11px;
  color: var(--accent);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.box {
  position: relative;
  max-width: var(--msg-w, 860px);
  margin: 0 auto;
  background: var(--bg-input);
  border: 1px solid var(--border);
  border-radius: 18px;
  padding: 14px 14px 10px;
  box-shadow: var(--shadow-soft);
  transition: border-color var(--dur) var(--ease), box-shadow var(--dur) var(--ease);
}
.box:focus-within { border-color: var(--border-strong); }
/* 上边缘的调高把手：只有那条小横条可见，热区比它高一点，好按 */
.c-grip {
  position: absolute;
  top: -5px;
  left: 50%;
  transform: translateX(-50%);
  width: 132px;
  height: 12px;
  z-index: 6;
  cursor: ns-resize;
  opacity: 0;
  transition: opacity var(--dur) var(--ease);
}
.c-grip::before {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  top: 5px;
  height: 3px;
  border-radius: 999px;
  background: var(--border-strong);
  transition: background var(--dur) var(--ease);
}
.box:hover .c-grip, .c-grip:hover, .c-grip.on { opacity: 1; }
.c-grip:hover::before, .c-grip.on::before { background: var(--accent); }

/* 弹层外观统一由 tokens.css 的 .cmd-pop / .cmd-item 提供，这里只定位与排布 */
.cmd-pop {
  position: absolute;
  left: 0;
  right: 0;
  bottom: calc(100% + 8px);
  width: 100%;
  z-index: 20;
  max-height: var(--composer-popup-height, 280px);
  overflow-y: auto;
  overscroll-behavior: contain;
}
.cmd-item {
  gap: 12px;
  padding: 9px 12px;
  cursor: pointer;
}
.cmd-name {
  font-family: var(--mono);
  font-size: 12px;
  color: var(--text);
  min-width: 96px;
}
.cmd-desc {
  font-size: 12px;
  color: var(--text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* @文件提及的候选面板：沿用 .cmd-pop 的壳，多一行「在列哪个目录」 */
.men-pop { gap: 1px; }
.men-dir {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 7px 12px 6px;
  margin-bottom: 2px;
  font-size: 11px;
  color: var(--text-3);
  border-bottom: 1px solid var(--border-soft);
}
.men-dir code {
  font-family: var(--mono);
  color: var(--text-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.men-tip { margin-left: auto; flex: 0 0 auto; }
/* @ 补全框里的技能角标：和文件条目一眼分得开（选中谁插谁，同名时技能优先） */
.men-tag {
  margin-left: auto;
  flex: 0 0 auto;
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--bg-elev);
  border: 1px solid var(--border-soft);
  color: var(--text-3);
}
.men-session-id { flex: none; color: var(--text-3); font-family: var(--mono); font-size: 10px; }
.men-ico { width: 14px; text-align: center; color: var(--text-3); }
.men-item .cmd-name { flex: 1; min-width: 0; white-space: normal; overflow-wrap: anywhere; }
.men-empty { padding: 9px 12px; font-size: 11px; color: var(--text-3); }
/* 越界被拒：要说人话并且是警告色，不能混在「该层无匹配项」的灰字里 */
.men-bad { color: var(--warn); }

textarea {
  width: 100%;
  border: 0;
  resize: none;
  background: transparent;
  outline: none;
  min-height: 56px;
  overflow-y: auto;
  padding: 0 4px 8px;
  /* 用户输入文本专属字体；光标/提及镜像会读取 computed font 自动同步。 */
  font-family: var(--kh-font-input, var(--font));
}
textarea::placeholder { color: var(--text-3); }
.caret-field { position:relative; }
.caret-field textarea { display:block; }
.mention-overlay { position: absolute; overflow: hidden; pointer-events: none; color: transparent; }
.mention-mirror { box-sizing: border-box; }
.mention-mirror::highlight(kh-composer-mention) {
  color: var(--info, #3686df);
}
.smooth-caret textarea { caret-color:transparent; }
.typing-caret { position:absolute; z-index:1; inset:0 auto auto 0; width:1.5px; border-radius:1px; background:currentColor; pointer-events:none; transition:transform 95ms cubic-bezier(.2,.75,.25,1); }
.typing-caret.idle { animation:typing-caret-blink 1.05s step-end infinite; }
@keyframes typing-caret-blink { 50% { opacity:0; } }
.height-reset textarea { transition:height var(--dur) var(--ease); }
.layout-tip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 8px;
  padding: 5px 8px 5px 10px;
  border: 1px dashed color-mix(in srgb, var(--accent, var(--gold)) 55%, var(--border));
  border-radius: var(--radius-sm);
  background: color-mix(in srgb, var(--accent, var(--gold)) 8%, transparent);
  color: var(--text-2);
  font-size: 11px;
  line-height: 1.4;
}
.layout-tip > span { min-width: 0; flex: 1; }
.layout-tip .k-btn { flex: none; }
.bar {
  display: flex;
  align-items: center;
  gap: 8px;
  /* 窄屏靠实测降级（tight），不靠换行：一换行整行高度就跳 */
  flex-wrap: nowrap;
}
.bar.tight { gap:4px; flex-wrap:nowrap; }
.bar > * { flex:0 0 auto; min-width:0; }
.bar > .bar-spacer { flex: 1 1 0; min-width: 0; }
.bar .ctl-item { position: relative; }
.bar.layout-editing .ctl-item {
  cursor: grab;
  outline: 1px dashed color-mix(in srgb, var(--accent, var(--gold)) 65%, var(--border));
  outline-offset: 2px;
  border-radius: 8px;
}
.bar.layout-editing .ctl-item:active { cursor: grabbing; }
.bar.layout-editing .ctl-item.ctl-dragging { opacity: .42; }
.bar.layout-editing :deep(.ctl-item *) { pointer-events: none; user-select: none; }
.bar .ctl-item.ctl-drop-before::before,
.bar .ctl-item.ctl-drop-after::after {
  content: '';
  position: absolute;
  top: 2px;
  bottom: 2px;
  width: 2px;
  border-radius: 2px;
  background: var(--accent, var(--gold));
  box-shadow: 0 0 0 1px var(--bg-panel);
  pointer-events: none;
  z-index: 5;
}
.bar .ctl-item.ctl-drop-before::before { left: -5px; }
.bar .ctl-item.ctl-drop-after::after { right: -5px; }
.composer-add-trigger > span { flex: 1; }
.composer-add-trigger .arrow { font-size: 10px; color: var(--text-3); }
.composer-add-menu { min-width: 180px; }
.composer-add-menu .add-empty { padding: 8px 10px; font-size: 12px; color: var(--text-3); }
.voice-btn.recording {
  color: var(--danger, #e5484d);
  background: color-mix(in srgb, var(--danger, #e5484d) 14%, transparent);
}
.voice-btn:disabled { opacity: .6; cursor: wait; }
.voice-live {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--danger, #e5484d);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.voice-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
  animation: voice-rec-dot 1s ease-in-out infinite;
}
@keyframes voice-rec-dot { 50% { opacity: .25; } }
html[data-motion='off'] .voice-dot { animation: none; }
.bar.ultra-tight .voice-live { display: none; }
/* 整个选择器必须写在 :global(...) 里：Vue scoped CSS 会把 `:global(前缀) 后代`
   编译成只剩 `前缀` 的全局规则，导致动画/颜色直接落到 <html> 上（终末地整屏闪烁的根因）。 */
:global(:root[data-theme='endfield'] .voice-btn.recording) { color: #c83232; background: #c8323220; }
.bar .k-dropdown { min-width:0; }
.bar .model-seg { flex:0 1 auto; }
.model-seg > .k-dropdown { flex:1 1 auto; }
.model-seg :deep(.k-dd-trigger) { min-width:0; }
.model-seg :deep(.bar-txt) { min-width:0; }
/* 最窄档仍保留全部操作：压缩标签、让模型名省略，不把发送按钮推到下一行。 */
.bar.tight :deep(.k-dd-trigger) { padding-inline:6px; gap:4px; }
.bar.tight > :is(.icon-btn,.rnd,.send,.ring-btn) { width:28px; height:28px; }
.bar.tight .ctx-ring .ring { width:28px; height:28px; }
.bar.tight .model-more { width:24px; }
.bar.ultra-tight { gap:3px; }
.bar.ultra-tight > :is(.icon-btn,.rnd,.send,.ring-btn) { width:25px; height:25px; }
.bar.ultra-tight .ctx-ring .ring { width:25px; height:25px; }
.bar.ultra-tight .model-seg { flex-shrink:0; }
.bar.ultra-tight .model-more { width:23px; }
.bar.ultra-tight > .sp { display:none; }
.bar.ultra-tight :deep(.k-dd-trigger) { padding-inline:5px; gap:3px; min-height:25px; }
.bar.ultra-tight :deep(.k-dd-trigger :is(.caret,.car)) { display:none; }
:global(:root[data-theme='endfield'] .comp-wrap.comp .typing-caret.idle) { animation:typing-caret-blink 1.05s step-end infinite; }
@keyframes typing-caret-blink { 50% { opacity:0; } }
.height-reset textarea { max-height:none; }
/* 模型胶囊与它右边那颗三点：两块各自成块，中间留一道缝（设计图里就是两个分开的圆角块）。
   三段高度用 stretch 对齐，换主题时不用各写一遍高。 */
.model-seg {
  display: inline-flex;
  align-items: stretch;
  /* 似断似连：两块几乎贴住，只留一道窄缝，看上去是一个控件被细分成两段（不是两个独立按钮） */
  gap: 2px;
  min-width: 0;
}
.model-more {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  padding: 0;
  flex: 0 0 auto;
  /* 皮与左半那颗胶囊一致：同底色、同边框、同圆角，这样接缝才只是"断开"而不是"两个东西" */
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-panel);
  color: var(--text-2);
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
  transition: background .15s, color .15s, border-color .15s;
}
.model-more:hover:not(:disabled) {
  background: var(--bg-hover);
  color: var(--text);
  border-color: var(--border-strong);
}
.model-more:disabled { opacity: .45; cursor: not-allowed; }
html[data-motion='off'] .model-more { transition: none; }
/* 终末地那颗胶囊是 34 高、2px 白边、#eeecec 面、999 圆角（见 endfield-masters.css 的 .k-dd-trigger.sel）：
   右半跟着同一套皮，圆角收到 12px —— 全 999 会变成一颗独立圆点，接缝就不像同一条控件了。 */
:root[data-theme='endfield'] .model-more {
  width: 34px;
  border: 2px solid #fff;
  border-radius: 12px;
  background: #eeecec;
  box-shadow: inset 0 0 0 1px #f8f6f6, 0 0 4px #0003;
  color: #393939;
}
:root[data-theme='endfield'] .model-more:hover:not(:disabled) {
  background: #f4f2f2;
  border-color: #fff;
  color: #242424;
}
.bar-txt {
  display: inline-block;
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  vertical-align: bottom;
}
.bar.tight .bar-txt {
  max-width: 110px;
}
.attach-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 8px;
}
.attach {
  position: relative;
  border: 1px solid var(--border);
  border-radius: 8px;
  overflow: hidden;
  background: var(--bg-elev);
}
.attach-img {
  display: block;
  width: 72px;
  height: 72px;
  object-fit: cover;
}
.attach-file {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 10px;
  font-size: 11px;
  max-width: 160px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.attach-doc {
  display: grid;
  place-items: center;
  width: 72px;
  height: 72px;
  color: var(--text-2);
  background: var(--bg-input);
}
.attach-doc .doc-file-icon { filter: drop-shadow(0 1px 1px color-mix(in srgb, var(--text) 10%, transparent)); }
.attach-x {
  position: absolute;
  top: 2px;
  right: 2px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: var(--scrim);
  color: var(--on-scrim);
  font-size: 12px;
  line-height: 1;
}
.icon-btn {
  width: 32px;
  height: 32px;
  border-radius: 50%;
  border: 1px solid var(--border);
  background: var(--bg-panel);
  color: var(--text-2);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: background var(--dur) var(--ease), color var(--dur) var(--ease);
}
.icon-btn:hover { background: var(--bg-hover); color: var(--text); }
.pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 12px;
  border: 1px solid var(--border);
  background: var(--bg-panel);
  color: var(--text-2);
  border-radius: var(--radius-pill);
  font-size: 12px;
}
.pill:hover { color: var(--text); background: var(--bg-hover); }
.pill .caret { font-size: 9px; opacity: 0.7; }
.ctx-ring {
  position: relative;
  width: 36px;
  height: 36px;
  margin-left: auto;
}
.ctx-ring .ring {
  width: 36px;
  height: 36px;
  transform: rotate(-90deg);
}
.ring-bg {
  fill: none;
  stroke: var(--border);
  stroke-width: 3;
}
.ring-fg {
  fill: none;
  stroke: var(--text);
  stroke-width: 3;
  stroke-linecap: round;
  transition: stroke-dashoffset 0.35s var(--ease);
}
.ring-num {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  font-size: 8px;
  color: var(--text-2);
}
/* 输入框上方的信息横条：与 .box 同宽同中线、常驻一行。
   数字用等宽字体，否则每 2 秒刷一次速率会把整条的宽度拽来拽去；模型那一段可以被截断（带省略号），
   数字那几段永远显示（0.0 也显示），不玩「没数据就整条消失」。 */
.meta-bar {
  max-width: var(--msg-w, 860px);
  margin: 0 auto 5px;
  display: flex;
  align-items: center;
  gap: 10px;   /* 中点改留白：母本口径里状态条不用 · 分隔 */
  padding: 0 4px;
  font-family: var(--mono);
  font-size: 11px;
  line-height: 1.5;
  color: var(--text-3);
  white-space: nowrap;
  overflow: hidden;
}
.meta-bar .mb-item { display: inline-flex; align-items: center; gap: 4px; min-width: 0; overflow: hidden; text-overflow: ellipsis; flex: 0 0 auto; }
.meta-bar .mb-model { color: var(--text-2); flex: 0 1 auto; }
.meta-bar .mb-dot { opacity: 0.5; flex: 0 0 auto; }
.send {
  width: 34px;
  height: 34px;
  border-radius: 50%;
  background: var(--text);
  color: var(--bg);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: transform var(--dur) var(--ease), opacity var(--dur) var(--ease);
}
.send:hover:not(:disabled) { transform: scale(1.05); }
.send:active:not(:disabled) { transform: scale(0.96); }
.send:disabled { opacity: 0.35; }
.spin { animation: spin 1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
.approval,
.ask {
  max-width: 860px;
  margin: 0 auto 10px;
  background: var(--bg-panel);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 12px;
}
.ap-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}
.level {
  font-size: 10px;
  padding: 2px 6px;
  border-radius: var(--radius-pill);
  background: var(--bg-active);
  color: var(--text-2);
}
.level.red { color: var(--danger); }
.ap-reason { color: var(--text-2); margin-bottom: 8px; }
.ap-args {
  margin: 0 0 10px;
  font-family: var(--mono);
  font-size: 11px;
  color: var(--text-3);
  white-space: pre-wrap;
}
.ap-actions,
.ask-options {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
/* 审阅面板：批准前看清改动内容。diff 行直接用消息流那套 diff token（--diff-add-bg / --diff-del-bg / 前后景），
   自造一套绿红会在米白、云母这些主题下糊成看不清的行。 */
.ap-preview {
  margin-top: 10px;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg-panel);
  max-height: 46vh;
  overflow: auto;
}
.ap-sum {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 6px;
  font-size: 11px;
}
.ap-path {
  font-family: var(--mono);
  font-size: 11px;
  color: var(--text-2);
  word-break: break-all;
}
.ap-tag {
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid var(--border);
  color: var(--text-3);
}
.ap-plus { color: var(--ok); }
.ap-minus { color: var(--danger); }
.ap-warn { margin: 6px 0 0; font-size: 11px; color: var(--text-3); line-height: 1.6; }
.ap-diff {
  font-family: var(--mono);
  font-size: 11px;
  line-height: 1.5;
  border-top: 1px solid var(--border-soft);
  padding-top: 6px;
}
.ap-line { display: flex; gap: 6px; white-space: pre-wrap; word-break: break-all; color: var(--text-2); }
.ap-line.add { background: var(--diff-add-bg); color: var(--diff-add-fg); }
.ap-line.del { background: var(--diff-del-bg); color: var(--diff-del-fg); }
.ap-line.gap { color: var(--text-3); font-style: italic; }
.ap-ln { flex: 0 0 34px; text-align: right; color: var(--text-3); user-select: none; }
.ap-tx { flex: 1 1 auto; }
.ap-cmd {
  margin: 0;
  padding: 6px 8px;
  border-radius: 6px;
  background: var(--bg-input);
  font-family: var(--mono);
  font-size: 11px;
  white-space: pre-wrap;
  word-break: break-all;
  color: var(--text);
}
.ap-raw { margin-top: 6px; font-size: 11px; color: var(--text-3); }
.ap-raw summary { cursor: pointer; }
.ask-title {
  font-size: 12px;
  color: var(--text-3);
  margin-bottom: 6px;
}
/* FULL-SEND 生效时那排审批位要一眼看得出：文字标红（这一档什么都不问） */
.ap-fs {
  color: var(--danger, #e5484d) !important;
  font-weight: 600;
}
/* 多题序号：跟在「AI 提问」后面，比正文弱一档，只用来告诉人后面还有几题 */
.ask-idx {
  margin-left: 6px;
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--bg-input);
  color: var(--text-2);
  font-size: 11px;
}
.ask-q { margin-bottom: 10px; }
.ask-input {
  width: 100%;
  margin-top: 8px;
  background: var(--bg-input);
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  padding: 8px 10px;
  font-size: 13px;
}
.ask-input::placeholder { color: var(--text-3); }
.ask-actions {
  display: flex;
  gap: 8px;
  margin-top: 10px;
  justify-content: flex-end;
}
</style>

<style scoped>
/* 用量环当成按钮：去掉默认按钮外观，只保留原来那颗环的样子与手型 */
.ring-btn {
  border: 0;
  background: transparent;
  padding: 0;
  cursor: pointer;
  font: inherit;
  color: inherit;
}
.ring-btn:hover { filter: brightness(1.15); }
.ring-btn:focus-visible { outline: 1px solid var(--accent); outline-offset: 2px; border-radius: 50%; }
</style>

<style scoped>
/* 失效的附件（图片 token 过期）：红色提示，别让他点开一个 404 */
.attach-file.bad {
  color: var(--danger, #d9534f);
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
}
</style>
