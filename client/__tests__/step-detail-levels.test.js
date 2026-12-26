/**
 * 工作步骤详细程度：完全展开 / 默认折叠 / 完全折叠。
 * 重点：只影响显示；任何模式下完整 timeline 都保留，切回完全展开能看全部记录。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createApp, h, nextTick, ref } from 'vue';
import fs from 'node:fs';
import path from 'node:path';
import ChatMessage from '../src/features/chat/ChatMessage.vue';
import { uiPrefs } from '../src/stores/prefs';

const root = path.resolve(__dirname, '../..');
let alive = [];
beforeEach(() => { uiPrefs.state.toolCollapse = false; });
afterEach(() => {
  for (const cleanup of alive.splice(0)) { try { cleanup(); } catch (e) { /* ignore */ } }
  document.body.innerHTML = '';
  uiPrefs.state.stepDetail = 'full';
  uiPrefs.state.toolCollapse = true;
});

const fullTimeline = () => ([
  { kind: 'reason', text: '先想想怎么做这件事' },
  { kind: 'step', type: 'tool', name: 'write_file', args: { path: 'tools/demo.py', content: 'print(1)' }, hide: true },
  { kind: 'step', type: 'result', name: 'write_file', path: 'tools/demo.py', args: { path: 'tools/demo.py' }, output: 'ok', diff: [{ kind: 'add', line: 1, text: 'print(1)' }] },
  { kind: 'step', type: 'tool', name: 'run_command', args: { command: 'Generate demo character frames from the project assets and save preview' }, hide: true },
  { kind: 'step', type: 'result', name: 'run_command', args: { command: 'Generate demo character frames from the project assets and save preview' }, output: 'done output body' },
  { kind: 'text', text: '最后给出的结论' },
]);

function mountMessage({ timeline = fullTimeline(), busy = false, workMs = 0 } = {}) {
  const tl = ref(timeline);
  const busyRef = ref(busy);
  const workRef = ref(workMs);
  const host = document.createElement('div');
  document.body.appendChild(host);
  const app = createApp({
    render: () => h(ChatMessage, {
      role: 'assistant', msgId: 1, index: 0, content: '最后给出的结论', busy: busyRef.value,
      workMs: workRef.value, timeline: tl.value,
    }),
  });
  app.mount(host);
  alive.push(() => { app.unmount(); host.remove(); });
  return { host, tl, busyRef, workRef };
}

