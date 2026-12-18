import { expect, it } from 'vitest';
import { indicatorRect } from '../src/ui/indicator-rect';

it('aligns with an inset row, using the actual scroll and border offsets', () => {
  const host = {
    getBoundingClientRect: () => ({ left: 10, top: 20 }),
    clientLeft: 1, clientTop: 2, scrollLeft: 0, scrollTop: 60,
  };
  const row = { getBoundingClientRect: () => ({ left: 27, top: 42.5, width: 185, height: 32 }) };
  expect(indicatorRect(host, row)).toEqual({ x: 16, y: 80.5, width: 185, height: 32 });
  expect(indicatorRect(host, { getBoundingClientRect: () => ({ width: 0, height: 0 }) })).toBeNull();
  expect(indicatorRect(host, null)).toBeNull();
});
