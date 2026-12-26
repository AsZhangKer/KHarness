// 会话分支：只复制会话数据（消息、工具部件、计划任务与会话配置），
// 不复制项目文件，也不在分支与原会话之间保留任何共享关系。
// 分支点参考 DeepSeek Harness：只取「最近一轮已完成」为止的内容，
// 进行中的尾巴（只有用户消息、没有最终回复）不进入分支。
const { randomUUID } = require('node:crypto');

const BRANCH_SUFFIX = '_副本';
const TITLE_MAX = 60;

function branchTitle(db, sourceTitle, userId = 1) {
  const raw = String(sourceTitle || '').replace(/[\u0000-\u001f<>]/g, '').trim() || '新会话';
  const exists = db.prepare('SELECT 1 FROM ai_chats WHERE user_id = ? AND title = ? LIMIT 1');
  const make = (tail) => {
    const room = Math.max(1, TITLE_MAX - tail.length);
    const base = raw.length > room ? raw.slice(0, room) : raw;
    return `${base}${tail}`;
  };
  let n = 1;
  let title = make(BRANCH_SUFFIX);
  while (exists.get(userId, title)) {
    n += 1;
    title = make(`${BRANCH_SUFFIX}${n}`);
  }
  return title;
}

// 分支消息里的 undo_id 指向原会话的撤销快照；分支独立后不能拿它回退原会话的文件改动，
// 所以只保留历史展示字段，剥掉跨会话引用。
function stripUndoRefs(raw) {
  if (!raw || typeof raw !== 'string') return raw;
  let steps;
  try { steps = JSON.parse(raw); } catch { return raw; }
  if (!Array.isArray(steps)) return raw;
  let changed = false;
  const clean = steps.map((step) => {
    if (!step || typeof step !== 'object' || Array.isArray(step) || !Object.prototype.hasOwnProperty.call(step, 'undo_id')) return step;
    changed = true;
    const { undo_id, ...rest } = step;
    return rest;
  });
  return changed ? JSON.stringify(clean) : raw;
}

function insertRow(db, table, row) {
  const cols = Object.keys(row);
  const marks = cols.map(() => '?').join(', ');
  const r = db.prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${marks})`)
    .run(...cols.map((c) => row[c]));
  return Number(r.lastInsertRowid);
}

function branchChat(db, sourceId, { userId = 1 } = {}) {
  const source = db.prepare('SELECT * FROM ai_chats WHERE id = ? AND user_id = ?').get(sourceId, userId);
  if (!source) {
    const err = new Error('对话不存在');
    err.status = 404;
    throw err;
  }

  // 与 DeepSeek Harness 的 session/fork 一样：只能从已结束的轮次分叉。
  // assistant 消息在轮次结束时才入库，所以最后一条 assistant 就是安全边界；
  // 其后的用户消息与工具部件属于进行中（或异常残留）的未完成轮次，不复制。
  const boundaryRow = db.prepare(
    "SELECT MAX(id) AS id FROM ai_chat_messages WHERE chat_id = ? AND role = 'assistant'"
  ).get(sourceId);
  const boundary = Number(boundaryRow?.id) || 0;
  if (!boundary) {
    const err = new Error('这个会话还没有完成的一轮，暂时无法分支');
    err.status = 409;
    throw err;
  }

  const nowTitle = branchTitle(db, source.title, userId);
  return db.transaction(() => {
    const chatRow = { ...source };
    delete chatRow.id;
    delete chatRow.created_at;
    delete chatRow.updated_at;
    delete chatRow.history_revision;
    Object.assign(chatRow, {
      user_id: userId,
      title: nowTitle,
      uuid: randomUUID(),
      title_named: 1,
      pinned: 0,
      sort_order: 0,
      // 待注入队列是原会话的未发送暂存，不跟着分支走
      insert_buffer: '[]',
      // 上下文锚点描述的是原会话上一次真实请求；分支重置锚点，下一发按自己的内容重新校准。
      // 与模型/系统提示相关的估算与校准值保留，分支继承同一模型与工具配置。
      ctx_anchor_tokens: 0,
      ctx_anchor_body: 0,
      ctx_anchor_msg_id: 0,
      ctx_high_water_tokens: 0,
      ctx_overhead_tokens: 0,
      ctx_overhead_real: 0,
    });
    const newChatId = insertRow(db, 'ai_chats', chatRow);

    const idMap = new Map();
    const messages = db.prepare(
      'SELECT * FROM ai_chat_messages WHERE chat_id = ? AND id <= ? ORDER BY id ASC'
    ).all(sourceId, boundary);
    for (const srcMsg of messages) {
      const row = { ...srcMsg };
      delete row.id;
      row.chat_id = newChatId;
      if (row.steps_json) row.steps_json = stripUndoRefs(row.steps_json);
      const newMsgId = insertRow(db, 'ai_chat_messages', row);
      idMap.set(srcMsg.id, newMsgId);
    }

    let parts = 0;
    try {
      const rows = db.prepare('SELECT * FROM ai_chat_parts WHERE chat_id = ? ORDER BY id ASC').all(sourceId);
      for (const srcPart of rows) {
        const newTurnId = idMap.get(srcPart.turn_id);
        if (!newTurnId) continue;
        const row = { ...srcPart };
        delete row.id;
        row.chat_id = newChatId;
        row.turn_id = newTurnId;
        insertRow(db, 'ai_chat_parts', row);
        parts += 1;
      }
    } catch (e) { /* 旧库尚未建 ai_chat_parts 表 */ }

    let tasks = 0;
    const taskRows = db.prepare('SELECT * FROM tasks WHERE chat_id = ? ORDER BY seq ASC, id ASC').all(sourceId);
    for (const srcTask of taskRows) {
      const row = { ...srcTask };
      delete row.id;
      row.chat_id = newChatId;
      insertRow(db, 'tasks', row);
      tasks += 1;
    }

    const chat = db.prepare(
      'SELECT id, uuid, title, project_id, model_row_id, remote_id, cwd, pinned FROM ai_chats WHERE id = ?'
    ).get(newChatId);
    return { chat, messages: messages.length, parts, tasks };
  })();
}

module.exports = { branchChat, branchTitle, stripUndoRefs, BRANCH_SUFFIX };
