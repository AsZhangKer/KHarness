import { describe, it, expect, vi, beforeEach, afterEach, beforeAll } from 'vitest';
import { createApp, h, nextTick, ref } from 'vue';
import fs from 'node:fs';
import path from 'node:path';

const mocks = vi.hoisted(() => ({
  update: vi.fn(() => Promise.resolve({})),
  getAll: vi.fn(() => Promise.resolve({})),
}));
vi.mock('../src/api', () => {
  const ok = () => Promise.resolve({});
  return {
    settingsApi: {
      getAll: mocks.getAll,
      update: mocks.update,
      appInfo: () => Promise.resolve({ display: 'v1.5.85d' }),
    },
    aiApi: new Proxy({}, { get: () => ok }),
    voiceApi: new Proxy({}, { get: () => ok }),
    relayApi: new Proxy({}, { get: () => ok }),
    default: {},
  };
});

const { FONT_FIELDS, fontChoices, saveFont } = await import('../src/stores/fonts');
const { uiPrefs } = await import('../src/stores/prefs');
const SettingsPage = (await import('../src/features/settings/SettingsPage.vue')).default;
const ChatComposer = (await import('../src/features/chat/ChatComposer.vue')).default;
const JumpRail = (await import('../src/components/chat/JumpRail.vue')).default;

const root = path.resolve(__dirname, '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const hosts = [];
function mount(Comp, props = {}) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const app = createApp({ render: () => h(Comp, props) });
  app.mount(host);
  hosts.push({ app, host });
  return { app, host };
}
async function flush(n = 5) {
  for (let i = 0; i < n; i++) { await nextTick(); await new Promise((r) => setTimeout(r, 0)); }
}
function resetPrefs() {
  uiPrefs.state.locatorLength = 100;
  uiPrefs.state.composerAutoGrow = true;
  uiPrefs.state.composerGrowMax = 150;
  uiPrefs.state.composerHeight = 0;
}

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  }
});
beforeEach(() => {
  resetPrefs();
  mocks.update.mockClear();
  localStorage.clear();
  document.documentElement.style.removeProperty('--kh-font-ui');
  document.documentElement.style.removeProperty('--kh-font-input');
});
afterEach(() => {
  while (hosts.length) { const x = hosts.pop(); try { x.app.unmount(); } catch (e) { /* 已卸 */ } x.host.remove(); }
  document.body.innerHTML = '';
  resetPrefs();
  saveFont('input', '');
  saveFont('ui', '');
  vi.unstubAllGlobals();
});

describe('聊天输入字体：独立于界面字体', () => {
  it('字体列表新增聊天输入字体，保存后写到自己的 CSS 变量，不改界面字体', () => {
    vi.stubGlobal('CSS', { supports: () => true });
    expect(FONT_FIELDS.map((f) => f.id)).toEqual(['ui', 'input', 'reply', 'reason', 'tool']);
    const field = FONT_FIELDS.find((f) => f.id === 'input');
    expect(field).toMatchObject({ label: '聊天输入字体', key: 'nu_font_input', css: '--kh-font-input' });
    saveFont('ui', 'Arial, sans-serif');
    saveFont('input', 'Georgia, "Times New Roman", serif');
    expect(fontChoices.ui).toBe('Arial, sans-serif');
    expect(fontChoices.input).toBe('Georgia, "Times New Roman", serif');
    expect(document.documentElement.style.getPropertyValue('--kh-font-ui')).toBe('Arial, sans-serif');
    expect(document.documentElement.style.getPropertyValue('--kh-font-input')).toBe('Georgia, "Times New Roman", serif');
    // 再改界面字体不能覆盖聊天输入字体
    saveFont('ui', 'Tahoma, sans-serif');
    expect(document.documentElement.style.getPropertyValue('--kh-font-input')).toBe('Georgia, "Times New Roman", serif');
  });

  it('输入框与用户消息读取 --kh-font-input；AI 回复仍走回复字体', () => {
    const composer = read('client/src/features/chat/ChatComposer.vue');
    const msg = read('client/src/features/chat/ChatMessage.vue');
    expect(composer).toMatch(/textarea\s*\{[^}]*font-family:\s*var\(--kh-font-input, var\(--font\)\)/s);
    expect(msg).toMatch(/\.user-body\s*\{[^}]*font-family:\s*var\(--kh-font-input, var\(--font\)\)/s);
    expect(msg).toContain('.role-assistant .body.md { font-family: var(--kh-font-reply, var(--font)); }');
    expect(composer).not.toMatch(/textarea\s*\{[^}]*--kh-font-reply/);
  });
});

