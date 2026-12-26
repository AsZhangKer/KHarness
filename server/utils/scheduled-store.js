// 定时（自动化）任务的共享存储与校验：路由、调度器和 Agent 内置工具都从这里走，避免三套规则漂移。
const { db } = require('../database');
const st = require('./schedule-time');

const THINKING_ALLOWED = ['minimal', 'low', 'medium', 'high', 'xhigh', 'auto'];
const EXEC_MODES = ['new_reuse', 'new_each', 'existing'];
const NOTIFY_ALLOWED = ['important', 'always', 'fail', 'none'];

const TASK_SELECT = `SELECT s.*,
    tc.title AS target_chat_title,
    tc.project_id AS target_chat_project_id,
    tp.name AS target_project_name,
    p.name AS project_name,
    p.root_path AS project_root,
    p.remote_id AS project_remote_id,
    COALESCE(ph.name, '') AS project_remote_name,
    COALESCE(ph.host, '') AS project_remote_host,
    COALESCE(ph.port, 0) AS project_remote_port,
    COALESCE(tc.remote_id, tp.remote_id, 0) AS target_remote_id,
    COALESCE(tph.name, tch.name, '') AS target_remote_name,
    COALESCE(tph.host, tch.host, '') AS target_remote_host,
    COALESCE(tph.port, tch.port, 0) AS target_remote_port,
    CASE WHEN s.exec_mode = 'existing' THEN tc.model_row_id ELSE s.model_id END AS effective_model_id,
    CASE WHEN s.exec_mode = 'existing' THEN COALESCE(tm.display_name, tm.model_id, '')
         ELSE COALESCE(m.display_name, m.model_id, '') END AS effective_model_name,
    CASE WHEN s.exec_mode = 'existing' THEN COALESCE(NULLIF(tc.thinking_level, ''), 'medium')
         ELSE s.thinking_level END AS effective_thinking_level
  FROM scheduled_tasks s
  LEFT JOIN ai_models m ON m.id = s.model_id
  LEFT JOIN ai_chats tc ON tc.id = s.target_chat_id
  LEFT JOIN projects tp ON tp.id = tc.project_id
  LEFT JOIN ai_models tm ON tm.id = tc.model_row_id
  LEFT JOIN projects p ON p.id = s.project_id
  LEFT JOIN ai_remote_hosts ph ON ph.id = p.remote_id
  LEFT JOIN ai_remote_hosts tph ON tph.id = tp.remote_id
  LEFT JOIN ai_remote_hosts tch ON tch.id = tc.remote_id`;

function firstLine(s) {
  const line = String(s || '').split(/\r?\n/).map((x) => x.trim()).find(Boolean) || '';
  return line.length > 40 ? `${line.slice(0, 40)}…` : line;
}

function decorateTask(row) {
  if (!row) return row;
  let mode = String(row.exec_mode || '');
  if (!EXEC_MODES.includes(mode)) mode = Number(row.new_chat) === 0 ? 'existing' : 'new_each';
  row.exec_mode = mode;
  row.new_chat = mode === 'existing' ? 0 : 1;
  row.name = String(row.name || '').trim() || firstLine(row.prompt) || '未命名任务';
  row.model_name = row.effective_model_name || row.model_name || '';
  if (mode === 'existing') {
    if (row.effective_model_id != null) row.model_id = row.effective_model_id;
    row.thinking_level = row.effective_thinking_level || 'medium';
    row.project_name = row.target_project_name || row.project_name || '';
    row.remote_id = Number(row.target_remote_id || row.project_remote_id || 0) || null;
    row.remote_host_name = row.target_remote_name || row.project_remote_name || '';
    row.remote_host_addr = row.target_remote_host ? `${row.target_remote_host}${row.target_remote_port ? ':' + row.target_remote_port : ''}` : (row.project_remote_host ? `${row.project_remote_host}${row.project_remote_port ? ':' + row.project_remote_port : ''}` : '');
  } else {
    row.remote_id = Number(row.project_remote_id || 0) || null;
    row.remote_host_name = row.project_remote_name || '';
    row.remote_host_addr = row.project_remote_host ? `${row.project_remote_host}${row.project_remote_port ? ':' + row.project_remote_port : ''}` : '';
  }
  row.schedule_desc = st.describeSchedule(row);
  delete row.effective_model_id;
  delete row.effective_model_name;
  delete row.effective_thinking_level;
  return row;
}

