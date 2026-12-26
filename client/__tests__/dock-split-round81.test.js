import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createApp, h, nextTick } from 'vue';

const calls = vi.hoisted(() => ({ toast: [] }));
vi.mock('../src/api', () => ({
  aiApi: new Proxy({}, {
    get: (t, k) => (...a) => {
      if (k === 'getBackground') return Promise.resolve({ tasks: [], hidden: 0 });
      if (k === 'getSubagents') return Promise.resolve([]);
      if (k === 'getChat') return Promise.resolve({ chat: {}, messages: [], tasks: [], usage: {} });
      return Promise.resolve(k === 'getProjects' || k === 'getChats' || k === 'getTasks' ? [] : null);
    },
  }),
  settingsApi: { getAll: () => Promise.resolve({}), update: () => Promise.resolve({}), appInfo: () => Promise.resolve({}) },
  voiceApi: {}, relayApi: {}, default: {},
}));
vi.mock('../src/stores/toast', () => ({ toast: (...a) => { calls.toast.push(a); } }));
vi.mock('../src/stores/confirm', () => ({ confirmDialog: () => Promise.resolve(true) }));
vi.mock('../src/features/chat/chatStream', () => ({
  openChatStream: () => ({ abort() {}, done: new Promise(() => {}) }),
  openPressStream: () => ({ abort() {}, done: Promise.resolve() }),
}));

const ChatDock = (await import('../src/features/chat/ChatDock.vue')).default;
const KTabs = (await import('../src/ui/KTabs.vue')).default;
const { browserStore } = await import('../src/stores/browser');
const { panelDrawers } = await import('../src/features/chat/chat-layout');

const alive = [];
function mount(Comp, props = {}) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const app = createApp({ render: () => h(Comp, props) });
  app.mount(host);
  alive.push(() => { app.unmount(); host.remove(); });
  return host;
}
async function flush(n = 5) {
  for (let i = 0; i < n; i++) { await nextTick(); await new Promise((r) => setTimeout(r, 0)); }
}
function pointer(type, x, y, target) {
  const ev = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y });
  Object.defineProperty(ev, 'pointerId', { value: 1 });
  Object.defineProperty(ev, 'isPrimary', { value: true });
  target.dispatchEvent(ev);
  return ev;
}

beforeEach(() => {
  calls.toast.length = 0;
  localStorage.clear();
  localStorage.setItem('kh.dock.tabs', JSON.stringify(['plan', 'bg', 'agents', 'usage']));
  localStorage.setItem('kh.dock.tabs.cu_backfilled', '1');
});
afterEach(() => {
  while (alive.length) { try { alive.pop()(); } catch (e) { /* 已卸 */ } }
  document.body.innerHTML = '';
  vi.useRealTimers();
});

