import { expect, it } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { shouldShow } = require('../../desktop/floating-assistant');
const main = (visible, minimized) => ({ isDestroyed: () => false, isVisible: () => visible, isMinimized: () => minimized });
it('最小化与关闭到托盘互不混淆', () => {
  expect(shouldShow('always', main(false, false))).toBe(true);
  expect(shouldShow('minimized', main(false, true))).toBe(true);
  expect(shouldShow('minimized', main(false, false))).toBe(false);
  expect(shouldShow('background', main(false, true))).toBe(false);
  expect(shouldShow('background', main(false, false))).toBe(true);
  expect(shouldShow('background', main(true, false))).toBe(false);
  expect(shouldShow('always', null)).toBe(false);
});
