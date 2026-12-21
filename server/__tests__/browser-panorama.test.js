import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { SIDEBAR_VIEWPORT, browserViewport, userInputLocked, mapPointer } = require('../../desktop/browser-viewport');

describe('内嵌浏览器横屏和输入锁', () => {
  it('侧栏遮住画面不会改变网页视口；独立窗口仍随宿主尺寸变化', () => {
    expect(browserViewport(false, { width: 412, height: 330 }, 1.25)).toEqual({ width:734, height:413 });
    expect(browserViewport(false, { width: 600, height: 330 }, 1.25)).toEqual({ width:734, height:413 });
    expect(browserViewport(false, { width: 412, height: 330 }, 1.25, true)).toEqual({ width:423, height:752 });
    expect(browserViewport(false, { width:0, height:0 })).toEqual(SIDEBAR_VIEWPORT);
    expect(browserViewport(true, { width:800, height:512 }, 1.25)).toEqual({ width:1000, height:640 });
  });
  it('只接收视口内用户输入；横屏右下角坐标不受侧栏尺寸限制', () => {
    const input = { type:'mousePressed', x:1120, y:662, button:'left', buttons:1, clickCount:1 };
    expect(mapPointer(input, SIDEBAR_VIEWPORT)).toMatchObject(input);
    expect(mapPointer({ ...input, x:1280 }, SIDEBAR_VIEWPORT)).toBeNull();
    expect(mapPointer({ ...input, x:NaN }, SIDEBAR_VIEWPORT)).toBeNull();
    expect(mapPointer({ ...input, type:'unrecognized' }, SIDEBAR_VIEWPORT)).toBeNull();
  });
  it('手动解锁不解除正在执行的 AI 接管，结束操作也不解除手动锁', () => {
    expect(userInputLocked({ manualLock:true, autoLock:false })).toBe(true);
    expect(userInputLocked({ manualLock:false, autoLock:true })).toBe(true);
    expect(userInputLocked({ manualLock:false, autoLock:false })).toBe(false);
  });
});
