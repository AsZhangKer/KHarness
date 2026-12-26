/**
 * 右侧栏标签/分屏排序与持久化、收起后标签文字恢复、定位条长度真实生效回归。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createApp, h, nextTick, ref } from 'vue';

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
vi.mock('../src/stores/toast', () => ({ toast: () => {} }));
vi.mock('../src/stores/confirm', () => ({ confirmDialog: () => Promise.resolve(true) }));
vi.mock('../src/features/chat/chatStream', () => ({
  openChatStream: () => ({ abort() {}, done: new Promise(() => {}) }),
  openPressStream: () => ({ abort() {}, done: Promise.resolve() }),
}));

const ChatDock = (await import('../src/features/chat/ChatDock.vue')).default;
const KTabs = (await import('../src/ui/KTabs.vue')).default;
const JumpRail = (await import('../src/components/chat/JumpRail.vue')).default;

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
function setRect(el, left, top, width, height) {
  const r = { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON() { return this; } };
  el.getBoundingClientRect = () => r;
  return r;
}
const tabIds = (host) => [...host.querySelectorAll('.dock-tabs button[data-tab-id]')].map((b) => b.getAttribute('data-tab-id'));
const paneTabs = (host) => [...host.querySelectorAll('.dock-body > .dock-pane')].map((p) => p.getAttribute('data-tab'));

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('kh.dock.tabs', JSON.stringify(['plan', 'bg', 'agents', 'usage']));
  localStorage.setItem('kh.dock.tabs.cu_backfilled', '1');
});
afterEach(() => {
  while (alive.length) { try { alive.pop()(); } catch (e) { /* 已卸 */ } }
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('右侧栏顶部标签左右拖动排序', () => {
  it('拖到前面后顺序写入 localStorage，重新挂载仍保持且不会触发分屏', async () => {
    let host = mount(ChatDock, { tasks: [], history: [], usage: {} });
    await flush();
    expect(tabIds(host)).toEqual(['plan', 'bg', 'agents', 'usage']);

    setRect(host.querySelector('.dock-tabs'), 0, 0, 286, 34);
    const rects = { plan: [6, 57], bg: [63, 57], agents: [120, 70], usage: [190, 80] };
    for (const b of host.querySelectorAll('.dock-tabs button[data-tab-id]')) {
      const [x, w] = rects[b.getAttribute('data-tab-id')];
      setRect(b, x, 0, w, 26);
    }
    const usage = host.querySelector('.dock-tabs button[data-tab-id="usage"]');
    pointer('pointerdown', 200, 18, usage);
    pointer('pointermove', 20, 22, window);   // 横向为主：排序，不是向下分屏
    await nextTick();
    expect(host.querySelector('.dock-tabs-drop')).toBeTruthy();
    pointer('pointerup', 20, 22, window);
    await flush();

    expect(tabIds(host)).toEqual(['usage', 'plan', 'bg', 'agents']);
    expect(JSON.parse(localStorage.getItem('kh.dock.tabs'))).toEqual(['usage', 'plan', 'bg', 'agents']);
    expect(host.querySelectorAll('.dock-body > .dock-pane').length).toBe(1);

    alive.pop()(); // 模拟切页/重启
    host = mount(ChatDock, { tasks: [], history: [], usage: {} });
    await flush();
    expect(tabIds(host)).toEqual(['usage', 'plan', 'bg', 'agents']);
  });
});

describe('分屏面板上下拖动排序与持久化', () => {
  it('三栏时把最下方拖到最上方：面板与分屏记录一起重排，重新挂载保留', async () => {
    localStorage.setItem('kh.dock.split', JSON.stringify({ tabs: ['bg', 'agents'], ratios: [0.5, 0.25, 0.25] }));
    let host = mount(ChatDock, { tasks: [], history: [], usage: {} });
    await flush();
    expect(paneTabs(host)).toEqual(['plan', 'bg', 'agents']);
    const panes = () => [...host.querySelectorAll('.dock-body > .dock-pane')];
    setRect(host.querySelector('.dock-body'), 0, 34, 280, 300);
    panes().forEach((p, i) => setRect(p, 0, 34 + i * 100, 280, 100));

    const header = panes()[2].querySelector('.dock-pane-head');
    expect(header).toBeTruthy();
    pointer('pointerdown', 60, 250, header);
    pointer('pointermove', 60, 40, window);
    await nextTick();
    expect(host.querySelector('.dock-pane-drop')).toBeTruthy();
    pointer('pointerup', 60, 40, window);
    await flush();

    expect(paneTabs(host)).toEqual(['agents', 'plan', 'bg']);
    expect(JSON.parse(localStorage.getItem('kh.dock.split')).tabs).toEqual(['plan', 'bg']);
    expect(localStorage.getItem('kh.dock.tab')).toBe('agents');
    expect(tabIds(host)).toEqual(['agents', 'usage']);
    const grows = panes().map((p) => parseFloat(p.style.flexGrow));
    expect(grows[0]).toBeCloseTo(0.5, 3);
    expect(grows[1]).toBeCloseTo(0.25, 3);
    expect(grows[2]).toBeCloseTo(0.25, 3);

    alive.pop()();
    host = mount(ChatDock, { tasks: [], history: [], usage: {} });
    await flush();
    expect(paneTabs(host)).toEqual(['agents', 'plan', 'bg']);
    expect(host.querySelector('.dock-tabs button[data-tab-id="agents"]')?.classList.contains('is-active')).toBe(true);
  });

  it('两栏时顶部面板拖到下方会交换上下位置', async () => {
    localStorage.setItem('kh.dock.split', JSON.stringify({ tabs: ['bg'], ratios: [0.5, 0.5] }));
    const host = mount(ChatDock, { tasks: [], history: [], usage: {} });
    await flush();
    const panes = () => [...host.querySelectorAll('.dock-body > .dock-pane')];
    expect(paneTabs(host)).toEqual(['plan', 'bg']);
    setRect(host.querySelector('.dock-body'), 0, 34, 280, 200);
    panes().forEach((p, i) => setRect(p, 0, 34 + i * 100, 280, 100));
    const header = panes()[0].querySelector('.dock-pane-head');
    expect(header).toBeTruthy();
    pointer('pointerdown', 60, 60, header);
    pointer('pointermove', 60, 200, window);  // 落点在下方面板中线以下
    pointer('pointerup', 60, 200, window);
    await flush();
    expect(paneTabs(host)).toEqual(['bg', 'plan']);
    expect(JSON.parse(localStorage.getItem('kh.dock.split')).tabs).toEqual(['plan']);
  });
});

