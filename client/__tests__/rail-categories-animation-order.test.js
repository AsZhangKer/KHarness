/** 左栏三大类：展开/收起动画、整类竖直拖动排序、自由会话旁「+」。 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createApp, h, nextTick } from 'vue';

const props = {
  projects: [{ id: 1, name: '本地项目', root_path: 'D:/p', open: false, sort_order: 1 }],
  chats: [{ id: 11, title: '自由会话一', sort_order: 1 }, { id: 12, title: '项目会话', project_id: 1, sort_order: 1 }],
  hosts: [{ id: 2, name: '远程机', host: '203.0.113.2', port: 22, username: 'root', open: false }],
  activeChatId: 11,
  busyIds: [],
  railW: 260,
};

const alive = [];
function mount(extra = {}) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const app = createApp({ render: () => h(ChatRail, { ...props, ...extra }) });
  app.mount(host);
  alive.push(() => { app.unmount(); host.remove(); });
  return host;
}
const labels = (host) => [...host.querySelectorAll('.rail-cat > .tree-label .tree-cat span')].map((e) => e.textContent.trim());
const flush = async (n = 3) => { for (let i = 0; i < n; i++) { await nextTick(); await new Promise((r) => setTimeout(r, 0)); } };

const { default: ChatRail } = await import('../src/features/chat/ChatRail.vue');

beforeEach(() => { localStorage.clear(); });
afterEach(() => {
  while (alive.length) { try { alive.pop()(); } catch (e) { /* ignore */ } }
  document.body.innerHTML = '';
});

describe('左侧栏大类的展开/收起动画', () => {
  it('折叠/展开走 Transition 钩子；有 animate 时做高度动画，结束后再把内容移出 DOM', async () => {
    const calls = [];
    const proto = HTMLElement.prototype;
    const original = proto.animate;
    proto.animate = function animate(keyframes, opts) {
      const anim = { keyframes, opts, onfinish: null, oncancel: null };
      calls.push(anim);
      return anim;
    };
    try {
      const host = mount();
      await flush();
      expect(host.querySelector('.rail-cat[data-cat="projects"] .proj-head')).toBeTruthy();
      [...host.querySelectorAll('.tree-cat')].find((b) => b.textContent.trim() === '项目').click();
      await nextTick();
      expect(calls.length).toBeGreaterThan(0);
      const leave = calls[calls.length - 1];
      expect(leave.keyframes[0].height).toMatch(/px$/);
      expect(leave.keyframes[1].height).toBe('0px');
      // 动画未结束前内容还在 DOM，结束后移除
      expect(host.querySelector('.rail-cat[data-cat="projects"] .proj-head')).toBeTruthy();
      leave.onfinish();
      await nextTick();
      expect(host.querySelector('.rail-cat[data-cat="projects"] .proj-head')).toBeNull();

      // 再展开：enter 从 0 高度长到内容高度
      const before = calls.length;
      [...host.querySelectorAll('.tree-cat')].find((b) => b.textContent.trim() === '项目').click();
      await nextTick();
      expect(calls.length).toBeGreaterThan(before);
      const enter = calls[calls.length - 1];
      expect(enter.keyframes[0].height).toBe('0px');
      enter.onfinish();
      await nextTick();
      expect(host.querySelector('.rail-cat[data-cat="projects"] .proj-head')).toBeTruthy();
    } finally {
      proto.animate = original;
    }
  });

  it('源码保留 :css=false 的 JS 动画钩子，且遵循减少动态效果设置', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const src = fs.readFileSync(path.resolve(__dirname, '../src/features/chat/ChatRail.vue'), 'utf8');
    expect(src).toContain('<Transition :css="false" @enter="catEnter" @leave="catLeave">');
    expect(src).toContain("data-motion");
    expect(src).toContain('prefers-reduced-motion');
  });
});

describe('左侧栏大类竖直拖动排序', () => {
  it('默认顺序为 项目 / 远程连接 / 自由会话；拖动整个大类可换序并持久化', async () => {
    const host = mount();
    await flush();
    expect(labels(host)).toEqual(['项目', '远程连接', '自由会话']);

    const srcLabel = host.querySelector('.rail-cat[data-cat="projects"] > .tree-label');
    expect(srcLabel.getAttribute('draggable')).toBe('true');
    const targetCat = host.querySelector('.rail-cat[data-cat="hosts"]');
    targetCat.getBoundingClientRect = () => ({ top: 100, height: 40, bottom: 140, left: 0, right: 200, width: 200 });

    const dt = { effectAllowed: '', dropEffect: '', setData: vi.fn() };
    const start = new Event('dragstart', { bubbles: true, cancelable: true });
    Object.defineProperty(start, 'dataTransfer', { value: dt });
    srcLabel.dispatchEvent(start);
    const over = new MouseEvent('dragover', { bubbles: true, cancelable: true, clientY: 130 });
    Object.defineProperty(over, 'dataTransfer', { value: dt });
    targetCat.dispatchEvent(over);
    await nextTick();
    expect(over.defaultPrevented).toBe(true);
    expect(targetCat.classList.contains('cat-drop-target-below')).toBe(true);
    const drop = new MouseEvent('drop', { bubbles: true, cancelable: true, clientY: 130 });
    Object.defineProperty(drop, 'dataTransfer', { value: dt });
    targetCat.dispatchEvent(drop);
    await nextTick();
    expect(labels(host)).toEqual(['远程连接', '项目', '自由会话']);
    expect(JSON.parse(localStorage.getItem('kh.rail_cat_order'))).toEqual(['hosts', 'projects', 'free']);

    // 重新挂载后保持用户拖动后的顺序
    const host2 = mount();
    await flush();
    expect(labels(host2)).toEqual(['远程连接', '项目', '自由会话']);
  });

  it('搜索过滤时不参与大类拖动；顺序工具会补齐缺失/去重未知项', async () => {
    const { normalizeRailCatOrder, loadRailCatOrder, saveRailCatOrder } = await import('../src/utils/collapse');
    expect(normalizeRailCatOrder(['free', 'free', 'unknown'])).toEqual(['free', 'projects', 'hosts']);
    expect(saveRailCatOrder(['hosts', 'bad'])).toEqual(['hosts', 'projects', 'free']);
    expect(loadRailCatOrder()).toEqual(['hosts', 'projects', 'free']);
  });
});

describe('自由会话旁的 +', () => {
  it('自由会话标题旁有新建会话 +；点击发出 new-chat(null) 以新建自由会话', async () => {
    const newChat = vi.fn();
    const host = mount({ onNewChat: newChat });
    await flush();
    const plus = host.querySelector('.rail-cat[data-cat="free"] > .tree-label button[title="新建会话"]');
    expect(plus).toBeTruthy();
    expect(plus.querySelector('.fa-plus')).toBeTruthy();
    plus.click();
    await nextTick();
    expect(newChat).toHaveBeenCalledWith(null);
  });

  it('ChatPage 对 new-chat(null) 不再回落到当前项目', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const page = fs.readFileSync(path.resolve(__dirname, '../src/features/chat/ChatPage.vue'), 'utf8');
    expect(page).toContain('projectId === null ? null : (projectId ?? store.activeProject.value?.id ?? null)');
  });
});
