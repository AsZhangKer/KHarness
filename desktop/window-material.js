const { execFile } = require('node:child_process');
const path = require('node:path');

const OPAQUE = '#141414';
const CLEAR = '#00000000';
const applied = new WeakMap();
const pending = new WeakMap();

function supportsAcrylic(platform, release) {
  return platform === 'win32' && Number(release.split('.')[2]) >= 22621;
}

function initialMaterialOptions({ platform, release }) {
  // Starting with `none` can leave DWM without a backdrop surface for a
  // frameless window. Initialize it at creation, behind the opaque app UI.
  return supportsAcrylic(platform, release)
    ? { backgroundColor: CLEAR, backgroundMaterial: 'acrylic' }
    : { backgroundColor: OPAQUE };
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
  const base = acrylic ? CLEAR : OPAQUE;
  const opacity = platform === 'win32' ? alpha => windowsOpacity(win, alpha)
    : platform === 'darwin' && typeof win.setOpacity === 'function' ? alpha => win.setOpacity(alpha / 255) : null;
  const result = (material, reason) => ({ native: material !== 'off', material, ...(reason && { reason }) });
  let last = applied.get(win) || { material: acrylic ? 'acrylic' : 'off' };
  if (win.isDestroyed?.()) return result('off');
  try {
    const wanted = reducedTransparency ? 'off' : mode;
    if (wanted !== 'clear' && last.alpha !== undefined) {
      // setOpacity(1) enables WS_EX_LAYERED even at 100%. DWM needs that style removed.
      await opacity(255);
      last = { ...last, alpha: undefined };
      applied.set(win, last);
    }
    if (win.isDestroyed?.()) return result('off');
    if (wanted === 'acrylic' && acrylic) {
      win.setBackgroundColor(CLEAR);
      if (last.material !== 'acrylic') win.setBackgroundMaterial('acrylic');
      applied.set(win, { material: 'acrylic' });
      return result('acrylic');
    }
    if (last.material === 'acrylic') win.setBackgroundMaterial('none');
    win.setBackgroundColor(base);
    if (wanted === 'clear' && opacity) {
      const alpha = Math.round(255 * (1 - amount / 100));
      if (alpha !== (last.alpha ?? 255)) await opacity(alpha);
      applied.set(win, { material: 'clear', alpha: alpha === 255 ? undefined : alpha });
      return result('clear');
    }
    applied.set(win, { material: 'off' });
    return result('off', mode !== 'off' ? (reducedTransparency ? 'system' : 'unsupported') : undefined);
  } catch {
    if (!win.isDestroyed?.()) {
      try { if (acrylic) win.setBackgroundMaterial('none'); } catch { /* best effort */ }
      try { win.setBackgroundColor(base); } catch { /* closing */ }
      try {
        if (opacity && last.alpha !== undefined) await opacity(255);
        applied.set(win, { material: 'off' });
      } catch { /* retry on the next request */ }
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
