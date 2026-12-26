import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createApp, h, nextTick } from 'vue';

const root = path.resolve(__dirname, '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const calls = vi.hoisted(() => ({ reveal: [], remove: [], toast: [] }));
vi.mock('../src/api', () => ({
  aiApi: {
    getSkillRecycle: () => Promise.resolve([]),
    revealPath: (p) => { calls.reveal.push(p); return Promise.resolve({ selected: true }); },
    getSkillHistory: () => Promise.resolve([]),
    deleteSkill: () => Promise.resolve({}),
    importSkill: () => Promise.resolve({}),
    rollbackSkill: () => Promise.resolve({}),
  },
  voiceApi: {}, settingsApi: {}, relayApi: {}, default: {},
}));
vi.mock('../src/stores/toast', () => ({ toast: (...a) => { calls.toast.push(a); } }));
vi.mock('../src/stores/confirm', () => ({ confirmDialog: () => Promise.resolve(true) }));

const TextContextMenu = (await import('../src/ui/TextContextMenu.vue')).default;
const ChatRail = (await import('../src/features/chat/ChatRail.vue')).default;
const SkillsWorkspace = (await import('../src/features/settings/management/SkillsWorkspace.vue')).default;

const alive = [];
function mount(Comp, props = {}) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const app = createApp({ render: () => h(Comp, props) });
  app.mount(host);
  alive.push(() => { app.unmount(); host.remove(); });
  return { host, app };
}
async function flush(n = 4) {
  for (let i = 0; i < n; i++) { await nextTick(); await new Promise((r) => setTimeout(r, 0)); }
}
function ctxmenu(el, x = 20, y = 20) {
  el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y }));
}
const buttonLabels = (node) => [...node.querySelectorAll('button')].map((b) => b.textContent.trim());
const disabledMap = (node) => Object.fromEntries([...node.querySelectorAll('button')].map((b) => [b.textContent.trim(), b.disabled]));

beforeEach(() => {
  calls.reveal.length = 0; calls.remove.length = 0; calls.toast.length = 0;
  localStorage.clear();
});
afterEach(() => {
  while (alive.length) { try { alive.pop()(); } catch (e) { /* 已卸 */ } }
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('设置与模型入口文案调整', () => {
  it('设置-Agent 中 MCP 服务器板块排在 Computer Use 板块上方', () => {
    const settings = read('client/src/features/settings/SettingsPage.vue');
    const mcp = settings.indexOf('<McpManager');
    const cu = settings.indexOf('<h3>Computer Use</h3>');
    expect(mcp).toBeGreaterThan(0);
    expect(cu).toBeGreaterThan(0);
    expect(mcp).toBeLessThan(cu);
    expect(settings).toContain('openLegacySkillMenu');
    expect(settings).toContain('在文件资源管理器中打开');
  });

  it('侧栏模型分组使用「语音模型」「模型中转」，相关提示同步', () => {
    const shell = read('client/src/layouts/AppShell.vue');
    expect(shell).toContain("label: '语音模型'");
    expect(shell).toContain("label: '模型中转'");
    expect(shell).not.toContain("label: '语音',");
    expect(shell).not.toContain("label: '中转',");
    expect(read('client/src/features/chat/ChatComposer.vue')).toContain('模型 → 语音模型');
    expect(read('client/src/features/settings/SettingsPage.vue')).toContain('模型 → 模型中转');
  });

  it('语音模型页顶部「添加语音模型」改用统一 k-btn 按钮（带图标），不再混用旧 .btn 样式', () => {
    const page = read('client/src/features/voice/VoiceModelsPage.vue');
    expect(page).toMatch(/class="k-btn primary" type="button" @click="openForm\(\)"><i class="fas fa-plus"/);
    expect(page).not.toContain('class="btn primary"');
    expect(page).not.toMatch(/^\.btn\s*\{/m);
  });
});

describe('全局文字选择右键菜单', () => {
  it('输入框选中文字右键：全选 / 复制 / 粘贴 / 剪切，四项均可点', async () => {
    mount(TextContextMenu);
    const input = document.createElement('input');
    input.value = 'abcdef';
    document.body.appendChild(input);
    input.focus();
    input.setSelectionRange(0, 3);
    ctxmenu(input);
    await nextTick();
    const menu = document.querySelector('.text-ctx-menu');
    expect(menu).toBeTruthy();
    expect(buttonLabels(menu)).toEqual(['全选', '复制', '粘贴', '剪切']);
    expect(disabledMap(menu)).toEqual({ 全选: false, 复制: false, 粘贴: false, 剪切: false });

    const input2 = document.createElement('input');
    input2.value = 'xy';
    document.body.appendChild(input2);
    input2.focus();
    input2.setSelectionRange(0, 2);
    ctxmenu(input2);
    await nextTick();
    expect(document.querySelector('.text-ctx-menu')).toBeTruthy();
  });

  it('只读输入框中选中文字：仅复制可用，粘贴和剪切置灰', async () => {
    mount(TextContextMenu);
    const input = document.createElement('input');
    input.value = 'readonly text';
    input.readOnly = true;
    document.body.appendChild(input);
    input.focus();
    input.setSelectionRange(0, 8);
    const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 16, clientY: 18 });
    input.dispatchEvent(ev);
    await nextTick();
    expect(ev.defaultPrevented).toBe(true);
    const menu = document.querySelector('.text-ctx-menu');
    expect(menu).toBeTruthy();
    expect(disabledMap(menu)).toEqual({ 全选: false, 复制: false, 粘贴: true, 剪切: true });
  });

  it('页面中选中普通文字：右键可复制，粘贴与剪切置灰', async () => {
    mount(TextContextMenu);
    const p = document.createElement('p');
    p.textContent = 'hello page text';
    p.style.userSelect = 'text';
    document.body.appendChild(p);
    const range = document.createRange();
    range.selectNodeContents(p);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    expect(sel.toString()).toBe('hello page text');
    const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 22, clientY: 24 });
    p.dispatchEvent(ev);
    await nextTick();
    expect(ev.defaultPrevented).toBe(true);
    const menu = document.querySelector('.text-ctx-menu');
    expect(buttonLabels(menu)).toEqual(['全选', '复制', '粘贴', '剪切']);
    expect(disabledMap(menu)).toEqual({ 全选: false, 复制: false, 粘贴: true, 剪切: true });
  });

  it('输入框未选中文字：复制/剪切置灰，粘贴仍可用；点全选会选中全文', async () => {
    mount(TextContextMenu);
    const input = document.createElement('input');
    input.value = 'select me';
    document.body.appendChild(input);
    input.focus();
    input.setSelectionRange(0, 0);
    ctxmenu(input);
    await nextTick();
    let menu = document.querySelector('.text-ctx-menu');
    expect(disabledMap(menu)).toEqual({ 全选: false, 复制: true, 粘贴: false, 剪切: true });
    [...menu.querySelectorAll('button')].find((b) => b.textContent.trim() === '全选').click();
    await nextTick();
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(input.value.length);
    expect(document.querySelector('.text-ctx-menu')).toBeNull();
  });
});

