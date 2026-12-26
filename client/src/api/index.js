import axios from 'axios';
import { toastErr } from '../utils/errText';

// 客户端自报家门：服务端靠这个头判断广播帧是谁发起的，自己发起的要跳过（否则同一轮
// 会被本地 SSE 和全局事件流各渲染一遍 —— 界面里叠出好几份一模一样的 AI 回复）
const http = axios.create({
  baseURL: '/api',
  timeout: 30000,
  headers: { 'X-KH-Client': 'desktop' },
});

http.interceptors.response.use(
  (res) => res.data,
  (err) => {
    // 自己取消的请求不算失败：长轮询（Computer Use 的 /events）在组件卸载时会 abort 在途请求，
    // 那本来就是要它停，报一条「请求失败」的红 toast 只会让人以为引擎出了事
    if (axios.isCancel?.(err) || err?.code === 'ERR_CANCELED') return Promise.reject(err);
    // silent：后台轮询（每 3 秒一次那种）自己会把原因显示在面板里，不该每次都刷一条 toast
    if (err?.config?.silent) return Promise.reject(err);
    // 概括进 toast，全量报告（含请求、状态、异常链、最近日志）挂在 toast 上供点击复制；
    // 有地方的界面自己取 errFull() 显示
    const cfg = err?.config || {};
    const request = `${(cfg.method || 'GET').toUpperCase()} ${cfg.url || ''}`.trim();
    toastErr(err, '请求失败', 3500, {
      request,
      status: err?.response?.status,
      code: err?.response?.data?.code,
    });
    return Promise.reject(err);
  }
);

function pick(res) {
  // 统一 { code, data } 信封
  return res && typeof res === 'object' && 'data' in res ? res.data : res;
}

