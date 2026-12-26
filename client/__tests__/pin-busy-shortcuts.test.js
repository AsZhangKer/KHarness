/** 置顶图钉/排序、右键复制会话ID入口、繁忙时发送快捷键映射与设置持久化。 */
import { describe, it, expect, vi, beforeEach, afterEach, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createApp, h, nextTick, ref } from 'vue';

const { updateMock, getAllMock } = vi.hoisted(() => ({
  updateMock: vi.fn(() => Promise.resolve({})),
  getAllMock: vi.fn(() => Promise.resolve({})),
}));
vi.mock('../src/api', () => ({
  aiApi: new Proxy({}, { get: () => async () => null }),
  settingsApi: { getAll: getAllMock, update: updateMock, appInfo: () => Promise.resolve({}) },
}));

const ChatRail = (await import('../src/features/chat/ChatRail.vue')).default;
const ChatComposer = (await import('../src/features/chat/ChatComposer.vue')).default;
const { uiPrefs } = await import('../src/stores/prefs');

const root = path.resolve(__dirname, '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const alive = [];
beforeAll(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  }
});
beforeEach(() => {
  updateMock.mockClear();
  getAllMock.mockClear();
  uiPrefs.state.busyQueueShortcut = 'enter';
});
afterEach(() => {
  while (alive.length) { try { alive.pop()(); } catch (e) { /* ignore */ } }
  document.body.innerHTML = '';
});

describe('项目/会话置顶与右键复制会话ID', () => {
  it('项目与会话置顶项排在前面，并显示图钉图标（繁忙的置顶会话也保留图钉）', async () => {
    const projects = [
      { id: 1, name: '置顶项目', root_path: 'D:/p1', sort_order: 9, pinned: 1, open: true },
      { id: 2, name: '普通项目', root_path: 'D:/p2', sort_order: 1, pinned: 0, open: true },
    ];
    const chats = [
      { id: 11, project_id: 1, title: '置顶会话', sort_order: 9, pinned: 1 },
      { id: 12, project_id: 1, title: '普通会话', sort_order: 1, pinned: 0 },
      { id: 21, title: '自由置顶', sort_order: 9, pinned: 1 },
      { id: 22, title: '自由普通', sort_order: 1, pinned: 0 },
    ];
    const host = document.createElement('div');
    document.body.appendChild(host);
    const app = createApp({ render: () => h(ChatRail, { projects, chats, hosts: [], activeChatId: 11, busyIds: [11], railW: 260 }) });
    app.mount(host);
    alive.push(() => { app.unmount(); host.remove(); });
    await nextTick();
    const projNames = [...host.querySelectorAll('.proj > .proj-head .name')].map((el) => el.textContent.trim());
    expect(projNames).toEqual(['置顶项目', '普通项目']);
    expect(host.querySelector('.proj > .proj-head .pin')).toBeTruthy();
    expect(host.querySelectorAll('.proj > .proj-head .pin').length).toBe(1);
    const projectChats = [...host.querySelectorAll('.proj .chat-row')].slice(0, 2);
    expect(projectChats.map((el) => el.querySelector('.name').textContent.trim())).toEqual(['置顶项目 / 置顶会话', '置顶项目 / 普通会话']);
    expect(projectChats[0].querySelector('.pin')).toBeTruthy();
    // 繁忙图标与图钉可同时出现
    expect(projectChats[0].querySelector('.pin')).toBeTruthy();
    expect(host.querySelectorAll('.chat-row .pin').length).toBeGreaterThanOrEqual(2);
  });

  it('会话右键菜单有「复制会话ID」「置顶会话」（项目会话也显示）；项目右键菜单有「置顶项目」', () => {
    const page = read('client/src/features/chat/ChatPage.vue');
    expect(page).toContain('复制会话ID');
    expect(page).toContain('function menuCopyId()');
    expect(page).toContain('navigator.clipboard.writeText(uuid)');
    expect(page).toContain("menu.item.pinned ? '取消置顶' : '置顶会话'");
    expect(page).toContain("menu.item.pinned ? '取消置顶' : '置顶项目'");
    expect(page).toContain('function menuPinProject()');
    expect(page).toContain('store.pinProject(p.id, !p.pinned)');
    expect(page).not.toContain('<!-- 固定会话只对自由会话开');
    const api = read('client/src/api/index.js');
    expect(api).toContain('pinProject: (id, pinned)');
    const store = read('client/src/features/chat/chatStore.js');
    expect(store).toContain('async function pinProject(id, pinned)');
    expect(store).toContain("'nu_pinned_projects'");
    expect(store).toContain("aiApi.updateChatSettings(id, { pinned: on ? 1 : 0 })");
  });
});

