// 定时任务调度器：每 20 秒检查一次到期任务，通过本机 HTTP 调自己的 /api/ai/chat 跑一轮。
// 复用现有 SSE 路由意味着定时任务和手动聊天走完全相同的上下文、落库、广播与用量链路。
const http = require('node:http');
const { db } = require('../database');
const { nextRunMs } = require('./schedule-time');
const { notify } = require('./notify');

let selfPort = 0;
let selfHost = '127.0.0.1';
let timer = null;
let ticking = false;
const running = new Set();

function postChat(payload, timeoutMs = 30 * 60 * 1000) {
  return new Promise((resolve, reject) => {
    if (!selfPort) return reject(new Error('调度服务尚未就绪'));
    const data = JSON.stringify(payload);
    const req = http.request({
      hostname: selfHost,
      port: selfPort,
      path: '/api/ai/chat',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(data),
        'X-KH-Client': 'scheduler',
      },
    }, (res) => {
      if (res.statusCode !== 200) {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { body += c; });
        res.on('end', () => {
          let message = `HTTP ${res.statusCode}`;
          try { message = JSON.parse(body).message || message; } catch (e) { /* 原样报状态码 */ }
          reject(new Error(message));
        });
        return;
      }
      let buf = '';
      let chatId = null;
      let statusOk = false;
      let cancelled = false;
      let errorMsg = '';
      let replyText = '';
      const handleFrame = (frame) => {
        const lines = frame.split(/\r?\n/).filter((l) => l.startsWith('data:'));
        if (!lines.length) return;
        let evt = null;
        try { evt = JSON.parse(lines.map((l) => l.slice(5).trim()).join('\n')); } catch (e) { return; }
        if (evt.t === 'chat' && evt.chat_id) chatId = evt.chat_id;
        else if (evt.t === 'delta') replyText += String(evt.text || '');
        else if (evt.t === 'error') errorMsg = String(evt.message || '未知错误');
        else if (evt.t === 'done') { statusOk = true; if (evt.cancelled) cancelled = true; }
      };
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        buf += chunk;
        const frames = buf.split(/\r?\n\r?\n/);
        buf = frames.pop() || '';
        for (const frame of frames) handleFrame(frame);
      });
      res.on('end', () => {
        if (buf.trim()) handleFrame(buf);
        resolve({ chatId, statusOk, cancelled, errorMsg, replyText });
      });
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error('定时任务运行超时')));
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

