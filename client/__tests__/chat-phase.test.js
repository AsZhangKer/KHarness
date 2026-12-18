import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref } from 'vue';
import ChatMessage from '../src/features/chat/ChatMessage.vue';
import { THINKING_LINES } from '../src/copy/thinking-lines';

let app, host;
function mountTurn() {
  const busy = ref(true);
  const steps = ref([]);
  const timeline = ref([{ kind: 'reason', text: '正在分析' }]);
  host = document.createElement('div');
  document.body.appendChild(host);
  app = createApp({ render: () => h(ChatMessage, { busy: busy.value, steps: steps.value, timeline: timeline.value }) });
  app.mount(host);
  const label = () => host.querySelector('.phase span')?.textContent;
  return { busy, steps, timeline, label };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  app?.unmount(); app = null;
  host?.remove(); host = null;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function tick(ms) {
  vi.advanceTimersByTime(ms);
  await nextTick();
}

describe('聊天底部状态', () => {
  it('每 8 秒换一句，时间线增长时不重抽或重新计时', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const { label, timeline } = mountTurn();
    expect(THINKING_LINES).toHaveLength(90);
    expect(label()).toBe(THINKING_LINES[0]);
    await tick(4000);
    timeline.value.push({ kind: 'reason', text: '继续分析' });
    await nextTick();
    expect(label()).toBe(THINKING_LINES[0]);
    await tick(3999);
    expect(label()).toBe(THINKING_LINES[0]);
    await tick(1);
    expect(label()).toBe(THINKING_LINES[1]);
    await tick(8000);
    expect(label()).toBe(THINKING_LINES[0]);
  });

  it('工具执行和编辑仍使用原状态；停止、卸载时清理计时器', async () => {
    const { label, steps, busy } = mountTurn();
    expect(vi.getTimerCount()).toBe(1);
    steps.value.push({ type: 'tool', name: 'read_file' });
    await nextTick();
    expect(label()).toBe('~ Working…');
    expect(vi.getTimerCount()).toBe(0);
    steps.value.push({ type: 'tool', name: 'edit_file' });
    await nextTick();
    expect(label()).toBe('~ Editing…');
    steps.value.push({ type: 'result', name: 'edit_file' });
    await nextTick();
    expect(THINKING_LINES).toContain(label());
    expect(vi.getTimerCount()).toBe(1);
    busy.value = false;
    await nextTick();
    expect(label()).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
    busy.value = true;
    await nextTick();
    expect(vi.getTimerCount()).toBe(1);
    app.unmount(); app = null;
    expect(vi.getTimerCount()).toBe(0);
  });
});
