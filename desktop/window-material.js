const { execFile } = require('node:child_process');
const path = require('node:path');

const OPAQUE = '#141414';
const CLEAR = '#00000000';
const applied = new WeakMap();
const pending = new WeakMap();

function supportsAcrylic(platform, release) {
  return platform === 'win32' && Number(release.split('.')[2]) >= 22621;
}

function initialMaterialOptions() {
  // Always have a solid fallback before the renderer paints. Only acrylic
  // needs a transparent render surface; whole-window alpha works on opaque pixels.
  return { backgroundColor: OPAQUE };
}

function setWindowsOpacity(win, alpha) {
  // PowerShell needs the real file, not Electron's virtual ASAR path.
  const dir = path.basename(path.dirname(__dirname)) === 'app.asar'
    ? path.join(path.dirname(path.dirname(__dirname)), 'app.asar.unpacked', 'desktop') : __dirname;
  const handle = win.getNativeWindowHandle().readBigUInt64LE();
  return new Promise((resolve, reject) => {
    execFile(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(dir, 'window-opacity.ps1'),
      '-Handle', String(handle), '-Owner', String(process.pid), '-Alpha', String(alpha),
    ], { windowsHide: true, timeout: 5000 }, error => error ? reject(error) : resolve());
  });
}

async function apply(win, input, { platform, release, reducedTransparency, windowsOpacity = setWindowsOpacity }) {
  const mode = ['acrylic', 'clear'].includes(input?.mode) ? input.mode : 'off';
  const value = Number(input?.transparency);
  const amount = Number.isFinite(value) ? Math.min(65, Math.max(0, value)) : 25;
  const acrylic = supportsAcrylic(platform, release) && typeof win.setBackgroundMaterial === 'function';
  const opacity = platform === 'win32' ? alpha => windowsOpacity(win, alpha)
    : platform === 'darwin' && typeof win.setOpacity === 'function' ? alpha => win.setOpacity(alpha / 255) : null;
  const result = (material, reason) => ({ native: material !== 'off', material, ...(reason && { reason }) });
  const last = applied.get(win) || { material: 'off', alpha: 255 };
  if (win.isDestroyed?.()) return result('off');
  const wanted = reducedTransparency ? 'off' : mode;
  const next = (wanted === 'acrylic' && acrylic) || (wanted === 'clear' && opacity) ? wanted : 'off';
  const alpha = next === 'clear' ? Math.round(255 * (1 - amount / 100)) : 255;
  try {
    if (next === 'acrylic') {
      // DWM and WS_EX_LAYERED must never be enabled together. Remove alpha
      // first, then turn on DWM before exposing the transparent background.
      if (last.alpha !== 255) await opacity(255);
      if (win.isDestroyed?.()) return result('off');
      if (last.material !== 'acrylic') {
        win.setBackgroundMaterial('acrylic');
        win.setBackgroundColor(CLEAR);
      }
    } else {
      if (last.material === 'acrylic' || last.material === 'unknown') {
        win.setBackgroundColor(OPAQUE);
        if (acrylic) win.setBackgroundMaterial('none');
      }
      if (opacity && alpha !== last.alpha) await opacity(alpha);
    }
    applied.set(win, { material: next, alpha });
    return result(next, next === 'off' && mode !== 'off' ? (reducedTransparency ? 'system' : 'unsupported') : undefined);
  } catch {
    if (!win.isDestroyed?.()) {
      // A timed-out native call may have already changed part of the HWND
      // state. Restore both sides and retry the reset next time if it failed.
      let material = 'off';
      let resetAlpha = 255;
      try { win.setBackgroundColor(OPAQUE); } catch { material = 'unknown'; }
      try { if (acrylic) win.setBackgroundMaterial('none'); } catch { material = 'unknown'; }
      try { if (opacity && (alpha !== 255 || last.alpha !== 255)) await opacity(255); }
      catch { resetAlpha = null; }
      applied.set(win, { material, alpha: resetAlpha });
    }
    return result('off', 'failed');
  }
}

function applyWindowMaterial(win, input, platform) {
  // A slow opacity operation must never finish after a newer mode has been applied.
  const request = (pending.get(win) || Promise.resolve()).then(() => apply(win, input, platform));
  pending.set(win, request);
  return request;
}

module.exports = { applyWindowMaterial, initialMaterialOptions };
