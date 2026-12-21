// 已退役的命令不能被旧设置恢复。
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { createApp, h, nextTick, ref } from 'vue';
import ChatComposer from '../src/features/chat/ChatComposer.vue';
import { uiPrefs } from '../src/stores/prefs';

vi.mock('../src/api', () => ({
  aiApi: new Proxy({}, { get: () => async () => ({}) }),
  settingsApi: { get: async () => ({}), update: async () => ({}) },
}));

beforeAll(() => {
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
});

let inst = null;
const draftText = ref('/');

function mountComposer(props = {}) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const app = createApp({
    render: () => h(ChatComposer, {
      modelValue: draftText.value,
      'onUpdate:modelValue': (v) => { draftText.value = v; },
      ...props,
    }),
  });
  app.mount(host);
  inst = { app, host };
  return nextTick().then(() => nextTick());
}

afterEach(() => {
  if (inst) { inst.app.unmount(); inst.host.remove(); inst = null; }
  uiPrefs.state.poolOn = false;
  uiPrefs.state.supervisorOn = false;
});

function cmdNames() {
  return [...document.querySelectorAll('.cmd-item .cmd-name')].map((e) => e.textContent.trim());
}

describe('输入框控件', () => {
  it('模型下拉右键打开设置菜单，普通左键仍用于切模型', async () => {
    const onModelSettings = vi.fn();
    await mountComposer({ modelName: '测试模型', models: [{ id: 5, model_id: 'test-model' }], onModelSettings });
    const trigger = inst.host.querySelector('.model-seg .k-dd-trigger');
    expect(inst.host.querySelector('button[title="模型设置"]')).toBeNull();
    trigger.click();
    await nextTick();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    trigger.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    await nextTick();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    const action = document.querySelector('.composer-model-menu [role="menuitem"]');
    expect(action.textContent).toBe('模型设置');
    action.click();
    await nextTick();
    expect(onModelSettings).toHaveBeenCalledOnce();
    expect(document.querySelector('.composer-model-menu')).toBeNull();
  });

  it.each([[false, 'fa-paper-plane'], [true, 'fa-stop']])('发送和停止各用自己的图标（busy=%s）', async (busy, icon) => {
    await mountComposer({ busy });
    expect(inst.host.querySelector(`button[title="${busy ? '停止' : '发送'}"] i`).classList.contains(icon)).toBe(true);
    expect(inst.host.querySelector('.k-dd-trigger[aria-label^="审批："] .fa-pen-nib')).toBeNull();
  });
});

describe('实验室闸与 / 命令补全', () => {
  it('两道闸都关着时，/pool 与 /supervise 不进补全列表，常用命令照常在', async () => {
    uiPrefs.state.poolOn = false;
    uiPrefs.state.supervisorOn = false;
    await mountComposer();
    const names = cmdNames();
    expect(names).not.toContain('/pool');
    expect(names).not.toContain('/supervise');
    expect(names).toContain('/mode');
    expect(names.length).toBeGreaterThan(3);
  });

  it('旧多模型池设置不能恢复 /pool', async () => {
    uiPrefs.state.poolOn = true;
    uiPrefs.state.supervisorOn = false;
    await mountComposer();
    const names = cmdNames();
    expect(names).not.toContain('/pool');
    expect(names).not.toContain('/supervise');
  });

  it('筛成 /poo 时关着闸仍然搜不到 /pool（不是只是不显示首屏前 8 条）', async () => {
    uiPrefs.state.poolOn = false;
    draftText.value = '/poo';
    await mountComposer();
    expect(cmdNames()).toEqual([]);
    draftText.value = '/poo';
    uiPrefs.state.poolOn = true;
    await nextTick();
    expect(cmdNames()).toEqual([]);
  });

  it('/prompt-bypass 与 /pb 出现在命令补全里', async () => {
    draftText.value = '/';
    uiPrefs.state.poolOn = false;
    await mountComposer();
    draftText.value = '/pb';
    await nextTick();
    expect(cmdNames()).toContain('/pb');
    draftText.value = '/prompt';
    await nextTick();
    expect(cmdNames()).toContain('/prompt-bypass');
  });
});
