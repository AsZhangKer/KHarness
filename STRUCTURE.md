# KHarness 源码结构

本文件说明主要目录、运行链路和修改后的生效方式。功能用法见 [README.md](README.md)，工具调用约定见 [TOOLS-CALLING.md](TOOLS-CALLING.md)。

## 总览

| 层 | 目录 | 入口 | 修改后生效方式 |
| --- | --- | --- | --- |
| 后端 | `server/` | `server/index.js`，Express 服务，默认仅监听 `127.0.0.1` | 重启后端进程 |
| 前端 | `client/` | `client/src/main.js` → `App.vue` → `layouts/AppShell.vue` | 执行 `npm run build`，刷新界面 |
| 桌面外壳 | `desktop/` | `desktop/main.js`，Electron 主进程与 preload | 重启外壳；打包版本需重新生成 asar |
| 打包 | `desktop/pack-prep.js`、`installer/KHarness.iss` | 构建目录与 Inno Setup 安装脚本 | 重新打包 |
| 数据 | `KH_DATA_DIR` 或桌面版 `%APPDATA%\KHarness` | `server/database.js`、`kh.db` | 不进入仓库和安装包 |

服务端路由挂载在 `/api/ai`、`/api/settings` 等路径下。`/api/ai/remote`、`/api/ai/terminal`、`/api/ai/computer` 等更具体的前缀必须先于 `/api/ai` 注册。生产模式由 Express 提供 `client/dist` 静态文件。前端请求封装位于 `client/src/api/index.js`。

## 后端 `server/`

- `routes/ai.js`：主对话接口、模型与提供商、SSE 事件、Agent 工具循环、压缩、用量、数据库导入导出和若干管理接口。
- `routes/settings.js`：设置读写。`SETTING_KEYS` 校验每个可写键，新增设置项时同时更新 `server/data/defaults.js` 与前端 `client/src/stores/prefs.js` 的键映射。
- `routes/computer.js`：Computer Use 状态、授权、急停和快捷键管理。
- `routes/remote.js`、`routes/terminal.js`：SSH 主机与终端会话。
- `database.js`：建表、迁移和 SQLite 连接。
- `utils/toolgate.js`：扩展工具的注册与开关层。`apitools.js` 注册外部接口工具，`extools.js` 注册后台任务、长期记忆和 `ask_user`。工具参数 schema 集中在 `utils/schemas.js`。
- `utils/cuse.js`、`utils/cudaemon.ps1`：Computer Use 工具定义、Windows 守护进程和输入控制。PowerShell 文件需保持 ASCII。
- `utils/protocols.js`：OpenAI、Anthropic 和自定义协议的请求与响应转换。
- `utils/chat-history.js`、`utils/ctxparts.js`、`utils/thinking.js`、`utils/stallwatch.js`：上下文历史、用量拆分、思考内容处理和重复输出检测。
- `utils/agentsmd.js`：读取、合并与写入 AGENTS.md / AGENT.md，处理占位符和 200KB 限制。
- `utils/permissions.js`、`utils/privatepaths.js`：审批规则匹配和私有数据隔离。修改工具访问范围时先检查这两处。
- `utils/netclient.js`、`utils/proxy.js`、`utils/system-proxy.js`：undici 连接池、提供商代理、全局 HTTP(S) 代理和上游超时策略。
- `utils/subagent.js`、`utils/sidebar.js`、`utils/scheduler.js`、`utils/scheduled-store.js`：子智能体、侧栏提问和定时任务。
- `utils/inapp.js` 与 `desktop/browser-*`：内嵌浏览器的动作队列、视口计算、离屏 guest 与输入映射。
- `utils/term.js`、`utils/remote.js`、`utils/remoteexec.js`、`utils/shellprobe.js`、`utils/shellcmd.js`：终端、SSH 通道、远程执行和 Shell 解析。
- `utils/undo.js`、`utils/recycle.js`、`utils/trash.js`、`utils/dbio.js`、`utils/sqlitefile.js`：文件撤销、回收站、数据库导出与导入。
- `utils/logbus.js`、`utils/debug-session.js`、`utils/respond.js`：调试日志、临时调试会话和统一响应格式。

## 前端 `client/src/`

- `main.js`、`App.vue`、`layouts/AppShell.vue`：启动流程、路由外壳和左侧主导航。
- `features/chat/`：主聊天页、输入框、侧栏、右栏、消息渲染、历史审阅、Computer Use、终端抽屉、内嵌浏览器和悬浮助手。状态与 SSE 处理集中在 `chatStore.js` 和 `chatStream.js`。
- `features/settings/`：设置页和分区组件，包含安全、技能、工具、MCP、材质与收录弹窗。
- `features/models/`、`features/relay/`：模型选择、提供商与模型管理、API 中转。
- `features/control/`、`features/usage/`、`features/scheduled/`、`features/trace/`：控制台、用量、定时任务和轨迹页面。
- `stores/`：`prefs.js` 保存服务端界面偏好，`theme.js` 管理主题与实验室主题开关，其余 store 管理提示、确认框、回收站、调试日志和运行计数。
- `ui/`：共用控件与组合式函数，包括 `KModal`、`KTabs`、`KDropdown`、`KInput`、`KButton`、`UiToasts`、`WindowBar`、`useBarOverflow` 和 `useSlidingPill`。
- `utils/`：文案、格式化、Markdown、错误报告、剪贴板、输入法、提示音和浏览器交互辅助函数。
- `copy/`：界面文案表。设置页、聊天页和通用文案按模块存放在 `copy/*.js`，通过 `txt(key, params)` 读取。
- `styles/`：设计令牌、主题、材质、动画、代码高亮和选中文本策略。主题覆盖通过 `html[data-theme]` 生效。

设置页偏好修改链路：界面调用 `uiPrefs.save`，字段名经 `FIELD_TO_KEY` 映射为设置键，后端写入 `settings` 表。新增偏好时需同步更新前端映射、后端白名单和默认值。界面偏好不直接写入 localStorage，避免端口变化导致设置丢失。

## 桌面外壳 `desktop/`

- `main.js`：创建窗口、选择端口、启动和关闭后端、托盘、菜单、窗口快捷键、截图与 IPC 分发。
- `preload.js`：通过 `contextBridge` 暴露 `window.khDesktop`，只开放受控 IPC。新增能力时在主进程校验发送窗口和方法白名单。
- `browser-viewport.js`、`browser-guest.js`：计算内嵌浏览器视口，创建离屏 guest，处理缩放与用户输入锁。
- `floating-assistant.js`、`floating-bounds.js`、`floating-preload.js`：悬浮窗和悬浮球的窗口、尺寸、拖动、缩放及受限 preload。
- `server-shutdown.js`、`winplace.js`、`window-recovery.js`、`window-material.js`、`tray.js`：后端回收、窗口位置恢复、材质与托盘。
- `pack-prep.js`、`make-icon.ps1`：打包前准备资源和图标。

## 验证与打包

```bash
npm test
npm run build
node desktop/pack-prep.js
npx electron-builder --win dir --x64 -c.directories.output=release-new
```

使用 Inno Setup 6 编译 `installer/KHarness.iss` 生成安装包。打包准备会检查输出目录，阻止数据库、`.env`、日志和用户技能目录进入安装包。测试使用独立 `KH_DATA_DIR`、`KH_STATIC_DIR` 和端口，并在启动前移除继承的 KHarness 环境变量，避免读写正在使用的数据。
