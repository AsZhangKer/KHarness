// 桌面外壳给页面露出的能力：请求重启后端（导入数据库后要重启才生效）、
// 以及内置浏览器那两个必须走主进程的口子（CDP 输入与截图）。
// 走 IPC 而不是把 KH_SHUTDOWN_TOKEN 塞进页面 —— 那是主进程与后端之间的秘密；
// CDP 也不在渲染进程直给，主进程那边有方法白名单。
const { contextBridge, ipcRenderer, webUtils } = require('electron');

// 主进程建窗口时定的那套框（frame:false 才走自绘顶栏）。用 additionalArguments 传，
// 而不是让页面去 invoke 一把才知道 —— 挂 CSS 类要在首帧前定下来，晚一帧就闪一下系统栏样式。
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
  openLocalPath: (path, reveal) => ipcRenderer.invoke('kh:open-local-path', { path, reveal }),
  platform: process.platform,
  frameless: FRAMELESS,
  restartApp: () => ipcRenderer.invoke('kh:restart'),
  // 关于页的两把大锤：数据库放哪儿、恢复出厂。都在主进程里办（要 token、要弹目录选择框）
  dbLocation: (action, dir) => ipcRenderer.invoke('kh:db-location', dir ? { action, dir } : { action: action || 'info' }),
  factoryReset: () => ipcRenderer.invoke('kh:factory-reset'),
  cdp: (id, method, params) => ipcRenderer.invoke('kh:cdp', { id, method, params }),
  screenshot: (id, full) => ipcRenderer.invoke('kh:screenshot', { id, full }),
  // 全屏截取：整块显示器画面。服务端把它当高权限操作，免除审批模式下也要人工确认才走到这里
  screenCapture: (display) => ipcRenderer.invoke('kh:screen-capture', { display }),
  // 多屏诊断：系统列到几块屏、desktopCapturer 又给出几个源（对不上号时靠这个分清是枚举还是匹配的问题）
  screenList: () => ipcRenderer.invoke('kh:screen-list'),
  // 把界面主题的明暗报给主进程：内嵌网页只能靠 prefers-color-scheme 认深色，读不到我们的 CSS 变量
  setThemeScheme: (scheme) => ipcRenderer.invoke('kh:theme-scheme', { scheme }),
  setWindowMaterial: (mode, transparency) => ipcRenderer.invoke('kh:window-material', { mode, transparency }),
  notify: (title, body) => ipcRenderer.invoke('kh:notify', { title, body }),
  // 剪贴板读写走主进程：渲染进程里 navigator.clipboard.readText() 要权限、还常被静默拒绝，
  // 终端右键粘贴点三次没反应就是它。桌面端一律走这里；网页模式仍回落到 navigator.clipboard。
  clipboardRead: () => ipcRenderer.invoke('kh:clipboard-read'),
  clipboardWrite: (text) => ipcRenderer.invoke('kh:clipboard-write', { text }),
  // 内置浏览器：视图本体是主进程里的 BrowserView，页面只报位置、收发事件
  bview: (msg) => ipcRenderer.invoke('kh:bview', msg),
  // 「浏览…」选目录（新建项目用）与系统字体表（外观页字体下拉用）：都得主进程办
  pickDir: (opts) => ipcRenderer.invoke('kh:pick-dir', opts || {}),
  systemFonts: (opts) => ipcRenderer.invoke('kh:system-fonts', opts || {}),
  onBview: (cb) => {
    const h = (e, data) => cb(data);
    ipcRenderer.on('kh:bview-event', h);
    return () => ipcRenderer.removeListener('kh:bview-event', h);
  },
  /* 自绘顶栏：三颗键 + 文件/编辑/视图菜单。动作白名单在主进程那边
     （minimize / toggle-maximize / close / state / edit+what / zoom+what / reload），
     页面传什么都不怕；除 state 外的调用都回一份最新状态，省一次往返。 */
  winCtl: (action, what) => ipcRenderer.invoke('kh:win', what === undefined ? { action } : { action, what }),
  onWinState: (cb) => {
    const h = (e, data) => cb(data);
    ipcRenderer.on('kh:win-state', h);
    return () => ipcRenderer.removeListener('kh:win-state', h);
  },
  // 主窗口关闭行为统一由桌面进程决定：有托盘时隐藏，退出另走托盘菜单。
});
