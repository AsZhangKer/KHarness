/**
 * 文案表 · 聊天页与内嵌浏览器。
 *
 * 写作口径（2026-12-10 用户要求）：
 *   · 去口语、去解释性长句，只留结论与必要参数；
 *   · 说明「为什么」的内容一律收进 hover（title），不占正文；
 *   · 回喂给模型的失败原因同样精简，但尺寸、倍数这类判断依据必须保留。
 * 术语：「内嵌浏览器」「面板」。
 */
export default {
  // 右栏 · 待注入提示词
  'chat.dock.insertEmpty1': '暂无，使用 ',
  'chat.dock.insertEmpty2': ' 插话',

  // 右栏 · 后台任务
  'chat.dock.bgEmpty': '暂无后台任务',
  'chat.dock.bgHidden': '另有 {n} 个任务属于其他会话（仍运行）',

  // 右栏 · 计划任务与子智能体
  'chat.dock.planEmpty': '暂无计划任务。',
  'chat.dock.agentEmpty': '暂无子智能体。启用位置：设置 → 工具 → 子智能体。',
  'chat.agent.steps': '查看步骤',
  'chat.agent.modalTitle': '子智能体 {name} · 执行步骤',
  'chat.agent.stepsEmpty': '无执行轨迹记录。',
  'chat.agent.stepsWaiting': '等待首步…',
  'chat.agent.stop': '停止',
  'chat.agent.stopAll': '全部停止',
  'chat.agent.stopAllConfirm': '停止本会话中运行中的 {n} 个子智能体？未完成的进度将丢失。',
  'chat.agent.close': '关闭',
  'chat.agent.conclusion': '交回的结论',
  'chat.agent.remove': '删除记录',
  'chat.agent.stQueued': '排队中',
  'chat.agent.stRunning': '运行中',
  'chat.agent.stDone': '已交回',
  'chat.agent.stFailed': '失败',
  'chat.agent.stKilled': '已停止',

  // 右栏 · 修改历史
  'chat.hist.review': '审阅',
  'chat.hist.modalTitle': '审阅 · {name}',
  'chat.hist.undo': '撤销这次改动',
  'chat.hist.undone': '已撤销',
  'chat.hist.undoConfirm': '将 {name} 恢复到本次改动之前？',
  'chat.hist.noDiff': '本次改动无逐行对照记录。',
  'chat.hist.diffRegion': '文件差异；行号为差异记录内的序号',
  'chat.hist.range': '第 {from}–{to} 行，共 {total} 行',
  'chat.hist.prev': '上一页',
  'chat.hist.next': '下一页',
  'chat.hist.copyPath': '复制路径',
  'chat.hist.pathCopied': '文件路径已复制',
  'chat.hist.copyFailed': '无法写入剪贴板',
  'chat.hist.undoWarn': '撤销将把 {name} 恢复至本次操作之前的状态，并覆盖此后对该目标所作的修改。',

  // 消息流 · 压缩卡
  'chat.msg.compressManual': '正在压缩上下文… {used}/{limit} tok（{pct}{src}）',
  'chat.msg.compressAuto': '上下文 {used}/{limit} tok（{pct}{src}）已达 {thr}% → 先压缩再回答',
  'chat.msg.compressAutoNoThr': '上下文 {used}/{limit} tok（{pct}{src}）已达压缩线 → 先压缩再回答',

  // 上下文弹窗
  'chat.ctx.compressHint': '达到自动压缩阈值时自动压缩；未单独设定窗口时使用默认窗口。',

  // 信息横条：正文只留指标名，口径进 hover
  'chat.meta.ttft': '上游首字延迟',
  'chat.meta.ttft.note': '请求发出到上游首字节；回合结束后取服务端实测值。',
  'chat.meta.speed': '近 2 秒平均速率',
  'chat.meta.speed.note': '运行中每 0.2 秒刷新；回合结束后改为整回合平均（不含工具执行时间）。',

  // 内嵌浏览器 · 就位检查（部分会回喂给模型，判断依据不得删）
  'chat.browser.viewportBad': '视口未就绪（视图 {iw}×{ih}，应为 {w}×{h}{zoom}）',
  'chat.browser.zoom': '，界面缩放 {z}×',
  'chat.browser.hidden': '视图隐藏（尺寸 {w}×{h}，面板 {pw}×{ph}）',
  'chat.browser.noHole': '浏览器栏无可显示区域（{w}×{h}），动作未执行',
  'chat.browser.notReady': '视图或视口未就绪',
  'chat.browser.initFail': '内嵌浏览器初始化失败：{why}，动作未执行',
};
