import { ref, watch } from 'vue';

// 只保存手动折叠，临时悬浮展开和窄屏抽屉不写入偏好。
export function useCollapsedPanel(panel) {
  const key = `kh.chat.${panel}.collapsed`;
  let saved = false;
  try { saved = localStorage.getItem(key) === '1'; } catch { /* storage unavailable */ }
  const collapsed = ref(saved);
  watch(collapsed, value => {
    try { localStorage.setItem(key, value ? '1' : '0'); } catch { /* storage unavailable */ }
  }, { flush: 'sync' });
  return collapsed;
}
