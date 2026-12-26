/** 输入框控件自定义布局：右键菜单、排版模式、拖动排序、删除/添加、恢复默认与持久化。 */
import { describe, it, expect, vi, beforeEach, afterEach, beforeAll } from 'vitest';
import { createApp, h, nextTick } from 'vue';

const { toastMock } = vi.hoisted(() => ({ toastMock: vi.fn() }));
vi.mock('../src/api', () => ({
  aiApi: new Proxy({}, { get: () => () => Promise.resolve(null) }),
  voiceApi: { transcribe: () => Promise.resolve({ text: '' }) },
  settingsApi: { getAll: () => Promise.resolve({}), update: () => Promise.resolve({}) },
}));
vi.mock('../src/stores/toast', () => ({ toast: toastMock, toastErr: vi.fn() }));

const ChatComposer = (await import('../src/features/chat/ChatComposer.vue')).default;
const { COMPOSER_DEFAULT_ORDER, COMPOSER_LAYOUT_KEY } = await import('../src/utils/composer-layout');

const alive = [];
beforeAll(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
});
beforeEach(() => {
  localStorage.clear();
  toastMock.mockReset();
});
afterEach(() => {
  while (alive.length) { try { alive.pop()(); } catch (e) { /* ignore */ } }
  document.body.innerHTML = '';
});

function mountComposer(extra = {}) {
  const events = { upload: vi.fn(), send: vi.fn(), stop: vi.fn() };
  const host = document.createElement('div');
  document.body.appendChild(host);
  const app = createApp({
    render: () => h(ChatComposer, {
      modelValue: '',
      gitEnabled: true,
      gitBranch: 'main',
      approvalMode: 'default',
      thinkingLevel: 'auto',
      models: [{ id: 1, model_id: 'm1', display_name: '模型一', provider_name: 'p' }],
      currentModelId: 1,
      modelName: '模型一',
      onUpload: events.upload,
      onSend: events.send,
      onStop: events.stop,
      ...extra,
    }),
  });
  app.mount(host);
  alive.push(() => { app.unmount(); host.remove(); });
  return { host, events };
}
const ctx = async (el, x = 120, y = 120) => {
  const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y });
  el.dispatchEvent(ev);
  await nextTick();
  return ev;
};
const click = async (el) => { el.click(); await nextTick(); await new Promise((r) => setTimeout(r, 0)); };
const saved = () => JSON.parse(localStorage.getItem(COMPOSER_LAYOUT_KEY) || 'null');
const menuButton = (text) => [...document.querySelectorAll('.composer-layout-menu button')].find((b) => b.textContent.trim().includes(text));

describe('输入框控件排版：右键入口与编辑模式', () => {
  it('只在非输入/非按钮/非下拉框区右键出「排版...」；输入框与按钮不出', async () => {
    const { host } = mountComposer();
    await nextTick();
    expect((await ctx(host.querySelector('textarea'))).defaultPrevented).toBe(false);
    expect((await ctx(host.querySelector('[data-ctl="upload"]'))).defaultPrevented).toBe(false);
    expect((await ctx(host.querySelector('[data-ctl="approval"] .k-dd-trigger'))).defaultPrevented).toBe(false);
    expect(document.querySelector('.composer-layout-menu')).toBeNull();

    const ev = await ctx(host.querySelector('.bar'));
    expect(ev.defaultPrevented).toBe(true);
    expect(document.querySelector('.composer-layout-menu')?.textContent).toContain('排版...');
    await click(menuButton('排版...'));
    expect(host.querySelector('.bar.layout-editing')).toBeTruthy();
    expect(host.querySelector('.layout-tip')?.textContent).toContain('排版模式');
    expect(host.querySelector('[data-ctl="upload"]').getAttribute('draggable')).toBe('true');

    // 完成按钮退出编辑模式
    await click(host.querySelector('.layout-tip button'));
    expect(host.querySelector('.bar.layout-editing')).toBeNull();
    expect(host.querySelector('.layout-tip')).toBeNull();
  });

  it('编辑模式下点击控件不会触发上传/发送动作；下拉控件点击不展开，右键可删除；正常模式模型右键仍可用', async () => {
    const { host, events } = mountComposer();
    await nextTick();
    // 正常模式：模型下拉右键仍打开模型菜单
    await ctx(host.querySelector('[data-ctl="model"] .k-dd-trigger'));
    expect(document.querySelector('.composer-model-menu')).toBeTruthy();
    document.querySelector('.composer-model-menu')?.previousElementSibling?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await nextTick();
    expect(document.querySelector('.composer-model-menu')).toBeNull();

    await ctx(host.querySelector('.bar'));
    await click(menuButton('排版...'));
    await click(host.querySelector('[data-ctl="upload"]'));
    expect(events.upload).not.toHaveBeenCalled();

    const approvalTrigger = host.querySelector('[data-ctl="approval"] .k-dd-trigger');
    approvalTrigger.click();
    await nextTick();
    expect(document.querySelector('.k-dd-menu')).toBeNull();
    await ctx(approvalTrigger);
    expect(menuButton('删除控件')).toBeTruthy();
    document.querySelector('.composer-layout-mask').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await nextTick();
    expect(document.querySelector('.composer-layout-menu')).toBeNull();

    // 退出后恢复正常
    await click(host.querySelector('.layout-tip button'));
    host.querySelector('[data-ctl="upload"]').click();
    expect(events.upload).toHaveBeenCalledTimes(1);
  });
});

