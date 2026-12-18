import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick } from 'vue';
import SettingsPage from '../src/features/settings/SettingsPage.vue';

const calls = vi.hoisted(() => ({
  general: vi.fn(async () => ({})),
  approval: vi.fn(async () => ({ mode: 'default' })),
  tools: vi.fn(async () => []),
  mcp: vi.fn(async () => []),
  skills: vi.fn(async () => []),
  database: vi.fn(async () => ({ path: 'test.db' })),
  fonts: vi.fn(async () => ({ ok: true, fonts: [] })),
}));

vi.mock('../src/api', () => ({
  settingsApi: { getAll: calls.general, appInfo: async () => ({ display: 'test' }) },
  aiApi: {
    getShell: async () => ({ candidates: [] }), getApprovalMode: calls.approval,
    getSecrets: async () => [], getPermissions: async () => [], getSkills: calls.skills,
    getApiTools: calls.tools, getMcpServers: calls.mcp, getDatabase: calls.database,
    agentsFile: async () => ({}), computerState: async () => ({}), whaleConfig: async () => ({}),
  },
}));

let app, host;
function mountPage() {
  vi.stubGlobal('khDesktop', { systemFonts: calls.fonts });
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({ render: () => h(SettingsPage) });
  app.mount(host);
}
function select(label) {
  [...host.querySelectorAll('[role=tab]')].find((el) => el.textContent.trim() === label).click();
  return nextTick();
}
afterEach(() => {
  app?.unmount();
  host?.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('设置页按需加载', () => {
  it('首屏不读非当前分区，切换无需等待退场，共用工具请求', async () => {
    mountPage();
    await nextTick();
    expect(calls.general).toHaveBeenCalledTimes(1);
    for (const key of ['approval', 'tools', 'mcp', 'skills', 'database', 'fonts']) {
      expect(calls[key]).not.toHaveBeenCalled();
    }
    let completeTools;
    calls.tools.mockImplementationOnce(() => new Promise((resolve) => { completeTools = resolve; }));
    await select('工具');
    expect(host.querySelector('section[data-tab=tools]:not([hidden])')).not.toBeNull();
    await select('MCP');
    expect(host.querySelector('section[data-tab=mcp]:not([hidden])')).not.toBeNull();
    await vi.waitFor(() => expect(calls.mcp).toHaveBeenCalledTimes(1));
    expect(calls.tools).toHaveBeenCalledTimes(1);
    completeTools([]);
    await select('外观');
    await vi.waitFor(() => expect(calls.fonts).toHaveBeenCalledTimes(1));
    await select('关于');
    await vi.waitFor(() => expect(host.textContent).toContain('test.db'));
    expect(calls.database).toHaveBeenCalledTimes(1);
  });

  it('搜索只显示当前分区，跳到非当前分区的命中项仍有效', async () => {
    const originalScroll = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
    Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
    try {
      mountPage();
      const input = host.querySelector('.set-search input');
      input.value = '提示音';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await vi.waitFor(() => expect(host.querySelector('.set-hit')).not.toBeNull());
      expect(host.querySelector('section[data-tab=about]').hidden).toBe(true);
      expect(calls.database).not.toHaveBeenCalled();
      // 搜索跨分区用静态标签，不为搜索提前读数据库。
      input.value = '位置';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      let target;
      await vi.waitFor(() => {
        target = [...host.querySelectorAll('.set-hit')].find((el) => el.textContent.includes('关于'));
        expect(target).toBeDefined();
      });
      target.click();
      await nextTick();
      await nextTick();
      expect(host.querySelector('section[data-tab=about]:not([hidden]) .set-flash')).not.toBeNull();
      expect(host.querySelector('section[data-tab=general]')).toBeNull();
    } finally {
      if (originalScroll) Object.defineProperty(Element.prototype, 'scrollIntoView', originalScroll);
      else delete Element.prototype.scrollIntoView;
    }
  });
});
