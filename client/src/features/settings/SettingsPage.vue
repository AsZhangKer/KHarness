<template>
  <div ref="pageEl" class="page">
    <header class="page-head">
      <div>
        <h1>设置</h1>
        <p>Shell、MCP、权限等……</p>
      </div>
      <!-- 搜索时才挂载其他分区供 DOM 索引读取，仍只显示当前分区。 -->
      <div class="set-search">
        <EfSearch
          v-model="setQuery"
          class="set-search-box"
          :placeholder="txt('settings.searchPlaceholder')"
          fallback-class="k-input"
        />
        <div v-if="setHits.length" class="set-hits">
          <button v-for="(h, i) in setHits" :key="i" type="button" class="set-hit" @click="gotoSetting(h)">
            <span class="set-hit-title">{{ h.title }}</span>
            <span class="set-hit-where">{{ h.tabName }}<template v-if="h.sec"> · {{ h.sec }}</template></span>
          </button>
        </div>
        <p v-else-if="searching" class="set-nohit" role="status">{{ searchDataPending ? '正在读取设置项…' : `没有设置项含「${setQuery.trim()}」` }}</p>
      </div>
    </header>

    <KTabs v-model="tab" :items="tabs" />

    <div class="pane-wrap">
    <!-- 常规 -->
    <section v-if="(tab === 'general' || searching)" :hidden="tab !== 'general'" data-tab="general" class="card">
      <h3>Shell执行器</h3>
      <div class="form">
        <!-- 自定义 Shell 一旦填了内容，预设下拉就收起来（用户要求）：
             两个控件同时存在时，会让人以为「选了预设就把自定义覆盖了」，实际是同一个 agent_shell。 -->
        <label v-if="!String(shellCustom || '').trim()" class="field">
          <span>{{ txt('settings.defaultShell.label') }}</span>
          <KDropdown :items="shellItems" v-model="shell" block width="100%" />
        </label>
        <!-- 候选列表以外的那个 Shell（比如装在 D:\Tools 下的 portable busybox / nu）以前没法选，
             所以这里给一个直接填路径的口子；存的是同一条 agent_shell，服务端会校验文件能不能执行 -->
        <label class="field">
          <span>{{ txt('settings.shell.customLabel') }}</span>
          <div class="shell-custom">
            <KInput v-model="shellCustom" :placeholder="txt('settings.shell.customPlaceholder')" block />
            <button class="k-btn sm" type="button" @click="applyShellCustom">{{ txt('settings.shell.apply') }}</button>
          </div>
        </label>
        <p class="field-note">{{ txt('settings.shell.note') }}</p>
        <KInput v-model="cmdTimeout" :label="txt('settings.cmdTimeout.label')" :placeholder="txt('settings.unsetPlaceholder')" type="number" block />
        <KInput v-model="defaultContext" :label="txt('settings.defaultContext.label')" :placeholder="txt('settings.unsetPlaceholder')" type="number" block />
        <KInput v-model="compressThreshold" :label="txt('settings.compress.label')" :placeholder="txt('settings.unsetPlaceholder')" type="number" block />
        <KInput v-model="upstreamTimeout" :label="txt('settings.upstreamTimeout.label')" :placeholder="txt('settings.unsetPlaceholder')" type="number" block />
        <p class="field-note">{{ txt('settings.upstreamTimeout.note') }}</p>
        <KInput v-model="rlRetryMax" :label="txt('settings.retry.rl')" :placeholder="txt('settings.unsetPlaceholder')" type="number" block />
        <KInput v-model="gwRetryMax" :label="txt('settings.retry.gw')" :placeholder="txt('settings.unsetPlaceholder')" type="number" block />
        <KInput v-model="timeoutRetryMax" :label="txt('settings.retry.timeout')" type="number" block />
        <button class="k-btn primary sm" type="button" :disabled="!upstreamReady"
          :title="upstreamReady ? '' : txt('settings.unsetPlaceholder')" @click="saveUpstream">
          <i class="fas fa-floppy-disk"></i> {{ txt('settings.save') }}
        </button>
      </div>
    </section>

    <!-- 常规 · 全局系统提示词：所有本机会话都会带上的那一份 AGENTS.md -->
    <section v-if="(tab === 'general' || searching)" :hidden="tab !== 'general'" data-tab="general" class="card">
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

    <!-- 常规 · 对话显示与提示音：改动即时生效，不用点保存 -->
    <section v-if="(tab === 'general' || searching)" :hidden="tab !== 'general'" data-tab="general" class="card">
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
        <label class="field">
          <span>{{ txt('settings.agentParallel.label') }}</span>
          <input
            class="k-input w120" type="number" min="0" max="50" step="1"
            :value="prefs.agentParallel"
            :title="txt('settings.agentParallel.note')"
            @change="savePref({ agentParallel: Number($event.target.value) })"
          />
        </label>
        <div class="field line stall-line">
          <label class="field line">
            <input class="k-check" type="checkbox" :checked="prefs.stallGuard" @change="savePref({ stallGuard: $event.target.checked })" />
            <span>{{ txt('settings.stall.label') }}</span>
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
        <label class="field line">
          <input class="k-check" type="checkbox" :checked="prefs.toolMap" @change="savePref({ toolMap: $event.target.checked })" />
          <span>把可用工具清单写进系统提示</span>
        </label>
        <p class="field-note" title="每轮向模型附一份可用工具概览；每轮额外消耗数百 token，工具越多开销越大。">
          每轮附带一份可用工具概览，帮助模型选用；会额外占用 token。
        </p>
        <label class="field line">
          <input class="k-check" type="checkbox" :checked="prefs.roundFold" @change="savePref({ roundFold: $event.target.checked })" />
          <span>{{ txt('settings.roundFold.label') }}</span>
        </label>
        <label class="field line">
          <input class="k-check" type="checkbox" :checked="prefs.reasonOpen" @change="savePref({ reasonOpen: $event.target.checked })" />
          <span>思考默认展开</span>
        </label>
        <label class="field line">
          <input class="k-check" type="checkbox" :checked="prefs.reasonMarkdown" @change="savePref({ reasonMarkdown: $event.target.checked })" />
          <span>思考内容 Markdown 解析</span>
          <span class="muted">开启后思考内容也会按 Markdown 与 LaTeX 渲染（默认开）</span>
        </label>
        <label class="field line">
          <input class="k-check" type="checkbox" :checked="prefs.longCollapse" @change="savePref({ longCollapse: $event.target.checked })" />
          <span>长回复自动折叠</span>
        </label>
        <label class="field line">
          <input class="k-check" type="checkbox" :checked="prefs.toolCollapse" @change="savePref({ toolCollapse: $event.target.checked })" />
          <span>工具调用自动折叠</span>
        </label>
      </div>
    </section>

    <!-- 网络：代理总闸。提供商上勾的「代理」只是声明要走它，这里能一键全免 -->
    <section v-if="(tab === 'general' || searching)" :hidden="tab !== 'general'" data-tab="general" class="card">
      <h3>网络</h3>
      <div class="form">
        <label class="field line">
          <input class="k-check" type="checkbox" :checked="prefs.proxyDisabled" @change="savePref({ proxyDisabled: $event.target.checked })" />
          <span>禁用全局代理设定</span>
        </label>
      </div>
    </section>

    <!-- 常规 · Computer Use：从实验室移出，单独一张卡片，默认关闭 -->
    <section v-if="(tab === 'general' || searching)" :hidden="tab !== 'general'" data-tab="general" class="card cu-card">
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
              <span class="muted">安装后无需重启。</span>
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

    <!-- 常规 · 图片大小控制：从实验室移到常规 -->
    <section v-if="(tab === 'general' || searching)" :hidden="tab !== 'general'" data-tab="general" class="card">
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

    <!-- 安全 -->
    <section v-if="(tab === 'security' || searching)" :hidden="tab !== 'security'" data-tab="security" class="card">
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
    </section>

    <section v-if="(tab === 'security' || searching)" :hidden="tab !== 'security'" data-tab="security" class="card">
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

    <section v-if="(tab === 'security' || searching)" :hidden="tab !== 'security'" data-tab="security" class="card">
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
      <div v-for="s in filteredSkills" :key="s.name" class="row">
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

    <!-- MCP 服务器：外部能力接入（发现出的工具在上面的「工具」页里逐个启用） -->
    <section v-if="(tab === 'mcp' || searching)" :hidden="tab !== 'mcp'" data-tab="mcp" class="card">
      <h3>MCP 服务器</h3>
      <p class="muted">{{ txt('settings.mcp.note') }}</p>
      <div v-for="s in mcpServers" :key="s.id" class="tool-card" :class="{ on: s.enabled }">
        <div class="row">
          <div class="grow">
            <div class="name">
              {{ s.name }}
              <span class="tag">{{ s.transport === 'http' ? 'HTTP' : 'stdio' }}</span>
              <span class="tag" :class="'mcp-' + s.status">{{ mcpStatusText(s) }}</span>
              <span v-if="s.tools.length" class="tag dim">{{ s.tools.length }} 个工具</span>
            </div>
            <div class="muted src mono">{{ s.transport === 'http' ? s.url : [s.command, ...(s.args || [])].join(' ') }}</div>
            <div v-if="s.last_error" class="mcp-err">{{ s.last_error }}</div>
          </div>
          <div class="row-actions">
            <button class="k-btn sm" type="button" @click="toggleMcp(s)">{{ s.enabled ? '停用' : '启用' }}</button>
            <button class="btn sm" type="button" :disabled="mcpBusy === s.id" @click="reconnectMcp(s)">
              {{ mcpBusy === s.id ? '连接中…' : '重连' }}
            </button>
            <button class="btn sm" type="button" :disabled="bulkBusy" @click="setMcpToolsAll(s, true)">工具全开</button>
            <button class="btn sm" type="button" :disabled="bulkBusy" @click="setMcpToolsAll(s, false)">工具全关</button>
            <button class="btn sm" type="button" @click="editMcp(s)">编辑</button>
            <button class="btn sm danger" type="button" @click="removeMcp(s)">删除</button>
          </div>
        </div>
        <button class="link-btn" type="button" @click="s.open = !s.open">{{ s.open ? '收起工具清单' : '展开工具清单' }}</button>
        <div v-if="s.open" class="mcp-tools">
          <div v-for="t in s.tools" :key="t.name" class="mcp-tool">
            <code>mcp__{{ mcpSlug(s.name) }}__{{ t.name }}</code>
            <span v-if="t.read_only" class="tag">只读</span>
            <span v-if="t.destructive" class="tag mcp-danger">破坏性</span>
            <span class="muted">{{ t.desc }}</span>
          </div>
          <p v-if="!s.tools.length" class="muted">尚未发现工具（连接成功后会有）。</p>
        </div>
      </div>
      <!-- 增删改都收进弹窗：页面上只留「添加」按钮 + 条目，不再让一张大表单常驻占屏 -->
      <div class="mcp-head">
        <button class="btn primary" type="button" @click="openMcpForm">+ 添加服务器</button>
        <button class="btn" type="button" @click="openMcpJson">从 JSON 粘贴导入</button>
      </div>
    </section>

    <!-- 粘贴 JSON 导入：各大客户端（Claude Desktop / VS Code 等）的 mcpServers 配置直接贴进来 -->
    <KModal
      :open="mcpJsonOpen"
      title="从 JSON 导入 MCP 服务器"
      board="panel"
      tall
      width="640px"
      ef-width="1200"
      @close="mcpJsonOpen = false"
    >
      <div class="form">
        <label class="cfg-item">
          <span>配置 JSON</span>
          <textarea
            class="k-input mono"
            rows="10"
            v-model="mcpJsonText"
            placeholder='{
  "mcpServers": {
    "argus": {
      "command": "C:\\Program Files\\Argus\\argus.exe",
      "args": ["--mcp"]
    }
  }
}'
          ></textarea>
          <small class="hint">
            支持 <code>{"mcpServers": {...}}</code>、直接给映射（<code>{"名字": {...}}</code>）以及带 <code>name</code> 的数组。
            一次可以导入多个；<b>同名已存在的会按更新处理</b>，不会重建。
            <code>command</code>/<code>args</code> 走 stdio，<code>url</code>/<code>headers</code> 走 http。
          </small>
        </label>
        <div v-if="mcpJsonResult" class="mcp-json-result">
          <div v-for="r in mcpJsonResult" :key="r.name" class="mcp-json-row" :class="{ bad: !r.ok }">
            <code>{{ r.name }}</code>
            <span>{{ r.error ? r.error : (r.updated ? '已更新' : '已新增') }}</span>
          </div>
        </div>
      </div>
      <template #footer>
        <button class="btn" type="button" @click="mcpJsonOpen = false">取消</button>
        <button class="btn primary" type="button" :disabled="mcpJsonBusy || !mcpJsonText.trim()" @click="importMcpJson">
          {{ mcpJsonBusy ? '导入中…' : '导入' }}
        </button>
      </template>
    </KModal>

    <KModal
      :open="mcpModalOpen"
      :title="mcpForm.id ? '编辑 MCP 服务器' : '添加 MCP 服务器'"
      board="panel"
      tall
      width="620px"
      ef-width="1200"
      @close="closeMcpForm"
    >
      <div class="form">
        <div class="cfg">
          <label class="cfg-item">
            <span>名称</span>
            <input class="k-input" v-model="mcpForm.name" placeholder="输入名称" />
          </label>
          <label class="cfg-item">
            <span>transport</span>
            <KDropdown :items="MCP_TRANSPORTS" v-model="mcpForm.transport" width="170px" />
          </label>
          <label class="cfg-item">
            <span>启用并连接</span>
            <input class="k-check" type="checkbox" v-model="mcpForm.enabled" />
          </label>
        </div>
        <div v-if="mcpForm.transport === 'stdio'" class="cfg">
          <label class="cfg-item">
            <span>command</span>
            <input class="k-input mono" v-model="mcpForm.command" placeholder="node / npx / python" />
          </label>
          <label class="cfg-item">
            <span>args（一行一个参数，可空）</span>
            <textarea class="k-input mono" rows="3" v-model="mcpForm.argsText" placeholder='-y
