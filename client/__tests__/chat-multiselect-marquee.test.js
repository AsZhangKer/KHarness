import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

describe('聊天多选：拖动框选与任意位置右键', () => {
  const page = read('client/src/features/chat/ChatPage.vue');

  it('多选模式支持左键拖动框选并绘制选区', () => {
    expect(page).toContain('@pointerdown="onStreamPointerDown"');
    expect(page).toContain('class="marquee-box"');
    expect(page).toContain('function onMarqueeMove');
    expect(page).toContain('window.addEventListener(\'pointermove\', onMarqueeMove');
    expect(page).toContain('intersectRounds(drag.messageRects, box)');
    expect(page).toContain('点按消息或拖动框选');
    expect(page).toContain('已选 {{ multiSelect.selected.length }} 轮');
    expect(page).toContain('@click="openForward">转发</button>');
  });

  it('右键菜单挂在整个聊天页且不再排除消息、按钮等区域', () => {
    expect(page).toMatch(/class="chat-page"[\s\S]{0,300}@contextmenu="onChatContextMenu"/);
    expect(page).toContain('function onChatContextMenu');
    expect(page).toContain('openStreamMenu(e.clientX, e.clientY)');
    expect(page).not.toContain('onStreamContextMenu');
    expect(page).not.toContain("target.closest('.msg, button, a, input, textarea, select, summary, details");
    expect(page).toContain('点下方按钮只填入目标会话，不发送消息');
  });
  it('文案去掉营销腔：定时任务空态直接说明用途', () => {
    const sched = read('client/src/features/scheduled/ScheduledTasksPage.vue');
    expect(sched).not.toContain('不必亲自动手');
    expect(sched).toContain('设置时间和提示词后，KHarness 会按时运行并保存结果。');
  });
});