describe('左侧栏大类折叠与新建 / 更多宽度', () => {
  const props = {
    projects: [{ id: 1, name: '本地项目', open: false }],
    chats: [{ id: 11, title: '自由会话一' }, { id: 12, title: '项目内会话', project_id: 1 }],
    hosts: [{ id: 2, name: '远程机', open: false }],
    activeChatId: 11,
    busyIds: [],
    railW: 260,
  };
  it('项目 / 远程连接 / 自由会话都能折叠整类，状态写回 localStorage', async () => {
    Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true });
    const { host } = mount(ChatRail, props);
    await flush();
    const cats = [...host.querySelectorAll('.tree-cat')];
    expect(cats.map((b) => b.textContent.trim())).toEqual(['项目', '远程连接', '自由会话']);
    expect(host.querySelector('.proj-head')?.textContent).toContain('本地项目');
    expect(host.querySelector('.chat-row.free')).toBeTruthy();

    cats[0].click();
    await flush();
    expect(host.querySelector('.proj-head')?.textContent).not.toContain('本地项目');
    expect(host.querySelector('.proj-head')?.textContent).toContain('远程机');
    host.querySelectorAll('.tree-cat')[1].click();
    await flush();
    expect(host.querySelectorAll('.proj-head').length).toBe(0);
    host.querySelectorAll('.tree-cat')[2].click();
    await flush();
    expect(host.querySelector('.chat-row.free')).toBeNull();
    const stored = JSON.parse(localStorage.getItem('kh.rail_collapsed'));
    expect(stored).toEqual(expect.arrayContaining(['cats', 'cat:projects', 'cat:hosts', 'cat:free']));
  });

  it('三个大类折叠后切页/重启（卸载再挂载）仍然保持折叠，旧版 kh.rail.cats 也能迁移', async () => {
    const first = mount(ChatRail, props);
    await flush();
    for (const cat of first.host.querySelectorAll('.tree-cat')) { cat.click(); await flush(1); }
    expect(first.host.querySelector('.proj-head')).toBeNull();
    expect(first.host.querySelector('.chat-row.free')).toBeNull();
    first.app.unmount();
    first.host.remove();

    const reopened = mount(ChatRail, props);
    await flush();
    const cats = [...reopened.host.querySelectorAll('.tree-cat')];
    expect(cats.length).toBe(3);
    expect(cats.every((b) => b.getAttribute('aria-expanded') === 'false')).toBe(true);
    expect(reopened.host.querySelector('.proj-head')).toBeNull();
    expect(reopened.host.querySelector('.chat-row.free')).toBeNull();

    // 模拟旧版本留下的单独偏好：下次加载仍读得回来。
    localStorage.clear();
    localStorage.setItem('kh.rail.cats', JSON.stringify({ projects: false, hosts: true, free: false }));
    const migrated = mount(ChatRail, props);
    await flush();
    const migratedCats = [...migrated.host.querySelectorAll('.tree-cat')];
    expect(migratedCats.map((b) => b.getAttribute('aria-expanded'))).toEqual(['false', 'true', 'false']);
    expect(JSON.parse(localStorage.getItem('kh.rail_collapsed'))).toEqual(expect.arrayContaining(['cats', 'cat:projects', 'cat:free']));
  });

  it('「更多」始终是仅 Font Awesome 图标的小方块：不显示文字，也不随栏宽切换成胶囊', async () => {
    Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true });
    for (const railW of [260, 220, 160]) {
      const { host } = mount(ChatRail, { ...props, railW });
      await flush();
      const row = host.querySelector('.action-row');
      expect(row.classList.contains('more-compact')).toBe(false);
      const more = host.querySelector('.more-action');
      expect(more.textContent.trim()).toBe('');
      expect(more.querySelector('i.fas.fa-ellipsis')).toBeTruthy();
      expect(more.querySelector('.more-text')).toBeNull();
      expect(more.getAttribute('aria-label')).toBe('更多');
      expect(more.getAttribute('title')).toBe('更多');
    }
    const vue = read('client/src/features/chat/ChatRail.vue');
    expect(vue).toMatch(/grid-template-columns:\s*minmax\(0,\s*1fr\)\s*36px/);
    expect(vue).toMatch(/\.action-row \.more-action\s*\{[^}]*width:\s*36px;[^}]*height:\s*36px;/s);
    expect(vue).not.toContain('more-compact');
    expect(vue).not.toContain('more-text');
    const endfield = read('client/src/styles/endfield-overrides.css');
    expect(endfield).toContain(".rail .action.more-action");
    expect(endfield).toMatch(/\.rail \.action\.more-action::after\s*\{\s*display:\s*none;/);
  });
});

