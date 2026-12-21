// This window gets a restricted preload. All decisions stay with the owning chat renderer.
const path = require('node:path');
const { fitBounds, resizeBounds, floatingSize, RESIZE_EDGES } = require('./floating-bounds');

function floatingAssistant({ owner, getURL, showMain, log }, { BrowserWindow, screen } = require('electron')) {
  let win = null, snapshot = null, expanded = false, shown = false;
  let ready = false, pointer = null;
  const panelSizes = {};
  let ballAnchor = null;
  const currentOwner = sender => !!owner() && sender === owner().webContents;
  function dispose() {
    const old = win;
    win = null; snapshot = null; expanded = false; ready = false; shown = false; pointer = null;
    if (old && !old.isDestroyed()) old.destroy();
  }
  function orb() { return snapshot.style === 'ball' && !expanded; }
  function setBounds(next) {
    const old = win.getBounds();
    if (['x','y','width','height'].some(k => old[k] !== next[k])) win.setBounds(next);
  }
  function position() {
    if (pointer) return;
    const old = win.getBounds();
    const anchor = orb() ? ballAnchor : null;
    const area = anchor ? screen.getDisplayNearestPoint({ x:anchor.x-1, y:anchor.y-1 }).workArea : screen.getDisplayMatching(old).workArea;
    const {width,height} = floatingSize(snapshot, expanded, panelSizes[snapshot.style]);
    const right = anchor?.x ?? (shown ? old.x + old.width : area.x + area.width - 20);
    const bottom = anchor?.y ?? (shown ? old.y + old.height : area.y + area.height - 22);
    setBounds(fitBounds({ x:right-width, y:bottom-height, width, height }, area));
  }
  function pointerAction(type, data) {
    const cursor = Number.isFinite(data.x) && Number.isFinite(data.y) && Math.abs(data.x) < 100000 && Math.abs(data.y) < 100000
      ? { x:Math.round(data.x), y:Math.round(data.y) } : null;
    if (!cursor) return;
    if (type === 'pointer-start') {
      const edge = data.edge;
      if (orb() ? edge !== 'move' : !RESIZE_EDGES.has(edge)) return;
      const start = win.getBounds();
      pointer = { edge, start, at:cursor, moved:false };
      return;
    }
    if (!pointer) return;
    const { edge, start, at } = pointer;
    // Once a move has been applied, a mouseup may be delivered in the new
    // window coordinate space. Keep the last move instead of snapping back.
    if (type === 'pointer-move' || (type === 'pointer-end' && !pointer.moved)) {
      const dx = cursor.x - at.x, dy = cursor.y - at.y;
      if (pointer.moved || Math.hypot(dx, dy) >= 5) {
        pointer.moved = true;
        if (edge === 'move') {
          const area = screen.getDisplayNearestPoint(cursor).workArea;
          const next = fitBounds({ ...start, x:start.x + dx, y:start.y + dy }, area);
          setBounds(next);
          ballAnchor = { x:next.x + next.width, y:next.y + next.height };
        } else {
          const next = resizeBounds(start, edge, dx, dy, screen.getDisplayMatching(start).workArea);
          setBounds(next);
          panelSizes[snapshot.style] = { width:next.width, height:next.height };
        }
      }
    }
    if (type !== 'pointer-move') {
      const open = type === 'pointer-end' && orb() && !pointer.moved;
      pointer = null;
      if (open) expanded = true;
      paint();
    }
  }
  function paint() {
    if (!win || !ready || !snapshot) return;
    if (!shouldShow(snapshot.visibility, owner())) {
      if (win.isVisible()) {
        win.webContents.send('kh:floating-frame', { ...snapshot, expanded:false, resetInteraction:true });
        win.hide();
      }
      expanded = false; pointer = null;
      return;
    }
    const top = snapshot.style === 'ball' ? snapshot.top === true : true;
    if (win.isAlwaysOnTop() !== top) win.setAlwaysOnTop(top);
    position();
    win.webContents.send('kh:floating-frame', { ...snapshot, expanded });
    if (!win.isVisible()) { shown = true; win.showInactive(); }
  }
  function publish(event, frame) {
    if (!currentOwner(event.sender) || event.senderFrame !== event.sender.mainFrame) return;
    if (!frame?.enabled) { dispose(); return; }
    if (!getURL() || !['ball','window'].includes(frame.style)) return;
    if (frame.style !== snapshot?.style) { expanded = false; pointer = null; }
    snapshot = frame;
    if (win) return paint();
    if (!shouldShow(snapshot.visibility, owner())) return;
    const main = owner();
    const area = screen.getDisplayMatching(main.getBounds()).workArea;
    const next = new BrowserWindow({ x:area.x + Math.max(0, area.width-210), y:area.y + Math.max(0, area.height-130),
      width:178, height:104, transparent:true, frame:false, show:false, resizable:false,
      skipTaskbar:true, autoHideMenuBar:true, hasShadow:false, title:'KHarness 悬浮助手',
      webPreferences:{ preload:path.join(__dirname, 'floating-preload.js'), contextIsolation:true,
        sandbox:true, nodeIntegration:false, backgroundThrottling:false, spellcheck:false } });
    win = next;
    next.webContents.setWindowOpenHandler(() => ({ action:'deny' }));
    next.webContents.on('will-navigate', e => e.preventDefault());
    next.on('closed', () => { if (win === next) dispose(); });
    next.loadURL(`${getURL()}/?kh=floating`).catch(e => { log(`悬浮助手加载失败：${e.message}`); if (win === next) dispose(); });
  }
  function action(event, data) {
    if (!win || event.sender !== win.webContents || event.senderFrame !== event.sender.mainFrame || !snapshot) return;
    const type = data?.type;
    if (type === 'ready') { ready = true; return paint(); }
    if (['pointer-start','pointer-move','pointer-end','pointer-cancel'].includes(type)) return pointerAction(type, data);
    if (type === 'main') { showMain(); return; }
    if (type === 'expand' || type === 'collapse') {
      if (snapshot.style !== 'ball') return;
      const next = type === 'expand';
      if (expanded !== next) { expanded = next; pointer = null; paint(); }
      return;
    }
    if (type === 'reply' && typeof data.id === 'string' && data.id === snapshot.pending?.id) {
      const { id, choice, text } = data;
      if (!['allow','deny','answer','cancel'].includes(choice)) return;
      owner().webContents.send('kh:floating-decision', { id, choice, text: typeof text === 'string' ? text.slice(0, 8000) : '' });
    }
  }
  function refresh() {
    if (!snapshot) return;
    const wc = owner()?.webContents;
    if (win) paint();
    else if (wc && !wc.isDestroyed() && shouldShow(snapshot.visibility, owner()))
      publish({ sender: wc, senderFrame: wc.mainFrame }, snapshot);
  }
  return { publish, action, dispose, refresh };
}
function shouldShow(mode, main) {
  if (!main || main.isDestroyed()) return false;
  if (mode === 'minimized') return main.isMinimized();
  if (mode === 'background') return !main.isVisible() && !main.isMinimized();
  return true;
}
module.exports = { floatingAssistant, shouldShow };
