/** 消息轮次映射：与后端会话引用使用同一口径（只统计可见、未归档/未完成、无 speaker 的正文消息）。 */
export function messageRoundIndexes(messages = []) {
  const list = Array.isArray(messages) ? messages : [];
  const result = new Array(list.length).fill(null);
  const visible = (m) => {
    if (!m || (m.role !== 'user' && m.role !== 'assistant')) return false;
    if (m.speaker || m.archived || m.unfinished) return false;
    return String(m.content ?? '').trim() !== '';
  };
  if (!list.some((m) => m?.role === 'user' && visible(m))) return result;
  let round = 0;
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const m = list[i];
    if (!visible(m)) continue;
    result[i] = round;
    if (m.role === 'user') round += 1;
  }
  return result;
}

/**
 * 框选命中：传入消息矩形（left/top/right/bottom + round），返回与选区相交的轮次下标（升序去重）。
 * 只碰到边线不算命中，和常见桌面框选一致。
 */
export function intersectRounds(rects = [], box = {}) {
  if (!box || !Number.isFinite(box.left) || !Number.isFinite(box.top)
    || !Number.isFinite(box.right) || !Number.isFinite(box.bottom)) return [];
  const hit = new Set();
  for (const item of rects || []) {
    const round = Number(item?.round);
    if (!Number.isInteger(round) || round < 0) continue;
    const left = Number(item.left), top = Number(item.top), right = Number(item.right), bottom = Number(item.bottom);
    if (![left, top, right, bottom].every(Number.isFinite)) continue;
    if (left < box.right && right > box.left && top < box.bottom && bottom > box.top) hit.add(round);
  }
  return [...hit].sort((a, b) => a - b);
}

/**
 * 生成引用后缀（不含冒号）。
 * 选区按从新到旧的下标排序：连续用 a~b，离散用 a,b,c。
 */
export function formatRoundSuffix(indexes = []) {
  const list = [...new Set((indexes || []).map(Number).filter((n) => Number.isInteger(n) && n >= 0))]
    .sort((a, b) => a - b);
  if (!list.length) return '';
  const value = (n) => (n === 0 ? 'latest' : `-${n}`);
  if (list.length === 1) return value(list[0]);
  const contiguous = list[list.length - 1] - list[0] + 1 === list.length;
  return contiguous ? `${value(list[0])}~${value(list[list.length - 1])}` : list.map(value).join(',');
}
