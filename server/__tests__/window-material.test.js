import { describe, expect, it, vi } from 'vitest';
import material from '../../desktop/window-material.js';

const platform = { platform: 'win32', release: '10.0.26200' };
const fake = () => ({ setBackgroundMaterial: vi.fn(), setBackgroundColor: vi.fn(), setOpacity: vi.fn() });
const apply = material.applyWindowMaterial;

describe('桌面窗口高级材质', () => {
  it('直接开启亚克力不碰整窗透明度，关闭后还原原生背景', async () => {
    const w = fake();
    const windowsOpacity = vi.fn();
    expect(await apply(w, { mode: 'acrylic' }, { ...platform, windowsOpacity })).toEqual({ native: true, material: 'acrylic' });
    expect(windowsOpacity).not.toHaveBeenCalled();
    expect(w.setOpacity).not.toHaveBeenCalled();
    expect(w.setBackgroundColor).toHaveBeenLastCalledWith('#00000000');
    expect(w.setBackgroundMaterial).toHaveBeenCalledExactlyOnceWith('acrylic');
    expect(w.setBackgroundMaterial.mock.invocationCallOrder[0]).toBeLessThan(w.setBackgroundColor.mock.invocationCallOrder[0]);
    await apply(w, { mode: 'off' }, { ...platform, windowsOpacity });
    expect(w.setBackgroundMaterial).toHaveBeenLastCalledWith('none');
    expect(w.setBackgroundColor).toHaveBeenLastCalledWith('#141414');
    expect(w.setBackgroundColor.mock.invocationCallOrder[1]).toBeLessThan(w.setBackgroundMaterial.mock.invocationCallOrder[1]);
  });

  it('透明转亚克力时，先清除整窗透明样式，再打开 DWM', async () => {
    const w = fake();
    let releaseAlpha;
    const windowsOpacity = vi.fn().mockImplementationOnce(() => new Promise(resolve => { releaseAlpha = resolve; })).mockResolvedValue(undefined);
    const clear = apply(w, { mode: 'clear', transparency: 99 }, { ...platform, windowsOpacity });
    const acrylic = apply(w, { mode: 'acrylic' }, { ...platform, windowsOpacity });
    await Promise.resolve();
    expect(windowsOpacity).toHaveBeenCalledWith(w, 89);
    expect(w.setBackgroundMaterial).not.toHaveBeenCalled();
    releaseAlpha();
    expect(await clear).toEqual({ native: true, material: 'clear' });
    expect(await acrylic).toEqual({ native: true, material: 'acrylic' });
    expect(windowsOpacity).toHaveBeenLastCalledWith(w, 255);
    expect(windowsOpacity.mock.invocationCallOrder[1]).toBeLessThan(w.setBackgroundMaterial.mock.invocationCallOrder[0]);
    expect(w.setBackgroundColor.mock.calls).toEqual([['#00000000']]); // only acrylic clears the surface
    await apply(w, { mode: 'clear', transparency: 4 }, { ...platform, windowsOpacity });
    expect(w.setBackgroundColor).toHaveBeenLastCalledWith('#141414');
    expect(w.setBackgroundColor.mock.invocationCallOrder[1]).toBeLessThan(windowsOpacity.mock.invocationCallOrder[2]);
  });

  it('不支持或系统要求减少透明度时保留原主题', async () => {
    const w = fake();
    expect(await apply(w, { mode: 'acrylic' }, { ...platform, release: '10.0.19045' })).toEqual({ native: false, material: 'off', reason: 'unsupported' });
    expect(w.setBackgroundColor).not.toHaveBeenCalled(); // stays on the solid constructor fallback
    await apply(w, { mode: 'acrylic' }, platform);
    expect(await apply(w, { mode: 'acrylic' }, { ...platform, reducedTransparency: true })).toEqual({ native: false, material: 'off', reason: 'system' });
    expect(w.setBackgroundMaterial).toHaveBeenLastCalledWith('none');
    expect(w.setBackgroundColor).toHaveBeenLastCalledWith('#141414');
  });

  it('原生调用失败不报告为已生效', async () => {
    const w = fake();
    w.setBackgroundColor.mockImplementationOnce(() => { throw new Error('DWM'); });
    const windowsOpacity = vi.fn();
    expect(await apply(w, { mode: 'acrylic' }, { ...platform, windowsOpacity })).toEqual({ native: false, material: 'off', reason: 'failed' });
    expect(w.setBackgroundMaterial).toHaveBeenLastCalledWith('none');
    expect(w.setBackgroundColor).toHaveBeenLastCalledWith('#141414');
  });

  it('透明度调用失败时按可能已经改了 HWND 处理，先尝试清掉分层样式', async () => {
    const w = fake();
    const windowsOpacity = vi.fn().mockRejectedValueOnce(new Error('timeout')).mockRejectedValueOnce(new Error('reset failed'));
    expect(await apply(w, { mode: 'clear', transparency: 4 }, { ...platform, windowsOpacity })).toEqual({ native: false, material: 'off', reason: 'failed' });
    expect(windowsOpacity.mock.calls.map(([, alpha]) => alpha)).toEqual([245, 255]);
    expect(await apply(w, { mode: 'off' }, { ...platform, windowsOpacity })).toEqual({ native: false, material: 'off' });
    expect(windowsOpacity.mock.calls.map(([, alpha]) => alpha)).toEqual([245, 255, 255]);
    expect(w.setBackgroundColor).toHaveBeenLastCalledWith('#141414');
  });

  it('窗口创建时不依赖原生材质，内容尚未渲染也有实色背景', () => {
    expect(material.initialMaterialOptions()).toEqual({ backgroundColor: '#141414' });
  });
});
