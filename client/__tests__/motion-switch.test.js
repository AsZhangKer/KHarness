import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

afterEach(() => vi.unstubAllGlobals());

async function freshMotion() {
  vi.resetModules();
  return await import('../src/stores/motion.js');
}

describe('界面动效开关', () => {
  beforeEach(() => {
    localStorage.clear();
    delete document.documentElement.dataset.motion;
  });

  it('没存过 = 开：<html data-motion="on">', async () => {
    const m = await freshMotion();
    expect(m.motionState.on).toBe(true);
    expect(document.documentElement.dataset.motion).toBe('on');
  });

  it('关掉：属性、落盘、读回三样一起对上', async () => {
    const m = await freshMotion();
    expect(m.setMotion(false)).toBe(true);
    expect(m.motionState.on).toBe(false);
    expect(document.documentElement.dataset.motion).toBe('off');
    expect(localStorage.getItem('kh.motion')).toBe('off');
  });

  it('重启后记住关（首帧就得是关的，不然每次启动都闪一次动画）', async () => {
    localStorage.setItem('kh.motion', 'off');
    const m = await freshMotion();
    expect(m.motionState.on).toBe(false);
    expect(document.documentElement.dataset.motion).toBe('off');
    m.setMotion(true);
    expect(document.documentElement.dataset.motion).toBe('on');
  });

  it('尊重系统的减少动效，但不替用户改掉开关；手动关闭优先', async () => {
    let change;
    const media = { matches: true, addEventListener: (name, cb) => { if (name === 'change') change = cb; } };
    vi.stubGlobal('matchMedia', () => media);
    const m = await freshMotion();
    expect(m.motionState.enabled).toBe(true);
    expect(document.documentElement.dataset.motion).toBe('off');
    expect(localStorage.getItem('kh.motion')).toBeNull();
    media.matches = false;
    change();
    expect(document.documentElement.dataset.motion).toBe('on');
    m.setMotion(false);
    media.matches = true;
    change();
    media.matches = false;
    change();
    expect(document.documentElement.dataset.motion).toBe('off');
    expect(localStorage.getItem('kh.motion')).toBe('off');
  });
});