describe('输入框控件排版：删除、添加、恢复默认', () => {
  it('右键控件可删除（发送按钮除外），删除后可用「添加」二级菜单加回来', async () => {
    const { host } = mountComposer();
    await nextTick();
    await ctx(host.querySelector('.box'));
    await click(menuButton('排版...'));

    // 发送按钮右键：明确不可删除，没有删除按钮
    await ctx(host.querySelector('[data-ctl="send"]'));
    expect(document.querySelector('.composer-layout-menu')?.textContent).toContain('发送按钮不可删除');
    expect(menuButton('删除控件')).toBeUndefined();

    // 删除上传按钮
    await ctx(host.querySelector('[data-ctl="upload"]'));
    expect(menuButton('删除控件')).toBeTruthy();
    await click(menuButton('删除控件'));
    expect(host.querySelector('[data-ctl="upload"]')).toBeNull();
    expect(saved().hidden).toContain('upload');

    // 编辑模式下右键空白区 → 悬浮「添加」→ 二级菜单里点上传恢复
    await ctx(host.querySelector('.bar'));
    const addBtn = menuButton('添加');
    expect(addBtn).toBeTruthy();
    addBtn.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
    await nextTick();
    const sub = document.querySelector('.composer-add-menu');
    expect(sub?.textContent).toContain('上传文件');
    const addBack = [...sub.querySelectorAll('button')].find((b) => b.textContent.includes('上传文件'));
    await click(addBack);
    expect(host.querySelector('[data-ctl="upload"]')).toBeTruthy();
    expect(saved().hidden).not.toContain('upload');
    // 回到原位置（默认第一个控件之前仍按原顺序）
    expect(saved().order).toEqual(COMPOSER_DEFAULT_ORDER);
  });

  it('编辑模式右键空白区「恢复默认」清空删除与排序，并持久化', async () => {
    localStorage.setItem(COMPOSER_LAYOUT_KEY, JSON.stringify({
      order: ['send', 'model', 'thinking', 'approval', 'voice', 'upload', 'spacer', 'usage', 'git'],
      hidden: ['upload', 'git'],
    }));
    const { host } = mountComposer();
    await nextTick();
    await ctx(host.querySelector('.box'));
    await click(menuButton('排版...'));
    expect(host.querySelector('[data-ctl="upload"]')).toBeNull();
    await ctx(host.querySelector('.bar'));
    expect(menuButton('恢复默认')).toBeTruthy();
    await click(menuButton('恢复默认'));
    expect(host.querySelector('[data-ctl="upload"]')).toBeTruthy();
    expect(host.querySelector('[data-ctl="git"]')).toBeTruthy();
    expect(saved()).toEqual({ order: COMPOSER_DEFAULT_ORDER, hidden: [] });
    expect(toastMock).toHaveBeenCalledWith(expect.stringContaining('恢复默认'), 'success', expect.any(Number));
  });
});

