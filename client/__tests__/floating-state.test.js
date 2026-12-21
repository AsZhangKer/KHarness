import { expect, it } from 'vitest';
import { floatingFrame, ringState } from '../src/features/chat/floating-state';
import { updateFloatingPhase } from '../src/features/chat/floating-phase';

it('思考、并发工具、输出、压缩和结束分别由实际帧驱动', () => {
  const reply = {};
  const send = (event, phase) => { updateFloatingPhase(reply, event); expect(reply._floatingPhase).toBe(phase); };
  send({ t:'reason',text:'想法' }, 'thinking');
  send({ t:'tool' }, 'tool');
  send({ t:'tool' }, 'tool');
  send({ t:'tool_result' }, 'tool');
  send({ t:'tool_result' }, 'waiting');
  send({ t:'compress',phase:'start' }, 'compress');
  send({ t:'compress',phase:'done' }, 'waiting');
  send({ t:'delta',text:'回答' }, 'output');
  send({ t:'done' }, 'done');
  send({ t:'error' }, 'error');
  send({ t:'end' }, 'error');
});

it('进度环在半满、临近实际压缩线与压缩中分别变色', () => {
  expect(ringState(499, 1000, 80, 'tool').tone).toBe('green');
  expect(ringState(400, 1000, 80, 'output')).toEqual({ pct:40, tone:'green' });
  expect(ringState(600, 1000, 75, 'output')).toEqual({ pct:60, tone:'orange' });
  expect(ringState(650, 1000, 75, 'output')).toEqual({ pct:65, tone:'red' });
  expect(ringState(10, 1000, 75, 'compress')).toEqual({ pct:100, tone:'gray' });
});

it('跟随后台待办所属会话，而不是把当前会话的回复和占用发给悬浮窗', () => {
  const approval = { id:'req-a', chat_id:2, tool:'test', args:{ test:true }, reason:'待办' };
  const store = { currentApprovals:{value:[]}, currentQuestion:{value:null}, activeProject:{value:null}, modelName:{value:'当前模型'}, state:{
    chatId:1, chats:[{id:1},{id:2,project_id:3}], projects:[{id:3,name:'后台项目'}], busyChats:{2:true},
    messages:[{role:'assistant',content:'当前会话'}], msgBuf:{2:[{role:'assistant', _floatingPhase:'tool', _floatingUsed:40, _floatingLimit:100,
      reasoning:'不转发', content:'后台回复', model_name:'后台模型'}]}, approvals:[approval], questions:{},
  }};
  const frame = floatingFrame(store, { floatingEnabled:true, floatingStyle:'ball' }, 'dark');
  expect(frame).toMatchObject({ text:'后台回复', phase:'tool', project:'后台项目', model:'后台模型', pct:40, pending:{id:'req-a'} });
  expect(JSON.stringify(frame)).not.toContain('不转发');
  expect(floatingFrame(store, {floatingEnabled:false}, 'dark')).toEqual({enabled:false});
});