describe('繁忙时的发送行为快捷键', () => {
  function mountComposer(props = {}) {
    const draft = ref(props.modelValue ?? '要发的内容');
    const events = { send: 0, interject: 0 };
    const host = document.createElement('div');
    document.body.appendChild(host);
    const app = createApp({
      render: () => h(ChatComposer, {
        modelValue: draft.value,
        'onUpdate:modelValue': (v) => { draft.value = v; },
        onSend: () => { events.send += 1; },
        onInterject: () => { events.interject += 1; },
        ...props,
      }),
    });
    app.mount(host);
    alive.push(() => { app.unmount(); host.remove(); });
    return { host, events, draft };
  }
  function press(ta, opts) {
    const ev = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...opts });
    ta.dispatchEvent(ev);
    return ev;
  }

  it('默认：繁忙时 Ctrl+Enter 立即插话，Enter 加入队列（submit）', async () => {
    const { host, events } = mountComposer({ busy: true });
    await nextTick();
    const ta = host.querySelector('textarea');
    expect(ta.placeholder).toContain('Ctrl + Enter 立即插话');
    const a = press(ta, { ctrlKey: true });
    await nextTick();
    expect(a.defaultPrevented).toBe(true);
    expect(events).toMatchObject({ interject: 1, send: 0 });
    press(ta, {});
    await nextTick();
    expect(events).toMatchObject({ interject: 1, send: 1 });
  });

  it('互换后：繁忙时 Enter 立即插话，Ctrl+Enter 加入队列；提示同步显示 Enter 立即插话', async () => {
    const { host, events } = mountComposer({ busy: true, queueShortcut: 'ctrl-enter', interjectShortcut: 'enter' });
    await nextTick();
    const ta = host.querySelector('textarea');
    expect(ta.placeholder).toContain('Enter 立即插话');
    expect(ta.placeholder).not.toContain('Ctrl + Enter 立即插话');
    expect(ta.title).toContain('Enter 立即插话');
    press(ta, {});
    await nextTick();
    expect(events).toMatchObject({ interject: 1, send: 0 });
    press(ta, { ctrlKey: true });
    await nextTick();
    expect(events).toMatchObject({ interject: 1, send: 1 });
  });

  it('空闲时普通 Enter 仍正常发送；互换后的 Ctrl+Enter 也走发送而不是插话', async () => {
    const { host, events } = mountComposer({ busy: false, queueShortcut: 'ctrl-enter', interjectShortcut: 'enter' });
    await nextTick();
    const ta = host.querySelector('textarea');
    press(ta, { ctrlKey: true });
    press(ta, {});
    await nextTick();
    expect(events).toMatchObject({ interject: 0, send: 2 });
  });

  it('设置页有「繁忙时的发送行为」且两个下拉互斥联动；保存映射到 busy_queue_shortcut', async () => {
    const page = read('client/src/features/settings/SettingsPage.vue');
    expect(page).toContain('繁忙时的发送行为');
    expect(page).toContain('加入队列的快捷键');
    expect(page).toContain('立即插话的快捷键');
    expect(page).toContain('function setBusyQueueShortcut');
    expect(page).toContain('function setBusyInterjectShortcut');
    expect(page).toContain("const busyInterjectShortcut = computed");
    expect(page).toContain("savePref({ busyQueueShortcut: queue })");
    const chat = read('client/src/features/chat/ChatPage.vue');
    expect(chat).toContain(':queue-shortcut="uiPrefs.state.busyQueueShortcut"');
    expect(chat).toContain(":interject-shortcut=\"uiPrefs.state.busyQueueShortcut === 'enter' ? 'ctrl-enter' : 'enter'\"");
    const prefs = read('client/src/stores/prefs.js');
    expect(prefs).toContain("busyQueueShortcut: 'busy_queue_shortcut'");
    expect(prefs).toContain("state.busyQueueShortcut = s.busy_queue_shortcut");

    uiPrefs.state.loaded = true;
    await uiPrefs.save({ busyQueueShortcut: 'ctrl-enter' });
    expect(updateMock).toHaveBeenLastCalledWith({ busy_queue_shortcut: 'ctrl-enter' });
    expect(uiPrefs.state.busyQueueShortcut).toBe('ctrl-enter');
    getAllMock.mockResolvedValueOnce({ busy_queue_shortcut: 'enter' });
    await uiPrefs.load(true);
    expect(uiPrefs.state.busyQueueShortcut).toBe('enter');
  });
});
