import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick } from 'vue';
import SettingsPage from '../src/features/settings/SettingsPage.vue';

const calls = vi.hoisted(() => ({
  general: vi.fn(async () => ({})),
  shell: vi.fn(async () => ({ candidates: [] })),
  saveShell: vi.fn(async shell => ({ shell })),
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
    getShell: calls.shell, setShell: calls.saveShell, getApprovalMode: calls.approval,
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

describe('自定义 Shell', () => {
  it('输入即隐藏预设，清空即恢复，并在失焦后撤销自定义', async () => {
    calls.shell.mockResolvedValueOnce({ current: 'bash', candidates: ['bash', 'pwsh'] });
    mountPage();
    const custom = [...host.querySelectorAll('label.k-field')].find(el => el.textContent.includes('自定义 Shell')).querySelector('input');
    const preset = () => [...host.querySelectorAll('label.field')].find(el => el.textContent.includes('默认 Shell'));
    await vi.waitFor(() => expect(custom.disabled).toBe(false));
    const type = async value => { custom.value = value; custom.dispatchEvent(new Event('input', { bubbles: true })); await nextTick(); };
    const blur = () => custom.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    expect(preset()).toBeTruthy();
    blur();
    await nextTick();
    expect(calls.saveShell).not.toHaveBeenCalled();
    await type('pwsh');
    expect(preset()).toBeUndefined();
    blur();
    await vi.waitFor(() => expect(calls.saveShell).toHaveBeenLastCalledWith('pwsh', true));
    await type('');
    expect(preset()).toBeTruthy();
    blur();
    await vi.waitFor(() => expect(calls.saveShell).toHaveBeenLastCalledWith('', false));
  });

  it('保存过的自定义路径即使在候选中，重开设置仍隐藏下拉', async () => {
    calls.shell.mockResolvedValueOnce({ current: 'bash', candidates: ['bash', 'pwsh'], custom: true });
    mountPage();
    await vi.waitFor(() => expect([...host.querySelectorAll('input')].some(el => el.value === 'bash')).toBe(true));
    expect([...host.querySelectorAll('label.field')].some(el => el.textContent.includes('默认 Shell'))).toBe(false);
  });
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
    await select('Tools');
    expect(host.querySelector('section[data-tab=tools]:not([hidden])')).not.toBeNull();
    await select('Agent');
    expect(host.querySelector('section[data-tab=agent]:not([hidden])')).not.toBeNull();
    await vi.waitFor(() => expect(calls.mcp).toHaveBeenCalledTimes(1));
    expect(calls.tools).toHaveBeenCalledTimes(1);
    completeTools([]);
    await select('界面');
    await vi.waitFor(() => expect(calls.fonts).toHaveBeenCalledTimes(1));
    await select('关于');
    expect(calls.database).not.toHaveBeenCalled();
    await select('隐私');
    await vi.waitFor(() => expect(host.textContent).toContain('test.db'));
    expect(calls.database).toHaveBeenCalledExactlyOnceWith({ counts: 0 });
  });

  it('搜索支持多词和键盘跳转，且网络与环境共用代理表单状态', async () => {
    mountPage();
    expect([...host.querySelectorAll('[role=tab]')].map(el => el.textContent.trim())).toEqual([
      '聊天', '隐私', '网络', '环境', 'Skill', 'Tools', 'Agent', '界面', '实验室', '关于',
    ]);
    const input = host.querySelector('.set-search input');
    input.value = '网络 proxy';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.waitFor(() => expect(host.querySelector('.set-hit.selected').textContent).toContain('代理'));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await nextTick();
    expect(host.querySelector('section[data-tab=network]:not([hidden])')).not.toBeNull();
    const proxyHost = host.querySelector('section[data-tab=network] input[placeholder="127.0.0.1 或 IPv6"]');
    proxyHost.value = '192.0.2.1';
    proxyHost.dispatchEvent(new Event('input', { bubbles: true }));
    await select('环境');
    expect(host.querySelector('section[data-tab=environment] input[placeholder="127.0.0.1 或 IPv6"]').value).toBe('192.0.2.1');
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
        target = [...host.querySelectorAll('.set-hit')].find((el) => el.textContent.includes('隐私'));
        expect(target).toBeDefined();
      });
      target.click();
      await nextTick();
      await nextTick();
      expect(host.querySelector('section[data-tab=privacy]:not([hidden]) .set-flash')).not.toBeNull();
      expect(host.querySelector('section[data-tab=chat]')).toBeNull();
    } finally {
      if (originalScroll) Object.defineProperty(Element.prototype, 'scrollIntoView', originalScroll);
      else delete Element.prototype.scrollIntoView;
    }
  });
});
