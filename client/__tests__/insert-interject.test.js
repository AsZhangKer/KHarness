/** Ctrl+Enter 插话、待插话胶囊菜单与插话列表更新。 */
import { describe, it, expect, vi, beforeEach, afterEach, beforeAll } from 'vitest';
import { createApp, h, nextTick, ref } from 'vue';

const { interjectApi, setInsertsApi, addInsertApi, toastMock } = vi.hoisted(() => ({
  interjectApi: vi.fn(),
  setInsertsApi: vi.fn(),
  addInsertApi: vi.fn(),
  toastMock: vi.fn(),
}));
vi.mock('../src/api', () => ({
  aiApi: new Proxy({
    interject: interjectApi,
    setInserts: setInsertsApi,
    addInsert: addInsertApi,
  }, {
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
const ChatComposer = (await import('../src/features/chat/ChatComposer.vue')).default;
const InsertQueue = (await import('../src/features/chat/InsertQueue.vue')).default;
const store = useChatStore();
const s = store.state;
const alive = [];
beforeAll(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
});
beforeEach(() => {
  interjectApi.mockReset();
  setInsertsApi.mockReset();
  addInsertApi.mockReset();
  toastMock.mockReset();
  s.chatId = 7;
  s.draft = '';
  s.attachments = [];
  s.queue = [];
  s.insertItems = [];
  s.drafts = {};
  s.busyChats = {};
});
afterEach(() => {
  while (alive.length) { try { alive.pop(); } catch (e) { /* ignore */ } }
  document.body.innerHTML = '';
});

describe('输入框 Ctrl + Enter 立即插话', () => {
  it('提示文案包含 Ctrl + Enter；按下后发出 interject，不走 send / 队列', async () => {
    const draft = ref('立即插话内容');
    const onInterject = vi.fn();
    const onSend = vi.fn();
    const host = document.createElement('div');
    document.body.appendChild(host);
    const app = createApp({ render: () => h(ChatComposer, {
      modelValue: draft.value,
      'onUpdate:modelValue': (v) => { draft.value = v; },
      onInterject,
      onSend,
    }) });
    app.mount(host);
    alive.push(() => { app.unmount(); host.remove(); });
    await nextTick();
    const ta = host.querySelector('textarea');
    expect(ta.placeholder).toContain('Ctrl + Enter 立即插话');
    expect(ta.title).toContain('Ctrl + Enter 立即插话');
    const ev = new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true });
    ta.dispatchEvent(ev);
    await nextTick();
    expect(ev.defaultPrevented).toBe(true);
    expect(onInterject).toHaveBeenCalledTimes(1);
    expect(onSend).not.toHaveBeenCalled();
  });

  it('store.interjectDraft 成功加入待插入列表并清空输入草稿，不进入发送队列', async () => {
    s.draft = '  马上补一句  ';
    interjectApi.mockResolvedValueOnce({ active: true, items: ['已有插话', '马上补一句'] });
    expect(await store.interjectDraft()).toBe(true);
    expect(interjectApi).toHaveBeenCalledWith(7, '马上补一句');
    expect(s.draft).toBe('');
    expect(s.queue).toEqual([]);
    expect(s.insertItems).toEqual(['已有插话', '马上补一句']);
  });

  it('含附件或 @ 引用时不能插话，会提示并保留草稿', async () => {
    s.draft = '问问 @文件.txt';
    expect(await store.interjectDraft()).toBe(false);
    expect(interjectApi).not.toHaveBeenCalled();
    expect(s.draft).toBe('问问 @文件.txt');
    s.draft = '带附件';
    s.attachments = [{ name: 'a.png', isImage: true }];
    expect(await store.interjectDraft()).toBe(false);
    expect(interjectApi).not.toHaveBeenCalled();
    expect(s.draft).toBe('带附件');
    s.attachments = [];
  });

  it('replaceInserts 用服务端回执更新列表（编辑、排序、新增共用）', async () => {
    setInsertsApi.mockResolvedValueOnce({ items: ['改后', '新增'] });
    expect(await store.replaceInserts(['改后', '新增'])).toBe(true);
    expect(setInsertsApi).toHaveBeenCalledWith(7, ['改后', '新增']);
    expect(s.insertItems).toEqual(['改后', '新增']);
  });
});

describe('待插入插话胶囊菜单', () => {
  function mountMenu(initial = ['第一条', '第二条']) {
    const items = ref(initial);
    const events = { set: [], remove: [], clear: 0 };
    const host = document.createElement('div');
    document.body.appendChild(host);
    const app = createApp({
      setup() {
        return () => h(InsertQueue, {
          items: items.value,
          onSetItems: (list) => { events.set.push(list); items.value = list; },
          onRemove: (i) => events.remove.push(i),
          onClear: () => { events.clear += 1; },
        });
      },
    });
    app.mount(host);
    alive.push(() => { app.unmount(); host.remove(); });
    return { host, items, events };
  }
  const buttonByText = (root, text) => [...root.querySelectorAll('button')].find((b) => b.textContent.trim() === text);

  it('点击胶囊弹出类似队列的菜单，可编辑、上下移动、删除、新增和清空', async () => {
    const { host, events } = mountMenu();
    expect(host.textContent).toContain('插话 2 条待插入');
    host.querySelector('.iq-bar').click();
    await nextTick();
    const panel = document.getElementById('kh-insert-queue');
    expect(panel).toBeTruthy();
    expect(panel.querySelectorAll('.iq-item').length).toBe(2);

    // 编辑第一条
    buttonByText(panel.querySelectorAll('.iq-item')[0], '编辑').click();
    await nextTick();
    const edit = panel.querySelector('.iq-item textarea');
    edit.value = '第一条改好了';
    edit.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    buttonByText(panel.querySelector('.iq-item'), '保存').click();
    await nextTick();
    expect(events.set.at(-1)).toEqual(['第一条改好了', '第二条']);

    // 上移第二条
    buttonByText(panel.querySelectorAll('.iq-item')[1], '↑').click();
    await nextTick();
    expect(events.set.at(-1)).toEqual(['第二条', '第一条改好了']);

    // 新增一条
    const addBox = panel.querySelector('.iq-add textarea');
    addBox.value = '第三条新增';
    addBox.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    buttonByText(panel, '新增插话').click();
    await nextTick();
    expect(events.set.at(-1)).toEqual(['第二条', '第一条改好了', '第三条新增']);

    // 删除与清空
    buttonByText(panel.querySelectorAll('.iq-item')[0], '删除').click();
    expect(events.remove).toEqual([0]);
    buttonByText(panel, '清空全部').click();
    expect(events.clear).toBe(1);
  });

  it('清空到 0 条时菜单自动收起', async () => {
    const { host, items } = mountMenu(['只有一条']);
    host.querySelector('.iq-bar').click();
    await nextTick();
    expect(document.getElementById('kh-insert-queue')).toBeTruthy();
    items.value = [];
    await nextTick();
    await new Promise((r) => setTimeout(r, 220));
    expect(document.getElementById('kh-insert-queue')).toBeNull();
  });
});
