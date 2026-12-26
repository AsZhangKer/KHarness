/**
 * 聊天框上方的审批队列。
 * - 当前会话的审批始终显示；
 * - 开启「展示后台审批弹窗」后，其他会话的待审批按到达顺序排进同一队列；
 * - 只让队首显示（ChatComposer 只渲染 approvals[0]），后续条目等队首处理或超时后再展示。
 */
export function buildComposerApprovals(approvals, currentChatId, chats, showBackground) {
  const cur = Number(currentChatId) || 0;
  const all = Array.isArray(approvals) ? approvals : [];
  const list = showBackground
    ? all
    : all.filter((a) => !a.chat_id || Number(a.chat_id) === cur);
  return list.map((a) => {
    const chatId = Number(a.chat_id) || 0;
    if (!chatId || chatId === cur) return a;
    const chat = (chats || []).find((c) => Number(c.id) === chatId);
    return { ...a, _background: true, _chat_title: chat?.title || `会话 #${chatId}` };
  });
}
