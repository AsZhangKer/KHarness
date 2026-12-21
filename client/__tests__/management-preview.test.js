import { describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref } from 'vue';
import { useEdgePeek } from '../src/ui/useEdgePeek';
import { ceiling, completeDaily, smoothPath, usedTokens } from '../src/features/usage/usage-data';
import UsageTrend from '../src/features/usage/UsageTrend.vue';
import SecurityWorkspace from '../src/features/settings/management/SecurityWorkspace.vue';
import KDropdown from '../src/ui/KDropdown.vue';
import { useCollapsedPanel } from '../src/ui/useCollapsedPanel';

describe('管理页评审版', () => {
  it('手动折叠状态在路由拆卸后的重挂载中保留，左右栏各自独立', () => {
    function mount(panel) {
      let collapsed;
      const app = createApp({setup(){collapsed=useCollapsedPanel(panel);return ()=>null;}});
      app.mount(document.createElement('div'));
      return { collapsed, unmount:()=>app.unmount() };
    }
    const left = mount('rail');
    left.collapsed.value = true; left.unmount();
    const reopened = mount('rail'), right = mount('dock');
    try {
      expect(reopened.collapsed.value).toBe(true);
      expect(right.collapsed.value).toBe(false);
    } finally {
      reopened.unmount();right.unmount();localStorage.removeItem('kh.chat.rail.collapsed');
    }
  });
  it('侧栏悬浮开关关闭时收起临时栏，不改变手动折叠状态', async () => {
    const enabled=ref(true), collapsed=ref(true);
    const hostEl=ref({getBoundingClientRect:()=>({left:0,right:36,top:0,bottom:600,width:36})});
    let peek;
    const app=createApp({setup(){({peek}=useEdgePeek({enabled:()=>enabled.value,collapsed,side:'left',hostEl,toggleEl:ref(null)}));return ()=>null;}});
    app.mount(document.createElement('div'));
    try {
      const move=()=>window.dispatchEvent(new MouseEvent('mousemove',{clientX:1,clientY:400}));
      move();expect(peek.value).toBe(true);
      enabled.value=false;await nextTick();expect(peek.value).toBe(false);
      move();expect(peek.value).toBe(false);expect(collapsed.value).toBe(true);
      enabled.value=true;await nextTick();move();expect(peek.value).toBe(true);
    } finally {app.unmount();}
  });
  it('补齐日期，保留零值，不把缓存重复计入 Token 合计', () => {
    const result=completeDaily([{day:'2026-12-03',cost:0.1},{day:'2026-12-01',prompt:100,completion:40,cached:90}]);
    expect(result.map(d=>d.day)).toEqual(['2026-12-01','2026-12-02','2026-12-03']);
    expect(result[1]).toMatchObject({prompt:0,completion:0,cost:0});
    expect(usedTokens(result[0])).toBe(140);
    expect(ceiling(.0024)).toBe(.0025);
    expect(smoothPath([[0,100],[20,0]])).toBe('M 0 100 C 10 100, 10 0, 20 0');
  });
  it('安全功能同时可见，配置权限规则和脱敏不会互相收起', async () => {
    const host = document.createElement('div');
    const app = createApp({render:()=>h(SecurityWorkspace,{
      mode:'default', choices:['default'], labels:{default:'默认审批'}, help:{}, secrets:[], perms:[],
      permForm:{}, permTestForm:{}, kinds:[], lists:[], matches:[],
    })});
    app.mount(host);
    try {
      expect(host.querySelectorAll('.security-group')).toHaveLength(4);
      for (const name of ['添加规则','添加脱敏规则']) {
        [...host.querySelectorAll('button')].find(b=>b.textContent===name).click();
        await nextTick();
      }
      expect(host.querySelectorAll('section form')).toHaveLength(2);
    } finally { app.unmount(); }
  });
  it('筛选下拉支持选回全部，且不改变动作菜单的空值行为', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const value = ref('');
    const items = [{value:'',label:'全部状态'},{value:'on',label:'已启用'}];
    const app = createApp({render:()=>h('div',[
      h(KDropdown,{items,modelValue:value.value,allowEmpty:true,ariaLabel:'启用状态','onUpdate:modelValue':v=>value.value=v}),
      h(KDropdown,{items,placeholder:'选择动作'}),
    ])});
    app.mount(host);
    try {
      const [trigger, action] = host.querySelectorAll('.k-dd-trigger');
      expect(trigger.textContent).toContain('全部状态');
      expect(action.textContent).toContain('选择动作');
      trigger.click(); await nextTick();
      expect(document.querySelector('[role=option][aria-selected=true]').textContent).toContain('全部状态');
      document.querySelector('[role=option][data-i="1"]').click(); await nextTick();
      expect(value.value).toBe('on');
      trigger.click(); await nextTick();
      [...document.querySelectorAll('[role=option]')].find(el=>el.textContent==='全部状态').click(); await nextTick();
      expect(value.value).toBe('');
    } finally { app.unmount(); host.remove(); }
  });
  it('图表可用鼠标或键盘查看精确值', async () => {
    const rows=[{day:'2026-12-01',prompt:1000,completion:128,cached:300,cost:.1},{day:'2026-12-02',prompt:20,completion:5,cached:0,cost:0}];
    const host=document.createElement('div');
    const app=createApp({render:()=>h(UsageTrend,{rows,money:true})});app.mount(host);
    try {
      const plot=host.querySelector('.usage-plot');
      plot.getBoundingClientRect=vi.fn(()=>({left:0,width:100}));
      plot.dispatchEvent(new MouseEvent('pointermove',{clientX:10}));
      await vi.waitFor(()=>expect(host.querySelector('.chart-tooltip')).not.toBeNull());
      expect(host.querySelector('.chart-tooltip').textContent).toContain('1,128');
      plot.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight'}));await nextTick();
      expect(host.querySelector('.chart-tooltip').textContent).toContain('2026-12-02');
    } finally {app.unmount();}
  });
});
