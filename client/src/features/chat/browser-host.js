/**
 * 内置浏览器栏在聊天页里的挂载点。
 *
 * BrowserPanel 只有一个长期实例，挂在 App 上而不是 ChatPage 里：切到设置页、模型页等
 * 非聊天页面时，组件仍然存活并继续领取 `/ai/browser/poll` 的动作。聊天页加载后把右栏
 * 槽位登记到这里，App 用 Teleport 把面板搬进去；离开聊天页时登记清空，面板回到 App
 * 的隐藏停放区，同时隐藏原生视图。AI 在非聊天页调用浏览器时，由 ensureBrowserHostForAction
 * 先把应用带回聊天页并等槽位出现，再按原来的就位流程执行。
 */
import { ref, shallowRef, watch } from 'vue';

const el = shallowRef(null);
const ready = ref(false);

export function setBrowserHost(node) {
  const next = node || null;
  if (el.value === next) return;
  el.value = next;
  ready.value = !!next;
}

export function waitForBrowserHost(timeout = 6000) {
  if (ready.value) return Promise.resolve(true);
  return new Promise((resolve) => {
    let timer = null;
    const stop = watch(ready, (v) => {
      if (!v) return;
      cleanup();
      resolve(true);
    }, { flush: 'sync' });
    const cleanup = () => {
      stop();
      if (timer) { clearTimeout(timer); timer = null; }
    };
    timer = setTimeout(() => { cleanup(); resolve(false); }, Math.max(0, Number(timeout) || 0));
  });
}

/** 非窗口模式收到浏览器动作时，先确保聊天页的右栏槽位真的在。 */
export async function ensureBrowserHostForAction({
  path,
  push,
  waitForHost = waitForBrowserHost,
  timeout = 6000,
} = {}) {
  if (ready.value) return true;
  if (!/^\/chat(?:\/|$)/.test(String(path || '')) && typeof push === 'function') {
    try { await push('/chat'); } catch (e) { /* 路由失败交给下面等槽位超时统一报错 */ }
  }
  return waitForHost(timeout);
}

export const browserHost = { el, ready };
