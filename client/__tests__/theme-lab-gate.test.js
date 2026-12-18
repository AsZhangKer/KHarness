/**
 * 终末地主题已从实验室移出、直接开放：外观页始终能看到 7 套主题，不需要任何实验室开关。
 * 同时锁住「实验室开关那本账」本身仍可读写别的键，不要因为主题闸拆掉把共用账本也弄丢。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

async function freshStore() {
  vi.resetModules();
  return await import('../src/stores/theme.js');
}

const ids = (m) => m.visibleThemes.value.map((t) => t.id);

describe('终末地主题直接开放', () => {
  beforeEach(() => {
    localStorage.clear();
    delete document.documentElement.dataset.theme;
  });

  it('没有实验室开关时也能看到并切换终末地', async () => {
    localStorage.setItem('kh.theme', 'endfield');
    const m = await freshStore();
    expect(m.themeState.id).toBe('endfield');
    expect(ids(m)).toContain('endfield');
    expect(m.visibleThemes.value).toHaveLength(7);
  });

  it('从别的主题切到终末地再切回来都正常', async () => {
    const m = await freshStore();
    m.setTheme('light');
    m.setTheme('endfield');
    expect(m.themeState.id).toBe('endfield');
    expect(document.documentElement.dataset.theme).toBe('endfield');
    m.setTheme('dark');
    expect(m.themeState.id).toBe('dark');
  });

  it('实验室开关那本账仍保留其它键的读写', async () => {
    localStorage.setItem('nu_labs', JSON.stringify({ gitPreview: true }));
    const m = await freshStore();
    expect(m.setLabFlag('computerUse', true)).toBe(true);
    const saved = JSON.parse(localStorage.getItem('nu_labs'));
    expect(saved.gitPreview).toBe(true);
    expect(saved.computerUse).toBe(true);
    expect(m.visibleThemes.value).toHaveLength(7);
  });
});
