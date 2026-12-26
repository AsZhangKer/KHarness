// KHarness 默认种子设置（database.js 初始化用）
//
// 这里只决定「新库 / 恢复出厂 / 库里还没这一项」时的初值；用户已经保存过的值一律不覆盖。

const { THINKING_LINES } = require('./thinking-lines');

const DEFAULT_SETTINGS = {
  site_name: 'KHARNESS',
  site_description: '本地 AI Harness',
  site_icon: '/imgs/icon.png',
  footer_text: 'KHarness · 本地 AI 工具箱',
  icp_number: '',
  maintenance_mode: '0',
  maintenance_message: '',
  agent_shell: '',
  include_usage: '1',
  // 命令超时：run_command 单次默认 360 秒（0 = 不限）。判定点 routes/ai.js 的 getCmdTimeoutMs()
  cmd_timeout_seconds: '360',
  // 上游重试：429 限流、网关不可用/断流、请求超时三类各自独立计数
  rl_retry_max: '8',
  gw_retry_max: '8',
  upstream_timeout_retry_max: '8',
  // 上游响应超时（秒）：等待响应头与两段数据之间的静默上限
  upstream_timeout_sec: '600',
  // 同工具同参数重复调用自动打断：默认关（用户可去 设置 → 常规 打开）
  repeat_break_threshold: '3',
  repeat_break_enabled: '0',
  // 新会话默认上下文窗口（0 = 不限）
  default_context_limit: '1000000',
  // 自动压缩阈值（占窗口的百分比）
  compress_threshold: '75',
  // 提示音（Web Audio 合成，四类事件共用一个总闸与音量）
  sound_enabled: '1',
  sound_volume: '1',
  // 压缩历史时保留最近多少条原文，其余总结成摘要；0 = 一条都不留，全压进摘要
  compress_keep_messages: '2',
  // 同一条会话同时在跑的子智能体上限；0 = 不限。判定点 server/utils/subagent.js 的 maxParallelPerChat。
  subagent_max_parallel: '0',
  // 审批横幅挂着等多久没人处理就按「拒绝」收掉（秒）
  approval_timeout_seconds: '180',
  // 全局审批模式缺省值
  approval_mode: 'default',
  approval_model_row_id: '',
  // 自动审批模式下采用的审批权限等级（strict/default/exempt/fullsend）
  approval_auto_level: 'default',
  approval_review_prompt: '',
  // 后台会话（不是当前选中会话）触发审批时，也在聊天框上方显示（默认开启）
  show_background_approval: '1',
  // 输入框语音输入默认使用的语音模型（「模型 → 语音」里注册的 ai_voice_models.id）
  voice_model_row_id: '',
  // 文字级卡带检测（自动终止死循环）：默认开，阈值 180 字
  stall_guard_enabled: '1',
  stall_min_chars: '180',
  // 工具能力地图：把本轮可用工具压成一览写进系统提示，默认开
  tool_capability_map: '1',
  // 本轮工具结果自动落盘裁剪：默认关
  round_tool_fold: '0',
  // 纯前端显示偏好，放服务端是为了换机器/重开窗口后还是老样子
  reasoning_default_open: '0',
  long_reply_collapse: '0',
  tool_call_collapse: '1',
  // 工作步骤详细程度：full 完全展开（默认）/ compact 默认折叠（单行）/ minimal 完全折叠（固定一行）
  step_detail_level: 'full',
  sidebar_hover_expand: '1',
  // AI 回复状态下方随机显示的「每日一言」：一行一条，默认沿用原有的状态文案，允许清空
  thinking_lines: THINKING_LINES.join('\n'),
  // 会话定位条长度（100% = 当前默认长度；60%–200%）
  locator_length: '100',
  // 聊天输入框：文本换行溢出时自动升高（默认沿用旧行为开启），最高可到基准高度的 450%
  composer_auto_grow: '1',
  composer_grow_max: '150',
  // 繁忙（AI 回复中）按哪个快捷键加入发送队列：'enter' 或 'ctrl-enter'；立即插话自动使用另一个
  busy_queue_shortcut: 'enter',
  // 思考内容是否按 Markdown / LaTeX 渲染（默认开）
  reason_markdown: '1',
  // 长文本粘贴转为文档（默认开）
  paste_as_document: '1',
  // 截图送给模型前的最长边上限（px）；0 = 不限制
  img_max_side: '0',
  // 全局代理总闸：开（'1'）时所有提供商即使勾了「代理」也直连
  proxy_disabled: '0',
  system_proxy_url: '',
  // 内置浏览器用哪种 UA：desktop / mobile（界面开关与 browser_useragent 工具共用这一条）
  browser_ua_mode: 'desktop',
  /* 开屏加载动画。默认开（他拍的口径），设置-外观 可关。
     这一条不只是前端看的：**服务端要拿它在返回 index.html 时直接注入首帧配置**（见 server/index.js），
     因为动画必须在第一个字节就决定播不播 —— 等 uiPrefs.load() 拉回来再决定就已经晚了
     （第三方主题 endfield 就是栽在这上面：异步设置段没到时读到默认值，动画再也不出现）。 */
  boot_plate: '1',
  // 基于 KHarness 的 API 中转：总开关（默认关）、全局监听端口（0=随机空闲端口）与全局 API Key
  relay_enabled: '0',
  relay_port: '0',
  relay_api_key: '',
  // 高级材质：默认关闭；开启后透明度默认 5%
  material_enabled: '0',
  floating_enabled: '0',
  floating_style: 'window',
  floating_visibility: 'always',
  floating_ball_top: '0',
  floating_ball_size: '68',
  floating_opacity: '88',
  material_mode: 'acrylic',
  material_transparency: '5',
  material_blur: '18',
  // Computer Use：总开关默认关；开启后「全部开放」默认开、急停快捷键默认 F8
  computer_use_enabled: '0',
  computer_open_all: '1',
  computer_hotkey: 'f8'
};

module.exports = { DEFAULT_SETTINGS };