function readTask(id) {
  return decorateTask(db.prepare(`${TASK_SELECT} WHERE s.id = ?`).get(Number(id)));
}

function listTasks() {
  return db.prepare(`${TASK_SELECT} ORDER BY s.enabled DESC, s.id DESC`).all().map(decorateTask);
}

function pickThinking(raw, fallback = 'medium') {
  const v = String(raw ?? '').trim();
  return THINKING_ALLOWED.includes(v) ? v : fallback;
}

function chatOptions() {
  return db.prepare(`SELECT c.id, c.uuid, c.title, c.project_id, c.model_row_id, c.thinking_level, c.remote_id, c.updated_at,
      p.name AS project_name, p.remote_id AS project_remote_id,
      COALESCE(c.remote_id, p.remote_id, 0) AS effective_remote_id,
      COALESCE(rh.name, ph.name, '') AS remote_host_name,
      COALESCE(rh.host, ph.host, '') AS remote_host,
      COALESCE(rh.port, ph.port, 0) AS remote_port,
      COALESCE(m.display_name, m.model_id, '') AS model_name,
      m.model_id AS model_key,
      COALESCE(m.disabled, 0) AS model_disabled
    FROM ai_chats c
    LEFT JOIN projects p ON p.id = c.project_id
    LEFT JOIN ai_remote_hosts rh ON rh.id = c.remote_id
    LEFT JOIN ai_remote_hosts ph ON ph.id = p.remote_id
    LEFT JOIN ai_models m ON m.id = c.model_row_id
    WHERE c.user_id = 1
    ORDER BY CASE WHEN c.project_id IS NULL THEN 0 ELSE 1 END,
      COALESCE(p.sort_order, 0) ASC, COALESCE(p.name, '') ASC,
      COALESCE(c.sort_order, 0) ASC, c.updated_at DESC, c.id DESC`).all();
}

