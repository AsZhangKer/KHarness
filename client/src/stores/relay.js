import { reactive } from 'vue';
import { aiApi } from '../api';

const state = reactive({
  loaded: false,
  enabled: false,
  listening: false,
  port: 0,
  configured_port: 0,
  error: '',
  api_key: '',
  urls: [],
});

function apply(next) {
  if (!next || typeof next !== 'object') return state;
  for (const k of Object.keys(state)) {
    if (k === 'loaded') continue;
    if (Object.prototype.hasOwnProperty.call(next, k)) state[k] = next[k];
  }
  state.loaded = true;
  return state;
}

async function load() {
  try {
    const s = await aiApi.relayStatus();
    apply(s || { enabled: false });
  } catch (e) {
    state.loaded = true;
  }
  return state;
}

export const relayStore = { state, load, apply };