describe('设置 → 界面：定位条长度与聊天框自动延长', () => {
  it('三组新控件范围/默认值正确；拖动定位条时在旁边显示定位条预览，松手后收起', async () => {
    vi.stubGlobal('khDesktop', { systemFonts: async () => ({ ok: true, fonts: [] }) });
    const { host } = mount(SettingsPage);
    await flush();
    const tab = [...host.querySelectorAll('[role=tab]')].find((el) => el.textContent.trim() === '界面');
    expect(tab).toBeTruthy();
    tab.click();
    await vi.waitFor(() => expect(host.textContent).toContain('定位条长度'));
    expect(host.textContent).toContain('聊天输入字体');
    expect(host.textContent).toContain('聊天框高度自动延长');
    expect(host.textContent).toContain('聊天框最高自动延长值');

    const locator = host.querySelector('input[aria-label="定位条长度"]');
    expect(locator).toBeTruthy();
    expect(locator.min).toBe('60');
    expect(locator.max).toBe('200');
    expect(locator.value).toBe('100');
    expect(locator.disabled).toBe(false);
    expect(document.querySelector('.locator-preview-pop')).toBeNull();

    locator.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    await nextTick();
    expect(document.querySelector('.locator-preview-pop')).toBeTruthy();
    expect(document.querySelector('.locator-preview-pop .jump-rail')).toBeTruthy();

    locator.value = '160';
    locator.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();
    expect(uiPrefs.state.locatorLength).toBe(160);
    const rail = document.querySelector('.locator-preview-pop .jump-rail');
    expect(rail.style.getPropertyValue('--jump-max-px')).toBe('448.00px');
    expect(rail.style.getPropertyValue('--jump-max-pct')).toBe('104.00%');
    expect(rail.querySelectorAll('.tick').length).toBeGreaterThan(3);

    locator.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    expect(mocks.update).toHaveBeenCalledWith({ locator_length: '160' });
    await vi.waitFor(() => expect(document.querySelector('.locator-preview-pop')).toBeNull(), { timeout: 1200 });

    const max = host.querySelector('input[aria-label="聊天框最高自动延长值"]');
    expect(max).toBeTruthy();
    expect(max.min).toBe('100');
    expect(max.max).toBe('450');
    expect(max.value).toBe('150');
    max.value = '300';
    max.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    expect(uiPrefs.state.composerGrowMax).toBe(300);
    max.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    expect(mocks.update).toHaveBeenCalledWith({ composer_grow_max: '300' });

    const cbLabel = [...host.querySelectorAll('label')].find((el) => el.textContent.includes('聊天框高度自动延长'));
    const cb = cbLabel.querySelector('input[type=checkbox]');
    expect(cb.checked).toBe(true);
    cb.checked = false;
    cb.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    expect(uiPrefs.state.composerAutoGrow).toBe(false);
    expect(mocks.update).toHaveBeenCalledWith({ composer_auto_grow: '0' });
  });
});