@modelcontextprotocol/server-filesystem
C:\Users\me\Documents'></textarea>
            <small class="hint">一行一个最稳（参数里的空格不会被拆坏）。也认 <code>["a","b"]</code> 这种 JSON 数组，以及单行空格分隔（含空格的参数用引号括起来）。</small>
          </label>
          <label class="cfg-item">
            <span>cwd（可空，仅 stdio）</span>
            <input class="k-input mono" v-model="mcpForm.cwd" placeholder="工作目录（可选）" />
          </label>
          <label class="cfg-item">
            <span>env（每行一条 KEY=VALUE，可空）</span>
            <textarea class="k-input mono" rows="2" v-model="mcpForm.envText" placeholder="API_KEY=sk-...
BASE_URL=http://127.0.0.1:8000"></textarea>
            <small class="hint">也认 <code>{"API_KEY":"sk-..."}</code> 这种 JSON 对象。值一律按字符串传给孩子进程。</small>
          </label>
        </div>
        <div v-else class="cfg">
          <label class="cfg-item">
            <span>url</span>
            <input class="k-input mono" v-model="mcpForm.url" placeholder="http://127.0.0.1:8000/mcp" />
          </label>
          <label class="cfg-item">
            <span>headers（每行一条 KEY=VALUE，可空）</span>
            <textarea class="k-input mono" rows="2" v-model="mcpForm.headersText" placeholder="authorization=Bearer xxx"></textarea>
            <small class="hint">也认 JSON 对象。<code>mcp-session-id</code> 不用手填，客户端会自动续用。</small>
          </label>
        </div>
      </div>
      <template #footer>
        <button class="btn" type="button" @click="closeMcpForm">取消</button>
        <button class="btn primary" type="button" :disabled="mcpSaving" @click="saveMcp">
          {{ mcpSaving ? '保存并连接…' : '保存并连接' }}
        </button>
      </template>
    </KModal>

    <!-- 外观 -->
    <section v-if="(tab === 'appearance' || searching)" :hidden="tab !== 'appearance'" data-tab="appearance" class="card">
      <h3>外观</h3>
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
        <MaterialSettings />
        <div class="appearance-option">
          <label class="field line">
            <input class="k-check" type="checkbox" :checked="prefs.pasteAsDocument" aria-describedby="paste-as-document-note" @change="savePref({ pasteAsDocument: $event.target.checked })" />
            <span>长文本粘贴转为文档</span>
          </label>
          <p id="paste-as-document-note" class="field-note">超过 256 个字符时转为附件。本轮结束后删除临时文件；仅 Agent 模式可用。</p>
        </div>
        <label v-for="field in FONT_FIELDS" :key="field.id" class="field">
          <span>{{ field.label }}</span>
          <KDropdown :items="fontList" :model-value="fontChoices[field.id]" placeholder="默认" block width="100%" @update:model-value="saveFont(field.id, $event)" />
        </label>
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
        <!-- 开屏加载动画。这一行比别的开关多两个讲究：
             ① 值虽然存在服务端 settings，但**首帧播不播是服务端发 index.html 时注入决定的**
                （见 server/index.js 的 indexHtml()），改完对本次启动没有影响，所以文案老实写「下一次启动生效」，
                右边那颗「预览」就是补这一脚的 —— 它重载整窗，走的就是下一次启动那条路。
             ② 关着的时候预览禁用：重载一次却什么都看不到，比不给按钮更糟。 -->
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

    <!-- 实验室功能：暂时隐藏入口和页面（源码保留，SHOW_LAB 打开即可恢复） -->
    <section v-if="SHOW_LAB && (tab === 'lab' || searching)" :hidden="tab !== 'lab'" data-tab="lab" class="card">
      <h3>实验室功能</h3>
      <div class="form">
        <label v-for="x in labsSimple" :key="x.key" class="k-row-card" style="display:flex;align-items:center;gap:12px">
          <div style="flex:1">
            <div class="k-row-title">{{ x.title }}</div>
            <div class="k-row-desc">{{ x.desc }}</div>
          </div>
          <!-- 没实装的功能给一枚「待实装」，不给开关：能点、点了没反应是最难猜的界面 -->
          <span v-if="x.wip" class="lab-wip">待实装</span>
          <button v-else type="button" class="k-switch" :class="{ on: labOn[x.key] }" @click.prevent="toggleLab(x.key)"></button>
        </label>

        <!-- Computer Use：这一条不是占位，是真面板。总开关只在这里 ——
             后端已把 cu_* 那组工具从「工具」页隐藏了，别处再放一个开关只会两头打架。 -->
        <div class="k-row-card">
          <div class="cu-head">
            <div class="grow">
              <div class="k-row-title">Computer Use</div>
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

          <!-- 总开关没开就没有后面这些：引擎没跑、授权表是空的，摆出来只会误导。
               本平台不支持时同样整块收起（库里可能带着从 Windows 导入的 enabled=1）。 -->
          <div v-if="cu.supported && cu.enabled && cuOpen" class="cu-body">
            <div class="cu-sec">引擎状态</div>
            <div class="cu-line">
              <span class="cu-k">netwright（上位引擎）</span>
              <span class="tag" :class="netTagClass">{{ netwrightText }}</span>
              <span v-if="cu.netwright.status === 'live'" class="muted">{{ cu.netwright.tools }} 个工具</span>
            </div>
            <!-- 没装的那句原文照抄：里面带着 dotnet tool install 的安装命令，翻日志不如直接拷 -->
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
              <span class="muted">安装后无需重启。</span>
            </div>

            <div class="cu-sec">引擎偏好</div>
            <KDropdown :items="CU_ENGINES" :model-value="cu.engine_pref" width="280px" @change="setComputerEngine" />

            <div class="cu-sec">全部开放</div>
            <div class="cu-line cu-danger-line">
              <div class="grow">
                <div class="cu-k strong">全部开放（危险）</div>
                <div class="k-row-desc" title="AI 的截图与全部操作不再请求批准，且无法撤销；重启后不会自动关闭，下次进入设置页会再次确认。">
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

        <!-- 图片大小控制：截图是这个 harness 里最大的一块请求体，单独一道闸 -->
        <div class="k-row-card">
          <div class="cu-head">
            <div class="grow">
              <div class="k-row-title">图片大小控制</div>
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

    <!-- 关于 -->
    <section v-if="(tab === 'about' || searching)" :hidden="tab !== 'about'" data-tab="about" class="card">
      <h3>关于 KHarness</h3>
      <div class="muted">{{ txt('settings.about.desc') }}</div>
      <div class="row">
        <span class="muted">版本号</span>
        <button type="button" class="version-click mono" :aria-label="`版本号 ${versionLabel}`" @click="onVersionClick">{{ versionLabel }}</button>
      </div>
    </section>

    <!-- 基于 KHarness 的 API 中转：总开关（默认关） -->
    <section v-if="(tab === 'about' || searching)" :hidden="tab !== 'about'" data-tab="about" class="card">
      <h3>基于 KHarness 的 API 中转</h3>
      <p class="muted">
        开启后，KHarness 会在本机（同时监听局域网）提供一个 OpenAI 兼容 API 中转服务，可在左侧「模型 → 中转」页面配置端口、API Key 与模型映射。默认关闭。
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
    </section>

    <!-- 数据库：桌面端与仓库端之间不自动搬，只有这两个口子 -->
    <section v-if="(tab === 'about' || searching)" :hidden="tab !== 'about'" data-tab="about" class="card">
      <h3>数据库</h3>
      <div class="row"><span class="muted">位置</span><span class="mono">{{ dbInfo.path || '—' }}</span></div>
      <div class="row">
        <span class="muted">大小</span>
        <span>{{ dbInfo.bytes ? (dbInfo.bytes / 1024 / 1024).toFixed(2) + ' MB' : '—' }}
          <span v-if="dbInfo.counts" class="muted">（{{ Object.entries(dbInfo.counts).map(([k, v]) => k + ' ' + v).join('，') }}）</span>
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
    <section v-if="(tab === 'about' || searching)" :hidden="tab !== 'about'" data-tab="about" class="card">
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
import KModal from '../../ui/KModal.vue';
import EfSearch from '../../ui/EfSearch.vue';
import AgentsEditor from '../../ui/AgentsEditor.vue';
import MaterialSettings from './MaterialSettings.vue';
import { APPROVAL_MODES as approvalChoices, approvalLabels, approvalHelp, exemptionWarning } from '../../utils/approval-modes';
import { FONT_FIELDS, fontChoices, saveFont } from '../../stores/fonts';
import { visibleThemes, themeState, setTheme, labFlags, setLabFlag } from '../../stores/theme';
import { UI_STYLES, uiStyle, setUiStyle } from '../../stores/ui-style';
import { motionState, setMotion } from '../../stores/motion';
import { uiPrefs } from '../../stores/prefs';
import { relayStore } from '../../stores/relay';
import { soundApproval } from '../../utils/sound';
import { promptDialog } from '../../stores/prompt';
import { confirmDialog } from '../../stores/confirm';
import { debugLog as dbg } from '../../stores/debuglog';
import { isImeComposing } from '../../utils/ime';
import { bootReplay } from '../../utils/boot';

