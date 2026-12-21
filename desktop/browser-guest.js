const { BrowserWindow } = require('electron');
const { browserViewport, mapPointer, userInputLocked } = require('./browser-viewport');

function createGuest() {
  const size = browserViewport(false);
  const window = new BrowserWindow({ ...size, useContentSize: true, show: false, frame: false,
    webPreferences: { offscreen: true, backgroundThrottling: false, sandbox: true, contextIsolation: true,
      nodeIntegration: false, partition: 'persist:kharness-browser', spellcheck: false } });
  const wc = window.webContents;
  const guest = { window, wc, size, manualLock: false, autoLock: false, frame: null, revision: 0,
    defaultUA: wc.getUserAgent() };
  wc.setFrameRate(15);
  wc.on('paint', (_event, _dirty, image) => {
    if (!image.isEmpty()) guest.frame = { image, revision: ++guest.revision };
  });
  wc.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => { if (mainFrame && !inPlace) guest.frame = null; });
  return guest;
}

function layoutGuest(guest, host, force = false) {
  if ((!force && guest.layoutHold) || guest.window.isDestroyed()) return;
  const size = browserViewport(guest.detached, guest.cssBounds, host?.webContents.getZoomFactor() || 1, guest.mobile);
  if (size.width === guest.size.width && size.height === guest.size.height) return;
  guest.size = size;
  guest.frame = null;
  guest.window.setContentSize(size.width, size.height);
  guest.wc.invalidate();
}

async function inputGuest(guest, msg) {
  if (userInputLocked(guest)) return { ok: true, ignored: 'locked' };
  const wc = guest.wc;
  if (!wc.debugger.isAttached()) wc.debugger.attach('1.3');
  if (msg.op === 'user-pointer') {
    const input = mapPointer(msg.input || {}, guest.size);
    if (!input) return { error: '坐标不在网页视口内' };
    await wc.debugger.sendCommand('Input.dispatchMouseEvent', input);
  } else if (typeof msg.text === 'string') {
    await wc.debugger.sendCommand('Input.insertText', { text: msg.text.slice(0, 20000) });
  } else {
    const e = msg.input || {}, key = String(e.key || '').slice(0, 32);
    if (!key) return { error: '按键不能为空' };
    const modifiers = Number(e.modifiers) & 15;
    await wc.debugger.sendCommand('Input.dispatchKeyEvent', {
      type: e.up ? 'keyUp' : 'keyDown', key, code: String(e.code || '').slice(0, 32),
      text: !e.up && key.length === 1 && !(modifiers & 7) ? key : '',
      modifiers, windowsVirtualKeyCode: Number(e.keyCode) || 0,
    });
  }
  return { ok: true };
}

module.exports = { createGuest, layoutGuest, inputGuest };
