/**
 * 快速定位条全历史回归：
 * - 首屏只加载 32 条消息时，定位条也必须用完整历史索引，而不是停在最近 16 轮；
 * - 容量封顶 30 点，200% 时铺满 560px；三点提示不再被 mask 渐隐吃掉；
 * - 滚轮可翻完整历史，设置长度变化后重算窗口；切会话重置翻页位置。
 */
import { describe, it, expect, afterEach } from 'vitest';
import { createApp, h, nextTick, reactive } from 'vue';
import fs from 'node:fs';
import path from 'node:path';
import { clipLocator, turnsFromMessages, mergeLocatorTurns } from '../src/components/chat/jump-turns';

const JumpRail = (await import('../src/components/chat/JumpRail.vue')).default;
const alive = [];
afterEach(() => { while (alive.length) { try { alive.pop()(); } catch (e) { /* ignore */ } } });

const flush = async (n = 2) => { for (let i = 0; i < n; i++) await nextTick(); };

function mountRail(props) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const app = createApp({ render: () => h(JumpRail, props) });
  app.mount(host);
  alive.push(() => { app.unmount(); host.remove(); });
  return host;
}
function turns(n) {
  return Array.from({ length: n }, (_, i) => ({ id: i + 1, q: `问题 ${i + 1}`, a: `回答 ${i + 1}` }));
}
function wheel(host, deltaY = -100) {
  host.querySelector('.jump-rail').dispatchEvent(new WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true }));
}

describe('定位条全量历史索引', () => {
  it('轻量片段裁剪、配对与合并：本地正文覆盖历史，新消息追加', () => {
    expect(clipLocator('  a\n  b  ', 2)).toBe('a …');
    const base = turnsFromMessages([
      { id: 1, role: 'user', content: '旧问题' },
      { id: 2, role: 'assistant', content: '旧回答' },
      { id: 3, role: 'user', content: '连续提问一' },
      { id: 4, role: 'user', content: '连续提问二' },
      { id: 5, role: 'assistant', content: '回答二' },
    ]);
    expect(base).toEqual([
      { id: 1, q: '旧问题', a: '旧回答' },
      { id: 3, q: '连续提问一', a: '…' },
      { id: 4, q: '连续提问二', a: '回答二' },
    ]);
    const merged = mergeLocatorTurns(
      [{ id: 1, q: '服务端旧问题', a: '服务端旧回答' }, { id: 10, q: '更早', a: '旧' }, { id: 3, q: '服务端', a: '…' }],
      [{ id: 1, role: 'user', content: '本地新问题' }, { id: 2, role: 'assistant', content: '本地新回答' }, { id: 11, role: 'user', content: '新轮次' }, { id: 12, role: 'assistant', content: '新回答' }, { id: 'tmp-9', role: 'user', content: '临时' }],
    );
    // 历史顺序在前（1,10,3），本地覆盖同 id，新增数字 id 追加；临时无 id 轮次不进全历史索引
    expect(merged.map((t) => t.id)).toEqual([1, 10, 3, 11]);
    expect(merged[0]).toMatchObject({ q: '本地新问题', a: '本地新回答' });
  });

  it('60 轮完整历史：100% 显示 19 点 + 顶部三点，滚轮翻到最早，200% 封顶 30 点并铺满', async () => {
    const all = turns(60);
    const props = reactive({ turns: all, scale: 1, resetKey: 1 });
    const host = mountRail(props);
    await flush(2);
    const rail = host.querySelector('.jump-rail');
    let clientH = 280;
    Object.defineProperty(rail, 'clientHeight', { get: () => clientH, configurable: true });

    expect(host.querySelectorAll('.tick').length).toBe(19);
    expect(host.querySelector('.tick').dataset.turnId).toBe('42'); // 默认停在最新 19 轮（42..60）
    expect(host.querySelectorAll('.tick')[18].dataset.turnId).toBe('60');
    let mores = [...host.querySelectorAll('.more')];
    expect(mores).toHaveLength(2);
    expect(mores[0].classList.contains('spacer')).toBe(false); // 上方还有
    expect(mores[1].classList.contains('spacer')).toBe(true);  // 下方没有
    expect(host.querySelectorAll('.more:not(.spacer) span')).toHaveLength(3);

    for (let i = 0; i < 30; i++) { wheel(host); await nextTick(); }
    expect(host.querySelector('.tick').dataset.turnId).toBe('1');
    mores = [...host.querySelectorAll('.more')];
    expect(mores[0].classList.contains('spacer')).toBe(true);
    expect(mores[1].classList.contains('spacer')).toBe(false);

    wheel(host, 100); // 向下滚回去 2 轮
    await nextTick();
    expect(host.querySelector('.tick').dataset.turnId).toBe('3');

    // 先滚回最新，再切到 200%：外框 560，最多 30 个点，停在最新 30 轮（31..60）
    for (let i = 0; i < 25; i++) { wheel(host, 100); await nextTick(); }
    expect(host.querySelector('.tick').dataset.turnId).toBe('42');
    clientH = 560;
    props.scale = 2;
    await flush(4);
    expect(rail.style.getPropertyValue('--jump-max-px')).toBe('560.00px');
    expect(host.querySelectorAll('.tick').length).toBe(30);
    expect(host.querySelector('.tick').dataset.turnId).toBe('31');
    expect(host.querySelectorAll('.tick')[29].dataset.turnId).toBe('60');
    expect(host.querySelectorAll('.more')).toHaveLength(2);

    // 切会话重置翻页位置：先翻上去再换 resetKey
    for (let i = 0; i < 20; i++) { wheel(host); await nextTick(); }
    expect(host.querySelector('.tick').dataset.turnId).not.toBe('31');
    props.resetKey = 2;
    await nextTick();
    expect(host.querySelector('.tick').dataset.turnId).toBe('31');
  });

  it('点距保持默认 13px 紧凑居中、不拉伸，消息页接线全历史索引与按需补载', () => {
    const dir = path.resolve(__dirname, '../src');
    const jump = fs.readFileSync(path.join(dir, 'components/chat/JumpRail.vue'), 'utf8');
    expect(jump).toMatch(/\.ticks\s*\{[^}]*justify-content:\s*center/s);
    expect(jump).not.toMatch(/\.ticks\s*(?:\.solo\s*)?\{[^}]*justify-content:\s*space-between/s);
    expect(jump).not.toMatch(/\.ticks\s*\{[^}]*height:\s*100%/s);
    expect(jump).toMatch(/\.tick\s*\{[^}]*flex:\s*0 0 13px/s);
    expect(jump).toMatch(/\.more\s*\{[^}]*flex:\s*0 0 11px/s);
    expect(jump).not.toMatch(/\.ticks[^{]*\{[^}]*mask-image/s);
    expect(jump).toContain('MAX_TICKS = 30');
    const page = fs.readFileSync(path.join(dir, 'features/chat/ChatPage.vue'), 'utf8');
    expect(page).toContain(':turns="locatorTurns"');
    expect(page).toContain('aiApi.getChatTurns(id)');
    expect(page).toContain('mergeLocatorTurns');
    expect(page).toContain('store.loadEarlier(200)');
    expect(page).toContain('未找到该消息');
  });
});