const SHOW_LAB = false; // 实验室入口/页面暂时隐藏；页面源码保留，改回 true 即可恢复
const tabs = [
  { id: 'general', label: '常规' },
  { id: 'security', label: '安全' },
  { id: 'skills', label: '技能' },
  { id: 'tools', label: '工具' },
  { id: 'mcp', label: 'MCP' },
  { id: 'appearance', label: '外观' },
  ...(SHOW_LAB ? [{ id: 'lab', label: '实验室' }] : []),
  { id: 'about', label: '关于' },
];
const route = useRoute();
const tab = ref('general');
function applyQueryTab() {
  const q = String(route?.query?.tab || '');
  if (q && tabs.some((t) => t.id === q)) tab.value = q;
}
watch(() => route?.query?.tab, applyQueryTab);

/* ---------- 条目级搜索（#220） ----------
   索引直接从已挂载的 DOM 里长出来，不维护第二份清单（那份必和页面脱节）。
   一行 = 一个控件行（label.field / .row / .cfg-item / 实验室卡片），
   标题取整行文字的前 80 字，分区名取卡片自己的标题 —— 两者都参与匹配。 */
const pageEl = ref(null);
const setQuery = ref('');
const searching = computed(() => !!setQuery.value.trim());
const searchDataPending = ref(false);

