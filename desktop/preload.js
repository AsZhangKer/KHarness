// 向渲染进程暴露受控能力：后端重启、内置浏览器、文件路径和窗口操作均通过 IPC 调用。
// 主进程校验调用来源和方法白名单，后端关闭令牌不进入页面上下文。
const { contextBridge, ipcRenderer, webUtils } = require('electron');

// 首帧前确定是否使用自绘标题栏，避免界面挂载后再切换样式。
const FRAMELESS = process.argv.includes('--kh-frameless=1');

// R/W are shell shortcuts too. Report actual focus, not merely whether the terminal is open.
let terminalFocused = false;
function syncTerminalFocus() {
  const focused = document.hasFocus() && !!document.activeElement?.closest('.td-host .xterm');
  if (focused === terminalFocused) return;
  terminalFocused = focused;
  ipcRenderer.send('kh:terminal-focus', focused);
}
window.addEventListener('focusin', syncTerminalFocus);
window.addEventListener('focusout', () => queueMicrotask(syncTerminalFocus));
window.addEventListener('focus', syncTerminalFocus);
window.addEventListener('blur', syncTerminalFocus);

contextBridge.exposeInMainWorld('khDesktop', {
  isDesktop: true,
  publishFloating: frame => ipcRenderer.send('kh:floating-publish', frame),
  onFloatingDecision: callback => {
    const handle = (_event, payload) => callback(payload);
    ipcRenderer.on('kh:floating-decision', handle);
    return () => ipcRenderer.removeListener('kh:floating-decision', handle);
  },
  filePath: file => webUtils.getPathForFile(file),
  checkReplyPaths: (paths, cwd) => ipcRenderer.invoke('kh:check-reply-paths', { paths, cwd }),
  openLocalPath: (path, reveal, cwd) => ipcRenderer.invoke('kh:open-local-path', { path, reveal, cwd }),
  platform: process.platform,
  frameless: FRAMELESS,
  restartApp: () => ipcRenderer.invoke('kh:restart'),
  // 数据库位置与恢复出厂由主进程处理，包括令牌校验和目录选择。
  dbLocation: (action, dir) => ipcRenderer.invoke('kh:db-location', dir ? { action, dir } : { action: action || 'info' }),
  factoryReset: () => ipcRenderer.invoke('kh:factory-reset'),
  cdp: (id, method, params) => ipcRenderer.invoke('kh:cdp', { id, method, params }),
  screenshot: (id, full) => ipcRenderer.invoke('kh:screenshot', { id, full }),
  // 全屏截取需要用户确认，免除审批模式下也适用于这条限制。
  screenCapture: (display) => ipcRenderer.invoke('kh:screen-capture', { display }),
  // 返回系统显示器和 desktopCapturer 枚举结果，用于多屏诊断。
  screenList: () => ipcRenderer.invoke('kh:screen-list'),
  // 将界面主题明暗同步到主进程，供内嵌网页的 prefers-color-scheme 使用。
  setThemeScheme: (scheme) => ipcRenderer.invoke('kh:theme-scheme', { scheme }),
  setWindowMaterial: (mode, transparency) => ipcRenderer.invoke('kh:window-material', { mode, transparency }),
  notify: (title, body) => ipcRenderer.invoke('kh:notify', { title, body }),
  // 桌面端通过主进程读写剪贴板，避免 navigator.clipboard 的权限限制；网页模式使用浏览器剪贴板 API。
  clipboardRead: () => ipcRenderer.invoke('kh:clipboard-read'),
  clipboardWrite: (text) => ipcRenderer.invoke('kh:clipboard-write', { text }),
  // 内置浏览器：视图本体是主进程里的 BrowserView，页面只报位置、收发事件
  bview: (msg) => ipcRenderer.invoke('kh:bview', msg),
  // 目录选择与系统字体枚举由主进程提供。
  pickDir: (opts) => ipcRenderer.invoke('kh:pick-dir', opts || {}),
  systemFonts: (opts) => ipcRenderer.invoke('kh:system-fonts', opts || {}),
  onBview: (cb) => {
    const h = (e, data) => cb(data);
    ipcRenderer.on('kh:bview-event', h);
    return () => ipcRenderer.removeListener('kh:bview-event', h);
  },
  /* 自绘顶栏调用窗口动作。主进程负责白名单校验，除 state 外都会返回最新窗口状态。 */
  winCtl: (action, what) => ipcRenderer.invoke('kh:win', what === undefined ? { action } : { action, what }),
  onWinState: (cb) => {
    const h = (e, data) => cb(data);
    ipcRenderer.on('kh:win-state', h);
    return () => ipcRenderer.removeListener('kh:win-state', h);
  },
  // 主窗口关闭行为统一由桌面进程决定：有托盘时隐藏，退出另走托盘菜单。
});
