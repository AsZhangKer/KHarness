import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick } from 'vue';
import fs from 'node:fs';
import path from 'node:path';

const { interjectApi, toastMock } = vi.hoisted(() => ({
  interjectApi: vi.fn(),
  toastMock: vi.fn(),
}));
vi.mock('../src/api', () => ({
  aiApi: new Proxy({ interject: interjectApi }, {
    get: (target, key) => key in target ? target[key] : () => Promise.resolve(null),
  }),
  settingsApi: { getAll: () => Promise.resolve({}), update: () => Promise.resolve({}) },
}));
vi.mock('../src/stores/toast', () => ({ toast: toastMock, toastErr: vi.fn() }));
vi.mock('../src/features/chat/chatStream', () => ({
  openChatStream: () => ({ abort() {}, done: new Promise(() => {}) }),
  openPressStream: () => ({ abort() {}, done: Promise.resolve() }),
}));

const { useChatStore } = await import('../src/features/chat/chatStore');
const MessageQueue = (await import('../src/features/chat/MessageQueue.vue')).default;
const store = useChatStore();
const s = store.state;

describe('消息队列：编辑顺序与立刻插话', () => {
  beforeEach(() => {
    s.chatId = 7;
    s.queue = [
      { id: 1, text: '第一条', chatId: 7, attachments: [] },
      { id: 2, text: '第二条', chatId: 7, attachments: [] },
      { id: 3, text: '别条会话', chatId: 99, attachments: [] },
      { id: 4, text: '第三条', chatId: 7, attachments: [] },
    ];
    s.busyChats = {};
    s.drafts = {};
    interjectApi.mockReset();
    toastMock.mockReset();
  });
  afterEach(() => { document.body.innerHTML = ''; });

  it('只在当前会话内交换顺序，别条会话的位置不动', () => {
    expect(store.moveQueued(4, -1)).toBe(true);
    expect(s.queue.map((x) => x.id)).toEqual([1, 4, 2, 3]);
    expect(store.moveQueued(1, -1)).toBe(false);
    expect(store.moveQueued(1, 1)).toBe(true);
    expect(s.queue.map((x) => x.id)).toEqual([4, 1, 2, 3]);
  });

  it('修改内容会去掉首尾空白，空内容无附件时拒绝保存，单条删除不碰别条', () => {
    expect(store.updateQueued(1, '  改好了 \n')).toBe(true);
    expect(s.queue.find((x) => x.id === 1).text).toBe('改好了');
    expect(store.updateQueued(1, '   ')).toBe(false);
    store.removeQueued(2);
    expect(s.queue.map((x) => x.id)).toEqual([1, 3, 4]);
  });

  it('插话成功后从队列移除；服务端说已结束时立即补发这一条', async () => {
    interjectApi.mockResolvedValueOnce({ active: true });
    expect(await store.interjectQueued(1)).toBe(true);
    expect(interjectApi).toHaveBeenCalledWith(7, '第一条');
    expect(s.queue.map((x) => x.id)).toEqual([2, 3, 4]);
    s.busyChats = { 7: true }; // 模拟本地 busy 晚一拍清除：补发走队列入栈，不卡住
    interjectApi.mockResolvedValueOnce({ active: false });
    expect(await store.interjectQueued(2)).toBe(true);
    expect(s.queue.filter((x) => x.text === '第二条')).toHaveLength(1);
    expect(interjectApi).toHaveBeenLastCalledWith(7, '第二条');
  });

  it('有附件、超过上限、失败时保留队列项', async () => {
    s.queue[0].attachments = [{ name: '图.png' }];
    expect(await store.interjectQueued(1)).toBe(false);
    expect(interjectApi).not.toHaveBeenCalled();
    s.queue[0].attachments = [];
    s.queue[0].text = '字'.repeat(20001);
    expect(await store.interjectQueued(1)).toBe(false);
    s.queue[0].text = '第一条';
    interjectApi.mockRejectedValueOnce(new Error('网络断了'));
    expect(await store.interjectQueued(1)).toBe(false);
    expect(s.queue.some((x) => x.id === 1)).toBe(true);
  });

  it('队列栏可展开、查看全部、编辑并触发插话/删除事件', async () => {
    const events = { update: [], interject: [], remove: [] };
    const host = document.createElement('div');
    document.body.appendChild(host);
    const items = [
      { id: 1, text: '甲', attachments: [] },
      { id: 2, text: '乙', attachments: [] },
    ];
    const app = createApp({ render: () => h(MessageQueue, {
      items,
      onUpdate: (e) => events.update.push(e),
      onInterject: (e) => events.interject.push(e.id),
      onRemove: (e) => events.remove.push(e),
    }) });
    app.mount(host);
    await nextTick();
    expect(host.querySelector('.queue-panel')).toBe(null);
    host.querySelector('.queue-bar').click();
    await nextTick();
    expect(host.querySelectorAll('.qp-item').length).toBe(2);
    host.querySelectorAll('.qp-btn')[2].click(); // 编辑第一条
    await nextTick();
    const box = host.querySelector('.qp-edit textarea');
    box.value = '改后的甲';
    box.dispatchEvent(new Event('input'));
    await nextTick();
    const buttons = [...host.querySelectorAll('.qp-edit-actions .qp-btn')];
    buttons[1].click();
    expect(events.update).toEqual([{ id: 1, text: '改后的甲' }]);
    const rowButtons = [...host.querySelectorAll('.qp-item:first-child .qp-row .qp-btn')];
    rowButtons[3].click(); // 立刻插话
    expect(events.interject).toEqual([1]);
    rowButtons[4].click(); // 删除
    expect(events.remove).toEqual([1]);
    app.unmount();
  });

  it('队列条与输入框共用 --msg-w 宽度；定位条不靠位移居中且状态行高度固定', () => {
    const dir = path.resolve(__dirname, '../src');
    const queue = fs.readFileSync(path.join(dir, 'features/chat/MessageQueue.vue'), 'utf8');
    const page = fs.readFileSync(path.join(dir, 'features/chat/ChatPage.vue'), 'utf8');
    expect(queue).toMatch(/max-width:\s*var\(--msg-w,\s*860px\)/);
    expect(queue).toMatch(/\.queue-bar\s*\{[^}]*width:\s*100%/);
    expect(page).toMatch(/\.stream-wrap :deep\(\.jump-rail\)\s*\{[^}]*margin-block:\s*auto/);
    expect(page).not.toMatch(/\.stream-wrap :deep\(\.jump-rail\)\s*\{[^}]*translateY/);
    expect(page).toMatch(/\.run-status\s*\{[^}]*min-height:\s*28px/);
  });
});