function rowIndex() {
  const root = pageEl.value;
  if (!root) return [];
  const tabName = new Map(tabs.map((t) => [t.id, t.label]));
  const seen = new Set();
  const out = [];
  for (const sec of root.querySelectorAll('section.card[data-tab]')) {
    const head = sec.querySelector('h2, h3, h4, .card-title, .cu-head');
    const secName = (head ? head.textContent : '').replace(/\s+/g, ' ').trim().slice(0, 24);
    const tid = sec.dataset.tab;
    for (const el of sec.querySelectorAll('label.field, .row, .cfg-item, .k-row-card, .cu-line, .cu-sec')) {
      if (seen.has(el)) continue;
      seen.add(el);
      const title = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (title.length < 2) continue;
      out.push({ el, title: title.slice(0, 80), sec: secName, tab: tid, tabName: tabName.get(tid) || tid });
    }
  }
  return out;
}

/* 搜索索引是从 DOM 里长出来的，而分区现在是「按需渲染」（平时只建当前 tab，
   搜索时靠 setQuery 把全部建出来）—— DOM 更新是异步的，所以这里不能写 computed：
   得等 nextTick 之后再去读，否则永远搜不到别的分区里的项。 */
const setHits = ref([]);
function scanHits() {
  const q = setQuery.value.trim().toLowerCase();
  if (q.length < 1) { setHits.value = []; return; }
  const rows = rowIndex();
  const hit = [];
  for (const r of rows) {
    const t = r.title.toLowerCase();
    let score = -1;
    if (t.startsWith(q)) score = 0;
    else if (t.includes(q)) score = 1;
    else if ((r.sec || '').toLowerCase().includes(q)) score = 2;
    if (score < 0) continue;
    hit.push({ ...r, score });
    if (hit.length > 40) break;
  }
  hit.sort((a, b) => a.score - b.score);
  setHits.value = hit.slice(0, 12);
}
watch(setQuery, async () => { await nextTick(); scanHits(); });

