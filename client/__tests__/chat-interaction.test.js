import { expect, it } from 'vitest';
import { panelDrawers, panelWidth } from '../src/features/chat/chat-layout';
import { streamReveal } from '../src/utils/stream-reveal';
import { withCaret } from '../src/utils/caret';

it('right splitter uses drag distance rather than the window edge', () => {
  expect(panelWidth('dock',300,1)).toBe(299);
  expect(panelWidth('dock',300,75)).toBe(240);
  expect(panelWidth('dock',300,-250)).toBe(400);
  expect(panelWidth('dock',NaN)).toBe(300);
  expect(panelDrawers(1170,true,false)).toBe(true);
  expect(panelDrawers(1440,true,false)).toBe(false);
  expect(panelDrawers(1170,false,false)).toBe(false);
});

it('reveals only the new tail, keeping Markdown and the existing round cursor', () => {
  const el = document.createElement('div');
  const oldMotion = document.documentElement.dataset.motion;
  document.documentElement.dataset.motion = 'on';
  try {
    el.innerHTML = '<p><strong>已读</strong></p>';
    streamReveal(el,'**已读**');
    el.innerHTML = withCaret('<p><strong>已读</strong>追加</p>');
    streamReveal(el,'**已读**追加');
    expect(el.querySelector('.stream-tail').textContent).toBe('追加');
    expect(el.querySelector('strong').textContent).toBe('已读');
    expect(el.querySelectorAll('.caret-dot')).toHaveLength(1);
    document.documentElement.dataset.motion = 'off';
    el.innerHTML = withCaret('<p><strong>已读</strong>追加更多</p>');
    streamReveal(el,'**已读**追加更多');
    expect(el.querySelector('.stream-tail')).toBeNull();
    expect(el.querySelectorAll('.caret-dot')).toHaveLength(1);
  } finally {
    if (oldMotion === undefined) delete document.documentElement.dataset.motion;
    else document.documentElement.dataset.motion = oldMotion;
  }
});
