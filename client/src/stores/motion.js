import { reactive } from 'vue';

const KEY = 'kh.motion';
const preference = window.matchMedia?.('(prefers-reduced-motion: reduce)');

function readStored() {
  try { return localStorage.getItem(KEY); } catch { return null; }
}

// Keep the user's checkbox separate from the effective preference. The system can
// temporarily reduce motion without overwriting the application setting.
export const motionState = reactive({ enabled: readStored() !== 'off', on: false });

export function applyMotion() {
  motionState.on = motionState.enabled && !preference?.matches;
  document.documentElement.dataset.motion = motionState.on ? 'on' : 'off';
}

export function setMotion(on) {
  motionState.enabled = !!on;
  const value = motionState.enabled ? 'on' : 'off';
  try { localStorage.setItem(KEY, value); } catch { /* session only */ }
  applyMotion();
  return readStored() === value;
}

preference?.addEventListener?.('change', applyMotion);
applyMotion();