async function gotoSetting(h) {
  if (!h.el.isConnected) { scanHits(); return; }
  tab.value = h.tab;
  setQuery.value = '';
  await nextTick();
  if (!h.el.isConnected || tab.value !== h.tab) return;
  h.el.scrollIntoView({ behavior: motionState.on ? 'smooth' : 'instant', block: 'center' });
  h.el.classList.add('set-flash');
  setTimeout(() => h.el.classList.remove('set-flash'), 1600);
}

const shell = ref('');
const shellCandidates = ref([]);
const shellCustom = ref('');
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
// 读到过一次才准保存（那颗按钮在没读到之前是灰的，别让人对着空框点保存）
const upstreamReady = ref(false);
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
/* 开关的显示状态绑的是 stores/theme.js 那本账（逐键的 reactive 属性），不是这里自己抄的一份 ref：
   抄的那份在打包后的产物里「换整个 ref.value」不会引起重渲染，见 stores/theme.js 顶部注释。 */
const labOn = labFlags;
/* 实验室只放「还没实装、先占个位置」的东西。
   原来这三条：会话互聊一直没做；Git 版本预览与未提交变更提醒已经生效，
   不该再挂着「实验」的名头，所以这一页清空重列。开关值仍留在 localStorage 的 nu_labs 里，
   聊天页照旧按 labFlags 读 —— 谁以后要恢复入口，把条目加回来就认得。 */
const labs = [
  {
    key: 'computerUse',
    title: 'Computer Use',
    desc: '让 AI 操作这台电脑（面板见下方）。',
    panel: true,
  },
  {
    /* 终末地主题做到一半（图标层、其余页面、对比度都还没过完），先别当正常主题摆着。
       开关只决定「外观页那张主题卡露不露」，判据在 stores/theme.js：
       没点亮时 visibleThemes 里没有它，setTheme 也不认它，正在用的人会退回暗色。 */
    key: 'endfieldTheme',
    title: '终末地主题',
    desc: '开发中，尚未完成。打开后「外观 → 主题」才会出现这张主题卡；关掉即退回暗色。',
  },
];
// 带 panel 的那条不走上面的占位行（自己有一整套真设置区），其余照旧
const labsSimple = computed(() => labs.filter((x) => !x.panel));
function toggleLab(k) {
  if (!setLabFlag(k, !labOn[k])) toast(`实验室开关没写进去：${k}`, 'warn');
}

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

/**
 * 自定义 Shell 路径：立刻生效（不等那颗「保存配置」按钮）。
 * 服务端会 fs.accessSync(X_OK) 校验，填错路径直接 400 回来，不会把 Agent 的 Shell 设成跑不起来的东西。
 */
async function applyShellCustom() {
  const p = shellCustom.value.trim();
  if (!p) return toast('先填可执行文件的完整路径', 'warn');
  try {
    await aiApi.setShell(p);
  } catch (e) {
    return toastErr(e, 'Shell 路径不可用');
  }
  shell.value = p;
  localStorage.setItem('nu_shell', p);
  toast(`默认 Shell 已设为 ${p}`, 'success');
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
  if (id === 'security') return loadOnce('安全设置', loadSecurity);
  if (id === 'skills') return loadOnce('技能', loadSkills);
  if (id === 'tools' || id === 'mcp') {
    const toolsRequest = loadOnce('工具列表', loadTools);
    return id === 'tools' ? toolsRequest : Promise.all([toolsRequest, loadOnce('MCP 列表', () => loadMcp(true))]);
  }
  if (id === 'appearance') return loadOnce('外观设置', () => Promise.all([loadWhale(), loadSystemFonts()]));
  if (id === 'about') return Promise.all([loadOnce('版本信息', loadAppInfo), loadOnce('数据目录', loadLoc), loadOnce('数据库信息', () => loadDbInfo(true))]);
  if (id === 'lab') return loadComputerState();
}

