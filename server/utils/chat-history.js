// 会话历史读取：分页、轨迹读取预算及兼容旧版正文。

// 旧版 Agent 把工具调用日志以 "[工具调用记录]\n▶ ..." 拼进 assistant 文本尾巴。
// 现在工具已改为独立的 steps(折叠 diff 块),此尾巴属残留垃圾,统一剥离
// (同时应用于消息入库前、载入显示、以及上游上下文,避免污染)。
function stripLegacyToolLog(content) {
  if (typeof content !== 'string') return content;
  const i = content.indexOf('[工具调用记录]');
  if (i === -1) return content;
  return content.slice(0, i).trimEnd();
}

function readHistoryPage(db, id, { limit, before, deferSteps = false }) {
  const whereMore = before > 0 ? ' AND msg.id < ?' : '';
  const sql = `SELECT msg.id, msg.role, msg.content, msg.reasoning,
      (typeof(msg.steps_json) = 'text' AND msg.steps_json <> '') AS has_steps,
      msg.unfinished, msg.created_at, msg.speaker, msg.prompt_bypass, msg.usage_json, msg.turn_context_json, msg.work_ms, am.display_name AS model_name
    FROM ai_chat_messages msg LEFT JOIN ai_models am ON msg.model_row_id = am.id
    WHERE msg.chat_id = ?${whereMore}
    ORDER BY msg.id ${limit > 0 ? 'DESC' : 'ASC'}${limit > 0 ? ' LIMIT ' + limit : ''}`;
  const params = before > 0 ? [id, before] : [id];
  let messages = db.prepare(sql).all(...params);
  // 分页时是按 id DESC 取的（要的是「最近 N 条」），取回来再翻成正序
  if (limit > 0) messages = messages.reverse();
  // 还有没有更早的：给界面决定要不要显示「加载更早」
  let hasMore = false;
  if (limit > 0 && messages.length) {
    const first = messages[0].id;
    hasMore = !!db.prepare('SELECT 1 FROM ai_chat_messages WHERE chat_id = ? AND id < ? LIMIT 1').get(id, first);
  }
  // 旧版消息 content 尾巴烧着 "[工具调用记录]\n▶ ...",剥离后仅保留 AI 正文,
  // 工具调用均以 steps 呈现(新版)或不再展示(旧版)
  /* 历史轨迹折叠（**只分批，不裁内容**）：一条会话几百条消息、每条几十 KB 到几 MB 的轨迹，
   * 全量回给界面就是几十兆。策略是「最近若干条 + 累计不超过体积预算」带完整轨迹，
   * 更早的只回 steps_folded 标记 —— 库里一个字节没动，界面点「加载轨迹」按需取
   *（GET /chats/:id/messages/:mid/steps，返回原文）。
   * 只按条数（原先是 60 条）不看体积会漏：实测 60 条 × 2MB 仍然是 120MB 的响应，
   * 所以两个条件同时卡，谁先到谁生效。 */
  const FOLD_KEEP = deferSteps ? 8 : 60;
  const FOLD_BYTES = deferSteps ? 128 * 1024 : 8 * 1024 * 1024;
  let trailBytes = 0;
  const stepsById = new Map();
  const candidateIds = messages.slice(-FOLD_KEEP).filter((m) => m.has_steps).map((m) => m.id);
  if (candidateIds.length) {
    const stmt = db.prepare(`SELECT id, steps_json FROM ai_chat_messages
      WHERE chat_id = ? AND id IN (${candidateIds.map(() => '?').join(',')})
        AND length(CAST(steps_json AS BLOB)) <= ? ORDER BY id DESC`);
    // SQLite filters oversized rows before transferring JSON to JS. Deferred traces stay intact.
    for (const { id: mid, steps_json: raw } of stmt.iterate(id, ...candidateIds, FOLD_BYTES)) {
      const bytes = Buffer.byteLength(raw);
      if (trailBytes + bytes > FOLD_BYTES) break;
      trailBytes += bytes;
      try { stepsById.set(mid, JSON.parse(raw)); } catch { stepsById.set(mid, null); }
    }
  }
  for (const m of messages) {
    if (m.role === 'assistant') m.content = stripLegacyToolLog(m.content);
    if (m.has_steps) {
      m.steps = stepsById.get(m.id) ?? null;
      if (!stepsById.has(m.id)) m.steps_folded = true;
    }
    delete m.has_steps;
    // 本轮 token 明细：右栏那四格与消息上那颗「入 · 出」都读它（以前只活在内存里，刷新就没）
    if (typeof m.usage_json === 'string' && m.usage_json) {
      try { m.usage = JSON.parse(m.usage_json); } catch (e) { m.usage = null; }
    } else {
      m.usage = null;
    }
    delete m.usage_json;
    try { m.turn_context = m.turn_context_json ? JSON.parse(m.turn_context_json) : null; }
    catch { m.turn_context = null; }
    delete m.turn_context_json;
  }
  return { messages, hasMore };
}

module.exports = { readHistoryPage, stripLegacyToolLog };
