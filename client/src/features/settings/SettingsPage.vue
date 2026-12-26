<template>
  <div ref="pageEl" class="page">
    <header class="page-head">
      <div>
        <h1>设置</h1>
        <p>管理聊天、隐私、网络与界面</p>
      </div>
      <!-- 搜索时才挂载其他分区供 DOM 索引读取，仍只显示当前分区。 -->
      <div class="set-search" @keydown="onSettingSearchKey">
        <EfSearch
          v-model="setQuery"
          class="set-search-box"
          placeholder="搜索设置，如：代理、提示音、审批"
          fallback-class="k-input"
        />
        <div v-if="setHits.length" class="set-hits" aria-label="设置搜索结果">
          <div class="set-hit-summary" role="status">{{ totalHits }} 项匹配 · ↑↓ 选择 · Enter 跳转</div>
          <button v-for="(h, i) in setHits" :key="`${h.tab}:${h.sec}:${h.title}`" type="button" class="set-hit" :class="{ selected: hitIndex === i }" @click="gotoSetting(h)">
            <span class="set-hit-title">{{ h.title }}</span>
            <span class="set-hit-where">{{ h.tabName }}<template v-if="h.sec"> · {{ h.sec }}</template></span>
          </button>
        </div>
        <p v-else-if="searching" class="set-nohit" role="status">{{ searchDataPending ? '正在读取设置项…' : `没有设置项含「${setQuery.trim()}」` }}</p>
      </div>
    </header>

    <KTabs v-model="tab" :items="tabs" :class="{ 'settings-tabs-modern': themeState.id !== 'endfield' }" />

    <div class="pane-wrap">
    <!-- 聊天 -->
    <section v-if="(tab === 'chat' || searching)" :hidden="tab !== 'chat'" data-tab="chat" class="card">
      <h3>执行器与连接</h3>
      <div class="form">
        <!-- 自定义 Shell 有内容时隐藏预设下拉。两个控件写入同一个 agent_shell。 -->
        <label v-if="!shellCustom.trim()" class="field">
          <span>{{ txt('settings.defaultShell.label') }}</span>
          <KDropdown :items="shellItems" :model-value="shell" placeholder="系统默认" :disabled="!shellReady" block width="100%" @change="saveShell($event)" />
        </label>
        <KInput v-model="shellCustom" :label="txt('settings.shell.customLabel')" :disabled="!shellReady"
          :placeholder="txt('settings.shell.customPlaceholder')" block @focusout="saveShell(shellCustom, true)" />
        <p class="field-note">{{ txt('settings.shell.note') }} 输入框失焦后保存。</p>
        <KInput v-model="cmdTimeout" :label="txt('settings.cmdTimeout.label')" :placeholder="txt('settings.unsetPlaceholder')" :disabled="!upstreamReady"
          type="number" block @focusout="saveUpstream('cmd_timeout_seconds', cmdTimeout)" />
        <KInput v-model="defaultContext" :label="txt('settings.defaultContext.label')" :placeholder="txt('settings.unsetPlaceholder')" :disabled="!upstreamReady"
          type="number" block @focusout="saveUpstream('default_context_limit', defaultContext)" />
        <KInput v-model="compressThreshold" :label="txt('settings.compress.label')" :placeholder="txt('settings.unsetPlaceholder')" :disabled="!upstreamReady"
          type="number" block @focusout="saveUpstream('compress_threshold', compressThreshold)" />
        <KInput v-model="upstreamTimeout" :label="txt('settings.upstreamTimeout.label')" :placeholder="txt('settings.unsetPlaceholder')" :disabled="!upstreamReady"
          type="number" block @focusout="saveUpstream('upstream_timeout_sec', upstreamTimeout)" />
        <p class="field-note">{{ txt('settings.upstreamTimeout.note') }}</p>
        <KInput v-model="rlRetryMax" :label="txt('settings.retry.rl')" :placeholder="txt('settings.unsetPlaceholder')" :disabled="!upstreamReady"
          type="number" block @focusout="saveUpstream('rl_retry_max', rlRetryMax)" />
        <KInput v-model="gwRetryMax" :label="txt('settings.retry.gw')" :placeholder="txt('settings.unsetPlaceholder')" :disabled="!upstreamReady"
          type="number" block @focusout="saveUpstream('gw_retry_max', gwRetryMax)" />
        <KInput v-model="timeoutRetryMax" :label="txt('settings.retry.timeout')" :placeholder="txt('settings.unsetPlaceholder')" :disabled="!upstreamReady"
          type="number" block @focusout="saveUpstream('upstream_timeout_retry_max', timeoutRetryMax)" />
      </div>
    </section>

    <!-- 常规 · 图片大小控制：从实验室移到常规 -->
    <section v-if="(tab === 'chat' || searching)" :hidden="tab !== 'chat'" data-tab="chat" class="card">
      <h3>图片大小控制</h3>
      <div class="form">
        <div class="k-row-card">
          <div class="cu-head">
            <div class="grow">
              <div class="k-row-desc">{{ txt('settings.lab.img.desc') }}</div>
            </div>
          </div>
          <div class="cu-line" style="margin-top:8px">
            <button
              v-for="p in IMG_SIZES"
              :key="p.value"
              type="button"
              class="btn sm img-pick"
              :class="{ on: !imgCustomPicked && prefs.imgMaxSide === p.value }"
              @click="pickImgSize(p.value)"
            >{{ p.label }}</button>
            <input
              v-model.number="imgCustomInput"
              class="k-input mono img-custom"
              type="number"
              min="0"
              max="8192"
              step="10"
              placeholder="自定义"
              @change="applyImgCustom"
            />
            <span class="muted">{{ txt('settings.lab.img.maxSide') }}</span>
          </div>
          <p class="field-note">{{ txt('settings.lab.img.note') }}</p>
        </div>
      </div>
    </section>

    <section v-if="tab === 'chat' || searching" :hidden="tab !== 'chat'" data-tab="chat" class="card">
      <h3>粘贴</h3>
      <div class="form">
        <div class="appearance-option">
          <label class="field line">
            <input class="k-check" type="checkbox" :checked="prefs.pasteAsDocument" aria-describedby="paste-as-document-note" @change="savePref({ pasteAsDocument: $event.target.checked })" />
            <span>长文本粘贴转为文档</span>
          </label>
          <p id="paste-as-document-note" class="field-note">超过 256 个字符时转为附件。本轮结束后删除临时文件；仅 Agent 模式可用。</p>
        </div>
      </div>
    </section>

    <!-- 常规 · 对话显示与提示音：改动即时生效，不用点保存 -->
    <section v-if="(tab === 'chat' || searching)" :hidden="tab !== 'chat'" data-tab="chat" class="card">
      <h3>对话与提示音</h3>
      <div class="form">
        <label class="field line">
          <input class="k-check" type="checkbox" :checked="prefs.sound" @change="savePref({ sound: $event.target.checked })" />
          <span>提示音</span>
        </label>
        <label class="field">
          <span>音量 {{ Math.round(prefs.volume * 100) }}%</span>
          <span class="slider-line ui-slider">
            <!-- 类名照搬母本 SWITCH_TOGGLE/滑动调节器.html；--ui-slider-percent 供轨道画「已走过」那段 -->
            <input
              class="ui-slider__input"
              type="range" min="0" max="200" step="5"
              :value="Math.round(prefs.volume * 100)"
              :style="{ '--ui-slider-percent': Math.round(prefs.volume * 50) + '%' }"
              :disabled="!prefs.sound"
              @change="savePref({ volume: Number($event.target.value) / 100 })"
            />
            <button class="k-btn ghost sm" type="button" :disabled="!prefs.sound" @click="previewSound">
              <i class="fas fa-volume-high"></i> 试听
            </button>
          </span>
        </label>
        <label class="field">
          <span>压缩保留条数</span>
          <input
            class="k-input w120" type="number" min="0" max="50" step="1"
            :value="prefs.compressKeep"
            @change="savePref({ compressKeep: Number($event.target.value) })"
          />
        </label>
        <label class="field">
          <span>审批等待时长(以秒计)</span>
          <input
            class="k-input w120" type="number" min="30" max="3600" step="30"
            :value="prefs.approvalTimeout"
            @change="savePref({ approvalTimeout: Number($event.target.value) })"
          />
        </label>
        <label class="field">
          <span>{{ txt('settings.agentParallel.label') }}</span>
          <input
            class="k-input w120" type="number" min="0" max="50" step="1"
            :value="prefs.agentParallel"
            :title="txt('settings.agentParallel.note')"
            @change="savePref({ agentParallel: Number($event.target.value) })"
          />
        </label>
        <label class="field line">
          <input class="k-check" type="checkbox" :checked="prefs.reasonOpen" @change="savePref({ reasonOpen: $event.target.checked })" />
          <span>思考默认展开</span>
        </label>
        <label class="field line">
          <input class="k-check" type="checkbox" :checked="prefs.reasonMarkdown" @change="savePref({ reasonMarkdown: $event.target.checked })" />
          <span>思考内容格式化</span>
        </label>
        <label class="field line">
          <input class="k-check" type="checkbox" :checked="prefs.longCollapse" @change="savePref({ longCollapse: $event.target.checked })" />
          <span>长回复自动折叠</span>
        </label>
        <label class="field line">
          <input class="k-check" type="checkbox" :checked="prefs.toolCollapse" @change="savePref({ toolCollapse: $event.target.checked })" />
          <span>工具调用自动折叠</span>
        </label>
        <label class="field">
          <span>工作步骤详细程度</span>
          <KDropdown
            :items="stepDetailItems"
            :model-value="prefs.stepDetail"
            width="180px"
            @change="savePref({ stepDetail: $event })"
          />
          <p class="field-note">完全展开：当前完整卡片；默认折叠：每步只显示“工具名 参数”的单行摘要，过长省略，可点击展开；完全折叠：只留固定一行显示当前动作，结束后显示“该段已完成，用时…”。只影响显示，完整工作记录始终保留，可随时切回完全展开查看。</p>
        </label>
      </div>
    </section>

    <section v-if="(tab === 'chat' || searching)" :hidden="tab !== 'chat'" data-tab="chat" class="card">
      <h3>繁忙时的发送行为</h3>
      <div class="form">
        <p class="field-note">AI 回复进行中，按下面两个快捷键分别处理输入框内容。两者不能相同，选定一个后另一个自动切换到另一快捷键；空闲时 Enter 仍正常发送。</p>
        <label class="field">
          <span>加入队列的快捷键</span>
          <KDropdown
            :items="busyShortcutItems"
            :model-value="prefs.busyQueueShortcut"
            width="160px"
            @change="setBusyQueueShortcut"
          />
        </label>
        <label class="field">
          <span>立即插话的快捷键</span>
          <KDropdown
            :items="busyShortcutItems"
            :model-value="busyInterjectShortcut"
            width="160px"
            @change="setBusyInterjectShortcut"
          />
        </label>
        <p class="field-note">当前：繁忙时 {{ prefs.busyQueueShortcut === 'enter' ? 'Enter 加入队列' : 'Ctrl + Enter 加入队列' }}，{{ busyInterjectShortcut === 'enter' ? 'Enter 立即插话' : 'Ctrl + Enter 立即插话' }}。</p>
      </div>
    </section>

    <template v-if="themeState.id !== 'endfield'">
      <section v-if="tab === 'privacy' || searching" :hidden="tab !== 'privacy'" data-tab="privacy" class="card manage-pane">
        <SecurityWorkspace v-model:secret="secretForm" :mode="approvalMode" :choices="approvalChoices" :labels="approvalLabels" :help="approvalHelp" :set-mode="setApproval"
          :secrets="secrets" :add-secret="addSecret" :remove-secret="removeSecret" :perms="perms" :remove-perm="removePerm" :perm-form="permForm" :perm-test-form="permTestForm"
          :perm-test-result="permTestResult" :kinds="kindItems" :lists="listItems" :matches="matchItems" :summary="permSummary" :add-perm="addPerm" :run-test="runPermTest">
          <template #approval-review>
            <label class="field line approval-bg-toggle">
              <input class="k-check" type="checkbox" :checked="prefs.showBackgroundApproval" @change="savePref({ showBackgroundApproval: $event.target.checked })" />
              <span>展示后台审批弹窗</span>
              <span class="muted">其他会话在后台触发审批时，也在当前聊天框上方显示；按先后排队处理</span>
            </label>
            <ApprovalReviewSettings v-if="tab === 'privacy'" />
          </template>
        </SecurityWorkspace>
      </section>
      <section v-if="tab === 'skills' || searching" :hidden="tab !== 'skills'" data-tab="skills" class="card manage-pane">
        <SkillsWorkspace :skills="skills" :refresh="loadSkills" :remove="removeSkill" />
      </section>
      <section v-if="tab === 'tools' || searching" :hidden="tab !== 'tools'" data-tab="tools" class="card manage-pane">
        <ToolsWorkspace :tools="tools" :busy="bulkBusy" :toggle="toggleTool" :bulk="bulkSet" :save="saveToolConfig" :test="testTool" />
      </section>
    </template>
    <template v-else>
    <!-- 安全 -->
    <section v-if="(tab === 'privacy' || searching)" :hidden="tab !== 'privacy'" data-tab="privacy" class="card">
      <h3>审批模式</h3>
      <div class="links">
        <button
          v-for="m in approvalChoices"
          :key="m"
          class="btn"
          :class="{ primary: approvalMode === m, 'ap-fs-btn': m === 'fullsend' }"
            :title="approvalHelp[m]"
          type="button"
          @click="setApproval(m)"
        >{{ approvalLabels[m] }}</button>
      </div>
      <p class="field-note">{{ txt('settings.approval.note') }}</p>
      <label class="field line approval-bg-toggle">
        <input class="k-check" type="checkbox" :checked="prefs.showBackgroundApproval" @change="savePref({ showBackgroundApproval: $event.target.checked })" />
        <span>展示后台审批弹窗</span>
        <span class="muted">其他会话在后台触发审批时，也在当前聊天框上方显示；按先后排队处理</span>
      </label>
      <ApprovalReviewSettings v-if="tab === 'privacy'" />
    </section>

    <section v-if="(tab === 'privacy' || searching)" :hidden="tab !== 'privacy'" data-tab="privacy" class="card">
      <h3>敏感数据脱敏</h3>
      <div class="form">
        <KInput v-model="secretForm" :label="txt('settings.secret.newLabel')" block placeholder="输入脱敏规则" />
        <button class="btn" type="button" @click="addSecret">添加脱敏规则</button>
      </div>
      <div v-for="s in secrets" :key="s.id" class="row">
        <span class="mono">{{ s.pattern || s.value }}</span>
        <button class="btn sm danger" type="button" @click="removeSecret(s)">删除</button>
      </div>
    </section>

    <section v-if="(tab === 'privacy' || searching)" :hidden="tab !== 'privacy'" data-tab="privacy" class="card">
      <h3>权限规则</h3>
      <div class="grid-4">
        <label class="field">
          <span>{{ txt('settings.perm.kind') }}</span>
          <KDropdown :items="kindItems" v-model="permForm.kind" block width="100%" />
        </label>
        <label class="field">
          <span>{{ txt('settings.perm.list') }}</span>
          <KDropdown :items="listItems" v-model="permForm.list" block width="100%" />
        </label>
        <label class="field">
          <span>{{ txt('settings.perm.match') }}</span>
          <KDropdown :items="matchItems" v-model="permForm.match" block width="100%" />
        </label>
        <KInput v-model="permForm.pattern" :label="txt('settings.perm.pattern')" block />
      </div>
      <div class="grid-2">
        <KInput v-model="permForm.note" :label="txt('settings.perm.note')" block />
        <button class="btn primary" type="button" style="align-self:end" @click="addPerm">添加规则</button>
      </div>
      <div v-if="!perms.length" class="muted" style="margin-top:10px">还没有权限规则。</div>
      <div v-for="p in perms" :key="p.id" class="row">
        <div class="grow">
          <div class="mono">{{ permSummary(p) }}</div>
          <div v-if="p.note" class="muted">{{ p.note }}</div>
        </div>
        <button class="btn sm danger" type="button" @click="removePerm(p)">删除</button>
      </div>

      <h4 class="sub">{{ txt('settings.perm.testTitle') }}</h4>
      <div class="grid-2">
        <KInput v-model="permTestForm.tool" label="工具名" block placeholder="输入工具名" />
        <KInput v-model="permTestForm.command" label="命令行" block placeholder="输入命令" />
        <KInput v-model="permTestForm.paths" :label="txt('settings.perm.testPaths')" block placeholder="D:\projects\my-project" />
        <KInput v-model="permTestForm.text" label="关键词文本" block />
      </div>
      <button class="btn" type="button" @click="runPermTest">{{ txt('settings.perm.testRun') }}</button>
      <pre v-if="permTestResult" class="perm-out">{{ JSON.stringify(permTestResult, null, 2) }}</pre>
    </section>

    <!-- 技能 -->
    <section v-if="(tab === 'skills' || searching)" :hidden="tab !== 'skills'" data-tab="skills" class="card">
      <h3>技能（Agent Skills）</h3>
      <div class="form">
        <KInput v-model="skillName" label="技能标识（如 code-review）" block />
        <KInput v-model="skillDescription" label="用途与适用场景" block />
        <p class="field-note">两项均可从 SKILL.md 的 YAML 元数据读取。新技能保存为 &lt;name&gt;/SKILL.md。</p>
        <label class="field">
          <span>{{ txt('settings.skill.body') }}</span>
          <textarea v-model="skillBody" class="textarea" rows="8"></textarea>
        </label>
        <button class="btn primary" type="button" :disabled="skillBusy || !skillBody.trim()" @click="importSkill">保存为 SKILL.md</button>
        <div class="links">
          <button class="btn" type="button" @click="pickSkillFile">
            <i class="fas fa-file-import"></i> 载入 SKILL.md / Markdown
          </button>
          <input ref="skillFileEl" type="file" accept=".md,.markdown,text/markdown,text/plain" style="display:none" @change="onPickSkillFile" />
        </div>
      </div>
      <div class="skill-tools">
        <input v-model="skillQ" class="k-input" type="search" placeholder="搜索技能" />
        <span class="muted">{{ filteredSkills.length }} / {{ skills.length }} 个</span>
      </div>
      <div v-for="s in filteredSkills" :key="s.name" class="row skill-row" @contextmenu.prevent.stop="openLegacySkillMenu(s, $event)">
        <div class="grow">
          <div class="name">
            {{ s.name }}
            <span class="src-badge" :class="srcClass(s)">{{ s.source || '内置' }}</span>
            <span v-if="s.standard" class="src-badge dir">标准格式</span>
            <span v-else class="src-badge" :title="(s.diagnostics || []).join(' ') || '旧式 Markdown 文件，仍可加载。'">兼容格式</span>
            <span v-if="s.parent" class="src-badge sub">子技能 → {{ s.parent }}</span>
            <span v-else-if="s.children && s.children.length" class="src-badge entry">入口 · {{ s.children.length }} 个子技能</span>
          </div>
          <div class="muted">{{ s.description || '未提供用途说明' }}</div>
          <!-- 外部技能的路径给出来：用户想改就去那个目录改，KH 每次列清单都实时读 -->
          <div v-if="s.source_dir && s.source !== '内置'" class="muted tiny">{{ s.source_dir }}</div>
        </div>
        <button v-if="s.source === '自定义'" class="btn sm danger" type="button" @click="removeSkill(s)">删除</button>
        <span v-else class="muted tiny">只读</span>
      </div>
      <p v-if="!filteredSkills.length" class="muted">{{ skills.length ? '没有匹配的技能' : '暂无技能。可在此创建，或将标准技能目录放入 ~/.agents/skills。' }}</p>
      <Teleport to="body">
        <div v-if="legacySkillMenu" class="ctx-mask" @mousedown="legacySkillMenu = null" @contextmenu.prevent="legacySkillMenu = null"></div>
        <div
          v-if="legacySkillMenu"
          class="ctx-menu skill-ctx-menu"
          :style="{ left: legacySkillMenu.x + 'px', top: legacySkillMenu.y + 'px' }"
          role="menu"
          @contextmenu.prevent="legacySkillMenu = null"
        >
          <button
            type="button"
            role="menuitem"
            class="danger"
            :disabled="legacySkillMenu.s.source !== '自定义'"
            :title="legacySkillMenu.s.source === '自定义' ? '移入技能回收站' : '内置或外部技能只读，不能在这里删除'"
            @click="deleteLegacySkillFromMenu"
          ><i class="fas fa-trash" aria-hidden="true"></i><span>删除</span></button>
          <button type="button" role="menuitem" @click="revealLegacySkillFromMenu">
            <i class="fas fa-folder-open" aria-hidden="true"></i><span>在文件资源管理器中打开</span>
          </button>
        </div>
      </Teleport>
    </section>

    <!-- 工具 -->
    <section v-if="(tab === 'tools' || searching)" :hidden="tab !== 'tools'" data-tab="tools" class="card">
      <h3>工具（按需启用）</h3>
      <p class="muted">内置基础工具（读写文件、edit_file、grep/glob、run_command 等）始终可用；此处仅管理增强工具与外部接口。</p>
      <div class="tool-search">
        <input v-model="toolQ" class="k-input" type="search" placeholder="搜索工具" @input="persistToolQ" />
        <span v-if="toolQ" class="muted">{{ toolMatchCount }} / {{ tools.length }} 命中</span>
      </div>
      <div v-if="toolQ && !toolSections.length" class="muted">没有匹配「{{ toolQ }}」的工具，换个关键词试试。</div>
      <div v-for="sec in toolSections" :key="sec.key" class="tool-sec">
        <h4 class="sub">
          {{ sec.title }} <span class="muted">{{ sec.onCount }}/{{ sec.total }} 已启用</span>
          <span class="set-actions">
            <button class="btn sm" type="button" :disabled="bulkBusy" @click="setSectionAll(sec, true)">本节全开</button>
            <button class="btn sm" type="button" :disabled="bulkBusy" @click="setSectionAll(sec, false)">本节全关</button>
          </span>
        </h4>
        <div v-for="g in sec.groups" :key="g.name" class="tool-group">
          <div class="group-head">
            {{ g.name }} <span class="muted">{{ g.onCount }}/{{ g.tools.length }}</span>
            <span class="set-actions">
              <button class="link-btn" type="button" :disabled="bulkBusy" @click="setGroupAll(g, true)">全开</button>
              <button class="link-btn" type="button" :disabled="bulkBusy" @click="setGroupAll(g, false)">全关</button>
            </span>
          </div>
          <div v-for="t in g.tools" :key="t.name" class="tool-card" :class="{ on: t.enabled }">
            <div class="row">
              <div class="grow">
                <div class="name">
                  {{ t.label || t.name }}
                  <span v-if="t.cost" class="tag">{{ t.cost }}</span>
                  <span v-if="t.calls" class="tag dim">已调用 {{ t.calls }} 次</span>
                </div>
                <div class="muted" :title="t.description">{{ (t.description || '').slice(0, 120) }}{{ (t.description || '').length > 120 ? '…' : '' }}</div>
                <div class="muted src">{{ t.source }}</div>
                <div v-if="t.schemaParams && t.schemaParams.length" class="muted src">
                  参数：<span v-for="(p, pi) in t.schemaParams" :key="p.name">{{ pi ? '、' : '' }}<code>{{ p.name }}</code>{{ p.required ? '*' : '' }}</span>
                </div>
              </div>
              <button class="k-btn sm" type="button" @click="toggleTool(t)">{{ t.enabled ? '关闭' : '启用' }}</button>
            </div>
            <div v-if="t.configFields?.length" class="cfg">
              <label v-for="f in t.configFields" :key="f.key" class="cfg-item">
                <span>{{ f.label }}</span>
                <input
                  v-if="f.type === 'bool'"
                  class="k-check"
                  type="checkbox"
                  v-model="f.value"
                />
                <input
                  v-else
                  class="k-input"
                  :type="f.type === 'secret' ? 'password' : (f.type === 'number' ? 'number' : 'text')"
                  v-model="f.value"
                  :placeholder="f.hint || ''"
                />
              </label>
              <button class="btn sm" type="button" @click="saveToolConfig(t)">保存配置</button>
            </div>
            <div class="run">
              <input
                class="k-input"
                v-model="t.testInput"
                :placeholder="t.testArg ? `参数 ${t.testArg}` : '无需参数'"
              />
              <button class="btn sm" type="button" :disabled="t.testResult?.loading" @click="testTool(t)">
                {{ t.testResult?.loading ? '执行中…' : '试跑' }}
              </button>
            </div>
            <pre v-if="t.testResult && !t.testResult.loading" class="tool-out" :class="{ err: !t.testResult.ok }">{{ t.testResult.text }}</pre>
          </div>
        </div>
      </div>
      <p v-if="!tools.length" class="muted" style="margin-top:10px">暂无可接入的工具。</p>
    </section>

    </template>

    <section v-if="tab === 'tools' || searching" :hidden="tab !== 'tools'" data-tab="tools" class="card">
      <h3>工具清单</h3>
      <div class="form">
        <label class="field line">
          <input class="k-check" type="checkbox" :checked="prefs.toolMap" @change="savePref({ toolMap: $event.target.checked })" />
          <span>把可用工具清单写进系统提示</span>
        </label>
        <p class="field-note" title="每轮向模型附一份可用工具概览；每轮额外消耗数百 token，工具越多开销越大。">
          每轮附带一份可用工具概览，帮助模型选用；会额外占用 token。
        </p>
      </div>
    </section>

    <section v-if="tab === 'agent' || searching" :hidden="tab !== 'agent'" data-tab="agent" class="card" :class="{ 'manage-pane': themeState.id !== 'endfield' }">
      <McpManager :active="tab === 'agent'" :tools="tools" :refresh-tools="loadTools" @loaded="scanHits" />
    </section>

    <!-- Agent · Computer Use -->
    <section v-if="(tab === 'agent' || searching)" :hidden="tab !== 'agent'" data-tab="agent" class="card cu-card">
      <h3>Computer Use</h3>
      <div class="form">
        <div class="k-row-card">
          <div class="cu-head">
            <div class="grow">
              <div class="k-row-title">启用 Computer Use</div>
              <div class="k-row-desc">
                {{ !cu.supported
                  ? '仅 Windows 可用。'
                  : (cu.enabled
                      ? 'AI 可查看屏幕并操作鼠标、窗口；默认逐步批准。'
                      : txt('settings.lab.cu.desc')) }}
              </div>
            </div>
            <button
              type="button"
              class="k-switch"
              :class="{ on: cu.enabled }"
              :disabled="cuBusy || !cu.supported"
              :title="!cu.supported ? '仅 Windows 可用' : (cu.enabled ? '关闭 Computer Use' : '启用 Computer Use')"
              @click.prevent="setComputerEnabled(!cu.enabled)"
            ></button>
            <button v-if="cu.enabled && cu.supported" class="link-btn" type="button" @click="cuOpen = !cuOpen">
              {{ cuOpen ? '收起设置' : '展开设置' }}
            </button>
          </div>

          <p v-if="cuError" class="cu-err">{{ cuError }}</p>

          <div v-if="cu.supported && cu.enabled && cuOpen" class="cu-body">
            <div class="cu-sec">引擎状态</div>
            <div class="cu-line">
              <span class="cu-k">netwright（上位引擎）</span>
              <span class="tag" :class="netTagClass">{{ netwrightText }}</span>
              <span v-if="cu.netwright.status === 'live'" class="muted">{{ cu.netwright.tools }} 个工具</span>
            </div>
            <pre v-if="cu.netwright.error" class="cu-err mono">{{ cu.netwright.error }}</pre>
            <p v-if="cu.netwright.status === 'absent'" class="field-note">将全程使用坐标引擎（会真的移动系统鼠标）。</p>
            <div class="cu-line">
              <span class="cu-k">坐标引擎守护进程</span>
              <span class="tag" :class="cu.daemon ? 'cu-ok' : 'cu-off'">{{ cu.daemon ? '在跑' : '不在' }}</span>
            </div>
            <div class="row-actions">
              <button class="btn sm" type="button" :disabled="cuDetecting" @click="reDetectNetwright">
                {{ cuDetecting ? '检测中…' : '重新检测' }}
              </button>
              <span class="muted">安装后立即生效，不用重启。</span>
            </div>

            <div class="cu-sec">引擎偏好</div>
            <KDropdown :items="CU_ENGINES" :model-value="cu.engine_pref" width="280px" @change="setComputerEngine" />

            <div class="cu-sec">全部开放</div>
            <div class="cu-line cu-danger-line">
              <div class="grow">
                <div class="cu-k strong">全部开放（危险）</div>
                <div class="k-row-desc">
                  AI 全部操作免批准，直接作用于本机；出错无法撤销，重启后仍保持开启。
                </div>
              </div>
              <button
                type="button"
                class="k-switch danger"
                :class="{ on: cu.open_all }"
                :disabled="cuBusy"
                @click.prevent="setComputerOpenAll(!cu.open_all)"
              ></button>
            </div>

            <div class="cu-sec">全局急停快捷键</div>
            <div class="cu-line">
              <button
                type="button"
                class="btn sm cu-capture"
                :class="{ listening: cuCapturing }"
                @click="toggleHotkeyCapture"
              >
                <i class="fas fa-key"></i>
                {{ cuCapturing ? '按下组合键…' : (cu.hotkey ? hotkeyDisplay(cu.hotkey) : '录入快捷键') }}
              </button>
              <button v-if="cu.hotkey && !cuCapturing" class="btn sm" type="button" @click="clearHotkey">清除</button>
              <button v-if="cuCapturing" class="btn sm" type="button" @click="stopHotkeyCapture">取消</button>
              <span class="tag" :class="hotkeyActiveTag.class">{{ hotkeyActiveTag.text }}</span>
              <button class="link-btn" type="button" :disabled="hotkeyChecking" @click="checkHotkeyActive">
                {{ hotkeyChecking ? '检查中…' : '复查' }}
              </button>
            </div>
            <p class="field-note" title="任意场合按下即撤销全部授权（含其他程序在前台时）；F1–F16 可单独使用，其余键盘组合需含 Ctrl / Alt / Shift / Win 之一，鼠标侧键可单按。">
              任意场合按下即撤销全部授权。
            </p>
            <p v-if="cuHotkeyNote" class="warn-text">{{ cuHotkeyNote }}</p>

            <div class="cu-sec">已放行目标<span class="muted">　{{ (cu.grants || []).length }} 个</span></div>
            <p v-if="!(cu.grants || []).length" class="muted">当前没有放行中的目标。</p>
            <div v-for="g in cu.grants" :key="g.id" class="cu-line">
              <span class="mono cu-exe" :title="g.exe || ''">{{ g.exe || '（按窗口放行）' }}</span>
              <span class="muted">PID {{ g.pid || '—' }}</span>
              <span class="muted grow cu-ellip" :title="g.title || ''">{{ g.title }}</span>
              <button class="btn sm" type="button" @click="revokeGrant(g)">撤销</button>
            </div>
            <p v-if="cu.last_stop_ts" class="muted">
              上次急停：{{ fmtTs(cu.last_stop_ts) }}（{{ stopReasonText(cu.last_stop_reason) }}）
            </p>
            <div class="row-actions">
              <button class="k-btn sm danger" type="button" :disabled="cuBusy" @click="emergencyStop">
                <i class="fas fa-hand"></i> 急停：撤销全部授权
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>

    <!-- 外观 -->
    <section v-if="(tab === 'interface' || searching)" :hidden="tab !== 'interface'" data-tab="interface" class="card">
      <h3>界面</h3>
      <div class="form">
        <div v-if="themeState.id !== 'endfield'" class="field ui-style-field">
          <span id="ui-style-label">界面风格</span>
          <div class="ui-style-choices" role="group" aria-labelledby="ui-style-label">
            <button v-for="style in UI_STYLES" :key="style.value" type="button" class="k-btn"
              :class="{ primary: uiStyle === style.value }" :aria-pressed="uiStyle === style.value"
              @click="setUiStyle(style.value)">{{ style.label }}</button>
          </div>
        </div>
        <div class="field">
          <span>主题</span>
          <div class="theme-grid">
            <button
              v-for="t in visibleThemes"
              :key="t.id"
              type="button"
              class="theme-card"
              :class="{ on: themeState.id === t.id }"
              :aria-pressed="themeState.id === t.id"
              @click="setTheme(t.id)"
            >
              <span class="theme-prev" :class="'prev-' + t.id">
                <i class="pv-bar"></i>
                <i class="pv-line"></i>
                <i class="pv-line short"></i>
              </span>
              <span class="theme-name">{{ t.name }}</span>
              <span class="theme-desc">{{ t.desc }}</span>
            </button>
          </div>
        </div>
        <label class="field line">
          <input class="k-check" type="checkbox" :checked="prefs.sidebarHoverExpand" @change="savePref({ sidebarHoverExpand: $event.target.checked })" />
          <span>隐藏侧边栏后鼠标悬浮展开</span>
        </label>
        <label v-for="field in FONT_FIELDS" :key="field.id" class="field">
          <span>{{ field.label }}</span>
          <KDropdown :items="fontList" :model-value="fontChoices[field.id]" placeholder="默认" block width="100%" @update:model-value="saveFont(field.id, $event)" />
        </label>
        <p class="field-note font-note">「聊天输入字体」只改聊天输入框与用户消息中的文字，不改变界面字体。</p>
        <div ref="locatorRowEl" class="field locator-setting-row">
          <span>定位条长度 · {{ prefs.locatorLength }}%</span>
          <div class="locator-slider-wrap">
            <span class="slider-line ui-slider">
              <input
                class="ui-slider__input"
                type="range" min="60" max="200" step="5"
                :value="prefs.locatorLength"
                :style="{ '--ui-slider-percent': Math.round((prefs.locatorLength - 60) / 1.4) + '%' }"
                aria-label="定位条长度"
                @pointerdown="showLocatorPreview"
                @input="onLocatorInput"
                @change="saveLocatorLength"
                @pointerup="hideLocatorPreviewSoon()"
                @pointercancel="hideLocatorPreviewSoon()"
                @blur="hideLocatorPreviewSoon()"
              />
            </span>
            <span class="locator-range-hint">60% – 200%（默认 100%）</span>
          </div>
          <Teleport to="body">
            <div v-if="locatorPreview" ref="locatorPopEl" class="locator-preview-pop" :style="locatorPopStyle" aria-hidden="true" inert>
              <div class="locator-preview-title">定位条预览 · {{ prefs.locatorLength }}%</div>
              <div class="locator-preview-stage">
                <JumpRail :messages="LOCATOR_PREVIEW_MESSAGES" :scale="prefs.locatorLength / 100" />
              </div>
            </div>
          </Teleport>
        </div>
        <label class="field line">
          <input class="k-check" type="checkbox" :checked="prefs.composerAutoGrow" @change="savePref({ composerAutoGrow: $event.target.checked })" />
          <span>聊天框高度自动延长</span>
          <span class="muted">换行溢出时升高，内容减少自动回缩</span>
        </label>
        <div class="field composer-grow-row">
          <span>聊天框最高自动延长值 · {{ prefs.composerGrowMax }}%</span>
          <span class="slider-line ui-slider">
            <input
              class="ui-slider__input"
              type="range" min="100" max="450" step="5"
              :value="prefs.composerGrowMax"
              :style="{ '--ui-slider-percent': Math.round((prefs.composerGrowMax - 100) / 3.5) + '%' }"
              aria-label="聊天框最高自动延长值"
              @input="prefs.composerGrowMax = clampComposerGrow($event.target.value)"
              @change="saveComposerGrow($event.target.value)"
            />
          </span>
          <p class="field-note">聊天框默认高度为 100% 基准值，可设置到最高 450%；关闭自动延长后保持基准高度并在框内滚动。</p>
        </div>
        <label class="field">
          <span>消息区最大宽度</span>
          <KDropdown :items="widthItems" v-model="contentWidth" block width="100%" @change="applyWidth" />
        </label>
        <label class="field line">
          <input class="k-check" type="checkbox" :checked="motionState.enabled" @change="onMotion($event.target.checked)" />
          <span>{{ txt('settings.motion.label') }}</span>
          <span class="muted">{{ txt('settings.motion.note') }}</span>
        </label>
        <label class="field line">
          <input class="k-check" type="checkbox" :checked="whaleOn" @change="setWhaleOn($event.target.checked)" />
          <span>{{ txt('settings.whale.label') }}</span>
          <span class="muted">{{ txt('settings.whale.note') }}</span>
        </label>
        <!-- 开屏动画由服务端返回 index.html 时注入，修改后从下一次启动生效。
             预览通过重载整个窗口模拟下一次启动；关闭动画时禁用预览。 -->
        <div class="field line stall-line">
          <label class="field line">
            <input class="k-check" type="checkbox" :checked="prefs.bootPlate" @change="setBootPlate($event.target.checked)" />
            <span>{{ txt('settings.boot.label') }}</span>
            <span class="muted">{{ txt('settings.boot.note') }}</span>
          </label>
          <button
            type="button"
            class="btn sm"
            :disabled="!prefs.bootPlate"
            :title="txt('settings.boot.previewTitle')"
            @click="previewBootPlate"
          >{{ txt('settings.boot.preview') }}</button>
        </div>
      </div>
    </section>

    <!-- 常规 · 全局系统提示词：所有本机会话都会带上的那一份 AGENTS.md -->
    <section v-if="(tab === 'environment' || searching)" :hidden="tab !== 'environment'" data-tab="environment" class="card">
      <h3>{{ txt('settings.agents.title') }}</h3>
      <div class="form">
        <p class="muted gp-note">
          {{ txt('settings.agents.note') }}
        </p>
        <div class="field">
          <span>文件</span>
          <div class="gp-line">
            <code class="gp-path" :title="gpInfo.path">{{ gpInfo.path || '正在读取…' }}</code>
            <span class="gp-state" :class="{ new: !gpInfo.exists }">
              {{ gpInfo.exists ? `约 ${gpInfo.tokens} tok` : '未创建，保存后新建' }}
            </span>
            <button class="k-btn sm" type="button" @click="gpOpen = true">
              <i class="fas fa-pen"></i> 编辑
            </button>
          </div>
        </div>
      </div>
    </section>

    <section v-if="(tab === 'environment' || searching)" :hidden="tab !== 'environment'" data-tab="environment" class="card">
      <h3>编辑每日一言功能</h3>
      <div class="form">
        <p class="field-note">AI 回复状态下方随机显示的句子，默认沿用原有每日一言。每行一条，可增删修改；全部删空后不再显示随机句子。</p>
        <label class="field">
          <span>随机句子（一行一条）</span>
          <textarea
            v-model="prefs.thinkingLines"
            class="textarea"
            rows="10"
            aria-label="每日一言列表"
            placeholder="每行一条随机句子"
            spellcheck="false"
          ></textarea>
        </label>
        <div class="daily-lines-actions">
          <span class="muted">当前 {{ dailyLineCount }} 条 · 一行一条</span>
          <button class="k-btn sm primary" type="button" @click="saveDailyLines">保存每日一言</button>
        </div>
      </div>
    </section>

    <section v-if="tab === 'environment' || searching" :hidden="tab !== 'environment'" data-tab="environment" class="card">
      <h3>全局默认审批模式</h3>
      <div class="form">
        <KDropdown :items="approvalChoices.map(value => ({ value, label: approvalLabels[value], danger: value === 'fullsend' }))"
          :model-value="approvalMode" width="160px" @change="setApproval" />
        <p class="field-note">{{ txt('settings.approval.note') }}</p>
      </div>
    </section>

    <!-- 实验室功能 -->
    <section v-if="SHOW_LAB && (tab === 'lab' || searching)" :hidden="tab !== 'lab'" data-tab="lab" class="card">
      <h3>实验室功能</h3>
      <div class="form">
        <MaterialSettings />
        <div class="appearance-option">
          <label class="field line">
            <input class="k-check" type="checkbox" :checked="prefs.floatingEnabled" :disabled="!canFloat" @change="savePref({ floatingEnabled: $event.target.checked })" />
            <span>悬浮窗与悬浮球</span>
          </label>
          <p class="field-note">{{ canFloat ? '在独立桌面窗口中显示会话状态，或处理审批与提问。' : '仅桌面版可用。' }}</p>
          <div v-if="canFloat && prefs.floatingEnabled" class="field">
            <span>样式</span>
            <KDropdown :items="[{ value:'window', label:'悬浮窗' }, { value:'ball', label:'悬浮球' }]" :model-value="prefs.floatingStyle"
              width="160px" @change="savePref({ floatingStyle: $event })" />
          </div>
          <div v-if="canFloat && prefs.floatingEnabled" class="field">
            <span>何时显示</span>
            <KDropdown :items="[{ value:'always', label:'始终显示' }, { value:'minimized', label:'当窗口最小化时显示' }, { value:'background', label:'当窗口进入后台时显示' }]"
              :model-value="prefs.floatingVisibility" width="220px" @change="savePref({ floatingVisibility: $event })" />
            <p class="field-note">进入后台指关闭主窗口后仍在托盘运行，不等同于最小化。</p>
          </div>
          <label v-if="canFloat && prefs.floatingEnabled && prefs.floatingStyle === 'ball'" class="field line">
            <input class="k-check" type="checkbox" :checked="prefs.floatingBallTop" @change="savePref({ floatingBallTop: $event.target.checked })" />
            <span>悬浮球始终置顶</span>
          </label>
          <label v-if="canFloat && prefs.floatingEnabled && prefs.floatingStyle === 'ball'" class="field">
            <span>悬浮球大小 · {{ prefs.floatingBallSize }} px</span>
            <input type="range" min="48" max="144" step="1" :value="prefs.floatingBallSize"
              @input="prefs.floatingBallSize = Number($event.target.value)" @change="savePref({ floatingBallSize: Number($event.target.value) })" />
          </label>
          <label v-if="canFloat && prefs.floatingEnabled" class="field">
            <span>不透明度 · {{ prefs.floatingOpacity }}%</span>
            <input type="range" min="30" max="100" step="1" :value="prefs.floatingOpacity"
              @input="prefs.floatingOpacity = Number($event.target.value)" @change="savePref({ floatingOpacity: Number($event.target.value) })" />
            <span class="muted">数值越低越透明。适用于悬浮窗和悬浮球。</span>
          </label>
        </div>
        <label class="field line">
          <input class="k-check" type="checkbox" :checked="prefs.roundFold" @change="savePref({ roundFold: $event.target.checked })" />
          <span>{{ txt('settings.roundFold.label') }}</span>
        </label>
        <div class="field line stall-line">
          <label class="field line">
            <input class="k-check" type="checkbox" :checked="prefs.repeatBreakOn" @change="savePref({ repeatBreakOn: $event.target.checked })" />
            <span>自动打断重复调用</span>
          </label>
          <input
            v-if="prefs.repeatBreakOn"
            class="k-input w120" type="number" min="2" max="20" step="1"
            :value="prefs.repeatBreak"
            @change="savePref({ repeatBreak: Number($event.target.value) })"
          />
        </div>
        <div class="field line stall-line">
          <label class="field line">
            <input class="k-check" type="checkbox" :checked="prefs.stallGuard" @change="savePref({ stallGuard: $event.target.checked })" />
            <span>自动终止死循环</span>
          </label>
          <input
            v-if="prefs.stallGuard"
            class="k-input w120"
            type="number"
            min="60"
            max="2000"
            step="20"
            title="连续重复多少字判定为死循环"
            :value="prefs.stallMin"
            @change="savePref({ stallMin: Number($event.target.value) })"
          />
        </div>

      </div>
    </section>

    <!-- 关于 -->
    <section v-if="(tab === 'about' || searching)" :hidden="tab !== 'about'" data-tab="about" class="card">
      <h3>关于 KHarness</h3>
      <div class="muted">{{ txt('settings.about.desc') }}</div>
      <div class="row">
        <span class="muted">版本号</span>
        <button type="button" class="version-click mono" :aria-label="`版本号 ${versionLabel}`" @click="onVersionClick">{{ versionLabel }}</button>
      </div>
      <div class="row"><span class="muted">版本类型</span><span>{{ appInfo ? (appInfo.packaged ? '发行版' : '开发版') : '—' }}</span></div>
      <div class="row"><span class="muted">构建日期</span><span>{{ buildDateLabel }}</span></div>
      <div class="row"><span class="muted">运行系统</span><span>{{ appInfo?.os || appInfo?.platform || '—' }}</span></div>
      <div class="row"><span class="muted">Node.js</span><span>{{ appInfo?.node || '—' }}</span></div>
      <div class="row about-repo"><span class="muted">GitHub 项目页</span>
        <a href="https://github.com/AsZhangKer/KHarness" target="_blank" rel="noopener noreferrer">https://github.com/AsZhangKer/KHarness</a>
      </div>
    </section>

    <!-- 网络：代理总闸。提供商上勾的「代理」只是声明要走它，这里能一键全免 -->
    <section v-if="(tab === 'network' || searching)" :hidden="tab !== 'network'" data-tab="network" class="card">
      <h3>模型代理</h3>
      <div class="form">
        <label class="field line">
          <input class="k-check" type="checkbox" :checked="prefs.proxyDisabled" @change="savePref({ proxyDisabled: $event.target.checked })" />
          <span>禁用模型代理</span>
        </label>
      </div>
    </section>

    <!-- 基于 KHarness 的 API 中转：总开关（默认关） -->
    <section v-if="(tab === 'network' || searching)" :hidden="tab !== 'network'" data-tab="network" class="card">
      <h3>基于 KHarness 的 API 中转</h3>
      <p class="muted">
        开启后，KHarness 会在本机提供 OpenAI 兼容的 API 中转服务（同时监听局域网）。端口、API Key 和模型映射在左侧「模型 → 模型中转」配置。默认关闭。
      </p>
      <div class="row relay-switch-row">
        <div class="grow">
          <div class="k-row-title">启用 API 中转</div>
          <div class="k-row-desc">
            {{ relayStore.state.enabled
              ? (relayStore.state.listening ? `运行中 · 端口 ${relayStore.state.port}` : `已开启但服务未启动${relayStore.state.error ? '：' + relayStore.state.error : ''}`)
              : '关闭状态，不监听任何端口' }}
          </div>
        </div>
        <button
          type="button"
          class="k-switch"
          :class="{ on: relayStore.state.enabled }"
          :disabled="relayBusy"
          aria-label="启用 API 中转"
          @click="toggleRelay(!relayStore.state.enabled)"
        ></button>
      </div>
      <p v-if="relayStore.state.enabled && relayStore.state.error" class="warn-text">{{ relayStore.state.error }}</p>
      <div v-if="relayStore.state.enabled" class="row-actions">
        <button class="btn sm" type="button" @click="$router.push('/relay')">打开中转页面</button>
      </div>
    </section>

    <section v-for="area in proxyTabs" :key="area" :hidden="tab !== area" :data-tab="area" class="card">
      <h3>全局系统代理</h3>
      <form class="form" @submit.prevent="saveSystemProxy()">
        <div class="system-proxy-fields">
          <label class="field">
            <span>代理协议</span>
            <KDropdown v-model="proxyDraft.protocol" :items="proxyProtocols" :disabled="!upstreamReady || proxySaving" width="100%" block />
          </label>
          <KInput v-model="proxyDraft.host" label="代理 IP" placeholder="127.0.0.1 或 IPv6" :disabled="!upstreamReady || proxySaving" block />
          <KInput v-model="proxyDraft.port" label="代理端口" placeholder="7890" type="number" :disabled="!upstreamReady || proxySaving" block />
        </div>
        <p class="field-note">用于 KHarness 的 HTTP(S) 请求和内嵌浏览器。本机回环直连；不会更改操作系统代理、SSH 或外部应用的网络设置。</p>
        <div class="row-actions">
          <button class="k-btn primary sm" :disabled="!upstreamReady || proxySaving" type="submit">应用代理</button>
          <button class="k-btn sm" :disabled="!upstreamReady || proxySaving || !systemProxyUrl" type="button" @click="saveSystemProxy(true)">关闭全局代理</button>
          <span class="muted">{{ systemProxyUrl ? `已配置：${systemProxyUrl}` : '未配置' }}</span>
        </div>
      </form>
    </section>

    <!-- 调试：连点版本号五次临时开启，下次启动恢复隐藏 -->
    <section v-if="(tab === 'about' || searching) && dbg.state.dev" :hidden="tab !== 'about'" data-tab="about" class="card">
      <h3>调试<span class="muted">　本次启动已开启（重启后自动隐藏）</span></h3>
      <p class="muted">
        在关于页连续点击版本号五次可重新开启，下次启动自动隐藏。
        日志仅存内存（最近 2000 行），重启清空；其中包含真实上游响应内容。
      </p>
      <div class="row dbg-row">
        <button class="btn" type="button" @click="dbg.open()">
          <i class="fas fa-terminal"></i> LogOutput
        </button>
        <span class="muted">日志悬浮窗：后台输出、请求与上游调用，可筛选、复制、清空。</span>
      </div>
      <div class="row dbg-row">
        <button class="btn" type="button" @click="openDevTools">
          <i class="fas fa-code"></i> DevTools
        </button>
        <span class="muted">打开 DevTools（Console / 元素 / 网络），用于排查界面报错。</span>
      </div>
      <label class="row dbg-row">
        <input class="k-check" type="checkbox" :checked="dbg.state.copyUnlocked" aria-describedby="debug-copy-note"
          @change="dbg.setCopyUnlocked($event.target.checked)" />
        <strong>解锁复制</strong>
        <span id="debug-copy-note" class="muted">允许选中并复制界面文字，包括标题、按钮和标签。关闭或重载后恢复默认。</span>
      </label>
    </section>

    <!-- 数据库：桌面端与仓库端之间不自动搬，只有这两个口子 -->
    <section v-if="(tab === 'privacy' || searching)" :hidden="tab !== 'privacy'" data-tab="privacy" class="card">
      <h3>数据库</h3>
      <div class="row"><span class="muted">位置</span><span class="mono">{{ dbInfo.path || '—' }}</span></div>
      <div class="row">
        <span class="muted">大小</span>
        <span>{{ dbInfo.bytes ? (dbInfo.bytes / 1024 / 1024).toFixed(2) + ' MB' : '—' }}
          <span v-if="dbInfo.counts" class="muted">（{{ Object.entries(dbInfo.counts).map(([k, v]) => k + ' ' + v).join('，') }}）</span>
          <button class="btn sm" type="button" :disabled="countingDb" @click="readDbCounts">{{ countingDb ? '统计中…' : dbInfo.counts ? '刷新统计' : '查看统计' }}</button>
        </span>
      </div>
      <div v-if="dbInfo.pending" class="row">
        <span class="muted">待应用</span>
        <span class="warn-text">{{ dbInfo.pending.source }}（{{ new Date(dbInfo.pending.created_at).toLocaleString() }}）—— 重启后生效</span>
        <button class="btn sm" type="button" @click="cancelImport">撤销</button>
      </div>
      <div v-if="dbInfo.last_result && !dbInfo.last_result.ok" class="row">
        <span class="muted">上次导入</span><span class="warn-text">未应用：{{ dbInfo.last_result.error }}</span>
      </div>
      <div class="row-actions">
        <a class="k-btn sm" :href="exportUrl" download>导出数据库</a>
        <button class="btn sm" type="button" :disabled="importing" @click="pickImportFile">
          {{ importing ? '校验中…' : '导入数据库' }}
        </button>
        <button v-if="canRestart" class="btn sm" type="button" :disabled="importing || !dbInfo.pending" @click="restartNow">
          重启并应用
        </button>
        <input ref="fileEl" type="file" accept=".db,.sqlite,.sqlite3,application/octet-stream" style="display:none" @change="onPickImport" />
      </div>
      <p v-if="!canRestart && dbInfo.pending" class="muted">
        网页端没有外壳代劳重启：重启后端进程（例如重跑 <code>npm start</code>）即会应用这份导入。
      </p>

      <!-- 换位置：桌面端专属。网页端既弹不出目录选择框，也没有指针文件供下次启动读回 -->
      <div class="sub-head">{{ txt('settings.db.moveTitle') }}</div>
      <p class="muted">{{ txt('settings.db.moveNote') }}</p>
      <template v-if="isDesktop">
        <div class="row"><span class="muted">当前目录</span><span class="mono">{{ loc.dir || dbInfo.path || '—' }}</span></div>
        <div class="row"><span class="muted">取自</span><span>{{ loc.using_default ? '默认位置' : '自定义位置（指针文件里记着）' }}</span></div>
        <div v-if="loc.error" class="row"><span class="muted">读取失败</span><span class="warn-text">{{ loc.error }}</span></div>
        <div class="row-actions">
          <button class="btn sm" type="button" :disabled="locBusy" @click="chooseDbDir">
            {{ locBusy ? '处理中…' : '选择目录并迁移' }}
          </button>
          <button class="btn sm" type="button" :disabled="!loc.needsRestart && !loc.reset_pending" @click="restartNow">重启并生效</button>
        </div>
        <p v-if="loc.needsRestart" class="muted">
          新位置：<code>{{ loc.file }}</code>{{ loc.used_existing ? '（沿用那里已有的库）' : '（已复制一份过去）' }}
        </p>
      </template>
      <p v-else class="muted">
        这项只在桌面端开放。网页端请给后端进程设 <code>KH_DATA_DIR</code> 环境变量后重启。
      </p>
    </section>

    <!-- 恢复出厂设置：清库不可逆，所以逐字确认 + 三次点击，误触不了 -->
    <section v-if="(tab === 'privacy' || searching)" :hidden="tab !== 'privacy'" data-tab="privacy" class="card">
      <h3>恢复出厂设置</h3>
      <template v-if="isDesktop">
        <div v-if="loc.reset_pending" class="row">
          <span class="muted">状态</span><span class="warn-text">已排定清空，重启后端时执行（这一步还没真的删）</span>
        </div>
        <label class="field">
          <span>{{ txt('settings.factory.confirmLabel') }}</span>
          <input v-model="factoryPhrase" class="k-input" autocomplete="off" :placeholder="FACTORY_PHRASE" />
          <span class="muted phrase-hint">{{ FACTORY_PHRASE }}</span>
        </label>
        <div class="row">
          <span class="muted">确认进度</span>
          <span class="phrase-steps">
            <i v-for="n in 3" :key="n" :class="{ on: factoryClicks >= n }"></i>
            <span class="muted">{{ factoryClicks }}/3</span>
          </span>
        </div>
        <div class="row-actions">
          <button class="btn sm danger" type="button" :disabled="!factoryArmed || factoryBusy" @click="factoryConfirm">
            {{ factoryBusy ? '正在排定…' : factoryArmed ? `确认恢复出厂（第 ${Math.min(factoryClicks + 1, 3)}/3 次）` : '输入确认语' }}
          </button>
          <button v-if="factoryClicks" class="btn sm" type="button" @click="resetFactoryFlow">重新开始</button>
        </div>
        <p v-if="factoryPhrase && !factoryArmed" class="muted">输入的文字和确认语不一致，按钮还点不动。</p>
      </template>
      <p v-else class="muted">
        仅桌面端可用。
      </p>
    </section>
    </div>

    <AgentsEditor
      :open="gpOpen"
      :target="{ scope: 'global' }"
      :title="txt('settings.agents.title')"
      @close="gpOpen = false"
      @saved="onPromptSaved"
    />

  </div>
