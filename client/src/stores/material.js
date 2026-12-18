import { ref, watch } from 'vue';
import { uiPrefs } from './prefs';

export const materialStatus = ref({ material: 'off' });
const state = uiPrefs.state;
const reduced = window.matchMedia?.('(prefers-reduced-transparency: reduce)');
const forced = window.matchMedia?.('(forced-colors: active)');
let generation = 0;
let timer;
let lastRequest = '';
let inFlight = false;
let nextInvoke;

function updateMaterial() {
  const root = document.documentElement;
  const mode = state.materialEnabled ? state.materialMode : 'off';
  // DWM already tints the blur; layering 75% paint on top made it barely visible.
  const tint = Math.max(28, Math.round(100 - state.materialTransparency * 1.8));
  root.style.setProperty('--material-tint-opacity', `${tint}%`);
  const amount = mode === 'clear' ? state.materialTransparency : 0;
  const key = `${mode}:${amount}:${!!reduced?.matches}:${!!forced?.matches}`;
  if (key === lastRequest) return;
  lastRequest = key;
  const seq = ++generation;
  clearTimeout(timer);

  function finish(result) {
    if (seq !== generation) return;
    const material = result?.material === mode && result.native ? mode : 'off';
    materialStatus.value = { material, reason: result?.reason };
    root.dataset.nativeMaterial = material;
    if (result?.reason === 'failed') lastRequest = '';
  }

  const setter = window.khDesktop?.setWindowMaterial;
  if (!setter) { finish({ reason: mode === 'off' ? undefined : 'unsupported' }); return; }
  materialStatus.value = { material: materialStatus.value.material, pending: true };
  const invoke = async () => {
    if (seq !== generation) return;
    if (inFlight) { nextInvoke = invoke; return; }
    inFlight = true;
    try { finish(await setter(mode, amount)); }
    catch { finish({ reason: 'failed' }); }
    finally {
      inFlight = false;
      const next = nextInvoke;
      nextInvoke = null;
      if (next) void next();
    }
  };
  // Whole-window opacity needs a native Windows call. Coalesce slider drags.
  if (mode === 'clear') timer = setTimeout(invoke, 100);
  else void invoke();
}

watch(() => [state.loaded, state.materialEnabled, state.materialMode, state.materialTransparency], () => {
  if (state.loaded) updateMaterial();
}, { immediate: true });
reduced?.addEventListener?.('change', updateMaterial);
forced?.addEventListener?.('change', updateMaterial);