watch(tab, loadSection);
// 只有动态列表需要为全局搜索补数据。查询改变或清空后，不发布上一代的搜索结果。
watch(searching, async (active, _, onCleanup) => {
  searchDataPending.value = active;
  if (!active) return;
  let stale = false;
  onCleanup(() => { stale = true; });
  await Promise.all(['security', 'skills', 'mcp'].map(loadSection));
  await nextTick();
  if (stale) return;
  searchDataPending.value = false;
  scanHits();
});

onMounted(() => {
  applyQueryTab();
  applyWidth();
  loadGeneral();
  loadGlobalPrompt();
  if (tab.value !== 'general') loadSection(tab.value);
  loadComputerState();
  relayStore.load();
});

// 关于页要显示真实版本号：服务端才知道眼下跑的是装机版还是源码版（非正式版带 d 后缀）
const appInfo = ref(null);
async function loadAppInfo() {
  try { appInfo.value = await settingsApi.appInfo(); } catch (e) { appInfo.value = null; }
}
const versionLabel = computed(() => (appInfo.value && appInfo.value.display) || '读取失败');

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

async function loadGeneral() {
  await Promise.all([
    loadShell().catch((e) => toastErr(e, 'Shell 设置读取失败')),
    settingsApi.getAll().then(applyUpstream).catch((e) => toastErr(e, '上游设置读取失败')),
  ]);
}

async function loadShell() {
  const sh = await aiApi.getShell();
  const rawCands = sh?.candidates || [];
  shellCandidates.value = (Array.isArray(rawCands) ? rawCands : [])
    .map((c) => (typeof c === 'object' && c ? { value: shellVal(c), label: c.label || '' } : { value: shellVal(c), label: '' }))
    .filter((c) => c.value);
  const cur = shellVal(sh?.current || sh?.shell || '');
  shell.value = cur || shellCandidates.value[0]?.value || '';
  shellCustom.value = cur && !shellCandidates.value.some((c) => c.value === cur) ? cur : '';
}

function applyUpstream(st) {
  // 未设置不是 0，保存时仍只提交实际填写的数字。
  const num = (v) => { const n = Number(v); return v === undefined || v === null || v === '' || !Number.isFinite(n) ? null : n; };
  cmdTimeout.value = num(st?.cmd_timeout_seconds);
  defaultContext.value = num(st?.default_context_limit);
  rlRetryMax.value = num(st?.rl_retry_max);
  compressThreshold.value = num(st?.compress_threshold);
  upstreamTimeout.value = num(st?.upstream_timeout_sec);
  gwRetryMax.value = num(st?.gw_retry_max);
  timeoutRetryMax.value = num(st?.upstream_timeout_retry_max);
  upstreamReady.value = true;
}