function parseTask(body, existing = null) {
  const b = body || {};
  const prompt = String(b.prompt ?? existing?.prompt ?? '').trim();
  if (!prompt) return { error: '请填写提示词' };
  if (prompt.length > 20000) return { error: '提示词最多 20000 字' };

  let name = String(b.name ?? existing?.name ?? '').trim().slice(0, 120);
  if (!name) name = firstLine(prompt).slice(0, 120);

  const schedule_type = String(b.schedule_type ?? existing?.schedule_type ?? 'daily');
  if (!st.validType(schedule_type)) return { error: '重复方式无效' };
  const time_of_day = String(b.time_of_day ?? existing?.time_of_day ?? '09:00').trim();
  if (!st.validTime(time_of_day)) return { error: '时间需为 HH:MM 或 HH:MM:SS（24 小时制）' };
  const weekdayRaw = b.weekday ?? existing?.weekday ?? 1;
  const weekday = st.validWeekday(weekdayRaw) ? Number(weekdayRaw) : 1;

  const custom_mode_raw = String(b.custom_mode ?? existing?.custom_mode ?? 'weekly');
  if (!st.validCustomMode(custom_mode_raw)) return { error: '自定义重复方式无效' };
  const custom_mode = custom_mode_raw;
  const weekdays = st.parseWeekdays(b.weekdays !== undefined ? b.weekdays : existing?.weekdays);
  const month_days = st.parseMonthDays(b.month_days !== undefined ? b.month_days : existing?.month_days);
  if (schedule_type === 'custom') {
    if (custom_mode === 'weekly' && !weekdays.length) return { error: '自定义按周重复时，请至少选择一天' };
    if (custom_mode === 'monthly' && !month_days.length) return { error: '自定义按月重复时，请至少选择一个日期' };
  }

  const run_date = String(b.run_date ?? existing?.run_date ?? '').trim();
  if (schedule_type === 'once' && !st.validDate(run_date)) return { error: '请选择有效的日期（YYYY-MM-DD）' };
  const rrule = String(b.rrule ?? existing?.rrule ?? '').trim();
  if (rrule.length > 4000) return { error: '自定义 RRULE 文本过长（最多 4000 字符）' };
  if (schedule_type === 'rrule') {
    const parsed = st.parseRrule(rrule);
    if (parsed.error) return { error: parsed.error };
  }
  const timezone = String(b.timezone ?? existing?.timezone ?? '').trim().slice(0, 80);

  const notifyAllowed = NOTIFY_ALLOWED;
  const notify = notifyAllowed.includes(String(b.notify ?? existing?.notify ?? 'important'))
    ? String(b.notify ?? existing?.notify ?? 'important') : 'important';
  const enabled = b.enabled === undefined ? (existing ? Number(existing.enabled) : 1) : (b.enabled ? 1 : 0);

  let exec_mode = String(b.exec_mode ?? '');
  if (!exec_mode) {
    if (existing) exec_mode = String(existing.exec_mode || '') || (Number(existing.new_chat) === 0 ? 'existing' : 'new_each');
    else if (b.new_chat !== undefined) exec_mode = b.new_chat ? 'new_each' : 'existing';
    else exec_mode = 'new_reuse';
  }
  if (!EXEC_MODES.includes(exec_mode)) return { error: '执行位置无效（new_reuse / new_each / existing）' };
  const new_chat = exec_mode === 'existing' ? 0 : 1;

  let model_id = null;
  let thinking_level = 'medium';
  let target_chat_id = null;
  let project_id = null;
  if (exec_mode === 'existing') {
    const selected = b.target_chat_uuid ? db.prepare('SELECT id FROM ai_chats WHERE uuid = ? AND user_id = 1').get(String(b.target_chat_uuid)) : null;
    if (b.target_chat_uuid && (!selected || (b.target_chat_id != null && Number(b.target_chat_id) !== selected.id))) return { error: '执行会话 UUID 无效或与 ID 不一致' };
    const raw = selected?.id ?? b.target_chat_id ?? existing?.target_chat_id;
    const cid = parseInt(raw, 10);
    if (!Number.isInteger(cid) || cid < 1) {
      return { error: '执行位置为「使用已有会话」时，必须选择一个已有会话作为执行器' };
    }
    const chat = db.prepare(`SELECT c.id, c.title, c.model_row_id, c.thinking_level, c.project_id, c.remote_id,
        p.remote_id AS project_remote_id,
        m.id AS model_exists_id, m.disabled AS model_disabled
      FROM ai_chats c
      LEFT JOIN projects p ON p.id = c.project_id
      LEFT JOIN ai_models m ON m.id = c.model_row_id
      WHERE c.id = ? AND c.user_id = 1`).get(cid);
    if (!chat) return { error: '所选执行器会话不存在，请重新选择' };
    if (!chat.model_row_id || !chat.model_exists_id) return { error: '所选执行器会话未绑定模型，请先在该会话里选择模型' };
    if (Number(chat.model_disabled) === 1) return { error: '所选执行器会话使用的模型已停用' };
    const remoteId = Number(chat.remote_id || chat.project_remote_id || 0);
    if (remoteId) {
      const host = db.prepare('SELECT id FROM ai_remote_hosts WHERE id = ?').get(remoteId);
      if (!host) return { error: '所选执行器会话关联的远程连接不存在，请恢复远程连接或重新选择会话' };
    }
    target_chat_id = cid;
    project_id = chat.project_id || null;
    model_id = Number(chat.model_row_id);
    thinking_level = pickThinking(chat.thinking_level, 'medium');
  } else {
    const selected = b.project_uuid ? db.prepare('SELECT id FROM projects WHERE uuid = ?').get(String(b.project_uuid)) : null;
    if (b.project_uuid && (!selected || (b.project_id != null && Number(b.project_id) !== selected.id))) return { error: '工作区 UUID 无效或与 ID 不一致' };
    const rawPid = selected?.id ?? (b.project_id !== undefined ? b.project_id : existing?.project_id);
    if (rawPid !== undefined && rawPid !== null && rawPid !== '' && Number(rawPid) !== 0) {
      const pid = parseInt(rawPid, 10);
      if (!Number.isInteger(pid) || pid < 1) return { error: '关联工作区无效' };
      const proj = db.prepare('SELECT id, remote_id FROM projects WHERE id = ?').get(pid);
      if (!proj) return { error: '所选关联工作区（项目）不存在' };
      if (proj.remote_id) {
        const host = db.prepare('SELECT id FROM ai_remote_hosts WHERE id = ?').get(proj.remote_id);
        if (!host) return { error: '所选远程项目关联的远程连接不存在，请恢复远程连接或改选其他工作区' };
      }
      project_id = pid;
    }
    const modelIdRaw = b.model_id ?? existing?.model_id;
    const mid = parseInt(modelIdRaw, 10);
    if (!Number.isInteger(mid) || mid < 1) return { error: '请选择模型' };
    const model = db.prepare('SELECT id FROM ai_models WHERE id = ?').get(mid);
    if (!model) return { error: '所选模型不存在' };
    model_id = mid;
    thinking_level = pickThinking(b.thinking_level ?? existing?.thinking_level ?? 'medium', 'medium');
  }

  return {
    name, prompt, schedule_type, time_of_day, weekday,
    custom_mode,
    weekdays: weekdays.join(','),
    month_days: month_days.join(','),
    run_date,
    timezone,
    rrule,
    exec_mode,
    project_id,
    target_chat_id,
    model_id, thinking_level, new_chat, notify, enabled,
  };
}