</template>

<script setup>
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { aiApi, settingsApi } from '../../api';
import { toast } from '../../stores/toast';
import { txt } from '../../copy';
import { toastErr, errFull } from '../../utils/errText';
import KTabs from '../../ui/KTabs.vue';
import KInput from '../../ui/KInput.vue';
import KDropdown from '../../ui/KDropdown.vue';
import McpManager from './mcp/McpManager.vue';
import ToolsWorkspace from './management/ToolsWorkspace.vue';
import SkillsWorkspace from './management/SkillsWorkspace.vue';
import SecurityWorkspace from './management/SecurityWorkspace.vue';
import ApprovalReviewSettings from './management/ApprovalReviewSettings.vue';
import './management/workspace.css';
import EfSearch from '../../ui/EfSearch.vue';
import AgentsEditor from '../../ui/AgentsEditor.vue';
import MaterialSettings from './MaterialSettings.vue';
import { APPROVAL_MODES as approvalChoices, approvalLabels, approvalHelp, exemptionWarning } from '../../utils/approval-modes';
import { FONT_FIELDS, fontChoices, saveFont } from '../../stores/fonts';
import { visibleThemes, themeState, setTheme } from '../../stores/theme';
import { UI_STYLES, uiStyle, setUiStyle } from '../../stores/ui-style';
import { motionState, setMotion } from '../../stores/motion';
import { uiPrefs } from '../../stores/prefs';
import JumpRail from '../../components/chat/JumpRail.vue';
import { relayStore } from '../../stores/relay';
import { soundApproval } from '../../utils/sound';
import { promptDialog } from '../../stores/prompt';
import { confirmDialog } from '../../stores/confirm';
import { debugLog as dbg } from '../../stores/debuglog';
import { isImeComposing } from '../../utils/ime';
import { bootReplay } from '../../utils/boot';