describe('右侧栏上下分屏', () => {
  it('拖动顶部标签页向下：分成两栏，标题带图标和名称，默认等高', async () => {
    const host = mount(ChatDock, { tasks: [{ id: 1, status: 'pending', content: '测试任务' }], history: [], usage: {} });
    await flush();
    expect(host.querySelectorAll('.dock-body > .dock-pane').length).toBe(1);
    expect(host.querySelector('.dock-pane-head')).toBeNull();

    const tab = host.querySelector('.dock-tabs button[data-tab-id="bg"]');
    expect(tab).toBeTruthy();
    pointer('pointerdown', 40, 18, tab);
    pointer('pointermove', 40, 40, window);
    await nextTick();
    expect(host.querySelector('.dock-drop-guide')?.textContent).toContain('继续向下');
    pointer('pointermove', 42, 60, window);
    await nextTick();
    expect(host.querySelector('.dock-drop-guide')?.classList.contains('ready')).toBe(true);
    pointer('pointerup', 42, 60, window);
    await flush();

    const panes = host.querySelectorAll('.dock-body > .dock-pane');
    expect(panes.length).toBe(2);
    expect(host.querySelectorAll('.dock-splitter').length).toBe(1);
    expect(panes[0].getAttribute('data-tab')).toBe('plan');
    expect(panes[1].getAttribute('data-tab')).toBe('bg');
    expect(panes[1].querySelector('.dock-pane-head').textContent).toContain('后台');
    expect(panes[1].querySelector('.dock-pane-head .ui-announcement__tab-icon, .dock-pane-head i')).toBeTruthy();
    expect(parseFloat(panes[0].style.flexGrow)).toBeCloseTo(0.5, 4);
    expect(parseFloat(panes[1].style.flexGrow)).toBeCloseTo(0.5, 4);
    // 分出去的那一页暂时从顶部标签条消失，直到下方面板被关掉才放回来。
    expect(host.querySelector('.dock-tabs button[data-tab-id="bg"]')).toBeNull();
    expect(host.querySelector('.dock-tabs button[data-tab-id="plan"]')).toBeTruthy();
    expect(JSON.parse(localStorage.getItem('kh.dock.split')).tabs).toEqual(['bg']);
  });

  it('最多分三个；关闭按钮可收起下方面板，拖动横条可调高度，双击横条恢复等分', async () => {
    const host = mount(ChatDock, { tasks: [], history: [], usage: {} });
    await flush();
    const dragDown = async (id) => {
      const tab = host.querySelector(`.dock-tabs button[data-tab-id="${id}"]`);
      pointer('pointerdown', 30, 18, tab);
      pointer('pointermove', 30, 70, window);
      pointer('pointerup', 30, 70, window);
      await flush();
    };
    await dragDown('bg');
    await dragDown('agents');
    let panes = host.querySelectorAll('.dock-body > .dock-pane');
    expect(panes.length).toBe(3);
    expect(host.querySelectorAll('.dock-splitter').length).toBe(2);
    for (const p of panes) expect(parseFloat(p.style.flexGrow)).toBeCloseTo(1 / 3, 3);

    await dragDown('usage');
    expect(host.querySelectorAll('.dock-body > .dock-pane').length).toBe(3);
    expect(calls.toast.some((t) => String(t[0]).includes('最多分三个'))).toBe(true);

    // 拖第一根横条往下 24px（Body 定高 120）：相邻两栏 A 涨 0.2 到 0.533，B 降到 0.133
    Object.defineProperty(host.querySelector('.dock-body'), 'clientHeight', { value: 120, configurable: true });
    let splitter = host.querySelectorAll('.dock-splitter')[0];
    pointer('pointerdown', 100, 100, splitter);
    pointer('pointermove', 100, 124, window);
    pointer('pointerup', 100, 124, window);
    await flush();
    panes = host.querySelectorAll('.dock-body > .dock-pane');
    expect(parseFloat(panes[0].style.flexGrow)).toBeGreaterThan(0.45);
    expect(parseFloat(panes[1].style.flexGrow)).toBeLessThan(0.2);

    splitter = host.querySelectorAll('.dock-splitter')[0];
    splitter.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
    await flush();
    panes = host.querySelectorAll('.dock-body > .dock-pane');
    for (const p of panes) expect(parseFloat(p.style.flexGrow)).toBeCloseTo(1 / 3, 3);

    host.querySelector('.dock-pane-close').click();
    await flush();
    expect(host.querySelectorAll('.dock-body > .dock-pane').length).toBe(2);
    expect(host.querySelectorAll('.dock-splitter').length).toBe(1);
    // 关掉第一块分屏后，「后台」回到顶部标签条。
    expect(host.querySelector('.dock-tabs button[data-tab-id="bg"]')).toBeTruthy();
    expect(host.querySelector('.dock-tabs button[data-tab-id="agents"]')).toBeNull();
  });

  it('拖当前激活标签页向下时，顶部切到另一页，下方保留被拖的那一页', async () => {
    const host = mount(ChatDock, { tasks: [], history: [], usage: {} });
    await flush();
    const active = host.querySelector('.dock-tabs button[data-tab-id="plan"]');
    expect(active.classList.contains('is-active')).toBe(true);
    pointer('pointerdown', 30, 18, active);
    pointer('pointermove', 30, 72, window);
    pointer('pointerup', 30, 72, window);
    await flush();
    const panes = host.querySelectorAll('.dock-body > .dock-pane');
    expect(panes.length).toBe(2);
    expect(panes[0].getAttribute('data-tab')).toBe('bg');
    expect(panes[1].getAttribute('data-tab')).toBe('plan');
    expect(host.querySelector('.dock-tabs button[data-tab-id="plan"]')).toBeNull();
    expect(host.querySelector('.dock-tabs button[data-tab-id="bg"]').classList.contains('is-active')).toBe(true);

    // 关掉分出去的「计划」：它回到顶部标签条里，顶栏现有标签顺序不变。
    host.querySelector('.dock-pane-close').click();
    await flush();
    expect(host.querySelectorAll('.dock-body > .dock-pane').length).toBe(1);
    expect([...host.querySelectorAll('.dock-tabs button[data-tab-id]')].map((b) => b.getAttribute('data-tab-id')))
      .toEqual(['plan', 'bg', 'agents', 'usage']);
  });

  it('分屏与高度比例写入 localStorage，切页/重启（重新挂载）后保留且顶部仍隐藏分屏页', async () => {
    const props = { tasks: [], history: [], usage: {} };
    const first = mount(ChatDock, props);
    await flush();
    const tab = first.querySelector('.dock-tabs button[data-tab-id="bg"]');
    pointer('pointerdown', 30, 18, tab);
    pointer('pointermove', 30, 72, window);
    pointer('pointerup', 30, 72, window);
    await flush();
    expect(first.querySelector('.dock-tabs button[data-tab-id="bg"]')).toBeNull();

    Object.defineProperty(first.querySelector('.dock-body'), 'clientHeight', { value: 120, configurable: true });
    const splitter = first.querySelector('.dock-splitter');
    pointer('pointerdown', 100, 100, splitter);
    pointer('pointermove', 100, 112, window);
    pointer('pointerup', 100, 112, window);
    await flush();
    const saved = JSON.parse(localStorage.getItem('kh.dock.split'));
    expect(saved.tabs).toEqual(['bg']);
    expect(saved.ratios[0]).toBeCloseTo(0.6, 3);
    expect(saved.ratios[1]).toBeCloseTo(0.4, 3);

    alive.pop()();   // 模拟切页/重启：组件卸载后重新挂载
    const second = mount(ChatDock, props);
    await flush();
    const panes = second.querySelectorAll('.dock-body > .dock-pane');
    expect([...panes].map((p) => p.getAttribute('data-tab'))).toEqual(['plan', 'bg']);
    expect(parseFloat(panes[0].style.flexGrow)).toBeCloseTo(0.6, 3);
    expect(parseFloat(panes[1].style.flexGrow)).toBeCloseTo(0.4, 3);
    expect(second.querySelector('.dock-tabs button[data-tab-id="bg"]')).toBeNull();

    second.querySelector('.dock-pane-close').click();
    await flush();
    expect(second.querySelector('.dock-tabs button[data-tab-id="bg"]')).toBeTruthy();
    expect(JSON.parse(localStorage.getItem('kh.dock.split')).tabs).toEqual([]);
  });

  it('至少留一个顶部标签页：仅剩一页时不能把它分出去', async () => {
    localStorage.setItem('kh.dock.tabs', JSON.stringify(['plan']));
    const host = mount(ChatDock, { tasks: [], history: [], usage: {} });
    await flush();
    const tab = host.querySelector('.dock-tabs button[data-tab-id="plan"]');
    pointer('pointerdown', 30, 18, tab);
    pointer('pointermove', 30, 72, window);
    pointer('pointerup', 30, 72, window);
    await flush();
    expect(host.querySelectorAll('.dock-body > .dock-pane').length).toBe(1);
    expect(host.querySelector('.dock-tabs button[data-tab-id="plan"]')).toBeTruthy();
    expect(calls.toast.some((t) => String(t[0]).includes('至少保留一个顶部标签页'))).toBe(true);
  });

  it('本地存的分屏数据会清洗：去重、忽略不存在/未显示的页、非法比例回落到等分', async () => {
    localStorage.setItem('kh.dock.split', JSON.stringify({ tabs: ['bg', 'bg', 'plan', 'nope'], ratios: [0, 1, 2] }));
    const host = mount(ChatDock, { tasks: [], history: [], usage: {} });
    await flush();
    const panes = host.querySelectorAll('.dock-body > .dock-pane');
    expect([...panes].map((p) => p.getAttribute('data-tab'))).toEqual(['agents', 'bg', 'plan']);
    expect([...host.querySelectorAll('.dock-tabs button[data-tab-id]')].map((b) => b.getAttribute('data-tab-id')))
      .toEqual(['agents', 'usage']);
    for (const p of panes) expect(parseFloat(p.style.flexGrow)).toBeCloseTo(1 / 3, 3);
  });
});

