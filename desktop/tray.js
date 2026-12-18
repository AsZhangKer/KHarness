function createTrayController({ Tray, Menu, Notification, icon, getWindow, getBrowserWindow, quit, log }) {
  let tray;
  let restoreBrowser = false;
  const notices = new Set();
  const live = win => win && !win.isDestroyed() ? win : null;
  function show() {
    const win = live(getWindow());
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    if (restoreBrowser) live(getBrowserWindow())?.showInactive();
    restoreBrowser = false;
    win.focus();
  }
  function hide(event) {
    const win = live(getWindow());
    if (!tray || !win) return false;
    event.preventDefault();
    const browser = live(getBrowserWindow());
    restoreBrowser = !!browser?.isVisible();
    if (restoreBrowser) browser.hide();
    win.hide();
    return true;
  }
  function init() {
    try {
      tray = new Tray(icon);
      tray.setToolTip('KHarness');
      tray.on('click', show);
      tray.setContextMenu(Menu.buildFromTemplate([
        { label: '显示 KHarness', click: show },
        { type: 'separator' },
        { label: '退出 KHarness', click: quit },
      ]));
    } catch (error) {
      tray?.destroy();
      tray = null;
      log(`托盘不可用：${error.message}`);
    }
  }
  function notify({ title, body } = {}) {
    const win = live(getWindow());
    if (win?.isVisible() && !win.isMinimized() && win.isFocused()) return { handled: true };
    if (typeof title !== 'string' || !title.trim() || !Notification.isSupported()) return { handled: false };
    const notice = new Notification({ title: title.slice(0, 80), body: typeof body === 'string' ? body.slice(0, 250) : '', icon });
    // Retain the notification so its click callback remains live while the window is hidden.
    notices.add(notice);
    const release = () => notices.delete(notice);
    notice.once('click', () => { release(); show(); });
    notice.once('close', release);
    notice.once('failed', release);
    if (notices.size > 20) {
      const oldest = notices.values().next().value;
      notices.delete(oldest);
      oldest.close();
    }
    notice.show();
    return { handled: true };
  }
  return { init, hide, show, notify };
}

module.exports = { createTrayController };