describe('技能库右键菜单', () => {
  const skills = [
    { key: 'builtin', name: '内置技能', description: '内置', source: '内置', standard: true, entry_path: 'C:\\app\\skills\\builtin\\SKILL.md' },
    { key: 'mine', name: '我的技能', description: '自定义', source: '自定义', standard: true, entry_path: 'C:\\data\\skills\\mine\\SKILL.md' },
  ];

  it('每个技能右键都有删除与在文件资源管理器中打开；内置只读时删除置灰', async () => {
    const { host } = mount(SkillsWorkspace, { skills, refresh: vi.fn(), remove: vi.fn() });
    await flush();
    const rows = host.querySelectorAll('details.skill-record');
    expect(rows.length).toBe(2);
    ctxmenu(rows[0]);
    await nextTick();
    let menu = document.body.querySelector('.skill-ctx-menu');
    expect(buttonLabels(menu)).toEqual(['删除', '在文件资源管理器中打开']);
    expect(disabledMap(menu)['删除']).toBe(true);
    [...menu.querySelectorAll('button')].find((b) => b.textContent.includes('资源管理器')).click();
    await flush();
    expect(calls.reveal).toEqual(['C:\\app\\skills\\builtin\\SKILL.md']);

    ctxmenu(host.querySelectorAll('details.skill-record')[1]);
    await nextTick();
    menu = document.body.querySelector('.skill-ctx-menu');
    expect(disabledMap(menu)['删除']).toBe(false);
  });

  it('自定义技能右键删除交给父级移除逻辑', async () => {
    const remove = vi.fn(async () => {});
    const { host } = mount(SkillsWorkspace, { skills, refresh: vi.fn(), remove });
    await flush();
    ctxmenu(host.querySelectorAll('details.skill-record')[1]);
    await nextTick();
    const menu = document.body.querySelector('.skill-ctx-menu');
    [...menu.querySelectorAll('button')].find((b) => b.textContent.trim() === '删除').click();
    await flush();
    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove.mock.calls[0][0].key).toBe('mine');
  });
});
