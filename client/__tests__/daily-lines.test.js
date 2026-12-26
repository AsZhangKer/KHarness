/** 每日一言：默认沿用旧文案；设置页可编辑；回复状态下方按列表随机轮换；清空后不显示。 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createApp, h, nextTick } from 'vue';

const { getAllMock, updateMock } = vi.hoisted(() => ({
  getAllMock: vi.fn(),
  updateMock: vi.fn(),
}));
vi.mock('../src/api', () => ({
  aiApi: new Proxy({}, { get: () => async () => ({}) }),
  settingsApi: { getAll: getAllMock, update: updateMock, appInfo: () => Promise.resolve({}) },
}));

const { THINKING_LINES } = await import('../src/copy/thinking-lines');
const { uiPrefs } = await import('../src/stores/prefs');
const ChatPhase = (await import('../src/features/chat/ChatPhase.vue')).default;
const root = path.resolve(__dirname, '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

let app, host;
beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Math, 'random').mockReturnValue(0);
  uiPrefs.state.loaded = false;
  uiPrefs.state.thinkingLines = THINKING_LINES.join('\n');
});
afterEach(() => {
  if (app) { app.unmount(); app = null; }
  if (host) { host.remove(); host = null; }
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

function mountPhase() {
  host = document.createElement('div');
  document.body.appendChild(host);
  app = createApp({ render: () => h(ChatPhase, { phase: 'thinking' }) });
  app.mount(host);
  return () => host.querySelector('.phase-text')?.textContent || '';
}

describe('每日一言编辑', () => {
  it('默认值与旧版 THINKING_LINES 完全一致（90 条），设置页环境分区有编辑入口', () => {
    expect(THINKING_LINES).toHaveLength(90);
    expect(uiPrefs.state.thinkingLines).toBe(THINKING_LINES.join('\n'));
    const page = read('client/src/features/settings/SettingsPage.vue');
    expect(page).toContain('编辑每日一言功能');
    expect(page).toContain('v-model="prefs.thinkingLines"');
    expect(page).toContain('保存每日一言');
    expect(page).toContain('一行一条');
    const prefs = read('client/src/stores/prefs.js');
    expect(prefs).toContain("thinkingLines: 'thinking_lines'");
    expect(prefs).toContain('s.thinking_lines');
    const phase = read('client/src/features/chat/ChatPhase.vue');
    expect(phase).toContain('uiPrefs.state.thinkingLines');
    expect(phase).not.toContain("import { THINKING_LINES } from '../../copy/thinking-lines';\n\nconst props");
  });

  it('设置读回后按行拆分轮换；清空后不显示任何随机句子', async () => {
    getAllMock.mockResolvedValueOnce({ thinking_lines: '自定义甲\n\n自定义乙' });
    await uiPrefs.load(true);
    expect(uiPrefs.state.thinkingLines).toBe('自定义甲\n\n自定义乙');
    const label = mountPhase();
    expect(label()).toBe('自定义甲');
    vi.advanceTimersByTime(8000);
    await nextTick();
    expect(label()).toBe('自定义乙');

    uiPrefs.state.thinkingLines = '';
    await nextTick();
    expect(label()).toBe('');
  });

  it('保存时提交 thinking_lines 并允许删除到空字符串', async () => {
    updateMock.mockResolvedValue({});
    uiPrefs.state.loaded = true;
    uiPrefs.state.thinkingLines = '只剩一句';
    expect(await uiPrefs.save({ thinkingLines: '只剩一句' })).toBe(true);
    expect(updateMock).toHaveBeenLastCalledWith({ thinking_lines: '只剩一句' });
    expect(await uiPrefs.save({ thinkingLines: '' })).toBe(true);
    expect(updateMock).toHaveBeenLastCalledWith({ thinking_lines: '' });
  });

  it('设置页 script 保存前整理空行与首尾空白，只写 thinking_lines', () => {
    const page = read('client/src/features/settings/SettingsPage.vue');
    expect(page).toContain("function normalizeDailyLines(v)");
    expect(page).toContain("savePref({ thinkingLines: prefs.thinkingLines })");
    expect(page).toContain("toast('每日一言已保存'");
  });
});