const SHOW_LAB = true;
const tabs = [
  { id: 'chat', label: '聊天' },
  { id: 'privacy', label: '隐私' },
  { id: 'network', label: '网络' },
  { id: 'environment', label: '环境' },
  { id: 'skills', label: 'Skill' },
  { id: 'tools', label: 'Tools' },
  { id: 'agent', label: 'Agent' },
  { id: 'interface', label: '界面' },
  ...(SHOW_LAB ? [{ id: 'lab', label: '实验室' }] : []),
  { id: 'about', label: '关于' },
];
const route = useRoute();
const tab = ref('chat');
const tabAliases = { general: 'chat', security: 'privacy', appearance: 'interface', mcp: 'agent' };
function applyQueryTab() {
  const q = String(route?.query?.tab || '');
  const next = tabAliases[q] || q;
  if (tabs.some((t) => t.id === next)) tab.value = next;
}
watch(() => route?.query?.tab, applyQueryTab, { immediate: true });

/* 设置搜索。索引从已挂载的 DOM 生成，不维护第二份清单。
   每个条目记录控件文字（前 80 字）、标题和所属分区，搜索时同时匹配这些字段。 */
const pageEl = ref(null);
const setQuery = ref('');
const searching = computed(() => !!setQuery.value.trim());
const searchDataPending = ref(false);

