import { afterEach, describe, expect, it, vi } from 'vitest';
import { completeBrowserAction } from '../src/features/chat/browserAction';

afterEach(() => vi.useRealTimers());

describe('内嵌浏览器回执', () => {
  it('准备视口悬挂时仍在时限内回传错误，布局收尾不阻塞回执', async () => {
    vi.useFakeTimers();
    let signal, release;
    const report = vi.fn();
    const cleanup = vi.fn(() => new Promise(resolve => { release = resolve; }));
    const done = completeBrowserAction(s => { signal = s; return new Promise(() => {}); }, report, cleanup, 100);
    await vi.advanceTimersByTimeAsync(100);
    expect(signal.aborted).toBe(true);
    expect(report).toHaveBeenCalledOnce();
    expect(report.mock.calls[0][0].error).toContain('时限');
    expect(report.mock.invocationCallOrder[0]).toBeLessThan(cleanup.mock.invocationCallOrder[0]);
    release();
    await done;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('提交回执失败仍释放视口，且不重放动作', async () => {
    const run = vi.fn(async () => ({ text: '完成' }));
    const cleanup = vi.fn();
    await expect(completeBrowserAction(run, () => { throw new Error('离线'); }, cleanup)).rejects.toThrow('离线');
    expect(run).toHaveBeenCalledOnce();
    expect(cleanup).toHaveBeenCalledOnce();
  });
});
