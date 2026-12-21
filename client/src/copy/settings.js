/**
 * 文案表 · 设置页。
 *
 * 写作口径（2026-12-10）：标签即说明，不在标签后面再讲一遍；
 * 原理解释进 hover；数字项把范围与默认值写进标签本身，不另起小字。
 */
export default {
  // 数字项留空 = 不提交，保持服务端现值
  'settings.unsetPlaceholder': '',
  'settings.shell.label': '默认 Shell',
  'settings.shell.customLabel': '自定义 Shell 执行器',
  'settings.shell.customPlaceholder': '可执行文件完整路径',
  'settings.shell.apply': '确认',
  'settings.shell.note': '可填其他 Shell 的完整路径；路径无效不会替换当前执行器。',

  'settings.compress.label': '自动压缩阈值（%，10~95，默认 75）',
  'settings.upstreamTimeout.label': '上游响应超时（秒，60~3600，默认 600）',
  'settings.upstreamTimeout.note': '响应头等待与数据间静默的上限；过小会把慢响应判为超时。',
  'settings.agentParallel.label': '子智能体并发上限（0 = 不限，默认 0）',
  'settings.agentParallel.note': '修改立即生效。',
  'settings.notStored': '以下项目未写入：{keys}。服务端版本较旧，请重启后重试。',

  'settings.whale.label': '娱乐挂件',
  'settings.whale.note': '关闭后配置保留',
  'settings.whale.on': '娱乐挂件已开启',
  'settings.whale.off': '娱乐挂件已关闭，配置已保留',
  'settings.motion.label': '界面动效',
  'settings.motion.note': '过渡、弹窗与滚动动画，关闭后立即生效。',
  'settings.motion.offFail': '动效开关未写入本地配置，本次启动仍生效',

  'settings.boot.label': '开屏加载动画',
  'settings.boot.note': '下次启动生效',
  'settings.boot.preview': '预览',
  'settings.boot.previewTitle': '重新载入窗口，播放一次',

  'settings.searchPlaceholder': '搜索设置项',
  'settings.save': '保存配置',
  'settings.defaultShell.label': '默认 Shell',
  'settings.cmdTimeout.label': '命令超时（秒，0 = 不限，默认 360）',
  'settings.defaultContext.label': '默认上下文窗口（token，默认 1000000）',
  'settings.retry.rl': '上游限流最大重试次数（默认 8）',
  'settings.retry.gw': '上游断流不可用最大重试次数（默认 8）',
  'settings.retry.timeout': '上游请求超时最大重试次数（默认 8）',

  'settings.agents.title': '全局系统提示词',
  'settings.agents.note': '项目根的 AGENTS.md 将一并作为系统提示词。',

  'settings.stall.label': '自动中止死循环',
  'settings.roundFold.label': '工具结果裁剪（超预算保留头尾，全文落盘可重读）',

  'settings.approval.note': '此处为缺省值',
  'settings.secret.newLabel': '新规则',

  'settings.perm.kind': '键',
  'settings.perm.list': '类型',
  'settings.perm.match': '规则',
  'settings.perm.pattern': '值',
  'settings.perm.note': '备注',
  'settings.perm.testTitle': '权限规则测试',
  'settings.perm.testPaths': '路径',
  'settings.perm.testRun': '检测',

  'settings.skill.name': '名称（建议仅大小写字母、数字、下划线、连字符）',
  'settings.skill.body': '技能内容（Markdown）',

  'settings.mcp.note': '连接外部 MCP Server；工具开关见「工具」页。',

  'settings.lab.cu.desc': '授予模型操作计算机的权限，请谨慎开启。',
  'settings.lab.img.desc': '压缩图片并转码为 JPEG。',
  'settings.lab.img.maxSide': '最长边像素（0 = 不限）',
  'settings.lab.img.note': '压缩截图并转码；仅建议在模型能力受限时开启，会降低识别准确度。',

  'settings.about.desc': '开源的本地 AI Coding Agent。',
  'settings.db.moveTitle': '迁移数据库',
  'settings.db.moveNote': '修改后需重启 KHarness。',
  'settings.factory.confirmLabel': '输入以下文本以确认',
};
