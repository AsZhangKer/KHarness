// Main-window renderer recovery. Never reload a healthy page just because it
// stopped presenting frames for a moment, and never restart the owned server.
function bindWindowRecovery(win, { getURL, log, showFailure, isStopping, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout }) {
  const wc = win.webContents;
  let lastAttempt = -Infinity;
  let pending = null;
  let prompting = false;
  const live = () => !isStopping() && !win.isDestroyed() && !wc.isDestroyed();

  function load(target) {
    if (!live()) return;
    // did-fail-load owns the retry. Consume loadURL's rejection too, including
    // normal ERR_ABORTED when the user starts a different navigation.
    void wc.loadURL(target).catch(() => {});
  }

  function recover(reason, failedURL) {
    if (!live()) return;
    log(`[desktop] ${reason}`);
    if (pending !== null || prompting) return;
    let target = getURL();
    try {
      if (new URL(failedURL).origin === new URL(target).origin) target = failedURL;
    } catch { /* use the current local service address */ }
    if (!target) return;
    if (now() - lastAttempt >= 60_000) {
      lastAttempt = now();
      pending = setTimer(() => { pending = null; load(target); }, 500);
      return;
    }
    prompting = true;
    void Promise.resolve().then(() => live() && showFailure(win)).then(retry => {
      if (retry) load(target);
    }).catch(() => {}).finally(() => { prompting = false; });
  }

  wc.on('render-process-gone', (_event, details) => {
    if (details.reason === 'clean-exit') return;
    recover(`主窗口渲染进程退出 reason=${details.reason} code=${details.exitCode}`, wc.getURL());
  });
  wc.on('did-fail-load', (_event, code, _description, url, isMainFrame) => {
    if (isMainFrame && code !== -3) recover(`主窗口页面加载失败 code=${code}`, url);
  });
  wc.on('did-start-navigation', (_event, _url, sameDocument, isMainFrame) => {
    if (isMainFrame && !sameDocument && pending !== null) { clearTimer(pending); pending = null; }
  });
  win.on('unresponsive', () => { if (live()) log('[desktop] 主窗口渲染无响应'); });
  win.once('closed', () => { if (pending !== null) clearTimer(pending); });
  return load;
}

module.exports = { bindWindowRecovery };
