/** 会话分支：右键入口、API 与 store 刷新（不自动切换会话）。 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const api = vi.hoisted(() => ({
  branchChat: vi.fn(),
  getProjects: vi.fn(),
  getChats: vi.fn(),
}));
vi.mock('../src/api', () => ({
  aiApi: api,
  settingsApi: { getAll: () => Promise.resolve({}), update: () => Promise.resolve({}) },
}));

const { useChatStore } = await import('../src/features/chat/chatStore');
const root = path.resolve(__dirname, '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

beforeEach(() => {
  api.branchChat.mockReset();
  api.getProjects.mockReset().mockResolvedValue([]);
  api.getChats.mockReset().mockResolvedValue([]);
});

describe('会话分支 store 与入口', () => {
  it('branchChat 调分支接口后刷新左栏，保留当前打开的会话（不自动跳转）', async () => {
    api.branchChat.mockResolvedValue({ id: 8, title: '方案_副本', project_id: 3, cwd: 'D:/p' });
    api.getProjects.mockResolvedValue([{ id: 3, name: '项目', root_path: 'D:/p', pinned: 0 }]);
    api.getChats.mockResolvedValue([
      { id: 2, title: '方案', project_id: 3, cwd: 'D:/p', pinned: 0 },
      { id: 8, title: '方案_副本', project_id: 3, cwd: 'D:/p', pinned: 0 },
    ]);
    const store = useChatStore();
    store.state.chatId = 2;
    const res = await store.branchChat(2);
    expect(api.branchChat).toHaveBeenCalledWith(2);
    expect(res).toMatchObject({ id: 8, title: '方案_副本' });
    expect(api.getProjects).toHaveBeenCalledTimes(1);
    expect(api.getChats).toHaveBeenCalledWith({ lean: 1 });
    expect(store.state.chats.map((c) => [c.id, c.title])).toEqual([[2, '方案'], [8, '方案_副本']]);
    expect(store.state.projects[0].chats.map((c) => c.id)).toEqual([2, 8]);
    expect(store.state.chatId).toBe(2);
  });

  it('分支失败时原样抛出，不刷新或改动当前会话', async () => {
    api.branchChat.mockRejectedValue(new Error('还没有完成的一轮'));
    const store = useChatStore();
    store.state.chatId = 2;
    store.state.messages = [{ id: 1, role: 'user', content: '原消息' }];
    await expect(store.branchChat(2)).rejects.toThrow('还没有完成的一轮');
    expect(api.getProjects).not.toHaveBeenCalled();
    expect(store.state.chatId).toBe(2);
    expect(store.state.messages).toHaveLength(1);
  });

  it('会话右键菜单有「从此分支」，点击调用分支并提示，不替换当前页面', () => {
    const page = read('client/src/features/chat/ChatPage.vue');
    const menuStart = page.indexOf("v-if=\"menu.kind === 'chat'\"");
    const menuEnd = page.indexOf("v-else-if=\"menu.kind === 'stream'\"", menuStart);
    const chatMenu = page.slice(menuStart, menuEnd);
    expect(chatMenu).toContain('从此分支');
    expect(chatMenu).toContain('@click="menuBranch"');
    expect(chatMenu).toContain(':disabled="branchBusy"');
    expect(chatMenu).toContain('fa-code-branch');

    const fnStart = page.indexOf('async function menuBranch()');
    const fnEnd = page.indexOf('function menuRename()', fnStart);
    const fn = page.slice(fnStart, fnEnd);
    expect(fn).toContain('const res = await store.branchChat(c.id)');
    expect(fn).toContain('已创建分支');
    expect(fn).not.toContain('openChat(');
    expect(fn).toContain('branchBusy.value = true');
    expect(fn).toContain('branchBusy.value = false');
  });

  it('API 路径与方法正确', () => {
    const apiSrc = read('client/src/api/index.js');
    expect(apiSrc).toContain("branchChat: (id) => http.post(`/ai/chats/${id}/branch`).then(pick)");
    const storeSrc = read('client/src/features/chat/chatStore.js');
    expect(storeSrc).toContain('async function branchChat(id)');
    expect(storeSrc).toContain('const res = await aiApi.branchChat(id);');
    expect(storeSrc).toContain('await refreshTree();');
  });
});
