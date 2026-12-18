import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const read = p => fs.readFileSync(path.resolve(__dirname, p), 'utf8');
const bar = read('../../client/src/ui/WindowBar.vue');
const main = read('../../desktop/main.js');

describe('关闭主窗口时继续在托盘工作', () => {
  it('顶栏与菜单关闭不弹中断确认，和 Ctrl+W 都走主进程 close', () => {
    expect(bar).toContain("act('close')");
    expect(bar).not.toContain('还有会话回答中，是否确认关闭');
    expect(main).toMatch(/if \(k === 'w'\) \{[^}]+win\.close\(\)/);
    expect(main).toMatch(/act === 'close'\) w\.close\(\)/);
  });
  it('原生关闭拦在主窗；真正退出不会被收进托盘', () => {
    expect(main).toContain("win.on('close', (event) => { if (!stopRequested) tray.hide(event); });");
    expect(main).toMatch(/before-quit[\s\S]+stopRequested = true;[\s\S]+stopOwnedServer/);
  });
});
