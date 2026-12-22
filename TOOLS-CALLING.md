# 工具调用说明

本文说明 KHarness 的 Agent 工具调用方式、内置工具和扩展工具开关。工具名与参数以 `server/utils/schemas.js` 和各注册模块为准。

## 调用通道

KHarness 支持原生函数调用和文本 JSON 协议两种通道，由请求格式和模型配置决定。宿主收到调用后校验工具名、解析参数、执行工具，再把结果作为新消息回传给模型。

原生通道下，请求携带 `tools`，模型返回 `tool_calls`。文本协议下，请求不携带 `tools`，模型输出下列 JSON 调用，宿主提取并执行：

```json
{
  "tool": "run_command",
  "arguments": {
    "command": "git status --short"
  }
}
```

宿主依次检查工具是否已启用、参数是否符合 schema、当前审批策略是否允许执行，然后运行工具并回传结果。模型用 Markdown 代码块模拟调用时，宿主把它当作普通文本，不会执行。

## 内置工具

| 工具 | 主要参数 | 用途 |
| --- | --- | --- |
| `run_command` | `command`、`cwd` | 在前台执行 shell 命令。超时后终止进程树并回传已收集的输出，时长由 `cmd_timeout_seconds` 控制，0 表示不限 |
| `read_file` | `path`、`offset`、`limit` | 读取文本文件，自动识别 UTF-8 和 GBK |
| `write_file` | `path`、`content` | 整体写入，用于新建文件或完整重写 |
| `edit_file` | `path`、`old_text`、`new_text` | 替换唯一匹配的文本，修改已有文件时优先使用 |
| `list_dir` | `path` | 列出目录内容 |
| `glob` | `pattern`、`path` | 按通配符递归查找文件并返回路径 |
| `grep` | `pattern`、`path`、`include` | 按正则表达式搜索文本，返回文件、行号和匹配行 |
| `web_fetch` | `url`、`offset`、`limit` | 抓取网页或接口并转为文本，长内容分页返回 |
| `load_skill` | `name`、`file` | 加载技能说明和技能目录内的资源 |
| `use_skill` | `name`、`file` | 使用技能，行为与加载说明一致 |
| `create_dir` | `path` | 创建目录 |
| `rename_file` | `path`、`new_path` | 重命名或移动文件 |
| `delete_file` | `path` | 删除文件。严格模式下移入回收站，其他模式保留快照 |
| `delete_dir` | `path` | 删除目录。先创建快照，超出容量限制时拒绝执行 |
| `scheduled_task` | `action` 等 | 管理定时任务，支持列出、查看、新建、修改和删除 |

`grep` 曾用名 `search_files`，`glob` 曾用名 `find_files`，旧名仍可解析。文件修改类工具会返回 `undo_id`，界面可在操作记录旁撤销。快照保存在数据目录的 `.kh-undo/`，并记入 `undo_ops` 表，重启后仍可撤销。

## 扩展工具

扩展工具通过 `server/utils/toolgate.js` 注册，开关和调用次数保存在 `ai_tools` 表，可在「设置 → Tools」中配置。未启用的工具不会出现在模型工具列表中，直接调用会返回未启用提示。

| 分组 | 工具 | 用途 |
| --- | --- | --- |
| 后台任务 | `run_background`、`wait_background`、`background_status`、`background_list`、`background_kill` | 异步执行长任务、等待任务、查询状态或终止所属进程树 |
| 长期记忆 | `memory_write`、`memory_read`、`memory_list` | 跨会话保存偏好、环境事实和约定，名称使用 kebab-case，单条最多 4000 字 |
| 交互 | `ask_user` | 在需要用户决定时展示选项和输入框，可取消，无固定超时 |
| 子智能体 | `agent_run`、`agent_wait`、`wait_subagent`、`agent_kill`、`agent_list`、`agent_delete` | 派发只读调查任务并收集结论 |
| 外部接口 | `web_search`、`github_repo`、`whois_query`、`bili_video`、`mc_version`、`mc_mods` 等 | 查询外部信息，按接口计费或使用缓存 |
| Computer Use | `cu_*` | 查看屏幕、控制鼠标和键盘，仅 Windows；开关位于「设置 → 实验室」 |
| 数据库检查 | `kh_db_read` | 只读查询 KHarness 数据库，每次调用单独审批 |

MCP 服务器的工具在「设置 → Agent」页面管理，启用后按服务器和工具配置加入可用列表。模型上下文协议的消息格式和开发说明见 [MCP.md](MCP.md)。

## 调用规则

1. 需要执行操作时调用工具。用文字描述操作不会触发执行。
2. 相对路径基于当前会话工作目录。以 `/` 或 `\` 开头的输入可能被解析为命令别名，按界面提示处理。
3. 修改已有文件使用 `edit_file`，并保证 `old_text` 唯一匹配。新建文件或完整重写使用 `write_file`。
4. 搜索文件用 `glob`，搜索内容用 `grep`。大目录中避免使用 shell 命令枚举。
5. 安装依赖、构建、启动服务和监听文件等长任务使用 `run_background`，随后通过状态工具或 `wait_background` 获取结果。
6. 输出较长时使用分页、行范围或尾部参数，避免把整份日志读入上下文。
7. 改动前读取现状，删除前确认目标。不同实现代价较高时向用户确认。
8. 多次调用相同工具时检查是否陷入重复循环。工具开关和审批规则会按会话状态生效。

## 协议适配

提供商支持三种上游协议，转换逻辑位于 `server/utils/protocols.js`。内部消息统一为 OpenAI 格式，模型侧只需要处理原生函数调用或文本 JSON 调用。

| 协议 | 工具调用 | 思考参数 | 用量 |
| --- | --- | --- | --- |
| `openai` | 支持原生 `tools` 和多种思考方言 | 按模型配置轮换方言 | 返回标准 `usage` |
| `anthropic` | 转换 `input_schema`、`tool_use` 和 `tool_result` | 使用 `thinking` 预算，开启时按协议设置温度 | 解析 `cache_read_input_tokens` 等字段 |
| `custom` | 取决于上游是否兼容 OpenAI `tools` | 按 `reasoning_path` 取值 | 按 `usage_*_path` 取值 |

自定义协议需要配置 `chat_url`、`method`、`headers`、`body`、`content_path`、`stream_content_path`、`list_url` 和 `list_path`。可选字段包括 `reasoning_path`、`stream_reasoning_path`、`error_path`、`usage_prompt_path`、`usage_completion_path` 和 `done_value`。

`body` 和 `headers` 支持 `{{model}}`、`{{messages}}`、`{{prompt}}`、`{{system}}`、`{{stream}}`、`{{temperature}}`、`{{max_tokens}}`、`{{tools}}`、`{{key}}` 和 `{{base}}`。将值写为 `"{{messages}}"` 时保留数组类型；变量为空时删除该键。路径表达式支持 `$.choices[0].delta.content` 形式。

如果自定义上游不正确返回工具调用，可在模型设置中将工具调用方式改为文本协议。修改后检查模型实际输出和宿主解析日志，确认调用格式与上游一致。
