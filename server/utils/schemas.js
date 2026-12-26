// 工具参数 schema 单一来源：既用于入参校验，也用于向「文本协议」模型生成格式说明
const TOOL_SCHEMAS = {
  kh_db_read: {
    table: { type: 'string', desc: '表名，留空列出表' },
    columns: { type: 'string', desc: '逗号分隔的字段名，最多 12 个，不支持 *' },
    match_column: { type: 'string', desc: '用于精确匹配的字段名' },
    match_value: { type: 'string', desc: '精确匹配值，与 match_column 同时填写' },
    limit: { type: 'integer', desc: '最多返回 1–50 行，默认 20' },
  },
  run_command: { command: { type: 'string', required: true, desc: '要执行的 shell 命令' } },
  read_file: {
    path: { type: 'string', required: true, desc: '文件路径' },
    offset: { type: 'number', required: false, desc: '从第几行开始返回（1 起），默认 1 = 文件开头' },
    limit: { type: 'number', required: false, desc: '本次最多返回多少行（上限 4000），默认到文件末尾' }
  },
  write_file: { path: { type: 'string', required: true, desc: '文件路径' }, content: { type: 'string', required: true, desc: '完整文件内容' } },
  edit_file: { path: { type: 'string', required: true, desc: '要替换的原文所在文件路径' }, old_text: { type: 'string', required: true, desc: '要替换的原文（唯一匹配）' }, new_text: { type: 'string', required: true, desc: '替换后的新内容' } },
  list_dir: { path: { type: 'string', required: false, desc: '目录路径，默认当前目录' } },
  grep: { pattern: { type: 'string', required: true, desc: '正则表达式' }, path: { type: 'string', required: false, desc: '搜索的起始目录，默认当前目录' }, include: { type: 'string', required: false, desc: '文件名过滤，如 *.js、*.{ts,vue}' } },
  glob: { pattern: { type: 'string', required: true, desc: '通配符模式，如 **/*.ts、package.json' }, path: { type: 'string', required: false, desc: '查找的起始目录，默认当前目录' } },
  web_fetch: {
    url: { type: 'string', required: true, desc: '完整的 http/https 地址' },
    offset: { type: 'number', required: false, desc: '从第几个字符开始返回（上一次结尾提示的 next 值），默认 0' },
    limit: { type: 'number', required: false, desc: '本次最多返回多少字符，默认 8000，上限 40000' }
  },
  load_skill: { name: { type: 'string', required: true, desc: '技能名称' }, file: { type: 'string', required: false, desc: '技能根目录内的资源相对路径' } },
  use_skill: { name: { type: 'string', required: true, desc: '技能名称' }, file: { type: 'string', required: false, desc: '技能根目录内的资源相对路径' } },
  delete_file: { path: { type: 'string', required: true, desc: '要删除的文件路径（严格模式下进回收站）' } },
  delete_dir: { path: { type: 'string', required: true, desc: '要删除的目录路径（先做整树快照，可撤销恢复；严格模式下进回收站）' } },
  create_dir: { path: { type: 'string', required: true, desc: '要创建的目录路径' } },
  rename_file: { path: { type: 'string', required: true, desc: '原文件路径' }, new_path: { type: 'string', required: true, desc: '新文件路径' } },
  skill_manage: {
    action: { type: 'string', required: true, desc: 'list / get / create / update / delete / history / rollback' },
    key: { type: 'string', desc: '自定义技能存储名称，例如 review-notes' },
    format: { type: 'string', desc: '创建格式：single 单文件或 standard 标准目录，默认 standard' },
    content: { type: 'string', desc: 'Markdown 技能正文或含 YAML 元数据的完整入口' },
    description: { type: 'string', desc: '技能说明；已在 YAML 中提供时可省略' },
    version: { type: 'string', desc: 'get 返回的版本，用于防止覆盖别人的更新' },
    revision_id: { type: 'string', desc: 'rollback 要恢复的修订 ID' },
  },
  'session-title': { title: { type: 'string', required: true, desc: '当前未命名会话的标题（最多 60 字）' } },
  session_read: {
    session: { type: 'string', required: false, desc: '被 @ 引用会话的 UUID（也可用项目/会话名；推荐用 UUID）' },
    uuid: { type: 'string', required: false, desc: '被 @ 引用会话的 UUID（与 session 二选一）' },
    rounds: { type: 'number', required: false, desc: '读取最近多少轮对话（1–20，默认 6）' },
  },
  context_info: {},
  context_compress: {},
  scheduled_task: {
    action: { type: 'string', required: true, desc: '操作：list / get / options（列出可选工作区、模型和会话）/ create / update / delete' },
    id: { type: 'number', required: false, desc: '任务 ID（get/update/delete 必填）' },
    name: { type: 'string', required: false, desc: '任务名称' },
    prompt: { type: 'string', required: false, desc: '任务内容/提示词（create 必填）' },
    schedule_type: { type: 'string', required: false, desc: 'daily / weekdays / weekly / custom / once / rrule' },
    time_of_day: { type: 'string', required: false, desc: '时间 HH:MM 或 HH:MM:SS' },
    weekday: { type: 'number', required: false, desc: '每周重复的星期（0=周日…6=周六）' },
    custom_mode: { type: 'string', required: false, desc: 'custom 模式：weekly / monthly' },
    weekdays: { type: 'string', required: false, desc: 'custom+weekly 的星期列表，如 "1,3,5"（0=周日）' },
    month_days: { type: 'string', required: false, desc: 'custom+monthly 的日期列表，如 "1,15,31"' },
    run_date: { type: 'string', required: false, desc: 'once 的日期 YYYY-MM-DD' },
    timezone: { type: 'string', required: false, desc: '时区（留空=系统时区）' },
    rrule: { type: 'string', required: false, desc: 'rrule 的 DTSTART + RRULE 文本' },
    exec_mode: { type: 'string', required: false, desc: '执行位置：new_reuse / new_each / existing' },
    project_id: { type: 'number', required: false, desc: '关联工作区 ID（不填=默认工作区）' },
    project_uuid: { type: 'string', desc: '关联工作区 UUID，可替代 project_id' },
    target_chat_id: { type: 'number', required: false, desc: 'exec_mode=existing 时的已有会话 ID' },
    target_chat_uuid: { type: 'string', desc: '已有会话 UUID，可替代 target_chat_id' },
    model_id: { type: 'number', required: false, desc: '模型行 ID（新会话模式必填）' },
    thinking_level: { type: 'string', required: false, desc: '思考强度：minimal/low/medium/high/xhigh/auto' },
    notify: { type: 'string', required: false, desc: '通知：important/always/fail/none' },
    enabled: { type: 'boolean', required: false, desc: '是否启用' }
  }
};

