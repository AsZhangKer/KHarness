/** Ctrl+F 历史搜索弹窗、后台审批排队展示与设置开关。 */
import { describe, it, expect, vi, beforeEach, afterEach, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createApp, h, nextTick, ref } from 'vue';

const { searchMessages, updateMock, getAllMock } = vi.hoisted(() => ({
  searchMessages: vi.fn(),
  updateMock: vi.fn(() => Promise.resolve({})),
  getAllMock: vi.fn(() => Promise.resolve({})),
}));
vi.mock('../src/api', () => ({
  aiApi: new Proxy({ searchMessages }, {
    get: (target, key) => key in target ? target[key] : () => Promise.resolve(null),
  }),
  settingsApi: { getAll: getAllMock, update: updateMock, appInfo: () => Promise.resolve({}) },
}));

const ChatSearchModal = (await import('../src/features/chat/ChatSearchModal.vue')).default;
const ChatComposer = (await import('../src/features/chat/ChatComposer.vue')).default;
const { buildComposerApprovals } = await import('../src/features/chat/approval-queue');
const { uiPrefs } = await import('../src/stores/prefs');
const alive = [];
const root = path.resolve(__dirname, '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  }
});
beforeEach(() => {
  searchMessages.mockReset();
  updateMock.mockClear();
  getAllMock.mockReset();
  uiPrefs.state.showBackgroundApproval = true;
  document.body.innerHTML = '';
});
afterEach(() => {
  while (alive.length) { try { alive.pop()(); } catch (e) { /* ignore */ } }
  document.body.innerHTML = '';
});
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

describe('Ctrl+F 历史搜索弹窗', () => {
  it('输入后实时搜索，结果高亮关键词并可点击选中；点空白/按 Esc 关闭', async () => {
    searchMessages.mockResolvedValue({
      items: [
        { message_id: 11, chat_id: 2, role: 'assistant', snippet: '请到设置里配置全局代理服务器，然后再试。', chat_title: '代理配置会话', created_at: '2026-12-20 10:00:00' },
        { message_id: 12, chat_id: 3, role: 'user', snippet: '如何配置代理服务器？', chat_title: '网络排错', created_at: '2026-12-26 10:00:00' },
      ],
    });
    const open = ref(true);
    const selected = [];
    const host = document.createElement('div');
    document.body.appendChild(host);
    const app = createApp({
      render: () => h(ChatSearchModal, {
        open: open.value,
        'onUpdate:open': (v) => { open.value = v; },
        onSelect: (r) => { selected.push(r); },
      }),
    });
    app.mount(host);
    alive.push(() => { app.unmount(); host.remove(); });
    await nextTick();
    const input = document.querySelector('.hs-input');
    expect(input).toBeTruthy();
    input.value = '代理';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    await wait(260);
    expect(searchMessages).toHaveBeenCalledWith('代理', { limit: 40 });
    await nextTick();
    const items = [...document.querySelectorAll('.hs-item')];
    expect(items.length).toBe(2);
    expect(items[0].querySelector('mark')?.textContent).toBe('代理');
    expect(items[0].textContent).toContain('代理配置会话');

    items[0].click();
    await nextTick();
    expect(selected).toHaveLength(1);
    expect(selected[0]).toMatchObject({ chat_id: 2, message_id: 11 });
    expect(open.value).toBe(false);

    // 重新打开后用 Esc 和点空白分别关闭
    open.value = true;
    await nextTick(); await wait(20);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await nextTick();
    expect(open.value).toBe(false);

    open.value = true;
    await nextTick(); await wait(20);
    const mask = document.querySelector('.hs-mask');
    mask.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    await nextTick();
    expect(open.value).toBe(false);
  });

  it('快捷键与结果定位接线：Ctrl+F 打开，定位时切会话、补载历史并高亮目标消息', () => {
    const page = read('client/src/features/chat/ChatPage.vue');
    expect(page).toContain('<ChatSearchModal v-model:open="historySearchOpen" @select="openSearchResult" />');
    expect(page).toContain("window.addEventListener('keydown', onFindKey)");
    expect(page).toContain("e.ctrlKey || e.metaKey");
    expect(page).toContain("String(e.key || '').toLowerCase() !== 'f'");
    expect(page).toContain('e.preventDefault();');
    expect(page).toContain('async function openSearchResult(r)');
    expect(page).toContain('await openChat(chatId);');
    expect(page).toContain('await gotoMsg(msgId);');
    expect(page).toContain('trace-flash 2.6s');
    expect(page).toContain('flashMsgId.value = id');
  });
});