const searchAliases = {
  shell: '执行器 终端 命令 bash powershell', proxy: '代理 http https 网络',
  mcp: 'agent 智能体 外部工具', ssh: '远程 连接', 音效: '提示音 音量',
  主题: '外观 界面 配色', 权限: '隐私 安全 审批', 重置: '恢复出厂设置',
  数据备份: '数据库 导入 导出', 复制: '解锁复制 粘贴',
};
const normalizeSearch = text => String(text || '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
function rowIndex() {
  const root = pageEl.value;
  if (!root) return [];
  const tabName = new Map(tabs.map(t => [t.id, t.label]));
  const seen = new Set(), out = [];
  for (const sec of root.querySelectorAll('section.card[data-tab]')) {
    const head = sec.querySelector('h2, h3, h4, .card-title, .cu-head');
    const secName = (head?.textContent || '').replace(/\s+/g, ' ').trim();
    const tid = sec.dataset.tab;
    const rows = sec.querySelectorAll('[data-mcp-index], [data-manage-index], .manage-record, .k-field, label.field, .row, .cfg-item, .k-row-card, .cu-line, .cu-sec, .theme-name');
    for (const el of [head, ...rows]) {
      if (!el) continue;
      const detail = el.textContent.replace(/\s+/g, ' ').trim();
      const label = el.querySelector(':scope > .k-label, :scope > span:first-of-type, .k-row-title');
      const title = (label?.textContent.trim() || detail).slice(0, 100);
      const key = `${tid}:${secName}:${title}`;
      if (title.length < 2 || seen.has(key)) continue;
      seen.add(key);
      out.push({ el: el.closest('.theme-opt') || el, title, detail, sec: secName, tab: tid, tabName: tabName.get(tid) || tid });
    }
  }
  return out;
}

const setHits = ref([]);
const hitIndex = ref(0);
const totalHits = ref(0);
function scanHits() {
  const query = normalizeSearch(setQuery.value);
  if (!query) { setHits.value = []; totalHits.value = 0; return; }
  const tokens = query.split(' ');
  const hit = [];
  for (const row of rowIndex()) {
    const title = normalizeSearch(row.title), section = normalizeSearch(row.sec), detail = normalizeSearch(row.detail);
    const context = `${row.tab} ${normalizeSearch(row.tabName)} ${section} ${detail}`;
    const rank = tokens.map(token => {
      if (title === token) return 0;
      if (title.startsWith(token)) return 1;
      if (title.includes(token)) return 2;
      if (section.includes(token)) return 3;
      if (context.includes(token)) return 4;
      return searchAliases[token]?.split(' ').some(alias => context.includes(alias)) ? 5 : -1;
    });
    if (rank.some(score => score < 0)) continue;
    const score = rank.reduce((sum, n) => sum + n, 0) - (row.tab === tab.value ? 0.2 : 0);
    hit.push({ ...row, score });
  }
  hit.sort((a, b) => a.score - b.score);
  totalHits.value = hit.length;
  setHits.value = hit.slice(0, 30);
  hitIndex.value = Math.min(hitIndex.value, Math.max(0, setHits.value.length - 1));
}
watch(setQuery, async () => { hitIndex.value = 0; await nextTick(); scanHits(); });

function onSettingSearchKey(event) {
  if (isImeComposing(event)) return;
  if (event.key === 'Escape' && searching.value) { setQuery.value = ''; event.preventDefault(); return; }
  if (!setHits.value.length) return;
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    const next = hitIndex.value + (event.key === 'ArrowDown' ? 1 : -1);
    hitIndex.value = (next + setHits.value.length) % setHits.value.length;
    nextTick(() => pageEl.value?.querySelector('.set-hit.selected')?.scrollIntoView?.({ block: 'nearest' }));
  } else if (event.key === 'Enter' && event.target.tagName === 'INPUT') {
    event.preventDefault();
    gotoSetting(setHits.value[hitIndex.value]);
  }
}

async function gotoSetting(h) {
  if (!h?.el.isConnected) { scanHits(); return; }
  tab.value = h.tab;
  setQuery.value = '';
  await nextTick();
  if (!h.el.isConnected || tab.value !== h.tab) return;
  h.el.closest('details')?.setAttribute('open', '');
  h.el.scrollIntoView?.({ behavior: motionState.on ? 'smooth' : 'instant', block: 'center' });
  h.el.classList.add('set-flash');
  setTimeout(() => h.el.classList.remove('set-flash'), 1600);
}

const shell = ref('');
const shellCandidates = ref([]);
const shellCustom = ref('');
const shellReady = ref(false);
let shellQueue = Promise.resolve();
let savedCustomShell = false;
const loadedUpstream = new Map();
/* 这一组数字项一律「还没读到 = null」，输入框留空，不拿初值冒充真值。
   原来写的是 ref(360) / ref(0) / ref(16) / ref(80)：只要 loadAll 里那段没跑成（接口失败、或在回填前就点了保存），
   payload 就把这几个「看着像默认」的数原样写回服务端 —— 他 2026-10-11 撞的「默认上下文窗口怎么变成 0 了」就是这个，
   库里真值 1000000 被冲成 0（而 0 在这个字段是**有意义的具体值**「不限」，不能拿来当兜底）。 */
const cmdTimeout = ref(null);
const defaultContext = ref(null);
// 自动压缩阈值（占上下文窗口的百分比）。以前后端写死 80%，这里没有出口
const compressThreshold = ref(null);
// 上游响应超时（秒）：undici 的 headers/body 超时，默认 600 秒，改完立即重建连接池生效
const upstreamTimeout = ref(null);
const rlRetryMax = ref(null);
const gwRetryMax = ref(null);
const timeoutRetryMax = ref(null);
// 读到过一次才准编辑，避免把尚未加载的偏好写回。
const upstreamReady = ref(false);
const proxyTabs = computed(() => ['network', 'environment'].filter(id => tab.value === id || searching.value));
const proxyProtocols = [{ value: 'http', label: 'HTTP' }, { value: 'https', label: 'HTTPS' }];
const proxyDraft = reactive({ protocol: 'http', host: '', port: '' });
const systemProxyUrl = ref('');
const proxySaving = ref(false);
function showSystemProxy(value) {
  systemProxyUrl.value = String(value || '');
  const match = /^(https?):\/\/(.+):(\d+)$/.exec(systemProxyUrl.value);
  proxyDraft.protocol = match?.[1] || 'http';
  proxyDraft.host = match?.[2].replace(/^\[|\]$/g, '') || '';
  proxyDraft.port = match?.[3] || '';
}
async function saveSystemProxy(clear = false) {
  if (!upstreamReady.value || proxySaving.value) return;
  const host = proxyDraft.host.trim().replace(/^\[|\]$/g, '');
  const port = Number(proxyDraft.port);
  if (!clear && (!/^[0-9a-f:.]+$/i.test(host) || !Number.isInteger(port) || port < 1 || port > 65535)) {
    return toast('请输入有效的 IPv4 / IPv6 地址和 1–65535 端口。', 'warn');
  }
  const url = clear ? '' : `${proxyDraft.protocol}://${host.includes(':') ? `[${host}]` : host}:${port}`;
  proxySaving.value = true;
  try {
    await settingsApi.update({ system_proxy_url: url });
    showSystemProxy(url);
    toast(clear ? '已关闭全局系统代理' : '已应用全局系统代理', 'success');
  } catch (e) { toastErr(e, '全局系统代理保存失败'); }
  finally { proxySaving.value = false; }
}
const approvalMode = ref('default');
const secretForm = ref('');
const secrets = ref([]);
const permMeta = ref({ kinds: [], lists: [], matches: [] });
const permForm = reactive({ kind: 'command', list: 'black', match: 'contains', pattern: '', note: '' });
const permTestForm = reactive({ tool: 'run_command', command: '', paths: '', text: '' });
const permTestResult = ref(null);
const perms = ref([]);
const skillName = ref('');
const skillDescription = ref('');
const skillBody = ref('');
const skillFilename = ref('');
const skillBusy = ref(false);
const skillQ = ref('');
const legacySkillMenu = ref(null);
function openLegacySkillMenu(s, e) {
  const w = 228, h = 94;
  legacySkillMenu.value = {
    s,
    x: Math.max(6, Math.min(e.clientX, window.innerWidth - w - 6)),
    y: Math.max(6, Math.min(e.clientY, window.innerHeight - h - 6)),
  };
}
function closeLegacySkillMenu() { legacySkillMenu.value = null; }
async function revealLegacySkillFromMenu() {
  const s = legacySkillMenu.value?.s;
  closeLegacySkillMenu();
  if (!s) return;
  const p = s.entry_path || s.source_dir;
  if (!p) return toast('这个技能没有可打开的本机路径', 'warn');
  try {
    const r = await aiApi.revealPath(p);
    toast(r?.note || '已在文件资源管理器中打开', 'success');
  } catch (e) { toastErr(e, '打开技能目录失败'); }
}
async function deleteLegacySkillFromMenu() {
  const s = legacySkillMenu.value?.s;
  closeLegacySkillMenu();
  if (!s) return;
  if (s.source !== '自定义') return toast('此来源的技能为只读，不能在这里删除', 'warn');
  await removeSkill(s);
}
const skills = ref([]);
/** 技能名/描述/来源三者任一命中即留下 —— 外部技能一多，19 条列表不筛就找不到 */
const filteredSkills = computed(() => {
  const q = skillQ.value.trim().toLowerCase();
  if (!q) return skills.value;
  return skills.value.filter((s) => `${s.name || ''} ${s.description || ''} ${s.source || ''}`.toLowerCase().includes(q));
});
/** 来源徽章配色：内置灰、自定义黄、外部蓝，一眼分得清哪些是别人装的 */
function srcClass(s) {
  if (s.source === '自定义') return 'own';
  if (s.source === '外部') return 'ext';
  return 'builtin';
}
const tools = ref([]);
// 内置几套是「搭配好的栈」（中英回退都写在里面），系统字体表另外并进来 —— 见下面 sysFontItems。
const BUILTIN_FONTS = [
  { value: '', label: '默认' },
  { value: 'Inter, "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif', label: '系统默认' },
  { value: '"PingFang SC", "Microsoft YaHei", sans-serif', label: '苹方 / 微软雅黑' },
  { value: 'Consolas, "SF Mono", "Cascadia Code", monospace', label: '等宽代码' },
  { value: 'Georgia, "Times New Roman", serif', label: '衬线' },
  { value: '"Segoe UI", Tahoma, sans-serif', label: 'Segoe UI' },
];
const sysFonts = ref([]);
/**
 * 字体下拉 = 内置栈（置顶）+ 本机已安装字体（按首字母排序）。
 * 系统字体表只能由桌面外壳枚举（渲染进程没这权限），网页模式拿不到就只显示内置那几套，
 * 不给一颗点了没反应的入口。
 */
const fontList = computed(() => [
  ...BUILTIN_FONTS,
  ...sysFonts.value.map((f) => ({ value: `"${f}", "PingFang SC", "Microsoft YaHei", sans-serif`, label: f })),
]);
async function loadSystemFonts() {
  const api = typeof window !== 'undefined' ? window.khDesktop : null;
  if (!api || typeof api.systemFonts !== 'function') return;
  try {
    const r = await api.systemFonts({});
    if (r && r.ok && Array.isArray(r.fonts)) sysFonts.value = r.fonts;
  } catch (e) { /* 枚举失败就只剩内置那几套，不报错打扰 */ }
}

