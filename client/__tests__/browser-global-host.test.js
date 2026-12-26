/**
 * 内置浏览器轮询不再依赖聊天页挂载：
 *   - App 长期挂一份 BrowserPanel，聊天页只登记右栏槽位，Teleport 把面板搬进去；
 *   - 离开聊天页时面板停在隐藏区继续轮询，原生视图隐藏但不销毁；
 *   - 在设置页等非聊天页收到浏览器动作时，先回聊天页并等槽位出现再执行；
 *   - 独立窗口接管期间主窗口暂停轮询，避免两个渲染进程同时抢动作队列。
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  browserHost,
  ensureBrowserHostForAction,
  setBrowserHost,
  waitForBrowserHost,
} from '../src/features/chat/browser-host';

const ROOT = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

afterEach(() => setBrowserHost(null));

describe('BrowserPanel 全局挂载与宿主槽位', () => {
  it('App 长期挂载唯一面板，并用 Teleport 搬到聊天页右栏槽位', () => {
    const app = read('client/src/App.vue');
    expect(app).toContain("import BrowserPanel from './features/chat/BrowserPanel.vue'");
    expect(app).toContain("import { browserHost } from './features/chat/browser-host'");
    expect(app).toMatch(/<div class="browser-global-parking" v-show="false">[\s\S]{0,220}<Teleport :to="browserHostTarget" :disabled="!browserHostEl">[\s\S]{0,80}<BrowserPanel \/>/);
    expect(app).toContain('const browserHostEl = computed(() => browserHost.el.value)');
    // 独立浏览器窗口仍由 BrowserWindowPage 自己挂，不走主窗口的全局停放区
    const bare = app.slice(app.indexOf("v-if=\"BARE\""));
    expect(bare.slice(0, 200)).toContain('<BrowserWindowPage />');
  });

  it('ChatPage 不再自己挂载面板，只登记右栏槽位并在卸载时清空', () => {
    const page = read('client/src/features/chat/ChatPage.vue');
    expect(page).not.toContain("import BrowserPanel from './BrowserPanel.vue'");
    expect(page).not.toMatch(/<BrowserPanel\b/);
    expect(page).toContain('<div ref="browserHostSlot" class="browser-host-slot"></div>');
    expect(page).toContain('setBrowserHost(el)');
    expect(page).toContain('onBeforeUnmount(() => setBrowserHost(null))');
    expect(page).toContain('.browser-host-slot { display: contents; }');
  });

  it('离开聊天页时隐藏视图但不销毁，回到聊天页再恢复；动作到来前先确保宿主存在', () => {
    const panel = read('client/src/features/chat/BrowserPanel.vue');
    expect(panel).toContain('const hostReady = computed(() => isWin || browserHost.ready.value)');
    expect(panel).toMatch(/if \(!hostReady\.value\) \{ await bv\(\{ op: 'hide' \}\)\.catch\(\(\) => \{\}\); return; \}/);
    expect(panel).toContain('if (shown.value && hostReady.value && viewReady && !blankPage.value)');
    expect(panel).toContain("path: router.currentRoute && router.currentRoute.value ? router.currentRoute.value.path : ''");
    expect(panel).toContain('const hosted = await ensureHostForAction();');
    expect(panel).toContain("if (!hosted) {");
    expect(panel).toMatch(/if \(!isWin && action\.name !== 'screen_capture' && !browserHost\.ready\.value\)/);
    expect(panel.indexOf('const hosted = await ensureHostForAction();')).toBeLessThan(panel.indexOf('const fn = ACTIONS[action.name];'));
    expect(panel).toMatch(/watch\(\(\) => browserHost\.ready\.value,[\s\S]{0,240}ensureView\(\)/);
    // 路由卸载不再触发 destroy（全局实例只在应用退出时卸载）
    expect(panel).toContain('if (!isWin && !st.detached) bv({ op: \'destroy\' }).catch(() => {});');
  });

  it('独立窗口接管时主窗口暂停轮询，避免双轮询抢动作', () => {
    const panel = read('client/src/features/chat/BrowserPanel.vue');
    const loop = panel.slice(panel.indexOf('async function runLoop()'));
    const pause = loop.indexOf('if (!isWin && st.detached)');
    const poll = loop.indexOf('await aiApi.browserPoll(controller.signal)');
    expect(pause).toBeGreaterThan(-1);
    expect(poll).toBeGreaterThan(pause);
    expect(loop).toContain("result: bad('浏览器正由独立窗口使用，请稍后重试。')");
    // 独立接管时中止已经挂着的长轮询，否则服务端仍可能把动作交给主窗口手里的旧 holder
    const detachWatch = panel.slice(panel.indexOf('watch(() => st.detached'));
    expect(detachWatch).toContain('pollController.abort()');
    expect(detachWatch.slice(0, 260)).toContain('if (isWin || !detached) return');
    // 被中止的控制器不能永久沿用：下一轮（还原后）换新控制器，取消错误不记成网络故障
    expect(loop).toContain('if (pollController.signal.aborted) pollController = new AbortController();');
    expect(loop).toContain('if (controller.signal.aborted) { online.value = false;');
  });
});

describe('browser-host 登记与跨页接管', () => {
  it('槽位登记/清空会同步 ready，重复登记同一节点不抖动', () => {
    expect(browserHost.ready.value).toBe(false);
    const slot = {};
    setBrowserHost(slot);
    expect(browserHost.el.value).toBe(slot);
    expect(browserHost.ready.value).toBe(true);
    setBrowserHost(slot);
    expect(browserHost.el.value).toBe(slot);
    setBrowserHost(null);
    expect(browserHost.el.value).toBe(null);
    expect(browserHost.ready.value).toBe(false);
  });

  it('已登记时 waitForBrowserHost 立即成功；稍后登记也能被唤醒；超时返回 false', async () => {
    setBrowserHost({});
    await expect(waitForBrowserHost(50)).resolves.toBe(true);
    setBrowserHost(null);
    const waiting = waitForBrowserHost(500);
    setTimeout(() => setBrowserHost({}), 15);
    await expect(waiting).resolves.toBe(true);
    setBrowserHost(null);
    await expect(waitForBrowserHost(20)).resolves.toBe(false);
  });

  it('非聊天页收到动作会先推 /chat 并等槽位；已在聊天页/已就绪则不重复跳转', async () => {
    const pushed = [];
    const wait = vi.fn(async () => true);
    await expect(ensureBrowserHostForAction({ path: '/settings', push: async (to) => pushed.push(to), waitForHost: wait, timeout: 123 }))
      .resolves.toBe(true);
    expect(pushed).toEqual(['/chat']);
    expect(wait).toHaveBeenCalledWith(123);

    pushed.length = 0;
    wait.mockClear();
    await expect(ensureBrowserHostForAction({ path: '/chat/42', push: async (to) => pushed.push(to), waitForHost: wait }))
      .resolves.toBe(true);
    expect(pushed).toEqual([]);
    expect(wait).toHaveBeenCalledOnce();

    wait.mockClear();
    setBrowserHost({});
    await expect(ensureBrowserHostForAction({ path: '/models', push: async (to) => pushed.push(to), waitForHost: wait }))
      .resolves.toBe(true);
    expect(pushed).toEqual([]);
    expect(wait).not.toHaveBeenCalled();
  });

  it('等不到槽位时返回 false，调用方据此回传错误而不是去量 0×0 的洞', async () => {
    await expect(ensureBrowserHostForAction({
      path: '/settings',
      push: async () => {},
      waitForHost: async () => false,
    })).resolves.toBe(false);
  });
});