describe('后台审批弹窗与排队', () => {
  it('队列按到达顺序编排队首，后续的不提前展示；关闭开关时只留当前会话审批', () => {
    const chats = [{ id: 2, title: '后台会话A' }, { id: 3, title: '后台会话B' }];
    const approvals = [
      { id: 'a1', chat_id: 2, tool: 'run_command' },
      { id: 'b1', chat_id: 1, tool: 'write_file' },
      { id: 'a2', chat_id: 3, tool: 'read_file' },
    ];
    const on = buildComposerApprovals(approvals, 1, chats, true);
    expect(on.map((a) => a.id)).toEqual(['a1', 'b1', 'a2']);
    expect(on[0]).toMatchObject({ _background: true, _chat_title: '后台会话A' });
    expect(on[1]._background).toBeUndefined();
    expect(on[2]).toMatchObject({ _background: true, _chat_title: '后台会话B' });
    const off = buildComposerApprovals(approvals, 1, chats, false);
    expect(off.map((a) => a.id)).toEqual(['b1']);
    // 当前就在后台会话 A：A 不再标记为“其他会话”
    const here = buildComposerApprovals(approvals, 2, chats, true);
    expect(here[0]._background).toBeUndefined();
    expect(here[1]._background).toBe(true);
  });

  it('后台审批显示“来自其他会话”，点击 批准/拒绝/审阅 带审批 id 交给页面跳转', async () => {
    const calls = { approve: [], review: [] };
    const approvals = [{
      id: 'a1', chat_id: 2, tool: 'run_command', args: { command: 'ls' }, reason: '危险操作',
      level: 'red', preview: { kind: 'command', command: 'ls' }, _background: true, _chat_title: '后台会话A',
    }];
    const host = document.createElement('div');
    document.body.appendChild(host);
    const app = createApp({
      render: () => h(ChatComposer, {
        modelValue: '', approvals,
        onApprove: (allow, id) => calls.approve.push([allow, id]),
        onReviewApproval: (id) => calls.review.push(id),
      }),
    });
    app.mount(host);
    alive.push(() => { app.unmount(); host.remove(); });
    await nextTick();
    expect(host.querySelector('.ap-from').textContent).toContain('来自其他会话：后台会话A');
    const btn = (text) => [...host.querySelectorAll('.approval button')].find((b) => b.textContent.trim() === text);
    btn('批准').click();
    btn('拒绝').click();
    btn('审阅').click();
    await nextTick();
    expect(calls.approve).toEqual([[true, 'a1'], [false, 'a1']]);
    expect(calls.review).toEqual(['a1']);
    expect(host.querySelector('.ap-preview')).toBeFalsy(); // 后台审批不在原地展开，交给页面跳转

    // 当前会话审批的「审阅」仍原地展开
    const local = [{ id: 'b1', chat_id: 1, tool: 'run_command', reason: '本会话', preview: { kind: 'command', command: 'ls' } }];
    const calls2 = [];
    const host2 = document.createElement('div');
    document.body.appendChild(host2);
    const app2 = createApp({ render: () => h(ChatComposer, { modelValue: '', approvals: local, onReviewApproval: (id) => calls2.push(id) }) });
    app2.mount(host2);
    alive.push(() => { app2.unmount(); host2.remove(); });
    await nextTick();
    const reviewBtn = [...host2.querySelectorAll('.approval button')].find((b) => b.textContent.trim() === '审阅');
    reviewBtn.click();
    await nextTick();
    expect(calls2).toEqual([]);
    expect(host2.querySelector('.ap-preview')).toBeTruthy();
  });

  it('页面接线：后台审批处理/审阅后跳转到来源会话；设置-隐私审批模式有开关且默认开启', () => {
    const page = read('client/src/features/chat/ChatPage.vue');
    expect(page).toContain(':approvals="composerApprovals"');
    expect(page).toContain('@review-approval="onReviewApproval"');
    expect(page).toContain('buildComposerApprovals');
    expect(page).toContain("toastErr(e, '审批提交失败')");
    expect(page).toContain('await jumpToApprovalChat(targetChat)');
    expect(page).toContain('composerEl.value?.openApprovalReview?.()');
    const composer = read('client/src/features/chat/ChatComposer.vue');
    expect(composer).toContain('来自其他会话');
    expect(composer).toContain("$emit('approve', true, apHead.id)");
    expect(composer).toContain("emit('review-approval', apHead.value.id)");
    expect(composer).toContain('openApprovalReview');
    const settings = read('client/src/features/settings/SettingsPage.vue');
    expect(settings.match(/展示后台审批弹窗/g)?.length).toBe(2);
    expect(settings).toContain('prefs.showBackgroundApproval');
    expect(settings).toContain('savePref({ showBackgroundApproval: $event.target.checked })');
    const prefs = read('client/src/stores/prefs.js');
    expect(prefs).toContain('showBackgroundApproval: true');
    expect(prefs).toContain("showBackgroundApproval: 'show_background_approval'");
    const defaults = read('server/data/defaults.js');
    expect(defaults).toContain("show_background_approval: '1'");
  });

  it('设置保存映射到 show_background_approval，读回同步开关', async () => {
    uiPrefs.state.loaded = true;
    await uiPrefs.save({ showBackgroundApproval: false });
    expect(updateMock).toHaveBeenLastCalledWith({ show_background_approval: '0' });
    expect(uiPrefs.state.showBackgroundApproval).toBe(false);
    getAllMock.mockResolvedValueOnce({ show_background_approval: '1' });
    await uiPrefs.load(true);
    expect(uiPrefs.state.showBackgroundApproval).toBe(true);
  });
});