const contentWidth = ref(localStorage.getItem('nu_w') || '860');
/* ---------------- Computer Use（实验室 → 面板） ----------------
   状态一律以服务端 /state 为准，本地只留「面板开没开」这种视觉状态。
   netwright 是上位引擎（用户自装），没装后端自动全程走坐标引擎 —— 前端不做选择判断，只如实显示。 */
const cu = ref({
  supported: true,
  enabled: false,
  open_all: false,
  engine_pref: 'auto',
  netwright: { status: 'unknown', error: '', tools: 0 },
  daemon: false,
  grants: [],
  hotkey: '',
  last_stop_ts: '',
  last_stop_reason: '',
});
// 默认展开。这里曾经默认 false，于是「上次已经打开过总开关」的人一进实验室就只剩一颗亮着的开关、
// 配置项全藏起来（只有点开关那一下会置 true），刷新或换页回来必定复现。
const cuOpen = ref(true);
const cuBusy = ref(false);
const cuError = ref('');
const cuDetecting = ref(false);
/* 「全部开放」不再弹确认提示，直接开关。 */
const CU_ENGINES = [
  { value: 'auto', label: '自动（有 netwright 先用它，失败降级坐标）' },
  { value: 'coords', label: '只用坐标引擎（会真的动鼠标）' },
  { value: 'netwright', label: '只用 netwright（没装就不会操作）' },
];
const NETWRIGHT_TEXT = { live: '在线', absent: '未安装', error: '检测失败', unknown: '还没检测' };
const netwrightText = computed(() => NETWRIGHT_TEXT[cu.value.netwright?.status] || cu.value.netwright?.status || '—');
const netTagClass = computed(() => (cu.value.netwright?.status === 'live' ? 'cu-ok' : cu.value.netwright?.status === 'absent' ? 'cu-off' : 'cu-bad'));

