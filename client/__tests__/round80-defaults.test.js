/**
 * 1.5.56 前端默认值：外观 Codex·云母蓝、材质/动效/粘贴/折叠、右栏默认标签、
 * 用量 K/M、全局默认思考强度自动、终端优先 Cascadia Mono。
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { createApp, h, nextTick } from 'vue';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../src/api', () => ({
  aiApi: new Proxy({}, { get: () => () => Promise.resolve(null) }),
  settingsApi: { getAll: () => Promise.resolve({}), update: () => Promise.resolve({}) },
}));
vi.mock('../src/stores/toast', () => ({ toast: () => {} }));
vi.mock('../src/stores/confirm', () => ({ confirmDialog: () => Promise.resolve(true) }));
vi.mock('../src/features/chat/chatStream', () => ({
  openChatStream: () => ({ abort() {}, done: new Promise(() => {}) }),
  openPressStream: () => ({ abort() {}, done: Promise.resolve() }),
}));

afterEach(() => {
  localStorage.clear();
  document.body.innerHTML = '';
  delete document.documentElement.dataset.theme;
  delete document.documentElement.dataset.themeMode;
  delete document.documentElement.dataset.uiStyle;
  delete document.documentElement.dataset.motion;
});

describe('前端默认偏好', () => {
  it('prefs 初值与新默认一致', async () => {
    vi.resetModules();
    const { uiPrefs } = await import('../src/stores/prefs');
    const s = uiPrefs.state;
    expect(s.sound).toBe(true);
    expect(s.volume).toBe(1);
    expect(s.compressKeep).toBe(2);
    expect(s.approvalTimeout).toBe(180);
    expect(s.longCollapse).toBe(false);
    expect(s.toolCollapse).toBe(true);
    expect(s.reasonOpen).toBe(false);
    expect(s.proxyDisabled).toBe(false);
    expect(s.imgMaxSide).toBe(0);
    expect(s.repeatBreak).toBe(3);
    expect(s.repeatBreakOn).toBe(false);
    expect(s.agentParallel).toBe(0);
    expect(s.stallGuard).toBe(true);
    expect(s.stallMin).toBe(180);
    expect(s.toolMap).toBe(true);
    expect(s.roundFold).toBe(false);
    expect(s.bootPlate).toBe(true);
    expect(s.pasteAsDocument).toBe(true);
    expect(s.materialEnabled).toBe(false);
    expect(s.materialTransparency).toBe(5);
    expect(s.reasonMarkdown).toBe(true);
    expect(s.locatorLength).toBe(100);
    expect(s.composerAutoGrow).toBe(true);
    expect(s.composerGrowMax).toBe(150);
  });

  it('外观默认 Codex 风格 + 云母·蓝；界面动效默认开', async () => {
    vi.resetModules();
    const { themeState } = await import('../src/stores/theme');
    const { uiStyle } = await import('../src/stores/ui-style');
    const { motionState } = await import('../src/stores/motion');
    expect(themeState.id).toBe('aurora-blue');
    expect(uiStyle.value).toBe('codex');
    expect(document.documentElement.dataset.theme).toBe('aurora-blue');
    expect(document.documentElement.dataset.uiStyle).toBe('codex');
    expect(motionState.enabled).toBe(true);
    expect(document.documentElement.dataset.motion).toBe('on');
  });

  it('全局默认思考强度为自动', async () => {
    vi.resetModules();
    const { useChatStore } = await import('../src/features/chat/chatStore');
    expect(useChatStore().state.thinkingLevel).toBe('auto');
    const page = fs.readFileSync(path.resolve(__dirname, '../src/features/chat/ChatPage.vue'), 'utf8');
    expect(page).toContain('placeholder="auto"');
    expect(page).toContain("thinkingLevel: modelForm.thinkingLevel || 'auto'");
  });

  it('终端留空时优先 Cascadia Mono，回落原默认等宽栈', () => {
    const store = fs.readFileSync(path.resolve(__dirname, '../src/features/chat/terminalStore.js'), 'utf8');
    expect(store).toContain('"Cascadia Mono", Consolas, "Cascadia Code", Menlo, "DejaVu Sans Mono", monospace');
    const term = fs.readFileSync(path.resolve(__dirname, '../../server/utils/term.js'), 'utf8');
    expect(term).toContain("'Cascadia Mono'");
  });

  it('用量页默认 K/M 缩写', () => {
    const usage = fs.readFileSync(path.resolve(__dirname, '../src/features/usage/UsagePage.vue'), 'utf8');
    expect(usage).toContain('const compact = ref(true)');
  });
});

describe('右侧栏默认标签', () => {
  it('默认显示计划任务/后台任务/电脑操作/子智能体/用量信息，修改历史不默认摆出', async () => {
    vi.resetModules();
    const ChatDock = (await import('../src/features/chat/ChatDock.vue')).default;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const app = createApp({ render: () => h(ChatDock, { tasks: [], history: [] }) });
    app.mount(host);
    for (let i = 0; i < 5; i++) { await nextTick(); await new Promise((r) => setTimeout(r, 10)); }
    const titles = [...host.querySelectorAll('.dock-tabs button')].map((b) => b.getAttribute('title'));
    expect(titles).toEqual(['计划', '后台', '电脑', '子智能体', '用量参数']);
    app.unmount();
  });
});
