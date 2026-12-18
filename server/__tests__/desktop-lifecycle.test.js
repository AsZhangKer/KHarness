import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import shutdown from '../../desktop/server-shutdown.js';
import trayModule from '../../desktop/tray.js';

function child() {
  return Object.assign(new EventEmitter(), { pid: 321, exitCode: null, signalCode: null });
}

it('退出等待子进程结束，而不是只看 HTTP 回执', async () => {
  const server = child();
  const force = vi.fn().mockResolvedValue(true);
  const request = vi.fn().mockResolvedValue({ status: 200 });
  const done = shutdown.stopOwnedServer(server, { url: 'http://127.0.0.1:1', token: 'test', log() {}, request, force });
  await Promise.resolve();
  expect(request).toHaveBeenCalledOnce();
  expect(server.listenerCount('exit')).toBe(1);
  server.exitCode = 0;
  server.emit('exit', 0);
  expect(await done).toBe(true);
  expect(force).not.toHaveBeenCalled();
});

it('请求悬挂时仍触发回收，并报告未能确认退出', async () => {
  const server = child();
  const force = vi.fn().mockResolvedValue(false);
  const done = shutdown.stopOwnedServer(server, {
    url: 'http://127.0.0.1:1', token: 'test', platform: 'win32', log() {},
    request: () => new Promise(() => {}), graceMs: 5, force,
  });
  expect(await done).toBe(false);
  expect(force).toHaveBeenCalledWith(server, 'win32');
  expect(server.listenerCount('exit')).toBe(0);
});

it('托盘关闭保留窗口和任务，后台通知点击可恢复，两条退出路径分离', () => {
  const win = { isDestroyed: () => false, isMinimized: () => false, isVisible: () => win.visible, isFocused: () => win.visible,
    visible: true, show: vi.fn(() => { win.visible = true; }), hide: vi.fn(() => { win.visible = false; }), focus: vi.fn() };
  const preventDefault = vi.fn();
  const quit = vi.fn();
  let note;
  let menu;
  class Tray extends EventEmitter { setToolTip() {} setContextMenu(value) { menu = value; } }
  class Notification extends EventEmitter {
    static isSupported() { return true; }
    show() { note = this; }
  }
  const t = trayModule.createTrayController({ Tray, Menu: { buildFromTemplate: x => x }, Notification,
    icon: 'test', getWindow: () => win, getBrowserWindow: () => null, quit, log() {} });
  t.init();
  t.notify({ title: '前台不弹' });
  expect(note).toBeUndefined();
  expect(t.hide({ preventDefault })).toBe(true);
  expect(preventDefault).toHaveBeenCalledOnce();
  expect(quit).not.toHaveBeenCalled();
  expect(t.notify({ title: '任务结束' })).toEqual({ handled: true });
  note.emit('click');
  expect(win.visible).toBe(true);
  expect(win.focus).toHaveBeenCalledOnce();
  menu.at(-1).click();
  expect(quit).toHaveBeenCalledOnce();
});
