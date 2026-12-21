import { expect, it, vi, afterEach } from 'vitest';
import { createApp, nextTick } from 'vue';
import Manager from '../src/features/settings/mcp/McpManager.vue';
import { configuration, preview, endpoint, state } from '../src/features/settings/mcp/config';
import { aiApi } from '../src/api';

vi.mock('../src/api', () => ({ aiApi: { getMcpServers: vi.fn(), createMcpServer: vi.fn(), updateMcpServer: vi.fn(), bulkTools: vi.fn() } }));
const server = { id:1, name:'local', command:'node', transport:'stdio', enabled:true, connected:true, tools:[{name:'read'}] };
let app;
afterEach(() => { app?.unmount(); app = null; vi.clearAllMocks(); });
it('兼容多种配置，预览不执行，同名默认跳过', () => {
  const list = preview(JSON.stringify({servers:{local:{command:'python'}, remote:{url:'https://test.com/mcp?token=x',enabled:true}}}), [server]);
  expect(list[0]).toMatchObject({selected:false,id:1});
  expect(list[1].body).toMatchObject({enabled:false,transport:'http'});
  expect(endpoint(list[1].body)).toBe('https://test.com');
  expect(preview('[{"name":"a","command":"node","args":["a b"]}]',[])[0].body.args).toEqual(['a b']);
});
it('拒绝错误配置及截断，不保留切换前的凭据', () => {
  for (const input of [{command:''},{url:'file:///x'},{name:'x'.repeat(41),command:'a'},{type:'sse',url:'https://x'}]) expect(() => configuration({name:'a',...input})).toThrow();
  expect(configuration({...server,headers:{Authorization:'secret'}}).headers).toEqual({});
  expect(state({...server,connected:false,status:'live'})).toBe('offline');
});
async function mount() {
  aiApi.getMcpServers.mockResolvedValue([server]);
  const host = document.createElement('div');
  app = createApp(Manager, { active:true, refreshTools:vi.fn(), tools:[1,2].map(id => ({name:`read${id}`, mcp:true, mcp_server_id:id, enabled:false})) });
  app.mount(host); await nextTick(); await nextTick();
  return async label => { const button = [...host.querySelectorAll('button')].find(el => el.textContent.includes(label)); button.click(); await nextTick(); };
}
it('只修改展开服务器的匹配工具', async () => {
  aiApi.bulkTools.mockResolvedValue({ignored:[]});
  const click = await mount(); await click('local'); await click('启用匹配项');
  expect(aiApi.bulkTools).toHaveBeenCalledWith(['read1'],true);
});
it('手动添加默认不连接', async () => {
  const click = await mount(); await click('添加服务器');
  const form = app._container.querySelector('form');
  for (const [el,value] of [...form.querySelectorAll('input.k-input')].slice(0,2).map((el,i)=>[el,['fixture','node'][i]])) {
    el.value = value; el.dispatchEvent(new Event('input'));
  }
  form.dispatchEvent(new Event('submit', {cancelable:true}));
  expect(aiApi.createMcpServer).toHaveBeenCalledWith(expect.objectContaining({name:'fixture',enabled:false,command:'node'}));
});
