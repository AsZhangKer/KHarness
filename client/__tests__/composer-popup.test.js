import { describe, it, expect } from 'vitest';
import { composerPopupHeight, revealPopupItem } from '../src/utils/composer-popup';

describe('输入框补全菜单', () => {
  it('在矮窗口里不越过标题栏', () => {
    expect(composerPopupHeight(200, 44)).toBe(140);
    expect(composerPopupHeight(640, 44)).toBe(280);
    expect(composerPopupHeight(48, 44)).toBe(0);
  });
  it('键盘切换只滚动菜单，滚到选中行边缘就停', () => {
    const menu = { clientTop: 1, clientHeight: 100, scrollTop: 40, getBoundingClientRect: () => ({ top: 50 }) };
    const item = (top, bottom) => ({ getBoundingClientRect: () => ({ top, bottom }) });
    revealPopupItem(menu, item(110, 132));
    expect(menu.scrollTop).toBe(40);
    revealPopupItem(menu, item(141, 166));
    expect(menu.scrollTop).toBe(55);
    revealPopupItem(menu, item(42, 64));
    expect(menu.scrollTop).toBe(46);
  });
});
