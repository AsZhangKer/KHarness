/** 快速定位条的轮次索引：把消息配成 { id, q, a }，并把全量历史索引与当前已加载消息合并。 */

export function clipLocator(s, n) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) + '…' : t;
}

/** 与旧版 JumpRail 的配对口径一致：user 消息 + 紧随其后的 assistant 消息（没有就给 …）。 */
export function turnsFromMessages(list) {
  const arr = Array.isArray(list) ? list : [];
  const out = [];
  for (let i = 0; i < arr.length; i++) {
    const m = arr[i];
    if (!m || m.role !== 'user') continue;
    const ai = arr[i + 1] && arr[i + 1].role === 'assistant' ? arr[i + 1] : null;
    out.push({
      id: m.id != null ? m.id : `tmp-${i}`,
      q: clipLocator(m.content, 48),
      a: clipLocator(ai?.content || '…', 64),
    });
  }
  return out;
}

/** 历史索引按轮次 id 合并本地消息；本地已加载的同 id 轮次优先（流式/新正文最新），本地新增轮次追加在末尾。 */
export function mergeLocatorTurns(historyTurns, messages) {
  const history = Array.isArray(historyTurns) ? historyTurns : [];
  const local = turnsFromMessages(messages);
  if (!history.length) return local;
  const localById = new Map();
  for (const t of local) {
    const key = String(t.id);
    if (!localById.has(key)) localById.set(key, t);
  }
  const out = [];
  const seen = new Set();
  for (const h of history) {
    if (!h || h.id == null) continue;
    const key = String(h.id);
    if (seen.has(key)) continue;
    seen.add(key);
    const mine = localById.get(key);
    out.push(mine ? { ...h, ...mine } : { id: h.id, q: String(h.q || ''), a: String(h.a || '…') });
  }
  // 新发但尚未进入历史索引的消息：只补数字 id 的正向/临时轮次，保持顺序。
  for (const t of local) {
    const key = String(t.id);
    if (seen.has(key)) continue;
    const n = Number(t.id);
    if (Number.isSafeInteger(n) && n > 0) {
      seen.add(key);
      out.push(t);
    } else if (!/^tmp-/.test(key)) {
      seen.add(key);
      out.push(t);
    }
  }
  return out;
}