const SCHEDULED_ACTIONS = Object.freeze(Object.fromEntries(['list', 'get', 'options', 'create', 'update', 'delete'].map(action => [`scheduled_task_${action}`, action])));
function scheduledAction(name, args) {
  if (name === 'scheduled_task') return String(args?.action || '').trim().toLowerCase();
  return Object.hasOwn(SCHEDULED_ACTIONS, name) ? SCHEDULED_ACTIONS[name] : undefined;
}
for (const [name, action] of Object.entries(SCHEDULED_ACTIONS)) {
  const { action: _, id, ...fields } = TOOL_SCHEMAS.scheduled_task;
  TOOL_SCHEMAS[name] = action === 'list' || action === 'options' ? {}
    : action === 'create' ? { ...fields, prompt: { ...fields.prompt, required: true } }
    : { id: { ...id, required: true }, ...(action === 'update' ? fields : {}) };
}

// 旧工具名 → 新工具名：模型沿用旧调用习惯（或历史轨迹重放）时仍然可用，但不再出现在工具清单里
// agent_spawn 自第七十五轮起与 agent_run 是同一件事（run 已改成派完立刻返回），留个口子给老习惯
const TOOL_ALIASES = { search_files: 'grep', find_files: 'glob', agent_spawn: 'agent_run', session_title: 'session-title',
  session_context: 'session_read', 'session-context': 'session_read', 'session-read': 'session_read', read_session: 'session_read', session_context_read: 'session_read' };

function resolveToolName(name) {
  const n = String(name || '');
  return TOOL_ALIASES[n] || n;
}

module.exports = { TOOL_SCHEMAS, TOOL_ALIASES, resolveToolName, scheduledAction, SCHEDULED_ACTIONS };