describe('KTabs 图标与名称', () => {
  const items = [
    { id: 'a', label: '计划', icon: 'fas fa-list-check' },
    { id: 'b', label: '后台', icon: 'fas fa-gears' },
  ];
  it('空间充足时同时显示左图标和右名称；不足时只留图标', async () => {
    const host = mount(KTabs, { items, modelValue: 'a' });
    await flush(2);
    const root = host.querySelector('.k-tabs');
    Object.defineProperty(root, 'clientWidth', { value: 520, configurable: true });
    Object.defineProperty(root, 'scrollWidth', { value: 300, configurable: true });
    window.dispatchEvent(new Event('resize'));
    await nextTick();
    expect(root.classList.contains('compact')).toBe(false);
    const btn = root.querySelector('.ui-announcement__tab');
    expect(btn.children[0].classList.contains('ui-announcement__tab-icon')).toBe(true);
    expect(btn.children[1].textContent).toBe('计划');

    Object.defineProperty(root, 'clientWidth', { value: 190, configurable: true });
    Object.defineProperty(root, 'scrollWidth', { value: 430, configurable: true });
    window.dispatchEvent(new Event('resize'));
    await nextTick();
    expect(root.classList.contains('compact')).toBe(true);
    expect(btn.querySelector('.k-tab-label')).toBeNull();
    expect(btn.querySelector('.ui-announcement__tab-icon')).toBeTruthy();
  });
});

