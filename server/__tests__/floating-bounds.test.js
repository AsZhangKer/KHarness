import { expect, it } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { fitBounds, resizeBounds, floatingSize } = require('../../desktop/floating-bounds');
const area = { x:-1920, y:0, width:1920, height:1040 };
const start = { x:-520, y:540, width:350, height:300 };

it('从左右边缘缩放时固定对侧，不小于最小尺寸且不越出屏幕', () => {
  expect(resizeBounds(start,'nw',60,100,area)).toEqual({ x:-460,y:640,width:290,height:200 });
  expect(resizeBounds(start,'nw',200,200,area)).toEqual({ x:-430,y:660,width:260,height:180 });
  expect(resizeBounds(start,'se',900,900,area)).toEqual({ x:-520,y:540,width:520,height:500 });
});
it('球径变化保留提示尺寸，且设置过的面板大小不会被状态推送覆盖', () => {
  expect(floatingSize({style:'ball',ballSize:100},false)).toEqual({width:112,height:112});
  expect(floatingSize({style:'ball',ballSize:100,pending:{}},false)).toEqual({width:178,height:142});
  expect(floatingSize({style:'ball',pending:{}},true,{width:560,height:380})).toEqual({width:560,height:380});
  expect(fitBounds({x:-2200,y:1200,width:150,height:150},area)).toEqual({x:-1920,y:890,width:150,height:150});
});