export const aiApi = {
  activeTurns: () => http.get('/ai/active-turns').then(pick),
  // status / providers / models
  getStatus: () => http.get('/ai/status').then(pick),
  getProviders: () => http.get('/ai/providers').then(pick),
  createProvider: (b) => http.post('/ai/providers', b).then(pick),
  updateProvider: (id, b) => http.put(`/ai/providers/${id}`, b).then(pick),
  deleteProvider: (id) => http.delete(`/ai/providers/${id}`).then(pick),
  duplicateProvider: (id) => http.post(`/ai/providers/${id}/duplicate`).then(pick),
  getRemoteModels: (id) => http.get(`/ai/providers/${id}/remote-models`).then(pick),
  pingProviders: (timeout) =>
    http.post('/ai/providers/ping', timeout ? { timeout } : {}, { timeout: 30000 }).then(pick),
  getModels: () => http.get('/ai/models').then(pick),
  createModel: (b) => http.post('/ai/models', b).then(pick),
  batchCreateModels: (b) => http.post('/ai/models/batch', b).then(pick),
  updateModel: (id, b) => http.put(`/ai/models/${id}`, b).then(pick),
  deleteModel: (id) => http.delete(`/ai/models/${id}`).then(pick),
  batchDeleteModels: (ids) => http.post('/ai/models/batch-delete', { ids }).then(pick),
  toggleModelDisabled: (id, disabled) =>
    http.patch(`/ai/models/${id}/disabled`, { disabled }).then(pick),
  setModelToolStyle: (id, tool_style, reset_thinking) =>
    http.patch(`/ai/models/${id}/tool-style`, { tool_style, reset_thinking }).then(pick),
  batchModelToolStyle: (b) => http.post('/ai/models/batch-tool-style', b).then(pick),
  testAll: () => http.post('/ai/test', {}, { timeout: 600000 }).then(pick),
  testOne: (model_id) => http.post('/ai/test', { model_id }, { timeout: 120000 }).then(pick),
  testMany: (model_ids) => http.post('/ai/test', { model_ids }, { timeout: 600000 }).then(pick),

  // projects / chats
  getProjects: () => http.get('/ai/projects').then(pick),
  createProject: (b) => http.post('/ai/projects', b).then(pick),
  updateProject: (id, b) => http.put(`/ai/projects/${id}`, b).then(pick),
  pinProject: (id, pinned) => http.post(`/ai/projects/${id}/pin`, { pinned }).then(pick),
  deleteProject: (id, confirm) =>
    http.delete(`/ai/projects/${id}`, { params: confirm ? { confirm: 1 } : {} }).then(pick),
  reorderProjects: (ids) => http.post('/ai/projects/reorder', { ids }).then(pick),
  getChats: (params) => http.get('/ai/chats', { params }).then(pick),
  createChat: (b) => http.post('/ai/chats', b).then(pick),
  branchChat: (id) => http.post(`/ai/chats/${id}/branch`).then(pick),
  // opts 透传查询参数：手机端跑的那一轮电脑端看不到，靠定时的轻量探测（limit=3）发现变化
  getChat: (id, opts) => http.get(`/ai/chats/${id}`, opts ? { params: opts } : {}).then(pick),
  // 快速定位条用：整条会话的轻量轮次索引（只有 id + 问题/回答短片段），不把全部历史消息拉进界面
  getChatTurns: (id) => http.get(`/ai/chats/${id}/turns`, { silent: true, timeout: 20000 }).then(pick),
  // 聊天页 Ctrl+F 历史搜索：跨全部会话搜正文，返回带上下文的短片段
  searchMessages: (q, opts) => http.get('/ai/search/messages', { params: { q, ...(opts || {}) }, silent: true, timeout: 15000 }).then(pick),
  // 只要会话那一小份配置（模型/开关/审批/思考/工作目录）：切回一条正在生成的会话时用，
  // 别把整段消息拖过来。silent：老后端没这条路由，404 不该弹红条。
  getChatSettings: (id, opts) => http.get(`/ai/chats/${id}/settings`, { silent: true, params: opts }).then(pick),
  getChatContextUsage: (id, signal) => http.get(`/ai/chats/${id}/context-usage`, { silent: true, signal, timeout: 10000 }).then(pick),
  deleteChat: (id) => http.delete(`/ai/chats/${id}`).then(pick),
  // 回收站（会话 / 项目快照）
  trashList: () => http.get('/ai/trash').then(pick),
  trashRestore: (id) => http.post(`/ai/trash/${id}/restore`, {}).then(pick),
  trashRemove: (id) => http.delete(`/ai/trash/${id}`).then(pick),
  trashClear: () => http.delete('/ai/trash').then(pick),
  updateChatSettings: (id, b) => http.patch(`/ai/chats/${id}/settings`, b).then(pick),
  reorderChats: (ids) => http.post('/ai/chats/reorder', { ids }).then(pick),
  fetchMaxContext: (id) => http.post(`/ai/chats/${id}/fetch-max-context`, {}, { timeout: 15000 }).then(pick),

  // 远程主机（SSH/SFTP）：列表不回显密钥，编辑时 secret/private_key 留空 = 不改
  getRemoteHosts: () => http.get('/ai/remote/hosts').then(pick),
  createRemoteHost: (b) => http.post('/ai/remote/hosts', b).then(pick),
  updateRemoteHost: (id, b) => http.put(`/ai/remote/hosts/${id}`, b).then(pick),
  // 有下属项目/会话时后端回 409，confirm=1 才级联删
  deleteRemoteHost: (id, confirm) =>
    http.delete(`/ai/remote/hosts/${id}`, { params: confirm ? { confirm: 1 } : {} }).then(pick),
  reorderRemoteHosts: (ids) => http.post('/ai/remote/hosts/reorder', { ids }).then(pick),
  testRemoteHost: (id) => http.post(`/ai/remote/hosts/${id}/test`, {}, { timeout: 40000 }).then(pick),
  remoteExec: (id, b) => http.post(`/ai/remote/hosts/${id}/exec`, b, { timeout: 620000 }).then(pick),
  remoteList: (id, path) => http.get(`/ai/remote/hosts/${id}/files`, { params: { path } }).then(pick),
  remoteRead: (id, path) => http.get(`/ai/remote/hosts/${id}/file`, { params: { path }, timeout: 60000 }).then(pick),
  remoteReadB64: (id, path) => http.get(`/ai/remote/hosts/${id}/file`, { params: { path, enc: 'b64' }, timeout: 60000 }).then(pick),
  remoteWrite: (id, b) => http.post(`/ai/remote/hosts/${id}/file`, b, { timeout: 60000 }).then(pick),
  remoteMkdir: (id, b) => http.post(`/ai/remote/hosts/${id}/mkdir`, b).then(pick),
  remoteRename: (id, b) => http.post(`/ai/remote/hosts/${id}/rename`, b).then(pick),
  remoteDelete: (id, b) => http.post(`/ai/remote/hosts/${id}/delete`, b, { timeout: 60000 }).then(pick),

  // 终端抽屉（输出走 EventSource，这里只有控制面）
  termOptions: () => http.get('/ai/term/options').then(pick),
  termFonts: () => http.get('/ai/term/fonts').then(pick),
  termCustom: (terminals) => http.post('/ai/term/custom', { terminals }).then(pick),
  termTitle: (id, title) => http.post(`/ai/term/${id}/title`, { title }).then(pick),
  termDump: (id) => http.get(`/ai/term/${id}/dump`).then(pick),
  termArchive: (id) => http.post(`/ai/term/${id}/archive`, {}).then(pick),
  termList: () => http.get('/ai/term').then(pick),
  termOpen: (b) => http.post('/ai/term/open', b, { timeout: 60000 }).then(pick),
  termInput: (id, b, options) => http.post(`/ai/term/${id}/input`, b, options),
  termResize: (id, b) => http.post(`/ai/term/${id}/resize`, b),
  termClose: (id) => http.post(`/ai/term/${id}/close`, {}),

  // agent
  getAgentInfo: () => http.get('/ai/agent/info').then(pick),
  setCwd: (path, chat_id, base) => http.post('/ai/chat/cwd', { path, chat_id, base }).then(pick),
  // @文件提及的候选：本地列 fs、远程列 SFTP，只列一层（输入框补全用）
  fsLs: (params, { silent = false } = {}) => http.get('/ai/fs/ls', { params, timeout: 15000, silent }).then(pick),
  mentionTools: (plan) => http.get('/ai/mentions/tools', { params: { plan: plan ? '1' : '0' }, silent: true }).then(pick),
  mentionSessions: (params) => http.get('/ai/mentions/sessions', { params, silent: true, timeout: 5000 }).then(pick),
  // silent：审批/回答点下去却撞上 404（已超时）时，store 自己会说一句「已超时」，
  // 不该每次都甩一版含堆栈和台账的全量报错窗（他报的那串 404 就是这么来的）
  approve: (b, silent) => http.post('/ai/chat/approve', b, { timeout: 60000, silent: !!silent }).then(pick),
  answerQuestion: (b, silent) => http.post('/ai/chat/answer', b, { timeout: 30000, silent: !!silent }).then(pick),
  toolTimeout: (chat_id) => http.post('/ai/chat/tool-timeout', { chat_id }, { timeout: 30000 }).then(pick),
  // 手动压缩不在这里：它改成 SSE 了（chatStream.openPressStream），普通请求看不到进度
  // 取消压缩：只中止摘要那一发上游请求（不打断整回合的流），历史原样保留
  cancelPress: (b) => http.post('/ai/chat/press/cancel', b, { timeout: 15000 }).then(pick),
  setContext: (b) => http.post('/ai/chat/context', b, { timeout: 120000 }).then(pick),
  // 上下文体检 / 修复（用户手动触发；体检只读，修复要二次确认）
  contextHealth: (chat_id) => http.get('/ai/chat/context/health', { params: { chat_id } }).then(pick),
  // 上下文用量环点开后的分项占比（用户/AI/工具/子智能体/系统）
  contextBreakdown: (chat_id) => http.get('/ai/chat/context/breakdown', { params: { chat_id } }).then(pick),
  contextRepair: (b) => http.post('/ai/chat/context/repair', b, { timeout: 30000 }).then(pick),
  systemNotify: (b) => http.post('/ai/notify', b, { timeout: 25000 }).then(pick),
  retractChat: (b) => http.post('/ai/chat/retract', b, { timeout: 60000 }).then(pick),
  uploadChatFile: (formData) =>
    http.post('/ai/chat/upload', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
      timeout: 60000,
    }).then(pick),

  // approval mode
  getApprovalMode: () => http.get('/ai/approval-mode').then(pick),
  setApprovalMode: (mode) => http.put('/ai/approval-mode', { mode }).then(pick),
  overrideApprovalMode: (mode, chat_id) =>
    http.post('/ai/approval-mode/override', { mode, chat_id }).then(pick),

  // undo
  undo: (op_id, chat_id, message_id) =>
    http.post('/ai/undo', { op_id, chat_id, message_id }, { timeout: 30000 }).then(pick),
  undoStatus: (opId) => http.get(`/ai/undo/${encodeURIComponent(opId)}`).then(pick),
  // 从此回退：这条消息之后所有文件改动一次性退回原样（消息不删）。几十上百个快照要还原，超时给足
  undoFromMessage: (b) => http.post('/ai/undo/from-message', b, { timeout: 180000 }).then(pick),

  // 上下文导入 / 导出（导入的正文可能几 MB，超时放宽）
  // importContext 不走 pick：要把服务端「原模型不在本机，已改用 X」这类 message 带回去
  exportContext: (chat_id, raw = false, shareOnly = false) =>
    http.get(`/ai/chats/${chat_id}/context`, { params: shareOnly ? { scope: 'share' } : raw ? { raw: 1 } : {}, timeout: 60000 }).then(pick),
  importContext: (payload) =>
    http.post('/ai/chats/import', payload, { timeout: 120000 }),

  // permissions
  getPermissions: () => http.get('/ai/permissions').then(pick),
  createPermission: (b) => http.post('/ai/permissions', b).then(pick),
  updatePermission: (id, b) => http.put(`/ai/permissions/${id}`, b).then(pick),
  deletePermission: (id) => http.delete(`/ai/permissions/${id}`).then(pick),
  testPermission: (b) => http.post('/ai/permissions/test', b).then(pick),

  // tools
  getApiTools: () => http.get('/ai/tools').then(pick),
  updateApiTool: (name, b) => http.put(`/ai/tools/${encodeURIComponent(name)}`, b).then(pick),
  testApiTool: (name, args) =>
    http.post(`/ai/tools/${encodeURIComponent(name)}/test`, { args }, { timeout: 180000 }).then(pick),
  /** 整组开关：一个套装十几个工具，逐个点不叫功能 */
  bulkTools: (names, enabled) => http.post('/ai/tools/bulk', { names, enabled }).then(pick),

  // 整库导出 / 导入（导入只是暂存，重启才应用）
  getDatabase: (params) => http.get('/ai/database', { params }).then(pick),
  importDatabase: (file) => http.post('/ai/database/import', file, {
    headers: { 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(file.name || 'import.db') },
    timeout: 600000,
    maxBodyLength: Infinity,
    maxContentLength: Infinity,
  }).then((r) => r.data),
  cancelDatabaseImport: () => http.post('/ai/database/import/cancel').then(pick),

  // 内置浏览器：动作由服务端排队、桌面窗口长轮询取走执行
  // silent + 90s：服务端只挂 25s 就回 null，正常永远撞不到超时；撞到的时候基本都是
  // 主进程忙到事件循环转不动（截图、大 JSON），这属于「窗口下一轮还会再来取」，
  // 不该刷一条红色报错弹窗（他真机就被这条假报错弹过一次）。
  browserPoll: (signal) => http.get('/ai/browser/poll', { signal, timeout: 30000, silent: true }).then(pick),
  browserReport: (b) => http.post('/ai/browser/report', b, { timeout: 1500, silent: true }).then(pick),
  browserStatus: () => http.get('/ai/browser/status').then(pick),

  // 侧栏提问：只读旁路助手，线程与消息在服务端落库（流式走 chatStream 的 openSidebarStream）
  sidebarThreads: () => http.get('/ai/sidebar/threads').then(pick),
  sidebarThread: (id) => http.get('/ai/sidebar/thread', { params: { id } }).then(pick),
  createSidebarThread: (b) => http.post('/ai/sidebar/thread', b).then(pick),
  renameSidebarThread: (id, title) => http.post('/ai/sidebar/thread/rename', { id, title }).then(pick),
  deleteSidebarThread: (id) => http.post('/ai/sidebar/thread/delete', { id }).then(pick),

  // MCP 服务器（外部能力接入；发现出来的工具走上面同一套 tools 开关与试跑）
  // 老消息的轨迹在打开会话时是折叠的（省响应体积），点「加载轨迹」时单独取
  getMsgSteps: (id, mid) => http.get(`/ai/chats/${id}/messages/${mid}/steps`).then(pick),
  getMcpServers: () => http.get('/ai/mcp/servers').then(pick),
  createMcpServer: (b) => http.post('/ai/mcp/servers', b).then((r) => r.data),
  // 粘贴 JSON 一次导入多个（支持 "mcpServers" 包装与同名更新）
  importMcpServers: (json) => http.post('/ai/mcp/servers/import', { json }).then((r) => r.data),
  updateMcpServer: (id, b) => http.put(`/ai/mcp/servers/${id}`, b).then((r) => r.data),
  deleteMcpServer: (id) => http.delete(`/ai/mcp/servers/${id}`).then(pick),
  reconnectMcpServer: (id) => http.post(`/ai/mcp/servers/${id}/reconnect`).then((r) => r.data),

  // insert / skills
  getInsert: (chatId) => http.get(`/ai/chats/${chatId}/insert`).then(pick),
  addInsert: (chatId, text) => http.post(`/ai/chats/${chatId}/insert`, { text }).then(pick),
  setInserts: (chatId, items) => http.put(`/ai/chats/${chatId}/insert`, { items }).then(pick),
  clearInsert: (chatId) => http.delete(`/ai/chats/${chatId}/insert`).then(pick),
  removeInsert: (chatId, index) => http.delete(`/ai/chats/${chatId}/insert/${index}`).then(pick),
  interject: (chatId, text) => http.post(`/ai/chats/${chatId}/interject`, { text }).then(pick),
  getChatSkills: (chatId, params) => http.get(`/ai/chats/${chatId}/skills`, { params }).then(pick),
  setChatSkills: (chatId, loaded) => http.put(`/ai/chats/${chatId}/skills`, { loaded }).then(pick),
  unloadChatSkill: (chatId, name) => http.post(`/ai/chats/${chatId}/skills/unload`, { name }).then(pick),
  getSkills: () => http.get('/ai/skills').then(pick),
  importSkill: (b) => http.post('/ai/skills', b).then(pick),
  deleteSkill: (name) => http.delete(`/ai/skills/${encodeURIComponent(name)}`).then(pick),
  getSkillRecycle: () => http.get('/ai/skills/recycle').then(pick),
  getSkillHistory: (name) => http.get(`/ai/skills/${encodeURIComponent(name)}/history`).then(pick),
  rollbackSkill: (name, revision_id) => http.post(`/ai/skills/${encodeURIComponent(name)}/rollback`, { revision_id }).then(pick),

  // tasks / usage / trace / secrets / shell
  getTasks: (chat_id) => http.get('/ai/tasks', { params: { chat_id } }).then(pick),
  getUsage: (days) => http.get('/ai/usage/summary', { params: { days }, timeout: 30000 }).then(pick),
  searchTrace: (params) => http.get('/ai/trace/search', { params, timeout: 30000 }).then(pick),
  getSecrets: () => http.get('/ai/secrets').then(pick),
  createSecret: (b) => http.post('/ai/secrets', b).then(pick),
  deleteSecret: (id) => http.delete(`/ai/secrets/${id}`).then(pick),
  getShell: () => http.get('/ai/shell').then(pick),
  setShell: (shell, custom = false) => http.put('/ai/shell', { shell, custom }).then(pick),
  checkAgentsMd: (params) => http.get('/ai/agents-md', { params }).then(pick),
  // 编辑提示词文件：只认 scope=global 或 project_id（目录由服务端从库里取，前端不能指路径）
  agentsFile: (params) => http.get('/ai/agents-file', { params, timeout: 20000 }).then(pick),
  saveAgentsFile: (b) => http.put('/ai/agents-file', b, { timeout: 25000 }).then(pick),
  // 小鲸鱼挂件：配置存在 settings.whale_widget 里，挂件自己的菜单与设置页共用一份
  whaleConfig: () => http.get('/ai/whale/config').then(pick),
  saveWhaleConfig: (b) => http.put('/ai/whale/config', b).then(pick),
  gitStatus: (b) => http.post('/ai/git/status', b || {}, { timeout: 15000 }).then(pick),
  gitCheckout: (b) => http.post('/ai/git/checkout', b, { timeout: 15000 }).then(pick),
  gitCommit: (b) => http.post('/ai/git/commit', b, { timeout: 30000 }).then(pick),
  gitPush: (b) => http.post('/ai/git/push', b, { timeout: 60000 }).then(pick),
  gitPull: (b) => http.post('/ai/git/pull', b || {}, { timeout: 60000 }).then(pick),
  gitChanges: (b) => http.post('/ai/git/changes', b || {}, { timeout: 25000 }).then(pick),
  revealPath: (path) => http.post('/ai/reveal', { path }, { timeout: 10000 }).then(pick),
  // 后台任务（右栏「后台」页）：带 chat_id 才只列本会话自己起的（别的会话起的任务看不见也杀不掉）
  getBackground: (chat_id) => http.get('/ai/background', { params: chat_id ? { chat_id } : {}, timeout: 10000 }).then(pick),
  killBackground: (id, chat_id) => http.post('/ai/background/kill', { id, chat_id }, { timeout: 15000 }).then(pick),

  // 子智能体
  getSubagents: (chat_id) => http.get('/ai/subagents', { params: chat_id ? { chat_id } : {}, timeout: 10000 }).then(pick),
  getSubagent: (id) => http.get(`/ai/subagents/${encodeURIComponent(id)}`, { timeout: 10000 }).then(pick),
  // 没有「人工派发」那一颗：侧栏的手动下发已撤掉（第七十六轮），派活是 AI 的 agent_run 工具的事。
  // chat_id 决定归属：别的会话派出去的分身停不了、也删不了（与后台任务同一口径）
  killSubagent: (agent_id, chat_id) => http.post('/ai/subagents/kill', { agent_id, chat_id }, { timeout: 15000 }),
  killSubagentsByChat: (chat_id) => http.post('/ai/subagents/kill-chat', { chat_id }, { timeout: 15000, silent: true }),
  // 真正把这轮停掉（服务端 liveTurn.abort）。只靠前端 abort SSE 不够：
  // 服务端在工具执行 / 等审批时不读 response，close 事件迟迟不来，那一轮就继续跑完 ——
  // 他报的「点了停止还在出字、而且停不下来」就是这条。
  stopChat: (chat_id) => http.post('/ai/chat/stop', { chat_id }, { timeout: 10000, silent: true }),
  deleteSubagent: (agent_id, chat_id) => http.post('/ai/subagents/delete', { agent_id, chat_id }, { timeout: 15000 }),

  /* Computer Use（设置 → 实验室功能 → Computer Use）：总开关只在这里，工具页那组已被后端隐藏。
     响应统一 { code, message, data }，pick 之后就是 data。
     enabled 打开时后端自己拉起坐标引擎、探测 netwright、预置黑名单，前端不用管。 */
  // silent：右栏面板是 3 秒一轮的轮询，后端没起来时该在面板里说，而不是每三秒刷一条 toast
  computerState: (chat_id, silent) => http.get('/ai/computer/state', { params: chat_id ? { chat_id } : {}, timeout: 10000, silent: !!silent }).then(pick),
  computerSetEnabled: (enabled) => http.post('/ai/computer/enabled', { enabled }, { timeout: 20000 }).then(pick),
  computerSetOpenAll: (enabled) => http.post('/ai/computer/open-all', { enabled }).then(pick),
  computerAckOpenAll: () => http.post('/ai/computer/open-all/ack', {}).then(pick),
  computerSetEngine: (engine) => http.post('/ai/computer/engine', { engine }).then(pick),
  // spec 传空串 = 取消快捷键（服务端就认这一个写法）
  computerSetHotkey: (spec) => http.post('/ai/computer/hotkey', { spec }, { timeout: 20000 }).then(pick),
  computerEmergencyStop: (reason) => http.post('/ai/computer/emergency-stop', { reason: reason || 'manual' }).then(pick),
  computerGrant: (b) => http.post('/ai/computer/grant', b).then(pick),
  computerRevokeGrant: (id) => http.post('/ai/computer/grant/revoke', { id }).then(pick),
  // 探测 netwright 是异步的：这里只回「detecting」，界面隔 1.5~2 秒再读 computerState()
  computerDetect: () => http.post('/ai/computer/detect', {}).then(pick),
  // cmd 只允许 displays|windows|foreground|cursor_pos|ping|hotkey_state；服务端等守护进程回话最多 15 秒
  computerProbe: (cmd) => http.post('/ai/computer/probe', { cmd }, { timeout: 20000 }).then(pick),
  // 长轮询（服务端最多挂 20 秒）：快捷键急停在别处按的，也靠这一条立刻反映到界面
  computerEvents: (since, signal) => http.get('/ai/computer/events', { params: { since: since || 0 }, timeout: 30000, signal, silent: true }).then(pick),

  // API 中转
  relayStatus: () => http.get('/relay/status').then(pick),
  relaySetEnabled: (enabled) => http.post('/relay/enabled', { enabled }).then(pick),
  relaySetPort: (port) => http.post('/relay/port', { port }).then(pick),
  relaySetKey: (api_key) => http.post('/relay/api-key', { api_key }).then(pick),
  relayGenerateKey: () => http.post('/relay/api-key', { generate: true }).then(pick),
  relayList: () => http.get('/relay/relays').then(pick),
  relayCreate: (b) => http.post('/relay/relays', b).then(pick),
  relayUpdate: (id, b) => http.put(`/relay/relays/${id}`, b).then(pick),
  relayDelete: (id) => http.delete(`/relay/relays/${id}`).then(pick),
  relayMerge: (ids) => http.post('/relay/relays/merge', { ids }).then(pick),

  // 定时任务
  scheduledList: () => http.get('/scheduled/tasks').then(pick),
  scheduledChatOptions: () => http.get('/scheduled/chat-options').then(pick),
  scheduledCreate: (b) => http.post('/scheduled/tasks', b).then(pick),
  scheduledUpdate: (id, b) => http.put(`/scheduled/tasks/${id}`, b).then(pick),
  scheduledDelete: (id) => http.delete(`/scheduled/tasks/${id}`).then(pick),
  scheduledRun: (id) => http.post(`/scheduled/tasks/${id}/run`, {}, { timeout: 1800000 }).then(pick),

  // 调试（默认关闭，连点版本号五次临时放行）：日志快照与清空；实时流走 EventSource，不经这里
  debugLogs: (n = 500) => http.get('/debug/logs', { params: { n }, timeout: 10000, silent: true }).then(pick),
  debugLogsClear: () => http.delete('/debug/logs', { silent: true }).then(pick),
};

export const settingsApi = {
  getAll: () => http.get('/settings').then(pick),
  update: (b) => http.put('/settings', b).then(pick),
  appInfo: () => http.get('/settings/app-info').then(pick),
  debugUnlock: () => http.post('/settings/debug/unlock', {}, { silent: true }).then(pick),
  lanbridge: () => http.get('/settings/lanbridge').then(pick),
  lanbridgePair: (id, accept) => http.post('/settings/lanbridge/pairing', { id, accept: !!accept }).then(pick),
};

export const voiceApi = {
  getModels: () => http.get('/voice/models').then(pick),
  createModel: (b) => http.post('/voice/models', b).then(pick),
  updateModel: (id, b) => http.put(`/voice/models/${id}`, b).then(pick),
  deleteModel: (id) => http.delete(`/voice/models/${id}`).then(pick),
  setDefault: (id) => http.post(`/voice/models/${id}/default`, {}).then(pick),
  testModel: (id) => http.post(`/voice/models/${id}/test`, {}, { timeout: 70000 }).then(pick),
  transcribe: (form) => http.post('/voice/transcribe', form, { timeout: 200000, silent: true }).then(pick),
};

export default { aiApi, settingsApi, voiceApi };