function loadSecurity() {
  return Promise.all([
    loadOnce('审批模式', async () => {
      const am = await aiApi.getApprovalMode();
      approvalMode.value = am?.mode || 'default';
    }),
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
async function savePref(patch) {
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

async function saveUpstream() {
  // 只带「有值」的项：null（没读到 / 他手动清空了输入框）一律不提交 ——
  // 提交下去就是把服务端的真值覆盖成前端编的那个 0，这正是上次丢 1000000 的过程。
  // 想真的设成 0（不限）就明明白白填 0，那是有效值，不是空。
  const payload = {};
  for (const [key, val] of [['cmd_timeout_seconds', cmdTimeout.value], ['default_context_limit', defaultContext.value],
    ['compress_threshold', compressThreshold.value], ['upstream_timeout_sec', upstreamTimeout.value], ['rl_retry_max', rlRetryMax.value], ['gw_retry_max', gwRetryMax.value], ['upstream_timeout_retry_max', timeoutRetryMax.value]]) {
    if (val !== null && val !== undefined && String(val).trim() !== '') payload[key] = Number(val);
  }
  if (!Object.keys(payload).length) {
    return toast('这些数字项一个都没填，也没读到服务端现值 —— 没有要保存的内容。刷新页面重试，或先填要改的那一项。', 'warn', 4200);
  }
  try {
    await settingsApi.update(payload);
    /* 回 200「设置已保存」不等于真存进去了：后端版本比前端旧时，它认不下新键、
       旧代码会静默丢掉那一项照样回成功 —— 界面上就是「填了、保存了、刷新又空白」。
       所以按提交项逐条读回来对一遍，对不上就点名，别让人对着一个没写进去的输入框猜。 */
    const st = await settingsApi.getAll();
    const miss = Object.keys(payload).filter((k) => String(st?.[k]) !== String(payload[k]));
    if (miss.length) {
      const got = miss.map((k) => `${k}=${st?.[k] === undefined ? '（库里没有这一项）' : st[k]}`).join('、');
      return toastErr(new Error(`提交：${JSON.stringify(payload)}；读回：${got}`),
        txt('settings.notStored', { keys: miss.join('、') }), 8000, { where: 'settings.saveUpstream' });
    }
    applyUpstream(st);
  } catch (e) {
    return toastErr(e, '上游设置保存失败');
  }
  if (shell.value) {
    try {
      await aiApi.setShell(shell.value);
    } catch (e) {
      return toastErr(e, 'Shell 设置失败');
    }
  }
  localStorage.setItem('nu_shell', shell.value || '');
  if (cmdTimeout.value !== null) localStorage.setItem('nu_cmd_timeout', String(cmdTimeout.value));
  if (defaultContext.value !== null) localStorage.setItem('nu_ctx', String(defaultContext.value));
  if (rlRetryMax.value !== null) localStorage.setItem('nu_rl', String(rlRetryMax.value));
  if (shell.value) await loadShell().catch((e) => toastErr(e, 'Shell 设置读取失败'));
  toast('已保存', 'success');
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
  if (!(await confirmDialog('移除技能「' + s.name + '」的入口文件？附带资源将保留，此操作不可撤销。', { title: '移除技能', danger: true, okText: '移除' }))) return;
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

/* ---------- MCP 服务器 ---------- */
const MCP_TRANSPORTS = [
  { value: 'stdio', label: 'stdio（本机子进程）' },
  { value: 'http', label: 'HTTP（Streamable HTTP）' },
];
const mcpServers = ref([]);
const mcpBusy = ref(0);
const mcpSaving = ref(false);
/** 新增/编辑收进弹窗：页面上只留「添加」按钮 + 条目（大表单常驻占屏，他点名要改的） */
const mcpModalOpen = ref(false);
const emptyMcp = () => ({ id: 0, name: '', transport: 'stdio', command: '', argsText: '', cwd: '', envText: '', url: '', headersText: '', enabled: true });
const mcpForm = reactive(emptyMcp());

function mcpStatusText(s) {
  if (s.enabled && s.connected) return '已连接';
  return { live: '就绪未启用', connecting: '连接中…', error: '连接失败', dead: '子进程已退出', off: '未启用' }[s.status] || s.status || '未启用';
}

/** 与 server/utils/mcp.js 的 slug() 同规则，仅用于界面展示真实工具名 */
function mcpSlug(name) {
  const s = String(name || '').trim().replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
  return (s || 'server').slice(0, 20);
}

/* args / env / headers 的原文**直接交给后端解析**（server/utils/mcp.js 的
   parseArgsInput / parseObjInput 是全仓唯一一份实现）。
   以前这里自己 parse 一份、后端又有一套，两边规则还不一样（这边按行、那边按空白），
   同一次填写经界面提交和经 API 提交会得到不同结果 —— 统一成一份就没这个问题了。
   这里只做「空 → 空串」的规整，让后端走它那套「JSON 数组 / 一行一个 / 单行空格分隔」。 */
const mcpRawText = (t) => String(t == null ? '' : t).trim();

async function loadMcp(retryOnNextVisit = false) {
  try {
    const list = await aiApi.getMcpServers();
    mcpServers.value = (Array.isArray(list) ? list : []).map((s) => ({ ...s, open: false }));
  } catch (e) {
    if (retryOnNextVisit) throw e;
    toastErr(e, 'MCP 列表读取失败');
  }
}

/* ---- 粘贴 JSON 导入 ---- */
const mcpJsonOpen = ref(false);
const mcpJsonText = ref('');
const mcpJsonBusy = ref(false);
const mcpJsonResult = ref(null);

function openMcpJson() {
  mcpJsonText.value = '';
  mcpJsonResult.value = null;
  mcpJsonOpen.value = true;
}

async function importMcpJson() {
  mcpJsonBusy.value = true;
  mcpJsonResult.value = null;
  try {
    const r = await aiApi.importMcpServers(mcpJsonText.value);
    const results = (r?.data && r.data.results) || [];
    mcpJsonResult.value = results;
    const bad = results.filter((x) => !x.ok);
    toast(r?.message || '已导入', bad.length ? 'warn' : 'success');
    await loadMcp();
    // 连接是后台做的：逐个盯到出结果
    for (const x of results.filter((y) => y.ok && y.id)) watchMcpConnecting(x.id);
    if (!bad.length) mcpJsonOpen.value = false;
  } catch (e) {
    toastErr(e, '导入失败');
  } finally {
    mcpJsonBusy.value = false;
  }
}

function mcpBodyFromForm() {
  return {
    name: mcpForm.name,
    transport: mcpForm.transport,
    command: mcpForm.command,
    args: mcpRawText(mcpForm.argsText),
    cwd: mcpForm.cwd,
    env: mcpRawText(mcpForm.envText),
    url: mcpForm.url,
    headers: mcpRawText(mcpForm.headersText),
    enabled: !!mcpForm.enabled,
  };
}

async function saveMcp() {
  mcpSaving.value = true;
  try {
    const body = mcpBodyFromForm();
    const r = mcpForm.id ? await aiApi.updateMcpServer(mcpForm.id, body) : await aiApi.createMcpServer(body);
    toast(r?.message || '已保存', 'success');
    const wasConnecting = !!(r?.data?.connecting);
    resetMcpForm();
    await loadMcp();
    if (wasConnecting) {
      // 握手在后台（npx 现拉包能到几十秒），这里轮询到出结果为止；出结果再刷一次工具清单。
      watchMcpConnecting(r.data?.row?.id);
    } else {
      await loadTools();        // 工具清单多了 MCP 一节，设置页要跟着刷新
    }
  } catch (e) {
    // 后端会把「哪一行不对、为什么」写清楚（例如 args 是 JSON 数组但写法有误：…）。
    // 以前这里统一换成一句「args/env 得是合法 JSON」，把位置信息和原因都吞掉了。
    toastErr(e, '保存失败');
  } finally {
    mcpSaving.value = false;
  }
}

// 轮询一条 MCP server 的连接状态：connecting 期间每 1.5s 刷一次列表，
// 出结果（live / error）或 90s 超时就收手，最后补一次工具清单刷新。
function watchMcpConnecting(id, tries = 60) {
  const tick = async () => {
    await loadMcp();
    const row = (mcpServers.value || []).find((x) => x.id === id);
    const st = row && row.status;
    if (!st || st !== 'connecting' || tries <= 0) {
      await loadTools();
      if (row && st === 'live') toast(`已连接，发现 ${row.tools || 0} 个工具`, 'success');
      else if (row && st === 'error') toastErr({ message: row.last_error || '连接失败' }, '连接失败');
      return;
    }
    setTimeout(tick, 1500);
  };
  setTimeout(tick, 1200);
}

function openMcpForm() {
  Object.assign(mcpForm, emptyMcp());
  mcpModalOpen.value = true;
}

function closeMcpForm() {
  mcpModalOpen.value = false;
  Object.assign(mcpForm, emptyMcp());
}

function resetMcpForm() {
  mcpModalOpen.value = false;
  Object.assign(mcpForm, emptyMcp());
}

/** 回填：args 按**一行一个**展开（与输入框的推荐写法一致，比一串 JSON 好改） */
function mcpArgsToText(args) {
  const list = Array.isArray(args) ? args : [];
  return list.length ? list.map((a) => (/[\s"']/.test(String(a)) ? JSON.stringify(String(a)) : String(a))).join('\n') : '';
}
/** 回填：env/headers 按 KEY=VALUE 每行一条（比 JSON 更接近大家手写 .env 的习惯） */
function mcpPairsToText(obj) {
  const o = obj && typeof obj === 'object' ? obj : {};
  return Object.keys(o).length ? Object.entries(o).map(([k, v]) => `${k}=${v}`).join('\n') : '';
}

function editMcp(s) {
  Object.assign(mcpForm, {
    id: s.id,
    name: s.name,
    transport: s.transport,
    command: s.command || '',
    argsText: mcpArgsToText(s.args),
    cwd: s.cwd || '',
    envText: mcpPairsToText(s.env),
    url: s.url || '',
    headersText: mcpPairsToText(s.headers),
    enabled: !!s.enabled,
  });
  mcpModalOpen.value = true;
}

/** 这台服务器发现出来的工具整组开关（按 provider 认，服务器名就是 provider） */
function setMcpToolsAll(s, enabled) {
  const list = tools.value.filter((t) => t.mcp && t.provider === s.name);
  return bulkSet(list, enabled, `MCP「${s.name}」`);
}

/* ---------- 数据库导出 / 导入 ---------- */
const dbInfo = ref({});
const importing = ref(false);
const fileEl = ref(null);
const canRestart = typeof window !== 'undefined' && !!(window.khDesktop && window.khDesktop.isDesktop);
const isDesktop = canRestart;
const exportUrl = '/api/ai/database/export';

async function loadDbInfo(retryOnNextVisit = false) {
  try {
    dbInfo.value = (await aiApi.getDatabase()) || {};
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

async function reconnectMcp(s) {
  mcpBusy.value = s.id;
  try {
    const r = await aiApi.reconnectMcpServer(s.id);
    // 连接在后台做（握手可能几十秒，同步等会撞 30s 超时）：这里轮询到出结果
    if (r?.data?.connecting) {
      toast(r?.message || '正在重连…', 'success');
      watchMcpConnecting(s.id);
    } else {
      const n = r?.data?.tools?.length || 0;
      toast(r?.data?.error ? `连接失败：${r.data.error}` : `已连接，发现 ${n} 个工具`, r?.data?.error ? 'error' : 'success');
      await loadMcp();
      await loadTools();
    }
  } catch (e) {
    toastErr(e, '重连失败');
  } finally {
    mcpBusy.value = 0;
  }
}

async function toggleMcp(s) {
  try {
    const r = await aiApi.updateMcpServer(s.id, { ...s, args: s.args, env: s.env, headers: s.headers, enabled: !s.enabled });
    toast(r?.message || (s.enabled ? '已停用' : '已启用'), r?.data?.error ? 'warn' : 'success');
    await loadMcp();
    await loadTools();
  } catch (e) {
    toastErr(e, '操作失败');
  }
}

async function removeMcp(s) {
  // 删的不只是这条配置：它带进来的那批工具会一起从注册表摘掉，模型当场就不会用了
  if (!(await confirmDialog(`删除 MCP 服务「${s.name}」？它的命令/参数配置会一并删除，由它提供的工具同时从注册表摘除。`))) return;
  try {
    await aiApi.deleteMcpServer(s.id);
    toast(`已删除「${s.name}」，其工具同时从注册表摘除`, 'success');
    await loadMcp();
    await loadTools();
  } catch (e) {
    toastErr(e, '删除失败');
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
/* 实验室里「待实装」那枚牌子：比开关轻，明摆着现在点不动 */
.lab-wip {
  font-size: 11px;
  color: var(--text-3);
  border: 1px dashed var(--border-strong);
  border-radius: 999px;
  padding: 2px 10px;
  white-space: nowrap;
}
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

.page-head { display: flex; align-items: flex-start; gap: 16px; margin-bottom: 16px; }
.page-head h1 { margin: 0; font-size: 20px; }
.page-head p { margin: 4px 0 0; color: var(--text-3); font-size: 12px; }
/* 条目级搜索的下拉：结果按「以关键词开头 > 含关键词 > 只中分区名」排 */
.set-search { position: relative; flex: 1 1 auto; max-width: 420px; margin-left: auto; }
.set-search > input { width: 100%; }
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
.set-hit:hover { background: var(--bg-hover); }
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

/* MCP 面板 */
.mono { font-family: var(--mono); }
.row-actions { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.link-btn { background: none; border: 0; color: var(--text-3); font-size: 11px; padding: 2px 0; }
.link-btn:hover { color: var(--text-2); }
.mcp-err { font-size: 11px; color: var(--danger); word-break: break-all; margin-top: 3px; }
.mcp-tools {
  margin: 8px 0;
  padding: 8px 10px;
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-xs);
  background: var(--bg-soft);
  max-height: 320px;
  overflow: auto;
}
.mcp-tool {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11px;
  padding: 3px 0;
  border-bottom: 1px dashed var(--border-soft);
}
.mcp-tool:last-child { border-bottom: 0; }
.mcp-tool code { font-family: var(--mono); font-size: 11px; color: var(--text-2); flex-shrink: 0; }
.mcp-tool .muted {
  flex: 1 1 auto;
  min-width: 0; /* 没有这条，长描述会把旁边的徽标挤成竖排 */
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mcp-danger { color: var(--danger); border-color: var(--danger-line); }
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
.tag.mcp-live { color: var(--ok); border-color: var(--ok-line); }
.tag.mcp-error, .tag.mcp-dead { color: var(--danger); border-color: var(--danger-line); }
.tag.mcp-off { color: var(--text-3); }
/* 技能来源徽章（内置 / 自定义 / 外部）+ 目录形态标记 */
.skill-tools { display: flex; align-items: center; gap: 10px; margin-bottom: 8px; }
.skill-tools .k-input { flex: 1; }
/* MCP：页面上只留这颗按钮（表单在弹窗里） */
.mcp-head { display: flex; justify-content: flex-end; margin-top: 10px; }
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