function stopReasonText(r) {
  return { hotkey: '快捷键按下', manual: '界面按钮', blacklist: '命中黑名单' }[r] || (r || '未知');
}
// 后端存的是 Date.now() 毫秒串，直接摆在界面上是一串没人看得懂的 1790718303475
function fmtTs(ts) {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return String(ts || '');
  const d = new Date(n);
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

async function loadComputerState() {
  try {
    const s = await aiApi.computerState();
    if (s) cu.value = { ...cu.value, ...s, netwright: { status: 'unknown', error: '', tools: 0, ...(s.netwright || {}) } };
    cuError.value = '';
    // 设过快捷键 + 引擎在跑：这一趟顺手问一次钩子状态，别让人对着「未检测」自己猜
    if (cu.value.enabled && cu.value.hotkey && cu.value.daemon && !hotkeyProbed) checkHotkeyActive();
  } catch (e) {
    // 后端没起来 / 引擎没跑：状态读不到就说出来，别让它显示成「关着」的样子
    cuError.value = errFull(e, 'Computer Use 状态读取失败');
  }
}

async function setComputerEnabled(on) {
  cuBusy.value = true;
  try {
    await aiApi.computerSetEnabled(on);
    cu.value.enabled = on;
    if (on) cuOpen.value = true;          // 刚打开就把面板摊开：引擎、快捷键、授权都要在这一屏里配
    await loadComputerState();
    toast(on ? 'Computer Use 已打开' : 'Computer Use 已关闭', 'success', 2000);
  } catch (e) {
    cuError.value = errFull(e, on ? 'Computer Use 打不开' : 'Computer Use 关不掉');
  } finally {
    cuBusy.value = false;
  }
}

async function setComputerOpenAll(on) {
  cuBusy.value = true;
  try {
    await aiApi.computerSetOpenAll(on);
    cu.value.open_all = on;
    await loadComputerState();
    toast(on ? '已开启全部开放：AI 的操作不再询问你' : '已关闭全部开放', on ? 'warn' : 'success', 3000);
  } catch (e) {
    cuError.value = errFull(e, '「全部开放」设置失败');
  } finally {
    cuBusy.value = false;
  }
}

async function setComputerEngine(v) {
  try {
    await aiApi.computerSetEngine(v);
    cu.value.engine_pref = v;
    toast(`引擎偏好已改成 ${v}`, 'info', 1800);
  } catch (e) {
    cuError.value = errFull(e, '引擎偏好保存失败');
  }
}

/** netwright 探测是异步的：POST /detect 只回「检测中」，隔一会儿再读 /state 才是真结果 */
let cuDetectTimer = null;
async function reDetectNetwright() {
  cuDetecting.value = true;
  try {
    await aiApi.computerDetect();
    clearTimeout(cuDetectTimer);
    cuDetectTimer = setTimeout(async () => {
      await loadComputerState();
      cuDetecting.value = false;
      toast(
        cu.value.netwright.status === 'live' ? 'netwright 在线，可以用上位引擎' : '还是没检测到 netwright，继续用坐标引擎',
        cu.value.netwright.status === 'live' ? 'success' : 'info',
        2600,
      );
    }, 1800);
  } catch (e) {
    cuDetecting.value = false;
    cuError.value = errFull(e, '重新检测失败');
  }
}

/* ---- 急停快捷键的录入控件：点一下进监听态，按下的组合键 / 鼠标侧键就是快捷键 ----
   全局 keydown + pointerdown（button 3/4 = XButton1/2 侧键），一律 preventDefault：
   监听的时候按下 Ctrl+W、Alt+Tab 这种真快捷键，不能让它们顺带把窗口关了。 */
const cuCapturing = ref(false);
const cuHotkeyActive = ref(null);      // null = 还没查
const hotkeyChecking = ref(false);
const cuHotkeyNote = ref('');
let hotkeyProbed = false;              // 一次进页只自动查一遍，切来切去不重复敲守护进程
const hotkeyActiveTag = computed(() => {
  if (!cu.value.hotkey) return { class: 'cu-off', text: '未设置' };
  if (cuHotkeyActive.value === true) return { class: 'cu-ok', text: '钩子已装载' };
  if (cuHotkeyActive.value === false) return { class: 'cu-bad', text: '钩子没装上' };
  return { class: 'cu-off', text: '未检测' };
});

// 后端只认这套键名（见 cudaemon.ps1 的 KeyByName），拼错会被回 bad-key
const CU_KEY_MAP = {
  Escape: 'esc', Tab: 'tab', Enter: 'enter', ' ': 'space', Backspace: 'backspace',
  Delete: 'delete', Insert: 'insert', Home: 'home', End: 'end',
  PageUp: 'pageup', PageDown: 'pagedown',
  ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
  PrintScreen: 'printscreen',
};
const CU_MOD_ORDER = [['ctrl', 'ctrlKey'], ['alt', 'altKey'], ['shift', 'shiftKey'], ['win', 'metaKey']];

/** 事件 → spec 字符串（小写、+ 连接）。拼不出来就回空串 + 一句为什么不行 */
function cuSpecFromEvent(e) {
  const mods = CU_MOD_ORDER.filter(([, prop]) => e[prop]).map(([n]) => n);
  const fn = /^F([1-9]|1[0-6])$/i.test(e.key || '') ? `f${e.key.slice(1).toLowerCase()}` : '';
  const main = CU_KEY_MAP[e.key] || fn || (/^[a-z0-9]$/i.test(e.key || '') ? e.key.toLowerCase() : '');
  if (!main) return { spec: '', why: '' };
  if (!mods.length && !fn) return { spec: '', why: '键盘快捷键要至少带上 Ctrl / Alt / Shift / Win 一个修饰键（F1–F16 可单独设），否则整机那个键就没用了' };
  return { spec: [...mods, main].join('+'), why: '' };
}

function cuSpecFromPointer(e) {
  const btn = e.button === 3 ? 'xbutton1' : e.button === 4 ? 'xbutton2' : '';
  if (!btn) return { spec: '', why: '' };
  const mods = CU_MOD_ORDER.filter(([, prop]) => e[prop]).map(([n]) => n);
  return { spec: [...mods, btn].join('+'), why: '' };
}

function onCaptureKey(e) {
  // 录入中不抢输入法那一下（合成中的按键属于候选词，见 utils/ime.js）
  if (isImeComposing(e)) return;
  const hasMod = CU_MOD_ORDER.some(([, prop]) => e[prop]);
  // 没按修饰键时只提示、不吞键：以前这里无条件 preventDefault，于是「点了录入又去别处打字」
  // 会把整页（含同页其他 tab 的输入框）的按键全吃掉，连 Ctrl+V 都发不出去，只能重启。
  if (hasMod) { e.preventDefault(); e.stopPropagation(); }
  if (e.type !== 'keydown') return;
  const { spec, why } = cuSpecFromEvent(e);
  if (why) { cuHotkeyNote.value = why; return; }
  if (spec) {
    stopHotkeyCapture();
    saveHotkey(spec);
  }
}
function onCapturePointer(e) {
  // 只认侧键（button 3/4）：左键要留给「取消」那颗按钮 —— pointerdown 上乱 preventDefault 会把 click 一起吞掉
  if (e.button !== 3 && e.button !== 4) return;
  e.preventDefault();
  e.stopPropagation();
  const { spec } = cuSpecFromPointer(e);
  if (spec) {
    stopHotkeyCapture();
    saveHotkey(spec);
  }
}

function startHotkeyCapture() {
  cuCapturing.value = true;
  cuHotkeyNote.value = '';
  window.addEventListener('keydown', onCaptureKey, true);
  window.addEventListener('keyup', onCaptureKey, true);
  window.addEventListener('pointerdown', onCapturePointer, true);
}
function stopHotkeyCapture() {
  cuCapturing.value = false;
  window.removeEventListener('keydown', onCaptureKey, true);
  window.removeEventListener('keyup', onCaptureKey, true);
  window.removeEventListener('pointerdown', onCapturePointer, true);
}
function toggleHotkeyCapture() {
  if (cuCapturing.value) stopHotkeyCapture();
  else startHotkeyCapture();
}

const HOTKEY_NAME = {
  ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift', win: 'Win', esc: 'Esc', enter: 'Enter', space: '空格',
  backspace: 'Backspace', delete: 'Delete', insert: 'Insert', home: 'Home', end: 'End',
  pageup: 'PgUp', pagedown: 'PgDn', up: '↑', down: '↓', left: '←', right: '→',
  printscreen: 'PrtSc', xbutton1: '鼠标侧键1', xbutton2: '鼠标侧键2',
  f1: 'F1', f2: 'F2', f3: 'F3', f4: 'F4', f5: 'F5', f6: 'F6', f7: 'F7', f8: 'F8',
  f9: 'F9', f10: 'F10', f11: 'F11', f12: 'F12', f13: 'F13', f14: 'F14', f15: 'F15', f16: 'F16',
};
function hotkeyDisplay(spec) {
  return String(spec || '').split('+').filter(Boolean).map((p) => HOTKEY_NAME[p] || (p.length === 1 ? p.toUpperCase() : p)).join(' + ');
}
/** 守护进程回的那几个失败码翻成人话（它回的是 result 字段，不是异常） */
function hotkeyFailText(code) {
  const s = String(code || '');
  if (s.startsWith('bad-key')) return `键名不认（${s.slice(8)}）：只支持 a-z、0-9、f1–f16 和 esc/tab/enter/space 这类`;
  if (s === 'hook-failed') return '系统全局钩子装不上（权限不够，或被别的程序占着）';
  if (s === 'no-key') return '没给出主键';
  if (s === 'no-spec') return '没给出组合键';
  return s;
}

async function saveHotkey(spec) {
  cuBusy.value = true;
  cuHotkeyNote.value = '';
  try {
    const r = await aiApi.computerSetHotkey(spec);
    cu.value.hotkey = spec;
    // 这一路的坑：后端回 200 不代表钩子真装上了。note 是「引擎没跑，稍后才生效」，
    // ok:false 是下发失败，result.result 非 ok 是守护进程装了但报错（钩子装不上 / 键名不认识）
    if (r && r.ok === false) cuHotkeyNote.value = `快捷键没能下发：${r.error || '未知原因'}`;
    else if (r && r.note) cuHotkeyNote.value = r.note;
    else if (r?.result && r.result.result && r.result.result !== 'ok') {
      cuHotkeyNote.value = `快捷键没能装上：${hotkeyFailText(r.result.result)}`;
    }
    await checkHotkeyActive();
    if (!cuHotkeyNote.value) toast(`急停快捷键已设为 ${hotkeyDisplay(spec)}`, 'success', 2600);
  } catch (e) {
    cuError.value = errFull(e, '快捷键保存失败');
  } finally {
    cuBusy.value = false;
  }
}

async function clearHotkey() {
  cuBusy.value = true;
  try {
    await aiApi.computerSetHotkey('');     // 空串 = 取消快捷键
    cu.value.hotkey = '';
    cuHotkeyActive.value = false;
    cuHotkeyNote.value = '';
    toast('已取消急停快捷键', 'info', 2000);
  } catch (e) {
    cuError.value = errFull(e, '快捷键取消失败');
  } finally {
    cuBusy.value = false;
  }
}

/** hotkey_state 问的是守护进程里那道钩子到底装上了没有（比信一遍 POST 的返回靠谱） */
async function checkHotkeyActive() {
  hotkeyChecking.value = true;
  hotkeyProbed = true;
  try {
    const r = await aiApi.computerProbe('hotkey_state');
    cuHotkeyActive.value = !!(r && r.active);
  } catch (e) {
    // 坐标引擎没跑时这条探测必然失败，那是「没装上」而不是另一个错；
    // 已经有更具体的原因（比如钩子报错码）就别用这句盖掉它
    cuHotkeyActive.value = false;
    if (!cuHotkeyNote.value) cuHotkeyNote.value = errFull(e, '快捷键状态查不到');
  } finally {
    hotkeyChecking.value = false;
  }
}

async function revokeGrant(g) {
  try {
    await aiApi.computerRevokeGrant(g.id);
    await loadComputerState();
  } catch (e) {
    cuError.value = errFull(e, '撤销失败');
  }
}

async function emergencyStop() {
  cuBusy.value = true;
  try {
    const r = await aiApi.computerEmergencyStop('settings panel');
    await loadComputerState();
    toast(`已急停，全部授权撤销（${r?.stopped_at || ''}）`, 'warn', 3000);
  } catch (e) {
    cuError.value = errFull(e, '急停失败');
  } finally {
    cuBusy.value = false;
  }
}

// 离开设置页：还在监听就把全局键监听摘掉（否则整台机器的按键都被这里吃掉），探测的延时也一并清掉
onUnmounted(() => {
  stopHotkeyCapture();
  clearTimeout(cuDetectTimer);
});

/* ---- 全局系统提示词（~/.kharness/AGENTS.md）：路径与状态从后端读，编辑在 AgentsEditor 弹窗里 ---- */
const gpOpen = ref(false);
const gpInfo = ref({ path: '', exists: false, tokens: 0 });

async function loadGlobalPrompt() {
  try {
    gpInfo.value = await aiApi.agentsFile({ scope: 'global' });
  } catch (e) {
    // 读不到路径也别空着：按同一套规则给个提示，用户至少知道该去哪儿放这份文件
    gpInfo.value = { path: '', exists: false, tokens: 0 };
    toastErr(e, '读取全局系统提示词失败');
  }
}
function onPromptSaved(d) {
  if (d) gpInfo.value = { ...gpInfo.value, ...d, tokens: d.tokens ?? gpInfo.value.tokens };
}

/* ---- 界面动效总开关：值在 localStorage（kh.motion），判据在 stores/motion.js ----
   这一颗只影响本机本浏览器，不落服务端 settings：它管的是「这台机器的合成器/桌面受不受得住动画」，
   换一台机器答案可能相反，跟着账号走反而会让人在另一台机器上看着一片静帧。 */
function onMotion(v) {
  if (!setMotion(v)) toast(txt('settings.motion.offFail'), 'warn');
}

/* ---- 小鲸鱼挂件总开关：配置与挂件自己的菜单共用一份（settings.whale_widget.enabled） ---- */
const whaleOn = ref(true);

async function loadWhale() {
  try {
    const c = await aiApi.whaleConfig();
    whaleOn.value = c?.enabled !== false;   // 没这个字段 = 老配置，按开处理
  } catch (e) { /* 读不到就维持默认开，不影响界面 */ }
}
async function setWhaleOn(v) {
  whaleOn.value = v;
  try {
    await aiApi.saveWhaleConfig({ enabled: v });
    toast(v ? txt('settings.whale.on') : txt('settings.whale.off'), 'info', 2200);
  } catch (e) {
    whaleOn.value = !v;
    toastErr(e, '挂件开关保存失败');
  }
}
function applyWidth() {
  localStorage.setItem('nu_w', contentWidth.value);
  document.documentElement.style.setProperty('--msg-w', `${contentWidth.value}px`);
}

/** 解析 shell 候选：字符串路径 / 对象 / 误序列化成 JSON 的情况 */
function shellVal(c) {
  if (c == null) return '';
  if (typeof c === 'string') {
    const t = c.trim();
    if (t.startsWith('{') || t.startsWith('[')) {
      try {
        const o = JSON.parse(t);
        return o.path || o.value || o.shell || o.command || t;
      } catch { /* keep raw */ }
    }
    return t;
  }
  return c.path || c.value || c.shell || c.command || String(c);
}

function shellLabel(c) {
  const v = shellVal(c);
  const name = v.split(/[\\/]/).pop() || v;
  // 显示友好名：pwsh / powershell / bash / cmd / wsl
  const map = {
    pwsh: 'PowerShell 7',
    powershell: 'PowerShell 5',
    cmd: 'CMD',
    bash: 'Bash',
    wsl: 'WSL Bash',
    'wsl.exe': 'WSL Bash',
  };
  const key = name.toLowerCase().replace(/\.exe$/, '');
  return map[key] || map[name.toLowerCase()] || name;
}

/** 下拉选项：全部走 KDropdown，与输入框/按钮同一套控件语言 */
const shellItems = computed(() => shellCandidates.value.map((c) => ({ value: c.value, label: c.label || shellLabel(c.value) })));

function saveShell(value, custom = false) {
  const next = String(value || '').trim();
  if (!shellReady.value || (!custom && !next)) return;
  shellQueue = shellQueue.then(async () => {
    // Leaving the empty field while a preset is selected must not clear the preset.
    if (custom && !next && !savedCustomShell) return;
    const nextCustom = custom && !!next;
    if (next === shell.value && nextCustom === savedCustomShell) return;
    try {
      const saved = await aiApi.setShell(next, nextCustom);
      shell.value = saved?.shell ?? next;
      savedCustomShell = nextCustom && !!shell.value;
      localStorage.setItem('nu_shell', shell.value);
    } catch (e) { toastErr(e, 'Shell 设置失败'); }
  });
}
const widthItems = [
  { value: '720', label: '紧凑 720px' },
  { value: '860', label: '标准 860px' },
  { value: '1000', label: '宽松 1000px' },
];

// 分区各自读数：常规设置不等工具/MCP，也不触发字体枚举或数据库统计。
// tools 同时被 MCP 页和搜索使用，同一次请求共用结果；失败后下次进入仍可重试。
const sectionLoads = new Map();
function loadOnce(key, loader) {
  if (!sectionLoads.has(key)) {
    sectionLoads.set(key, Promise.resolve().then(loader).catch((e) => {
      sectionLoads.delete(key);
      toastErr(e, `${key}读取失败`);
    }));
  }
  return sectionLoads.get(key);
}

function loadSection(id) {
  if (id === 'chat') return Promise.all([loadOnce('Shell 设置', loadShell), loadOnce('上游设置', loadUpstream)]);
  if (id === 'privacy') return Promise.all([loadOnce('安全设置', loadSecurity), loadOnce('数据目录', loadLoc), loadOnce('数据库信息', () => loadDbInfo(true))]);
  if (id === 'environment') return Promise.all([loadOnce('审批模式', loadApprovalMode), loadOnce('系统提示词', loadGlobalPrompt)]);
  if (id === 'network') return Promise.all([loadOnce('API 中转', relayStore.load), loadOnce('上游设置', loadUpstream)]);
  if (id === 'skills') return loadOnce('技能', loadSkills);
  if (id === 'tools') return loadOnce('工具列表', loadTools);
  if (id === 'agent') return Promise.all([loadOnce('工具列表', loadTools), loadOnce('电脑操作', loadComputerState)]);
  if (id === 'interface') return loadOnce('界面设置', () => Promise.all([loadWhale(), loadSystemFonts()]));
  if (id === 'about') return loadOnce('版本信息', loadAppInfo);
}

watch(tab, loadSection);
// 只有动态列表需要为全局搜索补数据。查询改变或清空后，不发布上一代的搜索结果。
watch(searching, async (active, _, onCleanup) => {
  searchDataPending.value = active;
  if (!active) return;
  let stale = false;
  onCleanup(() => { stale = true; });
  await Promise.all([loadOnce('安全设置', loadSecurity), loadSection('skills'), loadSection('tools')]);
  await nextTick();
  if (stale) return;
  searchDataPending.value = false;
  scanHits();
});

onMounted(() => {
  applyWidth();
  loadSection(tab.value);
});

// 关于页要显示真实版本号：服务端才知道眼下跑的是装机版还是源码版（非正式版带 d 后缀）
const appInfo = ref(null);
async function loadAppInfo() {
  try { appInfo.value = await settingsApi.appInfo(); } catch (e) { appInfo.value = null; }
}
const versionLabel = computed(() => (appInfo.value && appInfo.value.display) || '读取失败');
const buildDateLabel = computed(() => {
  const date = new Date(appInfo.value?.builtAt || NaN);
  return Number.isNaN(date.getTime()) ? '未记录（源码运行或旧构建）' : date.toLocaleString();
});

/* 连续点击版本号五次（相邻两次间隔不超过 1 秒）临时开启调试功能；下次启动自动隐藏。 */
let versionClicks = 0;
let lastVersionClick = 0;
async function onVersionClick() {
  const now = Date.now();
  if (now - lastVersionClick > 1000) versionClicks = 0;
  lastVersionClick = now;
  versionClicks += 1;
  if (versionClicks < 5) return;
  versionClicks = 0;
  try {
    await settingsApi.debugUnlock();
  } catch (e) {
    return toastErr(e, '开启调试功能失败');
  }
  dbg.setDev(true, versionLabel.value);
  toast('调试功能已开启（仅本次启动有效）', 'success', 3000);
}

const relayBusy = ref(false);
async function toggleRelay(on) {
  relayBusy.value = true;
  try {
    const st = await aiApi.relaySetEnabled(!!on);
    relayStore.apply(st);
    toast(on ? 'API 中转已开启' : 'API 中转已关闭', 'success', 2400);
  } catch (e) {
    toastErr(e, on ? '开启 API 中转失败' : '关闭 API 中转失败');
  } finally {
    relayBusy.value = false;
  }
}

/**
 * DevTools：桌面端让外壳开这一扇窗自己的开发者工具（页面自己开不了）。
 * 网页端（浏览器直连本机服务）里没有 window.khDesktop，浏览器也不允许网页唤起自己的 F12 ——
 * 只说清该按哪个键，不给一个「点了没反应」的按钮。
 */
function openDevTools() {
  const kd = window.khDesktop;
  if (!kd || typeof kd.winCtl !== 'function') {
    return toast('这是浏览器里打开的页面，打不开 DevTools：请按 F12（或 Ctrl+Shift+I）', 'warn', 6000);
  }
  Promise.resolve(kd.winCtl('devtools')).then((r) => {
    if (r && r.ok === false) toast(`DevTools 没打开：${r.error || '外壳不认这个动作'}`, 'error', 6000);
  }).catch((e) => toast(`DevTools 没打开：${e?.message || e}`, 'error', 6000));
}

async function loadUpstream() {
  applyUpstream(await settingsApi.getAll());
}

async function loadShell() {
  const sh = await aiApi.getShell();
  const rawCands = sh?.candidates || [];
  shellCandidates.value = (Array.isArray(rawCands) ? rawCands : [])
    .map((c) => (typeof c === 'object' && c ? { value: shellVal(c), label: c.label || '' } : { value: shellVal(c), label: '' }))
    .filter((c) => c.value);
  const cur = shellVal(sh?.current || sh?.shell || '');
  shell.value = cur;
  savedCustomShell = !!cur && (sh?.custom ?? !shellCandidates.value.some(c => c.value === cur));
  shellCustom.value = savedCustomShell ? cur : '';
  shellReady.value = true;
}

function applyUpstream(st) {
  showSystemProxy(st?.system_proxy_url);
  // 未设置不是 0，保存时仍只提交实际填写的数字。
  const num = (v) => { const n = Number(v); return v === undefined || v === null || v === '' || !Number.isFinite(n) ? null : n; };
  cmdTimeout.value = num(st?.cmd_timeout_seconds);
  defaultContext.value = num(st?.default_context_limit);
  rlRetryMax.value = num(st?.rl_retry_max);
  compressThreshold.value = num(st?.compress_threshold);
  upstreamTimeout.value = num(st?.upstream_timeout_sec);
  gwRetryMax.value = num(st?.gw_retry_max);
  timeoutRetryMax.value = num(st?.upstream_timeout_retry_max);
  Object.entries(st || {}).forEach(([key, val]) => loadedUpstream.set(key, String(val)));
  upstreamReady.value = true;
}

async function loadApprovalMode() {
  const am = await aiApi.getApprovalMode();
  approvalMode.value = am?.mode || 'default';
}

function loadSecurity() {
  return Promise.all([
    loadOnce('审批模式', loadApprovalMode),
    loadOnce('脱敏规则', async () => {
      const s = await aiApi.getSecrets();
      secrets.value = Array.isArray(s) ? s : (s?.rules || []);
    }),
    loadOnce('权限规则', async () => {
      const pr = await aiApi.getPermissions();
      perms.value = Array.isArray(pr) ? pr : (pr?.rules || []);
      permMeta.value = {
        kinds: pr?.kinds || ['command', 'path', 'keyword', 'tool'],
        lists: pr?.lists || ['black', 'white'],
        matches: pr?.matches || ['exact', 'prefix', 'regex', 'contains'],
      };
    }),
  ]);
}

async function loadSkills() {
  const sk = await aiApi.getSkills();
  skills.value = Array.isArray(sk) ? sk : (sk?.list || []);
}

/** 工具清单（含 MCP 发现出来的）；启用/删除 MCP 服务器后要重新拉一次 */
async function loadTools() {
  const t = await aiApi.getApiTools();
  const list = Array.isArray(t) ? t : (t?.list || []);
  const prev = new Map(tools.value.map((x) => [x.name, x]));
  for (const x of list) {
    const old = prev.get(x.name);
    x.testResult = old ? old.testResult : null;
    x.testInput = old ? old.testInput : '';
  }
  tools.value = list;
}

/** 常规页这几项（显示、提示音、Agent 行为阈值）：改动即存即生效（数字先夹到合法区间，免得把服务端校验挡下的值发上去） */
const prefs = uiPrefs.state;
const canFloat = typeof window.khDesktop?.publishFloating === 'function';
const busyShortcutItems = [
  { value: 'enter', label: 'Enter' },
  { value: 'ctrl-enter', label: 'Ctrl + Enter' },
];
const stepDetailItems = [
  { value: 'full', label: '完全展开' },
  { value: 'compact', label: '默认折叠' },
  { value: 'minimal', label: '完全折叠' },
];
const busyInterjectShortcut = computed(() => (prefs.busyQueueShortcut === 'ctrl-enter' ? 'enter' : 'ctrl-enter'));
async function setBusyQueueShortcut(v) {
  const next = v === 'ctrl-enter' ? 'ctrl-enter' : 'enter';
  if (next === prefs.busyQueueShortcut) return;
  prefs.busyQueueShortcut = next;
  await savePref({ busyQueueShortcut: next });
}
async function setBusyInterjectShortcut(v) {
  const interject = v === 'ctrl-enter' ? 'ctrl-enter' : 'enter';
  const queue = interject === 'enter' ? 'ctrl-enter' : 'enter';
  if (queue === prefs.busyQueueShortcut) return;
  prefs.busyQueueShortcut = queue;
  await savePref({ busyQueueShortcut: queue });
}
const dailyLineCount = computed(() => String(prefs.thinkingLines || '').split(/\r?\n/).filter((s) => s.trim()).length);
function normalizeDailyLines(v) {
  return String(v ?? '').replace(/\r\n?/g, '\n').split('\n').map((s) => s.trim()).filter(Boolean).join('\n');
}
async function saveDailyLines() {
  prefs.thinkingLines = normalizeDailyLines(prefs.thinkingLines);
  const okk = await savePref({ thinkingLines: prefs.thinkingLines });
  if (okk) toast('每日一言已保存', 'success', 2200);
}

/* ---- 定位条长度：60%–200%，调节时在旁边显示会话定位条作为长度参考 ---- */
const LOCATOR_PREVIEW_MESSAGES = Array.from({ length: 30 }, (_, i) => [
  { id: -(i * 2 + 1), role: 'user', content: `问题 ${i + 1}：检查这一步的定位` },
  { id: -(i * 2 + 2), role: 'assistant', content: `回答 ${i + 1}：这是对应位置。` },
]).flat();
const locatorPreview = ref(false);
const locatorRowEl = ref(null);
const locatorPopEl = ref(null);
const locatorPopStyle = ref({});
let locatorPreviewTimer = null;
function clearLocatorPreviewTimer() {
  if (locatorPreviewTimer) { clearTimeout(locatorPreviewTimer); locatorPreviewTimer = null; }
}
function clampLocatorLength(v) {
  const n = Math.round(Number(v) || 100);
  return Math.min(200, Math.max(60, n));
}
function clampComposerGrow(v) {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(450, Math.max(100, n)) : 150;
}
/** 预览用 fixed 摆在设置行旁边，并按视口夹住：展开到 200% 时整根定位条也能看全。 */
function placeLocatorPreview() {
  if (!locatorPreview.value) return;
  const row = locatorRowEl.value;
  const pop = locatorPopEl.value;
  if (!row || !pop) return;
  const r = row.getBoundingClientRect();
  const w = pop.offsetWidth || 108;
  const h = pop.offsetHeight || 500;
  let left = r.right + 18;
  if (left + w > window.innerWidth - 12) left = Math.max(12, window.innerWidth - w - 12);
  let top = r.top;
  if (top + h > window.innerHeight - 12) top = window.innerHeight - h - 12;
  if (top < 12) top = 12;
  locatorPopStyle.value = { left: `${Math.round(left)}px`, top: `${Math.round(top)}px` };
}
function showLocatorPreview() {
  clearLocatorPreviewTimer();
  locatorPreview.value = true;
  nextTick(() => {
    placeLocatorPreview();
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(placeLocatorPreview);
  });
}
function hideLocatorPreviewSoon(delay = 420) {
  clearLocatorPreviewTimer();
  locatorPreviewTimer = setTimeout(() => { locatorPreview.value = false; locatorPreviewTimer = null; }, delay);
}
function onLocatorInput(e) {
  showLocatorPreview();
  prefs.locatorLength = clampLocatorLength(e.target.value);
}
function saveLocatorLength(e) {
  const n = clampLocatorLength(e.target.value);
  prefs.locatorLength = n;
  hideLocatorPreviewSoon();
  savePref({ locatorLength: n });
}
function saveComposerGrow(v) {
  const n = clampComposerGrow(v);
  prefs.composerGrowMax = n;
  savePref({ composerGrowMax: n });
}
onMounted(() => window.addEventListener('resize', placeLocatorPreview));
onUnmounted(() => {
  clearLocatorPreviewTimer();
  window.removeEventListener('resize', placeLocatorPreview);
});

async function savePref(patch) {
  if (patch.locatorLength !== undefined) patch.locatorLength = clampLocatorLength(patch.locatorLength);
  if (patch.composerGrowMax !== undefined) patch.composerGrowMax = clampComposerGrow(patch.composerGrowMax);
  if (patch.compressKeep !== undefined) patch.compressKeep = Math.min(50, Math.max(0, Math.round(Number(patch.compressKeep) || 0)));
  if (patch.approvalTimeout !== undefined) patch.approvalTimeout = Math.min(3600, Math.max(30, Math.round(Number(patch.approvalTimeout) || 180)));
  if (patch.volume !== undefined) patch.volume = Math.min(2, Math.max(0, Number(patch.volume) || 0));
  if (patch.imgMaxSide !== undefined) patch.imgMaxSide = Math.min(8192, Math.max(0, Math.round(Number(patch.imgMaxSide) || 0)));
  if (patch.repeatBreak !== undefined) patch.repeatBreak = Math.min(20, Math.max(2, Math.round(Number(patch.repeatBreak) || 3)));
  // 0 是有效值（不限），不能像上面那几条一样用 || 兜默认数，否则「填 0」会被吃回 5
  if (patch.agentParallel !== undefined) {
    const n = Math.round(Number(patch.agentParallel));
    patch.agentParallel = Number.isFinite(n) ? Math.min(50, Math.max(0, n)) : 0;
  }
  if (patch.stallMin !== undefined) patch.stallMin = Math.min(2000, Math.max(60, Math.round(Number(patch.stallMin) || 180)));
  const okk = await uiPrefs.save(patch);
  if (okk && patch.volume !== undefined && patch.sound !== false) soundApproval();
  return okk;
}

/* 开屏加载动画。保存完必须读回来对一遍：
   新键最容易死在「后端还在跑旧版本，认不下 boot_plate、静默丢掉却照样回 200」——
   那样界面上勾是勾上了，下次启动照旧，人只会以为是自己没点着（常规页那条 notStored 就是这个坑）。 */
async function setBootPlate(v) {
  const okk = await savePref({ bootPlate: v });
  if (!okk) return false;
  try {
    const st = await settingsApi.getAll();
    const want = v ? '1' : '0';
    if (String(st?.boot_plate) !== want) {
      const got = st?.boot_plate === undefined ? '（库里没有这一项）' : st.boot_plate;
      return toastErr(new Error(`提交：boot_plate=${want}；读回：${got}`),
        txt('settings.notStored', { keys: txt('settings.boot.label') }), 8000, { where: 'settings.bootPlate' });
    }
  } catch (e) {
    // 读不回来说明服务已经不通，save 那步报过一次了，不重复冒红条
  }
  return true;
}

// 预览 = 重载整窗。板子是内联在 index.html 里的，只有重新走一次「服务端发 HTML」才算真播；
// 不做原地重放，因为那份状态（两条时钟、里程碑表、淡出到第几帧）全在闭包里，重放很容易留半截状态。
function previewBootPlate() {
  bootReplay();
}

/* ---- 图片大小控制（实验室）----
   截图是这个 harness 里最大的一块请求体：1920×1200 一张 PNG 实测 2MB 上下，base64 后还要乘 4/3。
   缩放动作本身在桌面外壳里做（那里有 nativeImage，服务端是裸 node 没有图片编码器），
   这里只负责把上限写进 settings 让外壳读。 */
const IMG_SIZES = [
  { value: 0, label: '不限制' },
  { value: 480, label: '480p' },
  { value: 720, label: '720p' },
  { value: 900, label: '900p' },
  { value: 1080, label: '1080p' },
];
const imgCustomInput = ref(0);
// 「自定义」是不是当前生效的那一个：只在用户真的走输入框时高亮输入框、取消预设高亮，
// 否则预设按钮会全都不亮，看上去像没保存成功
const imgCustomPicked = computed(() =>
  prefs.imgMaxSide > 0 && !IMG_SIZES.some((p) => p.value === prefs.imgMaxSide));

async function pickImgSize(v) {
  imgCustomInput.value = v;
  await savePref({ imgMaxSide: v });
}
async function applyImgCustom() {
  const n = Math.min(8192, Math.max(0, Math.round(Number(imgCustomInput.value) || 0)));
  imgCustomInput.value = n;
  await savePref({ imgMaxSide: n });
}
// 输入框跟着真实值走：偏好是启动后异步拉回来的，不跟就会先亮着一个 0
watch(() => prefs.imgMaxSide, (v) => { imgCustomInput.value = v; }, { immediate: true });
function previewSound() {
  soundApproval();
}

async function saveUpstream(key, val) {
  if (!upstreamReady.value || val === null || val === undefined || String(val).trim() === '') return;
  const value = Number(val);
  if (!Number.isInteger(value) || loadedUpstream.get(key) === String(value)) return;
  const payload = { [key]: value };
  try {
    await settingsApi.update(payload);
    const st = await settingsApi.getAll();
    if (String(st?.[key]) !== String(payload[key])) {
      return toastErr(new Error(`提交：${key}=${value}；读回：${st?.[key] ?? '未设置'}`),
        txt('settings.notStored', { keys: key }), 8000, { where: 'settings.saveUpstream' });
    }
    // 不重填其他字段，避免用户正在输入的内容被较慢的读回请求覆盖。
    loadedUpstream.set(key, String(value));
    if (key === 'compress_threshold') prefs.compressThreshold = value;
  } catch (e) { toastErr(e, '执行器与连接设置保存失败'); }
}

async function setApproval(mode) {
  if (mode === 'fullsend') {
    const okGo = await confirmDialog(
      exemptionWarning('global'),
      { title: '将免除审批设为全局默认', danger: true, okText: '设为全局默认' }
    );
    if (!okGo) return;
  }
  try {
    await aiApi.setApprovalMode(mode);
    approvalMode.value = mode;
    toast('审批模式已切换', 'success');
  } catch (e) {
    toastErr(e, '切换失败');
  }
}

async function addSecret() {
  if (!secretForm.value.trim()) return;
  try {
    await aiApi.createSecret({ pattern: secretForm.value.trim(), label: '手动添加' });
    secretForm.value = '';
    const s = await aiApi.getSecrets();
    secrets.value = Array.isArray(s) ? s : (s?.rules || []);
    toast('脱敏规则已添加', 'success');
  } catch (e) {
    toastErr(e, '添加失败');
  }
}

async function removeSecret(s) {
  // 密钥值界面上从不回显，删了就只能重新粘贴一遍 —— 值得问一句
  if (!(await confirmDialog(`删除这条密钥配置${s.pattern ? `「${s.pattern}」` : ''}？密钥值不会显示出来，删掉后要重新粘贴。`))) return;
  try {
    await aiApi.deleteSecret(s.id);
    secrets.value = secrets.value.filter((x) => x.id !== s.id);
  } catch (e) {
    toastErr(e, '删除失败');
  }
}

const KIND_LABEL = { command: '命令', path: '路径', keyword: '关键词', tool: '工具' };
const LIST_LABEL = { black: '黑名单（拒绝）', white: '白名单（放行）' };
const MATCH_LABEL = { exact: '完全相等', prefix: '前缀', regex: '正则', contains: '包含' };

const kindItems = computed(() => permMeta.value.kinds.map((k) => ({ value: k, label: KIND_LABEL[k] || k })));
const listItems = computed(() => permMeta.value.lists.map((l) => ({ value: l, label: LIST_LABEL[l] || l })));
const matchItems = computed(() => permMeta.value.matches.map((m) => ({ value: m, label: MATCH_LABEL[m] || m })));

function permSummary(p) {
  return `${KIND_LABEL[p.kind] || p.kind} · ${p.list === 'white' ? '白' : '黑'} · ${MATCH_LABEL[p.match] || p.match} · ${p.pattern}`;
}

async function addPerm() {
  if (!permForm.pattern.trim()) return toast('请填写匹配内容', 'warn');
  try {
    await aiApi.createPermission({
      kind: permForm.kind,
      list: permForm.list,
      match: permForm.match,
      pattern: permForm.pattern.trim(),
      note: permForm.note.trim(),
    });
    permForm.pattern = '';
    permForm.note = '';
    const pr = await aiApi.getPermissions();
    perms.value = pr?.rules || [];
    toast('规则已添加并立即生效', 'success');
  } catch (e) {
    toastErr(e, '添加失败');
  }
}

async function removePerm(p) {
  try {
    await aiApi.deletePermission(p.id);
    perms.value = perms.value.filter((x) => x.id !== p.id);
  } catch (e) {
    toastErr(e, '删除失败');
  }
}

/** 试跑：把一条真实调用交给规则引擎，看它会被放行还是拦下 */
async function runPermTest() {
  try {
    const r = await aiApi.testPermission({
      tool: permTestForm.tool,
      command: permTestForm.command,
      paths: permTestForm.paths.split(/[\n;]+/).map((s) => s.trim()).filter(Boolean),
      text: permTestForm.text,
    });
    permTestResult.value = r;
  } catch (e) {
    toastErr(e, '试跑失败');
  }
}

async function importSkill() {
  if (skillBusy.value || !skillBody.value.trim()) return;
  const payload = { name: skillName.value.trim(), description: skillDescription.value.trim(), content: skillBody.value, filename: skillFilename.value };
  skillBusy.value = true;
  try {
    try { await aiApi.importSkill(payload); }
    catch (e) {
      if (e?.response?.status !== 409 || !e.response.data?.data?.exists) throw e;
      if (!(await confirmDialog('同名技能已存在。是否替换其 SKILL.md？附带资源不会被删除。', { title: '确认替换技能', okText: '替换' }))) return;
      await aiApi.importSkill({ ...payload, overwrite: true });
    }
    skillName.value = '';
    skillDescription.value = '';
    skillBody.value = '';
    skillFilename.value = '';
    await loadSkills();
    toast('技能已保存', 'success');
  } catch (e) {
    toastErr(e, '技能保存失败');
  } finally { skillBusy.value = false; }
}

const skillFileEl = ref(null);
function pickSkillFile() { skillFileEl.value?.click(); }

async function onPickSkillFile(ev) {
  const file = ev.target.files?.[0];
  ev.target.value = '';
  if (!file || skillBusy.value) return;
  if (file.size > 200 * 1024) return toast('技能文件大小上限为 200 KB。', 'warn');
  if (skillBody.value.trim() && !(await confirmDialog('读取此文件将替换编辑区中尚未保存的技能草稿。', { title: '载入技能文件', okText: '载入' }))) return;
  try {
    const text = await file.text();
    if (!text.trim()) return toast('技能文件为空。', 'warn');
    skillName.value = '';
    skillDescription.value = '';
    skillFilename.value = file.name;
    skillBody.value = text;
    toast('文件已载入编辑区，保存后生效', 'info');
  } catch (e) { toastErr(e, '技能文件读取失败'); }
}

async function removeSkill(s) {
  if (!(await confirmDialog('将技能「' + s.name + '」及附带资源移入技能回收站？', { title: '移除技能', danger: true, okText: '移除' }))) return;
  try {
    await aiApi.deleteSkill(s.key || s.name);
    await loadSkills();
  } catch (e) { toastErr(e, '技能移除失败'); }
}

/* ---------- 工具：按「内置增强 / MCP / 外部接口」三节 + 提供方·类别分组 ---------- */
/* 工具页搜索：名字/描述/提供方/分类都算命中，搜的时候只显示匹配的那几组，
   「本节全开/全关」也跟着筛选走 —— 看见什么就操作什么，别偷偷改动没显示的工具。 */
const toolQ = ref((localStorage.getItem('nu_tool_q') || '').trim());
const toolSections = computed(() => {
  const q = toolQ.value.toLowerCase().trim();
  const hit = (t) => !q
    || String(t.name || '').toLowerCase().includes(q)
    || String(t.label || '').toLowerCase().includes(q)
    || String(t.description || '').toLowerCase().includes(q)
    || String(t.provider || '').toLowerCase().includes(q)
    || String(t.category || '').toLowerCase().includes(q);
  const byKind = new Map();
  for (const t of tools.value) {
    if (!hit(t)) continue;
    const kind = t.kind === 'builtin' ? 'builtin' : (t.mcp || t.kind === 'mcp' ? 'mcp' : 'api');
    if (!byKind.has(kind)) byKind.set(kind, new Map());
    const gk = `${t.provider || '其它'} · ${t.category || '未分类'}`;
    const g = byKind.get(kind);
    if (!g.has(gk)) g.set(gk, []);
    g.get(gk).push(t);
  }
  const titles = { builtin: '内置增强工具', mcp: 'MCP 服务器工具', api: '外部 API 接口' };
  const rank = { builtin: 0, mcp: 1, api: 2 };
  return [...byKind.entries()].sort((a, b) => rank[a[0]] - rank[b[0]]).map(([kind, g]) => ({
    key: kind,
    title: titles[kind],
    total: [...g.values()].flat().length,
    onCount: [...g.values()].flat().filter((t) => t.enabled).length,
    groups: [...g.entries()].map(([name, list]) => ({
      name,
      tools: list,
      onCount: list.filter((t) => t.enabled).length,
    })),
  }));
});
const toolMatchCount = computed(() => toolSections.value.reduce((n, s) => n + s.total, 0));
function persistToolQ() { localStorage.setItem('nu_tool_q', toolQ.value); }

async function toggleTool(t) {
  try {
    await aiApi.updateApiTool(t.name, { enabled: !t.enabled, config: configOf(t) });
    t.enabled = !t.enabled;
    toast(t.enabled ? `${t.label || t.name} 已启用` : `${t.label || t.name} 已停用`, 'success');
  } catch (e) {
    toastErr(e, '操作失败');
  }
}

const bulkBusy = ref(false);

/** 整组开关：一个套装十几个工具逐个点不叫功能，一次请求落库后重拉清单（不靠本地乐观改值） */
async function bulkSet(list, enabled, label) {
  const names = (list || []).map((t) => t.name).filter(Boolean);
  if (!names.length) return toast('这一组里没有工具', 'warn');
  bulkBusy.value = true;
  try {
    const r = await aiApi.bulkTools(names, enabled);
    await loadTools();
    const n = r?.changed ?? names.length;
    toast(`${label}：${enabled ? '已启用' : '已停用'} ${n} 个工具${r?.ignored?.length ? `，忽略 ${r.ignored.length} 个未注册` : ''}`, 'success');
  } catch (e) {
    toastErr(e, '批量开关失败');
  } finally {
    bulkBusy.value = false;
  }
}

function setGroupAll(g, enabled) {
  return bulkSet(g.tools, enabled, g.name);
}

function setSectionAll(sec, enabled) {
  return bulkSet(sec.groups.flatMap((g) => g.tools), enabled, sec.title);
}

function configOf(t) {
  const cfg = {};
  for (const f of t.configFields || []) cfg[f.key] = f.value;
  return cfg;
}

async function saveToolConfig(t) {
  try {
    await aiApi.updateApiTool(t.name, { enabled: t.enabled, config: configOf(t) });
    toast(`${t.label || t.name} 配置已保存`, 'success');
  } catch (e) {
    toastErr(e, '保存失败');
  }
}

/* ---------- 数据库导出 / 导入 ---------- */
const dbInfo = ref({});
const countingDb = ref(false);
async function readDbCounts() {
  countingDb.value = true;
  try {
    const info = await aiApi.getDatabase();
    if (info?.counts) dbInfo.value = { ...dbInfo.value, counts: info.counts };
    else toast('数据库统计暂不可用，请稍后重试', 'warn');
  } catch (e) { toastErr(e, '数据库统计失败'); }
  finally { countingDb.value = false; }
}
const importing = ref(false);
const fileEl = ref(null);
const canRestart = typeof window !== 'undefined' && !!(window.khDesktop && window.khDesktop.isDesktop);
const isDesktop = canRestart;
const exportUrl = '/api/ai/database/export';

async function loadDbInfo(retryOnNextVisit = false) {
  try {
    dbInfo.value = (await aiApi.getDatabase({ counts: 0 })) || {};
  } catch (e) {
    if (retryOnNextVisit) throw e;
    // 主动刷新失败时保留上次已知数据，拦截器已提示。
  }
}

function pickImportFile() {
  fileEl.value?.click();
}

async function onPickImport(e) {
  const file = e.target?.files?.[0];
  e.target.value = '';            // 允许连续选同一个文件
  if (!file) return;
  importing.value = true;
  try {
    const r = await aiApi.importDatabase(file);
    toast(r?.message || '已暂存，重启后生效', 'success', 8000);
    await loadDbInfo();
  } catch (err) {
    // 校验失败的具体原因（魔数不对 / 完整性坏了 / 不是 KHarness 的表）由后端给出
    toastErr(err, '导入失败', 8000);
  } finally {
    importing.value = false;
  }
}

async function cancelImport() {
  try {
    await aiApi.cancelDatabaseImport();
    toast('已撤销待应用的导入', 'success');
    await loadDbInfo();
  } catch (e) { /* 拦截器已提示 */ }
}

async function restartNow() {
  try {
    const r = await window.khDesktop.restartApp();
    if (!r?.ok) toast('外壳没能重启后端，请手动重启', 'warn', 8000);
  } catch (e) {
    toastErr(e, '重启失败');
  }
}

/* ---------- 迁移数据库 / 恢复出厂设置（都只在桌面端开放） ---------- */
const FACTORY_PHRASE = '我确认清空数据库，并理解删除后无法找回';
const loc = ref({});
const locBusy = ref(false);
const factoryPhrase = ref('');
const factoryClicks = ref(0);
const factoryBusy = ref(false);
// 只掐首尾空白：全角逗号、中间的字都得对上，多打一个空格就不算确认
const factoryArmed = computed(() => factoryPhrase.value.trim() === FACTORY_PHRASE);

// 改过确认语就把点击计数清零：三次点击必须是「对着同一句话」连点
watch(factoryPhrase, () => { factoryClicks.value = 0; });

function resetFactoryFlow() {
  factoryClicks.value = 0;
}

async function loadLoc() {
  if (!isDesktop) return;
  try {
    const r = await window.khDesktop.dbLocation('info');
    if (r && r.ok === false) loc.value = { error: String(r.error || '外壳读不到数据库信息') };
    else loc.value = r || { error: '外壳没有回应' };
  } catch (e) {
    loc.value = { error: String((e && e.message) || e) };
  }
}

async function chooseDbDir() {
  let picked = null;
  try {
    picked = await window.khDesktop.dbLocation('pick');
  } catch (e) {
    return toastErr(e, '选目录失败');
  }
  if (!picked?.ok) {
    if (!picked?.canceled) toast(picked?.error || '选目录失败', 'error', 8000);
    return;
  }
  const dir = String(picked.dir || '');
  const ok = await confirmDialog(
    `数据库将改到：\n${dir}\n\n那里已有 kh.db 就直接改用，否则先复制一份过去。原目录的文件不会删除，重启后生效。`,
    { title: txt('settings.db.moveTitle'), danger: true, okText: '改位置' },
  );
  if (!ok) return;
  locBusy.value = true;
  try {
    const r = await window.khDesktop.dbLocation('set', dir);
    if (!r?.ok) return toast(r?.error || '改位置失败', 'error', 8000);
    loc.value = { ...loc.value, needsRestart: true, file: r.file, used_existing: r.used_existing, dir };
    toast(r.used_existing
      ? '目标已有数据库，重启后直接改用；现在可以点「重启并生效」'
      : '已复制一份到新位置，重启后从这里打开；现在可以点「重启并生效」', 'success', 9000);
    await loadDbInfo();
  } catch (e) {
    toastErr(e, '改位置失败', 8000);
  } finally {
    locBusy.value = false;
  }
}

// 三次点击：前两/三次只是「再确认一遍」，第三次才真的向后端落清库标记
async function factoryConfirm() {
  if (!factoryArmed.value) return;
  if (factoryClicks.value < 2) {
    factoryClicks.value += 1;
    toast(`已确认 ${factoryClicks.value}/3 —— 还要再点 ${3 - factoryClicks.value} 次才会真的清空`, 'warn', 5000);
    return;
  }
  const ok = await confirmDialog(
    '最后一次确认：重启后数据库将被清空且没有备份，模型配置、全部会话与消息、用量记录、设置都找不回来。',
    { title: '恢复出厂设置', danger: true, okText: '清空数据库' },
  );
  if (!ok) return;
  factoryClicks.value = 3;
  factoryBusy.value = true;
  try {
    const r = await window.khDesktop.factoryReset();
    if (!r?.ok) {
      factoryClicks.value = 0;
      return toast(r?.error || '排定清库失败', 'error', 8000);
    }
    if (r.needsManualRestart) toast('清库已排定，但外壳没能自动重启后端：请手动重启一次', 'warn', 12000);
    else toast('已排定：后端正在重启，重启完成时数据库即被清空', 'warn', 12000);
    await loadLoc();
  } catch (e) {
    factoryClicks.value = 0;
    toastErr(e, '恢复出厂失败', 8000);
  } finally {
    factoryBusy.value = false;
  }
}

async function testTool(t) {
  t.testResult = { loading: true };
  try {
    const args = {};
    const raw = (t.testInput || '').trim();
    if (raw && raw.startsWith('{')) {
      // MCP 工具多为多参数 / 嵌套参数，直接写 JSON 最省事
      const v = JSON.parse(raw);
      if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('试跑参数需是 JSON 对象');
      Object.assign(args, v);
    } else if (t.testArg && raw) {
      args[t.testArg] = raw;
    }
    const r = await aiApi.testApiTool(t.name, args);
    t.testResult = { ok: !!r?.ok, text: r?.text || '（空输出）' };
  } catch (e) {
    t.testResult = { ok: false, text: e?.response?.data?.message || e.message || '调用失败' };
  }
}
</script>

<style scoped>
/* 全局系统提示词那一行：路径可能很长，省略号收，鼠标悬停看全 */
.gp-note { margin: 0 0 4px; line-height: 1.7; }
.gp-line { display: flex; align-items: center; gap: 10px; min-width: 0; }
.gp-path {
  flex: 1;
  min-width: 0;
  font-family: var(--mono);
  font-size: 11.5px;
  color: var(--text-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.gp-state { font-size: 11.5px; color: var(--ok); flex-shrink: 0; }
.gp-state.new { color: var(--text-3); }
.page { padding: 24px 28px 40px; max-width: 900px; margin: 0 auto; }
/* ---- Computer Use 面板：行都用现成的 k-row-card / k-switch / tag，只补这一套排布 ---- */
.cu-head { display: flex; align-items: center; gap: 12px; }
.cu-body {
  margin-top: 12px;
  padding-top: 4px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  border-top: 1px solid var(--border-soft);
}
.cu-sec { margin-top: 10px; font-size: 12px; font-weight: 600; color: var(--text-2); }
.cu-line { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; font-size: 12px; }
.cu-k { color: var(--text-2); }
.cu-k.strong { color: var(--danger); font-weight: 600; }
/* 「全部开放」整行染红：这一颗键的后果跟别的开关不是一个量级 */
.cu-danger-line {
  padding: 8px 10px;
  border: 1px solid var(--danger-line);
  border-radius: var(--radius-sm);
  background: var(--danger-soft);
}
.k-switch.danger.on { background: var(--danger); border-color: var(--danger); }
.k-switch.danger.on::after { background: var(--on-scrim); }
.tag.cu-ok { color: var(--ok); border-color: var(--ok-line); }
.tag.cu-bad, .tag.cu-err { color: var(--danger); border-color: var(--danger-line); }
.tag.cu-off { color: var(--text-3); }
.cu-err { margin: 0; color: var(--danger); font-size: 11.5px; line-height: 1.6; word-break: break-all; white-space: pre-wrap; }
pre.cu-err {
  padding: 8px 10px;
  max-height: 130px;
  overflow: auto;
  background: var(--bg-panel);
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-sm);
}
/* 录入中的那颗：边框点亮 + 文案在闪，一眼看得出「现在按的东西会被吃掉」 */
.cu-capture { display: inline-flex; align-items: center; gap: 6px; }
.cu-capture.listening { border-color: var(--accent); color: var(--accent); }

/* 图片大小控制的预设档：选中态用主色描边 + 淡底，和右侧栏那套开关同一语言 */
.img-pick.on { border-color: var(--accent); color: var(--accent); background: var(--accent-soft, rgba(120, 170, 255, 0.14)); }
.img-custom { width: 96px; }
.cu-exe { max-width: 210px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cu-ellip { max-width: 130px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cu-ack-text { margin: 0 0 8px; line-height: 1.7; }
.page { padding: 24px 28px 40px; max-width: 900px; margin: 0 auto; }
/* 搜索用的非当前分区不参与布局，也不进入键盘导航。 */
.pane-wrap > [hidden] { display: none; }
.settings-tabs-modern + .pane-wrap > section[data-tab]:not([hidden]) { animation:manage-in 200ms var(--ease) both; }
.settings-tabs-modern { border-bottom:0; margin-bottom:8px; }
.settings-tabs-modern :deep(.k-tab), .settings-tabs-modern :deep(.k-tab-bar) {
  border-radius:var(--radius-pill); corner-shape:round;
}
@media (prefers-reduced-motion:reduce) { .settings-tabs-modern + .pane-wrap > section[data-tab]:not([hidden]) { animation:none; } }

.page-head { display: flex; align-items: flex-start; gap: 16px; margin-bottom: 16px; }
.page-head h1 { margin: 0; font-size: 20px; }
.page-head p { margin: 4px 0 0; color: var(--text-3); font-size: 12px; }
/* 条目级搜索的下拉：结果按「以关键词开头 > 含关键词 > 只中分区名」排 */
.set-search { position: relative; flex: 1 1 auto; max-width: 420px; margin-left: auto; }
.set-search-box :deep(input) { width: 100%; }
/* 搜索框组件（终末地那份是 397u 定宽，这里按父容器撑满） */
.set-search-box { width: 100%; }
.set-hits {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  right: 0;
  z-index: 30;
  max-height: 340px;
  overflow: auto;
  padding: 4px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-elev);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.32);
}
.set-hit {
  display: flex;
  align-items: baseline;
  gap: 8px;
  width: 100%;
  padding: 6px 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text);
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}
.set-hit-summary { padding:6px 8px; font-size:11px; color:var(--text-3); }
.set-hit:hover, .set-hit.selected { background: var(--bg-hover); }
.set-hit-title { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.set-hit-where { flex: 0 0 auto; color: var(--text-3); font-size: 11px; }
.set-nohit { margin: 6px 0 0; color: var(--text-3); font-size: 11px; }
.set-flash { animation: set-flash 1.6s ease-out 1; border-radius: var(--radius-sm); }
@keyframes set-flash {
  0%, 55% { background: var(--gold-soft); box-shadow: 0 0 0 1px var(--gold-line); }
  100% { background: transparent; box-shadow: none; }
}
.card {
  background: var(--bg-elev);
  border: 1px solid var(--border-soft);
  border-radius: var(--radius);
  padding: 14px;
  margin-top: 14px;
}
.card h3 { margin: 0 0 12px; font-size: 14px; }
.form { display: flex; flex-direction: column; gap: 12px; max-width: 560px; }
.ui-style-choices { display: flex; flex-wrap: wrap; gap: 8px; }
.appearance-option { display: grid; gap: 4px; }
.appearance-option .field-note { margin: 0 0 0 24px; }
.field { display: flex; flex-direction: column; gap: 6px; }
.field span { font-size: 12px; color: var(--text-3); }
/* 勾选项：方框和文字并排，整行可点 */
.field.line { flex-direction: row; align-items: center; gap: 8px; cursor: pointer; }
.field.line span { font-size: 12px; color: var(--text-2); }
/* 自动中止死循环：勾选框和它的数字输入同一行（阈值没有单独的说明段，鼠标停上去看 title 就够）。
   输入框必须钉死 flex：全局 `input.k-input { width: 100% }` 会把它撑满整行，
   把旁边的文字挤成一字一行（就是截图里那个竖排）。 */
.stall-line { justify-content: space-between; cursor: default; }
.stall-line > .field.line { flex: 1 1 auto; min-width: 0; }
.stall-line > .k-input { flex: 0 0 auto; }
/* 自定义 Shell：输入框 + 那颗「确认」贴在一起，路径长会截断（有 title 可看全） */
.shell-custom { display: flex; align-items: flex-end; gap: 8px; }
.shell-custom :deep(.k-input) { flex: 1 1 auto; min-width: 0; }
.shell-custom .k-btn { flex: 0 0 auto; margin-bottom: 2px; }
.field-note { margin: 2px 0 0; font-size: 11px; line-height: 1.6; color: var(--text-3); }
.slider-line { display: flex; align-items: center; gap: 10px; }
.font-note { margin-top: -4px; }
.locator-setting-row { position: relative; }
.locator-slider-wrap { display: flex; flex-direction: column; gap: 4px; }
.locator-setting-row .locator-range-hint { font-size: 11px; color: var(--text-3); }
.locator-preview-pop {
  position: fixed;
  left: 12px;
  top: 12px;
  z-index: 70;
  width: 108px;
  padding: 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-elev);
  box-shadow: var(--shadow);
  pointer-events: none;
}
.locator-preview-title { margin-bottom: 8px; font-size: 11px; color: var(--text-3); text-align: center; white-space: nowrap; }
.locator-preview-stage {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: min(600px, calc(100vh - 100px));
  min-height: 260px;
  padding: 4px 0;
  border: 1px dashed var(--border-soft);
  border-radius: var(--radius-xs);
  background: var(--bg-panel);
}
.locator-preview-stage :deep(.jump-rail) { position: static; margin-block: 0; transform: none; }
.daily-lines-actions { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 6px; }
.approval-bg-toggle { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin: 4px 0; font-size: 12px; }
.approval-bg-toggle .muted { font-size: 11px; color: var(--text-3); }
.tool-search { display: flex; align-items: center; gap: 10px; margin-bottom: 10px; }
.tool-search .k-input { flex: 1; }
.slider-line input[type="range"] { flex: 1; accent-color: var(--accent); }
.w120 { width: 120px; }
.input, .textarea {
  background: var(--bg-panel);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  padding: 8px 10px;
}
.textarea { width: 100%; resize: vertical; font-family: var(--mono); font-size: 12px; }
.grid-3 { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 8px; }
.grid-4 { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; align-items: end; }
.grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; align-items: end; }
h4.sub { margin: 16px 0 8px; font-size: 13px; color: var(--text-2); }
.group-head { margin: 12px 0 6px; font-size: 12px; color: var(--text-3); }
.perm-out, .tool-out {
  margin: 8px 0 0;
  padding: 8px 10px;
  max-height: 240px;
  overflow: auto;
  background: var(--bg-panel);
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-sm);
  font-family: var(--mono);
  font-size: 11px;
  white-space: pre-wrap;
  word-break: break-all;
  color: var(--text-2);
}
.tool-out.err { color: var(--danger); border-color: var(--danger-line); }
.tool-card {
  padding: 10px 0;
  border-bottom: 1px solid var(--border-soft);
}
.tool-card:last-child { border-bottom: 0; }
.tool-card .name { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.tag {
  font-size: 10px;
  padding: 1px 7px;
  border-radius: 999px;
  border: 1px solid var(--border);
  color: var(--text-3);
}
.tag.dim { opacity: 0.7; }
.src { font-family: var(--mono); font-size: 11px; opacity: 0.75; margin-top: 2px; }
.cfg {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  align-items: flex-end;
  margin-top: 8px;
  padding: 8px 10px;
  background: var(--bg-panel);
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-sm);
}
.cfg-item { display: flex; flex-direction: column; gap: 4px; font-size: 11px; color: var(--text-3); min-width: 140px; }
.cfg-item input.k-input { padding: 5px 8px; font-size: 12px; }
.run { display: flex; gap: 8px; align-items: center; margin-top: 8px; }
.run input.k-input { flex: 1; padding: 6px 8px; font-size: 12px; }
.row {
  display: flex;
  gap: 8px;
  align-items: center;
  padding: 10px 0;
  border-bottom: 1px solid var(--border-soft);
}
.row:last-child { border-bottom: 0; }
.grow { flex: 1; min-width: 0; }
.name { font-weight: 500; }
.mono { font-family: var(--mono); font-size: 12px; word-break: break-all; }
.muted { color: var(--text-3); font-size: 12px; }
.links { display: flex; gap: 8px; flex-wrap: wrap; }
.btn {
  border: 1px solid var(--border);
  background: var(--bg-panel);
  color: var(--text);
  border-radius: var(--radius-xs);
  padding: 6px 12px;
  font-size: 12px;
}
.btn.sm { padding: 4px 8px; font-size: 11px; }
.btn.primary { background: var(--accent); border-color: transparent; color: var(--on-accent); font-weight: 600; }
/* FULL-SEND 那颗：常态红边红字，选中实心红 —— 和旁边三档一眼分得开 */
.btn.ap-fs-btn { color: var(--danger, #e5484d); border-color: var(--danger, #e5484d); }
/* 「调试」那两行：一颗键 + 一句说明，说明占剩下的宽度 */
.system-proxy-fields { display:grid; grid-template-columns: minmax(90px,1fr) minmax(120px,2fr) minmax(85px,1fr); align-items:end; gap:10px; }
@media(max-width:580px) { .system-proxy-fields { grid-template-columns:1fr; } }
.about-repo a { overflow-wrap:anywhere; }
.dbg-row .btn i { margin-right: 6px; }
.version-click {
  padding: 0;
  color: var(--text-2);
  font: inherit;
  text-align: left;
  cursor: pointer;
  border-radius: 4px;
}
.version-click:hover { color: var(--text); }
.version-click:active { transform: scale(0.98); }
.dbg-row .muted { flex: 1; min-width: 0; line-height: 1.5; }
.btn.ap-fs-btn.primary { background: var(--danger, #e5484d); color: #fff; border-color: transparent; }
.btn.danger { color: var(--danger); }

/* 主题选择卡：预览条用当前主题自己的令牌，所以选中的那张一眼能看出效果 */
.theme-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(148px, 1fr));
  gap: 10px;
}
.theme-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px;
  text-align: left;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-panel);
  color: var(--text-2);
  transition: border-color var(--dur) var(--ease), background var(--dur) var(--ease);
}
.theme-card:hover { border-color: var(--border-strong); color: var(--text); }
.theme-card.on { border-color: var(--accent); color: var(--text); }
.theme-name { font-size: 12.5px; font-weight: 600; }
.theme-desc { font-size: 11px; color: var(--text-3); line-height: 1.45; }
.theme-prev {
  display: block;
  height: 46px;
  border-radius: var(--radius-xs);
  border: 1px solid var(--border-soft);
  overflow: hidden;
  position: relative;
  padding: 8px;
}
.pv-bar {
  display: block;
  height: 6px;
  width: 40%;
  border-radius: 3px;
  background: var(--text-3);
  margin-bottom: 8px;
}
.pv-line { display: block; height: 5px; border-radius: 3px; background: var(--text-2); opacity: 0.55; }
.pv-line.short { width: 62%; margin-top: 5px; opacity: 0.32; }
.prev-dark { background: #0d0d0d; }
.prev-light { background: #faf0eb; }
.prev-gray { background: #e9ebee; }
.prev-aurora-blue {
  background:
    radial-gradient(120px 70px at 18% 8%, #2fd4c4 0%, transparent 68%),
    radial-gradient(130px 80px at 82% 34%, #1f6fb8 0%, transparent 70%),
    #05080f;
}
.prev-aurora-purple {
  background:
    radial-gradient(120px 70px at 20% 10%, #c0479e 0%, transparent 68%),
    radial-gradient(130px 80px at 80% 36%, #6d3fc4 0%, transparent 70%),
    #07050f;
}
.prev-starry {
  background:
    radial-gradient(1.5px 1.5px at 22% 30%, #e8ebf2 50%, transparent 51%),
    radial-gradient(1.5px 1.5px at 64% 18%, #e8ebf2 50%, transparent 51%),
    radial-gradient(1.5px 1.5px at 82% 62%, #e8ebf2 50%, transparent 51%),
    radial-gradient(1.5px 1.5px at 38% 74%, #e8ebf2 50%, transparent 51%),
    #000000;
}
.prev-light .pv-bar, .prev-gray .pv-bar { background: #8b7c74; }
.prev-light .pv-line, .prev-gray .pv-line { background: #3a322e; }

.mono { font-family: var(--mono); }
.row-actions { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.link-btn { background: none; border: 0; color: var(--text-3); font-size: 11px; padding: 2px 0; }
.link-btn:hover { color: var(--text-2); }
.warn-text { color: var(--warn); font-size: 12px; }
/* 卡片内的小标题：把「导出/导入」和「改位置」两段隔开，不用另起一张卡 */
.sub-head {
  margin: 14px 0 6px;
  padding-top: 12px;
  border-top: 1px solid var(--border-soft);
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-2);
}
/* 确认语单独再显示一行，方便逐字对着抄；不靠 placeholder，因为一输入就看不见了 */
.phrase-hint {
  font-family: var(--mono);
  font-size: 12px;
  color: var(--text-2);
  letter-spacing: 0.2px;
  user-select: all;
}
.phrase-steps { display: inline-flex; align-items: center; gap: 6px; }
.phrase-steps i {
  width: 22px;
  height: 4px;
  border-radius: 2px;
  background: var(--border-strong);
  transition: background var(--dur) var(--ease);
}
.phrase-steps i.on { background: var(--danger); }
.set-actions { margin-left: auto; display: inline-flex; gap: 6px; align-items: center; }
.tool-sec h4.sub { display: flex; align-items: center; gap: 8px; }
.group-head { display: flex; align-items: center; gap: 8px; }
a.k-btn { display: inline-flex; align-items: center; text-decoration: none; }
/* 技能来源徽章（内置 / 自定义 / 外部）+ 目录形态标记 */
.skill-tools { display: flex; align-items: center; gap: 10px; margin-bottom: 8px; }
.skill-tools .k-input { flex: 1; }
.src-badge {
  display: inline-block;
  margin-left: 6px;
  padding: 0 5px;
  font-size: 10px;
  font-weight: 500;
  line-height: 15px;
  border: 1px solid currentColor;
  border-radius: 3px;
  vertical-align: middle;
  opacity: 0.9;
}
.src-badge.builtin { color: var(--text-3); }
.src-badge.own { color: var(--warn, #b8860b); }
.src-badge.ext { color: var(--info, #2b6cb0); }
.src-badge.dir { color: var(--text-3); }
.src-badge.sub { color: var(--text-3); font-style: italic; }
.src-badge.entry { color: var(--ok, #2f855a); }
.muted.tiny { font-size: 11px; opacity: 0.8; }
</style>