describe('输入框控件排版：横向拖动排序与持久化', () => {
  it('拖到另一个控件右侧后落库并更新 order；刷新后保持顺序', async () => {
    const { host } = mountComposer();
    await nextTick();
    await ctx(host.querySelector('.box'));
    await click(menuButton('排版...'));
    const upload = host.querySelector('[data-ctl="upload"]');
    const send = host.querySelector('[data-ctl="send"]');
    send.getBoundingClientRect = () => ({ left: 200, width: 40, right: 240, top: 10, bottom: 40, height: 30 });

    const dt = { effectAllowed: '', dropEffect: '', setData: vi.fn() };
    const drag = new Event('dragstart', { bubbles: true, cancelable: true });
    Object.defineProperty(drag, 'dataTransfer', { value: dt });
    upload.dispatchEvent(drag);
    const over = new MouseEvent('dragover', { bubbles: true, cancelable: true, clientX: 235, clientY: 20 });
    Object.defineProperty(over, 'dataTransfer', { value: dt });
    send.dispatchEvent(over);
    await nextTick();
    expect(send.classList.contains('ctl-drop-after')).toBe(true);
    const drop = new MouseEvent('drop', { bubbles: true, cancelable: true, clientX: 235, clientY: 20 });
    Object.defineProperty(drop, 'dataTransfer', { value: dt });
    send.dispatchEvent(drop);
    await nextTick();
    expect(saved().order).toEqual(['voice', 'approval', 'thinking', 'git', 'spacer', 'usage', 'model', 'send', 'upload']);
    expect(host.querySelector('[data-ctl="upload"]').style.order).toBe('80');
    expect(send.classList.contains('ctl-drop-after')).toBe(false);

    // 卸载重挂：顺序从 localStorage 恢复
    const host2 = document.createElement('div');
    document.body.appendChild(host2);
    const app2 = createApp({ render: () => h(ChatComposer, { modelValue: '', gitEnabled: true }) });
    app2.mount(host2);
    alive.push(() => { app2.unmount(); host2.remove(); });
    await nextTick();
    expect(host2.querySelector('[data-ctl="upload"]').style.order).toBe('80');
    expect(host2.querySelector('[data-ctl="voice"]').style.order).toBe('0');
  });

  it('下拉控件（KDropdown）也能横向拖动排序', async () => {
    const { host } = mountComposer();
    await nextTick();
    await ctx(host.querySelector('.box'));
    await click(menuButton('排版...'));
    const approval = host.querySelector('[data-ctl="approval"]');
    const send = host.querySelector('[data-ctl="send"]');
    expect(approval.getAttribute('draggable')).toBe('true');
    send.getBoundingClientRect = () => ({ left: 200, width: 40, right: 240, top: 0, bottom: 30, height: 30 });
    const dt = { effectAllowed: '', dropEffect: '', setData: vi.fn() };
    const drag = new Event('dragstart', { bubbles: true, cancelable: true });
    Object.defineProperty(drag, 'dataTransfer', { value: dt });
    approval.dispatchEvent(drag);
    const over = new MouseEvent('dragover', { bubbles: true, cancelable: true, clientX: 235, clientY: 10 });
    Object.defineProperty(over, 'dataTransfer', { value: dt });
    send.dispatchEvent(over);
    await nextTick();
    const drop = new MouseEvent('drop', { bubbles: true, cancelable: true, clientX: 235, clientY: 10 });
    Object.defineProperty(drop, 'dataTransfer', { value: dt });
    send.dispatchEvent(drop);
    await nextTick();
    expect(saved().order).toEqual(['upload', 'voice', 'thinking', 'git', 'spacer', 'usage', 'model', 'send', 'approval']);
  });

  it('顺序在两项之间可左右换位（拖到左侧插前面）', async () => {
    const { host } = mountComposer();
    await nextTick();
    await ctx(host.querySelector('.box'));
    await click(menuButton('排版...'));
    const model = host.querySelector('[data-ctl="model"]');
    const upload = host.querySelector('[data-ctl="upload"]');
    upload.getBoundingClientRect = () => ({ left: 10, width: 30, right: 40, top: 0, bottom: 30, height: 30 });
    const dt = { setData: vi.fn(), effectAllowed: '', dropEffect: '' };
    const drag = new Event('dragstart', { bubbles: true, cancelable: true });
    Object.defineProperty(drag, 'dataTransfer', { value: dt });
    model.dispatchEvent(drag);
    const over = new MouseEvent('dragover', { bubbles: true, cancelable: true, clientX: 15, clientY: 10 });
    Object.defineProperty(over, 'dataTransfer', { value: dt });
    upload.dispatchEvent(over);
    await nextTick();
    expect(upload.classList.contains('ctl-drop-before')).toBe(true);
    const drop = new MouseEvent('drop', { bubbles: true, cancelable: true, clientX: 15, clientY: 10 });
    Object.defineProperty(drop, 'dataTransfer', { value: dt });
    upload.dispatchEvent(drop);
    await nextTick();
    expect(saved().order.indexOf('model')).toBe(0);
    expect(saved().order.indexOf('upload')).toBe(1);
  });
});
