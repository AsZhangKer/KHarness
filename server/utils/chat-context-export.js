// 会话交换格式：与路由、流式推理及界面解耦。
const { stripLegacyToolLog } = require('./chat-history');

const CONTEXT_KIND = 'kharness.context';
const CONTEXT_VERSION = 1;
const IMPORT_MAX_STEPS = 400;

function contextStepsForExport(row) {
  let steps = [];
  try { steps = JSON.parse(row.steps_json || '[]'); } catch (e) { steps = []; }
  if (!Array.isArray(steps)) return [];
  return steps.slice(0, IMPORT_MAX_STEPS);
}

// 轨迹字段会随工具扩展而变化。以整个导出对象为边界，既覆盖嵌套值也覆盖动态键名。
const SECRET_FIELD = /^(?:api[-_]?key|access[-_]?token|refresh[-_]?token|client[-_]?secret|password|passphrase|private[-_]?key|authorization|proxy-authorization|cookie|set-cookie)$/i;
const MASK = '***REDACTED***';
function redactExport(value, redact, depth = 0) {
  if (typeof value === 'string') return redact(value);
  if (!value || typeof value !== 'object') return value;
  // 外部轨迹可能嵌套极深。超出深度的节点整段掩蔽，不以原样数据回退。
  if (depth >= 64) return MASK;
  if (Array.isArray(value)) return value.map((entry) => redactExport(entry, redact, depth + 1));
  const out = Object.create(null);
  for (const [key, entry] of Object.entries(value)) {
    const field = redact(key);
    out[field] = SECRET_FIELD.test(key) && entry != null && entry !== '' ? MASK : redactExport(entry, redact, depth + 1);
  }
  return out;
}

function exportContext(db, id, { raw, redactSecrets, shareOnly = false }) {
  if (shareOnly) {
    const chat = db.prepare('SELECT title FROM ai_chats WHERE id = ? AND user_id = 1').get(id);
    if (!chat) return null;
    const rows = db.prepare('SELECT role, content FROM ai_chat_messages WHERE chat_id = ? ORDER BY id ASC').all(id);
    return {
      redacted: true, exported_at: new Date().toISOString(),
      chat: { title: redactSecrets(chat.title) },
      messages: rows.map(({ role, content }) => ({
        role,
        content: redactSecrets(role === 'assistant' ? stripLegacyToolLog(content) : content)
          .replace(/\[\[img:[a-f0-9]+\]\]/gi, '[图片]'),
      })),
    };
  }
  const chat = db.prepare(`
    SELECT c.*, m.model_id AS p_model_id, m.display_name AS p_display_name
    FROM ai_chats c LEFT JOIN ai_models m ON c.model_row_id = m.id WHERE c.id = ? AND c.user_id = 1
  `).get(id);
  if (!chat) return null;
  const rows = db.prepare(
    'SELECT id, role, content, reasoning, steps_json, created_at, archived, unfinished, model_row_id, speaker FROM ai_chat_messages WHERE chat_id = ? ORDER BY id ASC'
  ).all(id);
  const nameOf = db.prepare('SELECT model_id FROM ai_models WHERE id = ?');
  const messages = rows.map(r => {
    const steps = contextStepsForExport(r);
    const usedModel = r.model_row_id ? nameOf.get(r.model_row_id) : null;
    return {
      role: r.role,
      content: r.content || '',
      reasoning: r.reasoning || undefined,
      steps: steps.length ? steps : undefined,
      created_at: r.created_at,
      archived: r.archived ? 1 : 0,
      unfinished: r.unfinished ? 1 : 0,
      model: usedModel ? usedModel.model_id : undefined,
      // 托管模式才有意义：默认 worker 时干脆不发这个字段，旧客户端与旧数据载荷一字不变
      speaker: r.speaker && r.speaker !== 'worker' ? r.speaker : undefined,
    };
  });
  const context = {
    kind: CONTEXT_KIND,
    version: CONTEXT_VERSION,
    exported_at: new Date().toISOString(),
    redacted: !raw,
    source_chat_id: id,
    chat: {
      title: chat.title || '',
      cwd: chat.cwd || '',
      context_limit: chat.context_limit || 0,
      summary: chat.summary || '',
      approval_mode: chat.approval_mode || '',
      thinking_level: chat.thinking_level || '',
      plan_mode: chat.plan_mode ? 1 : 0,
      temperature: chat.temperature ?? null,
      // 源会话实测过的「正文之外开销」（system + 工具 schema）。导入时靠它把用量起在真实口径上，
      // 缺这个字段（旧导出文件）就退回正文口径，等下一次上游回执自然校准。
      ctx_overhead_tokens: Number(chat.ctx_overhead_tokens) || 0,
      model: chat.p_model_id ? { model_id: chat.p_model_id, display_name: chat.p_display_name || '' } : null,
      // 项目只带名字不带路径：换机器/路径变了也不至于导入失败
      project: chat.project_id
        ? (db.prepare('SELECT name FROM projects WHERE id = ?').get(chat.project_id)?.name || null)
        : null,
    },
    messages,
  };
  if (raw) return context;
  // 固定协议字段不是用户内容；保留其名称和结构，递归处理可变轨迹与元数据文本。
  const redactFields = (obj, keys) => {
    for (const key of keys) if (typeof obj[key] === 'string') obj[key] = redactSecrets(obj[key]);
  };
  redactFields(context.chat, ['title', 'cwd', 'summary', 'project']);
  if (context.chat.model) redactFields(context.chat.model, ['model_id', 'display_name']);
  for (const message of messages) {
    redactFields(message, ['content', 'reasoning', 'speaker', 'model', 'created_at']);
    if (message.steps) message.steps = redactExport(message.steps, redactSecrets);
  }
  return context;
}

module.exports = { CONTEXT_KIND, IMPORT_MAX_STEPS, exportContext };
