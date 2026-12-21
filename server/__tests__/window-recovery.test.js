import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import recovery from '../../desktop/window-recovery.js';

const BASE = 'http://127.0.0.1:18568';

function fixture() {
  const wc = Object.assign(new EventEmitter(), {
    loadURL: vi.fn().mockResolvedValue(undefined), getURL: () => `${BASE}/chat/17`, isDestroyed: () => false,
  });
  const win = Object.assign(new EventEmitter(), { webContents: wc, isDestroyed: () => false });
  let elapsed = 0;
  let stopping = false;
  let nextId = 0;
  const timers = new Map();
  const showFailure = vi.fn().mockResolvedValue(false);
  const log = vi.fn();
  const load = recovery.bindWindowRecovery(win, {
    getURL: () => BASE, isStopping: () => stopping, showFailure, log,
    now: () => elapsed, setTimer: fn => { timers.set(++nextId, fn); return nextId; }, clearTimer: id => timers.delete(id),
  });
  const tick = (ms = 500) => {
    elapsed += ms;
    for (const [id, fn] of [...timers]) { timers.delete(id); fn(); }
  };
  const crash = () => wc.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 });
  const fail = (code = -105, url = BASE, main = true) => wc.emit('did-fail-load', {}, code, '', url, main);
  return { wc, win, tick, crash, fail, showFailure, log, load, stop: () => { stopping = true; } };
}

async function settle() {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}

describe('桌面主窗口渲染恢复', () => {
  it('渲染进程退出后只重载原会话一次，频繁失败时等待用户决定', async () => {
    const f = fixture();
    f.crash();
    f.fail();
    f.tick();
    expect(f.wc.loadURL).toHaveBeenCalledExactlyOnceWith(`${BASE}/chat/17`);
    f.crash();
    f.crash();
    await settle();
    expect(f.showFailure).toHaveBeenCalledExactlyOnceWith(f.win);
    expect(f.wc.loadURL).toHaveBeenCalledTimes(1);
    expect(f.log).toHaveBeenCalledWith(expect.stringContaining('reason=crashed'));
    f.showFailure.mockResolvedValueOnce(true);
    f.crash();
    await settle();
    expect(f.wc.loadURL).toHaveBeenCalledTimes(2);
  });

  it('不因取消导航、子页面失败或临时卡住而刷新主界面', () => {
    const f = fixture();
    f.fail(-3);
    f.fail(-105, BASE, false);
    f.win.emit('unresponsive');
    f.tick();
    expect(f.wc.loadURL).not.toHaveBeenCalled();
    expect(f.showFailure).not.toHaveBeenCalled();
    expect(f.log).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('无响应'));
  });

  it('失败地址不在本机后端时回到服务地址，且新导航与退出取消旧重试', () => {
    const f = fixture();
    f.fail(-105, 'https://example.com');
    f.tick();
    expect(f.wc.loadURL).toHaveBeenCalledExactlyOnceWith(BASE);
    f.tick(60_000);
    f.crash();
    f.wc.emit('did-start-navigation', {}, BASE, false, true);
    f.tick();
    expect(f.wc.loadURL).toHaveBeenCalledTimes(1);
    f.tick(60_000);
    f.crash();
    f.stop();
    f.win.emit('closed');
    f.tick();
    expect(f.wc.loadURL).toHaveBeenCalledTimes(1);
  });

  it('处理 loadURL 的异步拒绝，不让它变成主进程未处理异常', async () => {
    const f = fixture();
    f.wc.loadURL.mockRejectedValueOnce(new Error('ERR_ABORTED'));
    f.load(BASE);
    await settle();
    expect(f.wc.loadURL).toHaveBeenCalledExactlyOnceWith(BASE);
  });
});