describe('右侧栏收起再展开后顶部标签文字恢复', () => {
  it('按真实内容宽判断，收起→压窄瞬间→恢复宽度后名称重新出现', async () => {
    const items = [
      { id: 'plan', label: '计划', icon: 'fas fa-list-check' },
      { id: 'bg', label: '后台', icon: 'fas fa-gears' },
      { id: 'usage', label: '用量参数', icon: 'fas fa-chart-simple' },
    ];
    const host = mount(KTabs, { items, modelValue: 'bg' });
    await flush(2);
    const root = host.querySelector('.k-tabs');
    let clientW = 286;
    Object.defineProperty(root, 'clientWidth', { get: () => clientW, configurable: true });
    // 旧实现会把这个容器宽误记成所需宽度（286 + 4 > 286 永远回不去）
    Object.defineProperty(root, 'scrollWidth', { get: () => clientW, configurable: true });
    const btns = [...root.querySelectorAll('[data-tab-id]')];
    [[6, 57], [63, 57], [120, 81]].forEach(([x, w], i) => setRect(btns[i], x, 0, w, 26));

    window.dispatchEvent(new Event('resize')); await flush();
    expect(root.classList.contains('compact')).toBe(false);
    expect(root.querySelectorAll('.k-tab-label').length).toBe(3);

    clientW = 0; window.dispatchEvent(new Event('resize')); await flush();
    expect(root.classList.contains('compact')).toBe(false);

    clientW = 50; window.dispatchEvent(new Event('resize')); await flush();
    expect(root.classList.contains('compact')).toBe(true);
    expect(root.querySelectorAll('.k-tab-label').length).toBe(0);

    clientW = 286; window.dispatchEvent(new Event('resize')); await flush();
    expect(root.classList.contains('compact')).toBe(false);
    expect([...root.querySelectorAll('.k-tab-label')].map((el) => el.textContent)).toEqual(['计划', '后台', '用量参数']);
  });
});

describe('快速定位条长度实际生效', () => {
  it('设置长度变化会立即重算定位点窗口，并把点铺满整条长度', async () => {
    const turns = 20;
    const messages = Array.from({ length: turns }, (_, i) => [
      { id: i * 2 + 1, role: 'user', content: `问题 ${i}` },
      { id: i * 2 + 2, role: 'assistant', content: `回答 ${i}` },
    ]).flat();
    const scale = ref(1);
    const host = document.createElement('div');
    document.body.appendChild(host);
    const app = createApp({ render: () => h(JumpRail, { messages, scale: scale.value }) });
    app.mount(host);
    alive.push(() => { app.unmount(); host.remove(); });
    await flush(2);

    const rail = host.querySelector('.jump-rail');
    let clientH = 280;
    Object.defineProperty(rail, 'clientHeight', { get: () => clientH, configurable: true });
    expect(host.querySelectorAll('.tick').length).toBe(19);
    expect(host.querySelector('.more')).not.toBeNull();
    expect(host.querySelectorAll('.tick').length).toBeGreaterThan(0);

    clientH = 550;
    scale.value = 2;           // 对应设置里 200%
    await flush(4);
    expect(rail.style.getPropertyValue('--jump-max-px')).toBe('560.00px');
    expect(host.querySelectorAll('.tick').length).toBe(20);
    expect(host.querySelector('.more')).toBeNull();

    clientH = 280;
    scale.value = 1;
    await flush(4);
    expect(host.querySelectorAll('.tick').length).toBe(19);

    const css = fs.readFileSync(path.resolve(__dirname, '../src/components/chat/JumpRail.vue'), 'utf8');
    expect(css).toMatch(/\.ticks\s*\{[^}]*justify-content:\s*center/s);
    expect(css).not.toMatch(/\.ticks\s*(?:\.solo\s*)?\{[^}]*justify-content:\s*space-between/s);
    expect(css).not.toMatch(/\.ticks\s*\{[^}]*height:\s*100%/s);
    expect(css).not.toMatch(/\.ticks\s*\{[^}]*mask-image/s);
  });
});
