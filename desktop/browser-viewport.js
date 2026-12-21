// Positions in the offscreen guest are viewport CSS pixels, not host-window coordinates.
const SIDEBAR_VIEWPORT = Object.freeze({ width: 1280, height: 720 });

function browserViewport(detached, measured = {}, zoom = 1, mobile = false) {
  if (mobile) return { width: 423, height: 752 };
  if (!detached) {
    if (!Number.isFinite(measured?.height) || measured.height <= 0) return SIDEBAR_VIEWPORT;
    const height = Math.min(2160, Math.max(40, Math.round(measured.height * zoom)));
    return { width: Math.round(height * 16 / 9), height };
  }
  const fit = (value, fallback) => Number.isFinite(value) && value > 0
    ? Math.min(3840, Math.max(40, Math.round(value * zoom))) : fallback;
  return { width: fit(measured.width, SIDEBAR_VIEWPORT.width), height: fit(measured.height, SIDEBAR_VIEWPORT.height) };
}

function userInputLocked(view) { return !!(view.manualLock || view.autoLock); }

function mapPointer(event, viewport) {
  const allowed = ['mouseMoved', 'mousePressed', 'mouseReleased', 'mouseWheel'];
  if (!allowed.includes(event.type)) return null;
  const { x, y } = event;
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x >= viewport.width || y >= viewport.height) return null;
  const button = ['left', 'right', 'middle'].includes(event.button) ? event.button : 'none';
  return {
    type: event.type, x, y, button,
    buttons: Number(event.buttons) & 7, modifiers: Number(event.modifiers) & 15,
    ...(event.type === 'mouseWheel' ? {
      deltaX: Math.max(-3000, Math.min(3000, Number(event.deltaX) || 0)),
      deltaY: Math.max(-3000, Math.min(3000, Number(event.deltaY) || 0)),
    } : { clickCount: Math.min(3, Math.max(0, Number(event.clickCount) || 0)) }),
  };
}

module.exports = { SIDEBAR_VIEWPORT, browserViewport, userInputLocked, mapPointer };
