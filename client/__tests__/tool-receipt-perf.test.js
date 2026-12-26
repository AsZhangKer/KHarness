/**
 * 超长工具回执不能把界面拖死：
 *   · 回执文本只渲染前 12000 字 / 240 行（完整原文仅在点复制时取），不再把几十万字全塞进 DOM；
 *   · 命令/网址这类没有文件后缀的回执不再跑 hljs.highlightAuto 扫全文；
 *   · 同一张卡重渲染时缓存结果，不重复高亮；工具参数行也只留前 2000 字。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createApp, h, nextTick, ref } from 'vue';

const counters = vi.hoisted(() => ({ highlight: 0, calls: [] }));
vi.mock('../src/utils/format', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    highlightCode: (code, lang) => {
      counters.highlight += 1;
      counters.calls.push({ lang, len: String(code || '').length });
      return actual.highlightCode(code, lang);
    },
  };
});

const ChatMessage = (await import('../src/features/chat/ChatMessage.vue')).default;
const alive = [];
const writeText = vi.fn(() => Promise.resolve());

function mount(props) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const app = createApp({ render: () => h(ChatMessage, { role: 'assistant', busy: false, msgId: 1, index: 0, ...props }) });
  app.mount(host);
  alive.push(() => { try { app.unmount(); } catch (e) { /* 已卸 */ } host.remove(); });
  return { host, app };
}
async function flush(n = 3) {
  for (let i = 0; i < n; i++) { await nextTick(); await new Promise((r) => setTimeout(r, 0)); }
}

beforeEach(() => {
  counters.highlight = 0;
  counters.calls.length = 0;
  writeText.mockClear();
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
});
afterEach(() => {
  while (alive.length) { try { alive.pop()(); } catch (e) { /* 已卸 */ } }
  document.body.innerHTML = '';
});

describe('超长工具回执渲染性能', () => {
  it('60 万字普通命令回执只渲染前 12000 字，不跑自动语法高亮，复制时仍拿到全文', async () => {
    const huge = 'x'.repeat(600000);
    const timeline = [{ kind: 'step', type: 'result', name: 'run_command', output: huge }];
    const { host } = mount({ timeline });
    await flush();
    const pre = host.querySelector('.step-body');
    expect(pre).toBeTruthy();
    expect(pre.textContent.length).toBe(12000);
    expect(pre.innerHTML.length).toBeLessThan(13000);
    expect(host.querySelector('.step-more')?.textContent).toContain('600000');
    expect(host.textContent.length).toBeLessThan(16000);
    expect(counters.highlight).toBe(0);   // 没有后缀绝不 highlightAuto 扫全文

    host.querySelector('.copy-code').click();
    await flush();
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText.mock.calls[0][0]).toBe(huge);
  });

  it('很短的多行回执按 240 行截断预览', async () => {
    const lines = Array.from({ length: 5000 }, (_, i) => `line ${i}`).join('\n');
    const timeline = [{ kind: 'step', type: 'result', name: 'grep', output: lines }];
    const { host } = mount({ timeline });
    await flush();
    const pre = host.querySelector('.step-body');
    expect(pre.textContent.split('\n').length).toBeLessThanOrEqual(240);
    expect(pre.textContent.length).toBeLessThan(lines.length);
    expect(host.querySelector('.step-more')).toBeTruthy();
  });

  it('有后缀的长回执只高亮截断后的预览，并且重渲染命中缓存只高亮一次', async () => {
    const line = 'const longName = 123;\n';
    const output = line.repeat(40000);
    const model = ref('model-a');
    const timeline = [{ kind: 'step', type: 'result', name: 'read_file', path: 'src\\demo.js', output }];
    const host = document.createElement('div');
    document.body.appendChild(host);
    const app = createApp({
      render: () => h(ChatMessage, {
        role: 'assistant', busy: false, msgId: 1, index: 0, timeline, model_name: model.value,
      }),
    });
    app.mount(host);
    alive.push(() => { try { app.unmount(); } catch (e) { /* 已卸 */ } host.remove(); });
    await flush();
    expect(counters.highlight).toBe(1);
    expect(counters.calls[0].lang).toBe('javascript');
    expect(counters.calls[0].len).toBeLessThanOrEqual(12000);
    expect(host.querySelector('.step-body').textContent.length).toBe(counters.calls[0].len);
    expect(host.querySelector('.step-body').textContent.length).toBeLessThan(output.length);

    // 同一张卡反复渲染（流式时父级更新很频繁）不该重复高亮/重切全文。
    model.value = 'model-b';
    await flush();
    model.value = 'model-c';
    await flush();
    expect(host.textContent).toContain('model-c');
    expect(counters.highlight).toBe(1);
  });

  it('调用参数命中的命令行也封顶 2000 字，不把几十万字命令塞进 DOM 和 title', async () => {
    const cmd = 'echo ' + 'z'.repeat(100000);
    const timeline = [{ kind: 'step', type: 'tool', name: 'run_command', args: { command: cmd } }];
    const { host } = mount({ timeline });
    await flush();
    const args = host.querySelector('.step-head .args');
    expect(args).toBeTruthy();
    expect(args.textContent.length).toBeLessThanOrEqual(2030);
    expect(args.textContent).toContain('共 100005 字');
    expect(args.getAttribute('title').length).toBeLessThanOrEqual(2030);
    expect(host.querySelector('.step-body').textContent.length).toBeLessThanOrEqual(400);
  });
});