function maybeNotify(task, ok, replyText, errorText) {
  const mode = String(task.notify || 'important');
  const want = mode === 'always' || (mode === 'important' && ok) || (mode === 'fail' && !ok);
  if (!want) return;
  const title = ok ? 'KHarness 定时任务已完成' : 'KHarness 定时任务运行失败';
  let body = '';
  if (ok) {
    const clean = String(replyText || '').replace(/\s+/g, ' ').trim();
    body = clean ? clean.slice(0, 180) : String(task.prompt || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  } else {
    body = String(errorText || '运行失败').slice(0, 180);
  }
  notify(title, body).catch(() => { /* 通知失败不影响任务状态 */ });
}

const THINKING_ALLOWED = ['minimal', 'low', 'medium', 'high', 'xhigh', 'auto'];
function pickThinking(raw) {
  const v = String(raw ?? '').trim();
  return THINKING_ALLOWED.includes(v) ? v : 'medium';
}

async function runTask(id, { source = 'manual' } = {}) {
  const tid = Number(id);
  if (!Number.isInteger(tid) || tid < 1) return { ok: false, error: '无效的任务ID' };
  if (running.has(tid)) return { ok: false, error: '任务正在运行中' };
  const task = db.prepare('SELECT * FROM scheduled_tasks WHERE id = ?').get(tid);
  if (!task) return { ok: false, error: '任务不存在' };
  running.add(tid);
  let chatId = task.last_chat_id || null;
  let ok = false;
  let errorText = '';
  let replyText = '';
  try {
    let model = null;
    let useChat = null;
    let thinkingLevel = 'medium';
    const execMode = ['new_reuse', 'new_each', 'existing'].includes(String(task.exec_mode || ''))
      ? String(task.exec_mode)
      : (Number(task.new_chat) === 0 ? 'existing' : 'new_each');
    if (execMode === 'existing') {
      const targetId = Number(task.target_chat_id);
      if (!Number.isInteger(targetId) || targetId < 1) {
        throw new Error('任务未指定执行器会话，请编辑任务选择已有会话');
      }
      const selectedChat = db.prepare(`SELECT c.id, c.model_row_id, c.thinking_level, c.title,
          m.disabled AS model_disabled
        FROM ai_chats c LEFT JOIN ai_models m ON m.id = c.model_row_id
        WHERE c.id = ? AND c.user_id = 1`).get(targetId);
      if (!selectedChat) throw new Error('指定的执行器会话不存在，请编辑任务重新选择');
      if (!selectedChat.model_row_id) throw new Error('指定的执行器会话未绑定模型，请先在会话里选择模型');
      model = db.prepare('SELECT id, display_name, disabled FROM ai_models WHERE id = ?').get(selectedChat.model_row_id);
      if (!model) throw new Error('执行器会话的模型不存在，请修改该会话的模型');
      if (Number(model.disabled) === 1) throw new Error('执行器会话的模型已停用');
      useChat = targetId;
      chatId = targetId;
      thinkingLevel = pickThinking(selectedChat.thinking_level);
    } else {
      model = db.prepare('SELECT id, display_name, disabled FROM ai_models WHERE id = ?').get(task.model_id);
      if (!model) throw new Error('所选模型不存在，请修改任务');
      if (Number(model.disabled) === 1) throw new Error('所选模型已停用');
      thinkingLevel = pickThinking(task.thinking_level);
      if (execMode === 'new_reuse' && task.last_chat_id) {
        const lastId = Number(task.last_chat_id);
        const prev = Number.isInteger(lastId) && lastId > 0
          ? db.prepare('SELECT c.id, c.project_id FROM ai_chats c WHERE c.id = ? AND c.user_id = 1').get(lastId)
          : null;
        const wantPid = Number(task.project_id) || 0;
        const sameWorkspace = !wantPid || (prev && Number(prev.project_id || 0) === wantPid);
        if (prev && sameWorkspace) {
          useChat = lastId;
          chatId = lastId;
        }
      }
    }
    const payload = {
      model_row_id: model.id,
      pool: [model.id],
      content: task.prompt,
      agent: true,
      plan_mode: false,
      readonly: false,
      // Keep the execution session's approval mode, or inherit the global default for a new session.
      thinking_level: thinkingLevel,
    };
    if (useChat) payload.chat_id = useChat;
    else if (execMode !== 'existing' && Number(task.project_id) > 0) payload.project_id = Number(task.project_id);
    const r = await postChat(payload);
    if (r.chatId) chatId = Number(r.chatId);
    if (r.errorMsg) throw new Error(r.errorMsg);
    if (r.cancelled) throw new Error('本轮已取消');
    if (!r.statusOk) throw new Error('本轮未正常结束');
    replyText = r.replyText || '';
    ok = true;
  } catch (e) {
    errorText = String((e && e.message) || e).slice(0, 500);
  }
  const fresh = db.prepare('SELECT * FROM scheduled_tasks WHERE id = ?').get(tid);
  const isOnce = String((fresh && fresh.schedule_type) || task.schedule_type || '') === 'once';
  const rawNext = fresh && Number(fresh.enabled) === 1 && !isOnce ? nextRunMs(fresh, Date.now()) : null;
  const exhausted = fresh && Number(fresh.enabled) === 1 && !isOnce && rawNext == null && String(fresh.schedule_type) === 'rrule';
  const nextEnabled = isOnce || exhausted ? 0 : (fresh ? Number(fresh.enabled) : 0);
  const nextRun = nextEnabled === 1 ? rawNext : null;
  db.prepare(`UPDATE scheduled_tasks
      SET last_run_at = CURRENT_TIMESTAMP, last_status = ?, last_error = ?,
          last_chat_id = COALESCE(?, last_chat_id), next_run_at = ?, enabled = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?`).run(ok ? 'ok' : 'error', errorText, chatId, nextRun, nextEnabled, tid);
  maybeNotify(task, ok, replyText, errorText);
  console.log(`[scheduler] #${tid} ${source} ${ok ? '完成' : '失败'}${errorText ? '：' + errorText : ''}${chatId ? ' chat=' + chatId : ''}`);
  running.delete(tid);
  return { ok, chat_id: chatId, error: errorText, reply: replyText };
}

async function tick() {
  if (ticking) return;
  ticking = true;
  try {
    const now = Date.now();
    const due = db.prepare('SELECT id FROM scheduled_tasks WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ? ORDER BY next_run_at ASC').all(now);
    for (const row of due) {
      if (running.has(row.id)) continue;
      await runTask(row.id, { source: 'schedule' });
    }
  } catch (e) {
    console.error('[scheduler] tick 失败：', e && e.message);
  } finally {
    ticking = false;
  }
}

function start({ port, host } = {}) {
  selfPort = Number(port) || 0;
  selfHost = host || '127.0.0.1';
  if (!selfPort) return;
  // 补上早期/异常行缺失的下次运行时间
  try {
    const rows = db.prepare('SELECT * FROM scheduled_tasks WHERE enabled = 1 AND next_run_at IS NULL').all();
    const upd = db.prepare('UPDATE scheduled_tasks SET next_run_at = ? WHERE id = ?');
    for (const row of rows) upd.run(nextRunMs(row, Date.now()), row.id);
  } catch (e) { /* 表不存在等启动阶段问题不阻塞服务 */ }
  if (timer) clearInterval(timer);
  timer = setInterval(() => { tick().catch(() => {}); }, 20000);
  if (typeof timer.unref === 'function') timer.unref();
  setTimeout(() => { tick().catch(() => {}); }, 1200).unref?.();
}

function stop() {
  if (timer) clearInterval(timer);
  timer = null;
}

module.exports = { start, stop, tick, runTask, isRunning: (id) => running.has(Number(id)), listRunning: () => [...running] };
