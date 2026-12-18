import { computed, ref, watchEffect } from 'vue';
import { themeState } from './theme';

const KEY = 'kh.ui-style';
export const UI_STYLES = [
  { value: 'classic', label: '经典' },
  { value: 'quiet', label: '简洁' },
  { value: 'codex', label: 'Codex 风格' },
];

const validStyle = value => UI_STYLES.some(option => option.value === value);

function readStyle() {
  try {
    const value = localStorage.getItem(KEY);
    return validStyle(value) ? value : 'codex';
  } catch { return 'codex'; }
}

const selected = ref(readStyle());
export const effectiveStyle = computed(() => themeState.id === 'endfield' ? 'classic' : selected.value);
export const uiStyle = computed(() => selected.value);
export const isQuietUi = computed(() => effectiveStyle.value === 'quiet');

export function setUiStyle(style) {
  if (!validStyle(style)) return;
  selected.value = style;
  try { localStorage.setItem(KEY, style); } catch { /* 当前窗口仍生效 */ }
}

watchEffect(() => { document.documentElement.dataset.uiStyle = effectiveStyle.value; }, { flush: 'sync' });
