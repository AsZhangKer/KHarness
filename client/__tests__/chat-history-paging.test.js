import { describe, expect, it, vi } from 'vitest';

const { getChat, getChatContextUsage, getInsert } = vi.hoisted(() => ({
  getChat: vi.fn(), getChatContextUsage: vi.fn(), getInsert: vi.fn(),
}));
vi.mock('../src/api', () => ({
  aiApi: { getChat, getChatContextUsage, getInsert, getChatSkills: async () => ({}) },
  settingsApi: { getAll: async () => ({}) },
}));

const { useChatStore } = await import('../src/features/chat/chatStore');
const message = (id) => ({ id, role: 'user', content: String(id) });
function defer() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}
function setup() {
  const store = useChatStore();
  getChatContextUsage.mockReset().mockResolvedValue({});
  getInsert.mockReset().mockResolvedValue({});
  getChat.mockReset().mockImplementation(async (id) => ({
    chat: { id }, messages: [message(id * 100)], has_more: true,
  }));
  return store;
}

describe('长会话分页', () => {
  it('侧栏和用量未返回也能完成切换，迟到的结果不能覆盖当前会话', async () => {
    const store = setup();
    const oldUsage = defer();
    const oldSidecar = defer();
    getChatContextUsage.mockReturnValueOnce(oldUsage.promise).mockResolvedValueOnce({ usage: { used: 222 } });
    getInsert.mockReturnValueOnce(oldSidecar.promise).mockResolvedValueOnce({ items: ['fresh'] });
    await store.openChat(1);
    expect(store.state.loading).toBe(false);
    expect(store.state.messages.map(m => m.id)).toEqual([100]);
    await store.openChat(2);
    await vi.waitFor(() => expect(store.state.insertItems).toEqual(['fresh']));
    oldSidecar.resolve({ items: ['stale'] });
    oldUsage.resolve({ usage: { used: 111 } });
    await Promise.all([oldSidecar.promise, oldUsage.promise]);
    expect(store.state.messages.map(m => m.id)).toEqual([200]);
    expect(store.state.insertItems).toEqual(['fresh']);
    expect(store.state.contextUsed).toBe(222);
  });
  it('同一游标在途时不重复请求，前插不替换流式消息数组', async () => {
    const store = setup();
    await store.openChat(1);
    const messages = store.state.messages;
    const page = defer();
    getChat.mockReturnValueOnce(page.promise);
    const loading = store.loadEarlier();
    expect(store.state.loadingEarlier).toBe(true);
    expect(await store.loadEarlier()).toBeUndefined();
    expect(getChat).toHaveBeenCalledTimes(2);
    expect(getChat).toHaveBeenLastCalledWith(1, { limit: 20, before: 100, history_only: 1, defer_steps: 1 });
    page.resolve({ messages: [message(95), message(98), message(100)], has_more: false });
    expect(await loading).toBe(2);
    expect(store.state.messages).toBe(messages);
    expect(messages.map((m) => m.id)).toEqual([95, 98, 100]);
    expect(store.state.loadingEarlier).toBe(false);
    expect(store.state.hasMoreEarlier).toBe(false);
  });

  it('A→B→A 后，旧的 A 页不能覆盖新结果或结束新请求的加载态', async () => {
    const store = setup();
    await store.openChat(1);
    const stalePage = defer();
    getChat.mockReturnValueOnce(stalePage.promise);
    const stale = store.loadEarlier();
    await store.openChat(2);
    await store.openChat(1);
    const freshPage = defer();
    getChat.mockReturnValueOnce(freshPage.promise);
    const fresh = store.loadEarlier();
    stalePage.resolve({ messages: [message(90)], has_more: false });
    await stale;
    expect(store.state.messages.map((m) => m.id)).toEqual([100]);
    expect(store.state.loadingEarlier).toBe(true);
    freshPage.resolve({ messages: [message(99)], has_more: false });
    await fresh;
    expect(store.state.messages.map((m) => m.id)).toEqual([99, 100]);
    expect(store.state.loadingEarlier).toBe(false);
  });
});