describe('聊天框高度自动延长', () => {
  it('有上限自动升高，内容变少自动回缩；关闭或上限 100% 时固定基准高度', async () => {
    const { themeState } = await import('../src/stores/theme');
    themeState.id = 'aurora-blue';
    const draft = ref('');
    const host = document.createElement('div');
    document.body.appendChild(host);
    const app = createApp({
      render: () => h(ChatComposer, {
        modelValue: draft.value,
        'onUpdate:modelValue': (v) => { draft.value = v; },
        thinkingLevel: 'auto',
        models: [],
      }),
    });
    app.mount(host);
    hosts.push({ app, host });
    await flush();
    const ta = host.querySelector('textarea');
    expect(ta).toBeTruthy();

    let content = 300;
    Object.defineProperty(ta, 'scrollHeight', { configurable: true, get: () => content });
    expect(parseFloat(ta.style.height)).toBe(56);

    // 默认开启，最高 150%：56 * 1.5 = 84（与旧行为一致）
    draft.value = '第一行\n第二行';
    await flush();
    expect(parseFloat(ta.style.height)).toBe(84);

    // 调到 300% 后同一份内容立刻长到 168
    uiPrefs.state.composerGrowMax = 300;
    await flush();
    expect(parseFloat(ta.style.height)).toBe(168);
    expect(ta.style.maxHeight).toBe('168px');

    // 内容减少自动缩回，不保留历史最高高度
    content = 100;
    draft.value = '短一点';
    await flush();
    expect(parseFloat(ta.style.height)).toBe(100);

    content = 40;
    draft.value = '再短';
    await flush();
    expect(parseFloat(ta.style.height)).toBe(56);

    // 上限最多 450%：56 * 4.5 = 252
    uiPrefs.state.composerGrowMax = 450;
    content = 1000;
    draft.value = '很长的内容\n'.repeat(50);
    await flush();
    expect(parseFloat(ta.style.height)).toBe(252);

    // 关闭自动延长：固定基准高度，内容再多也不升高
    uiPrefs.state.composerAutoGrow = false;
    await flush();
    expect(parseFloat(ta.style.height)).toBe(56);

    // 开启但上限 100%：仍不升高
    uiPrefs.state.composerGrowMax = 100;
    uiPrefs.state.composerAutoGrow = true;
    await flush();
    expect(parseFloat(ta.style.height)).toBe(56);
  });
});

describe('定位条组件缩放与消息页接线', () => {
  it('scale 传入 60%–200% 后换算成最大 px/% 变量；消息页接界面偏好', async () => {
    const messages = Array.from({ length: 12 }, (_, i) => [
      { id: i * 2 + 1, role: 'user', content: `问题 ${i}` },
      { id: i * 2 + 2, role: 'assistant', content: `回答 ${i}` },
    ]).flat();
    const { host } = mount(JumpRail, { messages, scale: 1.6 });
    await nextTick();
    const rail = host.querySelector('.jump-rail');
    expect(rail.style.getPropertyValue('--jump-max-px')).toBe('448.00px');
    expect(rail.style.getPropertyValue('--jump-max-pct')).toBe('104.00%');
    expect(host.querySelectorAll('.tick').length).toBeGreaterThan(3);

    const page = read('client/src/features/chat/ChatPage.vue');
    expect(page).toContain(':scale="uiPrefs.state.locatorLength / 100"');
    expect(page).toMatch(/\.stream-wrap :deep\(\.jump-rail\)\s*\{[^}]*height:\s*min\(var\(--jump-max-px, 280px\), var\(--jump-max-pct, 65%\), calc\(100% - 8px\)\)/s);
    const jump = read('client/src/components/chat/JumpRail.vue');
    expect(jump).toMatch(/height:\s*min\(var\(--jump-max-px, 280px\), var\(--jump-max-pct, 65%\), calc\(100% - 8px\)\)/);
  });
});

describe('设置服务端校验与界面接线源码', () => {
  it('默认值与白名单已接入', () => {
    const defaults = read('server/data/defaults.js');
    const route = read('server/routes/settings.js');
    const prefs = read('client/src/stores/prefs.js');
    for (const k of ['locator_length', 'composer_auto_grow', 'composer_grow_max']) expect(defaults).toContain(`${k}:`);
    expect(route).toContain('locator_length: v =>');
    expect(route).toContain('composer_auto_grow: boolSetting');
    expect(route).toContain('composer_grow_max: v =>');
    expect(route).toMatch(/n >= 60 && n <= 200/);
    expect(route).toMatch(/n >= 100 && n <= 450/);
    for (const k of ['locatorLength', 'composerAutoGrow', 'composerGrowMax']) {
      expect(prefs).toContain(k);
      expect(prefs).toContain(`'${k[0].replace(/[A-Z]/g, (c) => c.toLowerCase())}${k.slice(1).replace(/[A-Z]/g, (c) => '_' + c.toLowerCase())}'`);
    }
  });
});