function nextRequiredMessage(v) {
  if (!v.enabled) return '';
  if (v.schedule_type === 'once') return '一次性任务的执行时间需晚于当前时间';
  if (v.schedule_type === 'rrule') return '自定义 RRULE 规则没有下一次执行时间（可能已过 UNTIL/COUNT 或 DTSTART 太早）';
  return '该重复规则没有可执行的下一次时间';
}

function createTask(body, creatorChatUuid = null) {
  const v = parseTask(body);
  if (v.error) return { error: v.error };
  const next = v.enabled ? st.nextRunMs(v, Date.now()) : null;
  if (v.enabled && next == null) return { error: nextRequiredMessage(v) };
  const r = db.prepare(`INSERT INTO scheduled_tasks
    (name, prompt, schedule_type, time_of_day, weekday, custom_mode, weekdays, month_days, run_date, timezone, rrule,
     exec_mode, project_id, target_chat_id, model_id, thinking_level, new_chat, notify, enabled, next_run_at, creator_chat_uuid)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(v.name, v.prompt, v.schedule_type, v.time_of_day, v.weekday, v.custom_mode, v.weekdays, v.month_days,
      v.run_date, v.timezone, v.rrule, v.exec_mode, v.project_id, v.target_chat_id, v.model_id, v.thinking_level,
      v.new_chat, v.notify, v.enabled, next, creatorChatUuid);
  return { task: readTask(r.lastInsertRowid) };
}

function updateTask(id, body) {
  const tid = Number(id);
  const existing = Number.isInteger(tid) ? db.prepare('SELECT * FROM scheduled_tasks WHERE id = ?').get(tid) : null;
  if (!existing) return { error: '定时任务不存在', status: 404 };
  const v = parseTask(body, existing);
  if (v.error) return { error: v.error, status: 400 };
  const next = v.enabled ? st.nextRunMs(v, Date.now()) : null;
  if (v.enabled && next == null) return { error: nextRequiredMessage(v), status: 400 };
  db.prepare(`UPDATE scheduled_tasks SET name = ?, prompt = ?, schedule_type = ?, time_of_day = ?, weekday = ?,
      custom_mode = ?, weekdays = ?, month_days = ?, run_date = ?, timezone = ?, rrule = ?,
      exec_mode = ?, project_id = ?, target_chat_id = ?, model_id = ?, thinking_level = ?,
      new_chat = ?, notify = ?, enabled = ?, next_run_at = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
    .run(v.name, v.prompt, v.schedule_type, v.time_of_day, v.weekday, v.custom_mode, v.weekdays, v.month_days,
      v.run_date, v.timezone, v.rrule, v.exec_mode, v.project_id, v.target_chat_id, v.model_id, v.thinking_level,
      v.new_chat, v.notify, v.enabled, next, tid);
  return { task: readTask(tid) };
}

function deleteTask(id) {
  const tid = Number(id);
  if (!Number.isInteger(tid) || tid < 1) return { error: '无效的任务ID', status: 400 };
  const r = db.prepare('DELETE FROM scheduled_tasks WHERE id = ?').run(tid);
  if (!r.changes) return { error: '定时任务不存在', status: 404 };
  return { id: tid };
}

function publicTask(t) {
  if (!t) return null;
  return {
    id: t.id,
    name: t.name,
    prompt: t.prompt,
    schedule_desc: t.schedule_desc,
    schedule_type: t.schedule_type,
    time_of_day: t.time_of_day,
    weekday: t.weekday,
    custom_mode: t.custom_mode,
    weekdays: t.weekdays,
    month_days: t.month_days,
    run_date: t.run_date,
    timezone: t.timezone,
    rrule: t.rrule,
    exec_mode: t.exec_mode,
    project_id: t.project_id,
    project_name: t.project_name || '',
    remote_id: t.remote_id || null,
    remote_host_name: t.remote_host_name || '',
    remote_host_addr: t.remote_host_addr || '',
    target_chat_id: t.target_chat_id,
    target_chat_title: t.target_chat_title || '',
    model_id: t.model_id,
    model_name: t.model_name || '',
    thinking_level: t.thinking_level,
    notify: t.notify,
    enabled: Number(t.enabled) === 1,
    next_run_at: t.next_run_at,
    last_run_at: t.last_run_at,
    last_status: t.last_status,
    last_error: t.last_error,
    last_chat_id: t.last_chat_id,
  };
}

// Agent 内置工具 scheduled_task 的执行入口（增删改查）
function execTool(rawArgs, ctx = {}) {
  const args = rawArgs && typeof rawArgs === 'object' ? { ...rawArgs } : {};
  const action = String(args.action || '').trim().toLowerCase();
  if (!['list', 'get', 'options', 'create', 'update', 'delete'].includes(action)) {
    return { error: 'action 必须是 list / get / options / create / update / delete 之一' };
  }
  // 从宿主会话取身份，不接受工具参数中的创建者或编辑者。
  const caller = db.prepare('SELECT uuid, model_row_id FROM ai_chats WHERE id = ? AND user_id = 1').get(Number(ctx.chatId) || 0);
  if (!caller?.uuid) return { error: '仅可从有效会话管理定时任务' };
  const canManage = (task) => task && (task.creator_chat_uuid == null || task.creator_chat_uuid === caller.uuid);
  if (action === 'options') {
    const projects = db.prepare('SELECT id, uuid, name, root_path, remote_id FROM projects ORDER BY sort_order, id').all();
    const models = db.prepare('SELECT id, model_id, display_name, disabled FROM ai_models ORDER BY id').all();
    const chats = chatOptions();
    return { output: JSON.stringify({ projects, models, chats }, null, 2) };
  }
  if (action === 'list') {
    return { output: JSON.stringify({ tasks: listTasks().filter(canManage).map(publicTask) }, null, 2) };
  }
  let id = 0;
  if (action !== 'create') {
    id = parseInt(args.id, 10);
    if (!Number.isInteger(id) || id < 1) return { error: `${action} 需要提供有效的任务 id` };
  }
  if (action !== 'create') {
    const task = readTask(id);
    if (!canManage(task)) return { error: `定时任务 #${id} 不存在或当前会话无权管理` };
    if (action === 'get') return { output: JSON.stringify(publicTask(task), null, 2) };
  }
  const payload = { ...args };
  delete payload.action;
  delete payload.id;
  if (payload.content !== undefined && payload.prompt === undefined) payload.prompt = payload.content;
  delete payload.content;
  if (payload.exec_mode !== undefined) {
    const alias = { '新建会话并复用': 'new_reuse', '每次新建会话': 'new_each', '使用已有会话': 'existing' };
    payload.exec_mode = alias[String(payload.exec_mode)] || payload.exec_mode;
  }
  if (payload.enabled !== undefined) {
    if (typeof payload.enabled === 'string') payload.enabled = !/^(false|0|no|off|关|停用)$/i.test(payload.enabled.trim());
    else payload.enabled = !!payload.enabled;
  }
  if (action === 'create') {
    // 模型没指定时默认沿用当前会话的模型，避免 AI 还要先问模型行 ID（显式传入时以传入为准）
    if (payload.model_id == null || payload.model_id === '') payload.model_id = caller.model_row_id;
    const r = createTask(payload, caller.uuid);
    if (r.error) return { error: r.error };
    return { output: `已创建定时任务 #${r.task.id}（${r.task.name}）\n${JSON.stringify(publicTask(r.task), null, 2)}` };
  }
  if (action === 'update') {
    const r = updateTask(id, payload);
    if (r.error) return { error: r.error };
    return { output: `已更新定时任务 #${r.task.id}（${r.task.name}）\n${JSON.stringify(publicTask(r.task), null, 2)}` };
  }
  // delete
  try {
    if (require('./scheduler').isRunning(id)) return { error: `定时任务 #${id} 正在运行，暂时不能删除` };
  } catch (e) { /* 调度器未加载时直接删 */ }
  const r = deleteTask(id);
  if (r.error) return { error: r.error };
  return { output: `已删除定时任务 #${id}` };
}

module.exports = {
  THINKING_ALLOWED, EXEC_MODES,
  decorateTask, readTask, listTasks, chatOptions, parseTask, createTask, updateTask, deleteTask,
  publicTask, execTool,
};