describe('工作步骤详细程度设置', () => {
  it('默认完全展开；prefs 与设置页有三级选项且落库键为 step_detail_level', () => {
    expect(uiPrefs.state.stepDetail).toBe('full');
    const prefs = fs.readFileSync(path.join(root, 'client/src/stores/prefs.js'), 'utf8');
    expect(prefs).toContain("stepDetail: 'full'");
    expect(prefs).toContain("stepDetail: 'step_detail_level'");
    const settings = fs.readFileSync(path.join(root, 'server/routes/settings.js'), 'utf8');
    const defaults = fs.readFileSync(path.join(root, 'server/data/defaults.js'), 'utf8');
    expect(defaults).toContain("step_detail_level: 'full'");
    expect(settings).toContain("['full', 'compact', 'minimal']");
    const page = fs.readFileSync(path.join(root, 'client/src/features/settings/SettingsPage.vue'), 'utf8');
    expect(page).toContain('工作步骤详细程度');
    expect(page).toContain("value: 'full', label: '完全展开'");
    expect(page).toContain("value: 'compact', label: '默认折叠'");
    expect(page).toContain("value: 'minimal', label: '完全折叠'");
    expect(page).toContain('完整工作记录始终保留');
  });

  it('完全展开：当前完整状态（卡片、详情、正文都在）', async () => {
    uiPrefs.state.stepDetail = 'full';
    const { host } = mountMessage();
    await nextTick();
    expect(host.querySelectorAll('.step:not(.fold)').length).toBe(2);
    expect(host.querySelector('.reason')).toBeTruthy();
    expect(host.querySelector('.step-body')?.textContent).toContain('done output body');
    expect(host.querySelector('.body-wrap')?.textContent).toContain('最后给出的结论');
  });

  it('默认折叠：每步只显示一行「工具名 · 参数」摘要，无卡片底栏；点击可展开详情', async () => {
    uiPrefs.state.stepDetail = 'compact';
    const { host } = mountMessage();
    await nextTick();
    expect(host.querySelector('.step:not(.fold)')).toBeFalsy();
    expect(host.querySelector('.reason')).toBeFalsy();
    const lines = [...host.querySelectorAll('.step-line')];
    expect(lines.length).toBe(3); // 思考 + 写入结果 + 运行命令结果
    expect(lines[0].textContent).toContain('思考');
    expect(lines[0].textContent).toContain('先想想怎么做这件事');
    expect(lines[1].textContent).toContain('写入');
    expect(lines[1].textContent).toContain('tools/demo.py');
    expect(lines[1].textContent).toContain('+1 -0');
    expect(lines[2].textContent).toContain('运行命令');
    expect(lines[2].textContent).toContain('Generate demo character frames');
    expect(host.querySelector('.step-line-detail')).toBeFalsy();
    // 正文正常保留
    expect(host.querySelector('.body-wrap')?.textContent).toContain('最后给出的结论');

    // 点击第一行展开详情；摘要行仍是单行按钮、详情在下方
    lines[0].click();
    await nextTick();
    const detail = host.querySelector('.step-line-detail');
    expect(detail?.textContent).toContain('先想想怎么做这件事');
    expect(host.querySelector('.step-line')?.getAttribute('aria-expanded')).toBe('true');
    // 再点收起
    host.querySelector('.step-line').click();
    await nextTick();
    expect(host.querySelector('.step-line-detail')).toBeFalsy();

    const src = fs.readFileSync(path.join(root, 'client/src/features/chat/ChatMessage.vue'), 'utf8');
    expect(src).toMatch(/\.step-line\s*\{[^}]*border:\s*0[^}]*background:\s*transparent/s);
    expect(src).toMatch(/\.step-line-summary\s*\{[^}]*text-overflow:\s*ellipsis[^}]*white-space:\s*nowrap/s);
  });

  it('完全折叠：固定一行显示当前动作并随新操作替换；完成后显示「该段已完成，用时x分x秒」', async () => {
    uiPrefs.state.stepDetail = 'minimal';
    const { host, tl, busyRef, workRef } = mountMessage({ busy: true, workMs: 0 });
    await nextTick();
    expect(host.querySelector('.work-mini')).toBeTruthy();
    // 完整内容不在 DOM（只保留一行固定状态，不显示步骤详情）
    expect(host.querySelector('.step')).toBeFalsy();
    expect(host.querySelector('.reason')).toBeFalsy();
    expect(host.querySelector('.step-line')).toBeFalsy();
    // 正文仍保留
    expect(host.querySelector('.body-wrap')?.textContent).toContain('最后给出的结论');

    // 新操作到来：更新为最新一条，不叠加第二行
    tl.value = [{ kind: 'reason', text: '想' }, ...fullTimeline().slice(1, 3)];
    await nextTick();
    expect(host.querySelectorAll('.work-mini').length).toBe(1);
    expect(host.querySelector('.work-mini-text').textContent).toContain('调用 write_file');

    // 完成：有耗时显示分钟秒；没有时间数据的旧消息只显示该段已完成
    busyRef.value = false;
    workRef.value = 83000;
    await nextTick();
    expect(host.querySelector('.work-mini-text').textContent).toBe('该段已完成，用时1分23秒');
    workRef.value = 0;
    await nextTick();
    expect(host.querySelector('.work-mini-text').textContent).toBe('该段已完成');

    const src = fs.readFileSync(path.join(root, 'client/src/features/chat/ChatMessage.vue'), 'utf8');
    expect(src).toMatch(/\.work-mini\s*\{[^}]*height:\s*24px[^}]*overflow:\s*hidden[^}]*white-space:\s*nowrap/s);
  });

  it('后台记录不随显示级别丢失：完全折叠/默认折叠切回完全展开后，所有步骤与详情仍在', async () => {
    const { host } = mountMessage({ workMs: 61000 });
    for (const mode of ['minimal', 'compact', 'full']) {
      uiPrefs.state.stepDetail = mode;
      await nextTick();
      if (mode === 'minimal') expect(host.querySelectorAll('.step').length).toBe(0);
      if (mode === 'compact') expect(host.querySelectorAll('.step-line').length).toBe(3);
      if (mode === 'full') {
        expect(host.querySelectorAll('.step:not(.fold)').length).toBe(2);
        expect(host.querySelector('.reason')?.textContent).toContain('先想想怎么做这件事');
        expect(host.querySelector('.step-body')?.textContent).toContain('done output body');
        expect(host.querySelector('.step-diff, .code-diff, .step')?.textContent).toContain('tools/demo.py');
      }
    }
  });
});
