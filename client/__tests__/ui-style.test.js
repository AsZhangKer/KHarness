import { afterEach, describe, expect, it, vi } from 'vitest';

const fresh = async () => {
  vi.resetModules();
  return { ...(await import('../src/stores/theme')), ...(await import('../src/stores/ui-style')) };
};

afterEach(() => { localStorage.clear(); });

describe('界面风格与配色独立', () => {
  it('默认是 Codex 界面并保留已有配色；未存过配色时默认云母·蓝', async () => {
    localStorage.setItem('kh.theme', 'aurora-purple');
    const { uiStyle, themeState } = await fresh();
    expect(uiStyle.value).toBe('codex');
    expect(themeState.id).toBe('aurora-purple');
    expect(document.documentElement.dataset.uiStyle).toBe('codex');

    localStorage.clear();
    const d = await fresh();
    expect(d.themeState.id).toBe('aurora-blue');
    expect(d.uiStyle.value).toBe('codex');
  });

  it('选择简洁不会改配色，终末地不应用简洁样式，切回来会恢复', async () => {
    const { setUiStyle, setTheme, setLabFlag, themeState } = await fresh();
    setTheme('light');
    setUiStyle('quiet');
    expect(themeState.id).toBe('light');
    expect(localStorage.getItem('kh.ui-style')).toBe('quiet');
    expect(document.documentElement.dataset.uiStyle).toBe('quiet');
    setLabFlag('endfieldTheme', true);
    setTheme('endfield');
    expect(document.documentElement.dataset.uiStyle).toBe('classic');
    setTheme('light');
    expect(document.documentElement.dataset.uiStyle).toBe('quiet');
    setUiStyle('classic');
    expect(document.documentElement.dataset.uiStyle).toBe('classic');
  });

  it('记住 Codex，保留主题明暗，并在退出终末地时恢复', async () => {
    const { setUiStyle, setTheme, setLabFlag, themeState, UI_STYLES } = await fresh();
    expect(UI_STYLES.map(style => style.value)).toEqual(['classic', 'quiet', 'codex']);
    setTheme('gray');
    setUiStyle('codex');
    expect(localStorage.getItem('kh.theme')).toBe('gray');
    expect(document.documentElement.dataset.themeMode).toBe('light');
    expect(document.documentElement.dataset.uiStyle).toBe('codex');
    setLabFlag('endfieldTheme', true);
    setTheme('endfield');
    expect(document.documentElement.dataset.uiStyle).toBe('classic');
    setTheme('aurora-blue');
    expect(themeState.id).toBe('aurora-blue');
    expect(document.documentElement.dataset.uiStyle).toBe('codex');
    const reloaded = await fresh();
    expect(reloaded.uiStyle.value).toBe('codex');
    expect(document.documentElement.dataset.themeMode).toBe('dark');
  });
});
