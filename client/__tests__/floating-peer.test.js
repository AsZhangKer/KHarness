import { expect, it, vi } from 'vitest';
const fixtures = vi.hoisted(() => ({ runs: [] }));
vi.mock('../src/api', () => ({ aiApi: { activeTurns: async () => ({ runs: fixtures.runs }) }, settingsApi: {} }));

it('后台对端会话收到结束后退出思考，重连能清理遗漏的终态', async () => {
  let stream;
  vi.stubGlobal('EventSource', class { constructor() { stream = this; } });
  try {
    const { useChatStore } = await import('../src/features/chat/chatStore');
    const store = useChatStore();
    const emit = (chat_id, run_id, evt) => stream.onmessage({ data: JSON.stringify({ chat_id, run_id, from:'phone', evt }) });
    store.state.chatId = 1;
    emit(2, 'r2', { t:'reason', text:'后台思考' });
    emit(3, 'r3', { t:'delta', text:'另一会话' });
    expect(store.state.msgBuf[2].at(-1)._floatingPhase).toEqual('thinking');
    expect(store.state.msgBuf[3].at(-1)._floatingPhase).toEqual('output');
    emit(2, 'r2', { t:'delta', text:'后台正文' });
    emit(2, 'r2', { t:'done', context_used:10, context_limit:100 });
    expect(store.state.msgBuf[2].at(-1)).toMatchObject({ content:'后台正文', _floatingPhase:'done' });
    expect(store.state.busyChats[2]).toBeUndefined();
    expect(store.state.busyChats[3]).toBe(true);
    emit(3, 'r3', { t:'question', id:'pending-3', question:'后台问题' });
    expect(store.state.questions[3].id).toBe('pending-3');
    stream.onopen();
    await vi.waitFor(() => expect(store.state.busyChats[3]).toBeUndefined());
    expect(store.state.questions[3]).toBeUndefined();
    expect(store.state.msgBuf[3].at(-1)).toMatchObject({ content:'另一会话', _floatingPhase:'error' });
    expect(store.state.messages).toEqual([]);
  } finally { vi.unstubAllGlobals(); }
});