describe('内置浏览器宽度', () => {
  it('宽度夹在 280–900，默认 420，可保存与复位；拖动期间不会自动收起', () => {
    vi.useFakeTimers();
    const st = browserStore.state;
    st.open = false; st.pinned = false; st.working = false; st.resizing = false;
    browserStore.setWidth(100);
    expect(st.width).toBe(280);
    browserStore.setWidth(2000);
    expect(st.width).toBe(900);
    browserStore.setWidth(600);
    browserStore.saveWidth();
    expect(localStorage.getItem('kh.browser_w')).toBe('600');
    browserStore.resetWidth();
    expect(st.width).toBe(420);
    expect(localStorage.getItem('kh.browser_w')).toBe('420');

    browserStore.expand();
    expect(st.open).toBe(true);
    vi.advanceTimersByTime(20050);
    expect(st.open).toBe(false);

    browserStore.expand();
    browserStore.setResizing(true);
    vi.advanceTimersByTime(30000);
    expect(st.open).toBe(true);
    browserStore.setResizing(false);
    vi.advanceTimersByTime(20050);
    expect(st.open).toBe(false);
    st.open = false;
  });

  it('布局判定会把浏览器实际宽度算进去', () => {
    expect(panelDrawers(1300, true, false, 260, 300, 420)).toBe(false);
    expect(panelDrawers(1300, true, false, 260, 300, 700)).toBe(true);
  });

  it('浏览器栏使用宽度变量，并保留双击复位/拖动时不收起的接线', () => {
    const panel = readFile('client/src/features/chat/BrowserPanel.vue');
    const page = readFile('client/src/features/chat/ChatPage.vue');
    expect(panel).toContain('--browser-w');
    expect(page).toContain('browser-resizer');
    expect(page).toContain('startBrowserDrag($event)');
    expect(page).toContain('browserStore.resetWidth()');
    expect(page).toContain('browserStore.setResizing(true)');
  });
});

const ROOT = path.resolve(__dirname, '../..');
function readFile(p) { return fs.readFileSync(path.join(ROOT, p), 'utf8'); }
