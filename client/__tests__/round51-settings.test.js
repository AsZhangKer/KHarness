import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

describe('设置改版：常规卡片、实验室、连点版本号开启调试', () => {
  const settings = read('client/src/features/settings/SettingsPage.vue');
  const settingsRoute = read('server/routes/settings.js');
  const debugRoute = read('server/routes/debug.js');
  const computerRoute = read('server/routes/computer.js');

  it('实验室已启用；Agent 有 Computer Use，聊天有图片大小控制', () => {
    expect(settings).toContain('const SHOW_LAB = true');
    expect(settings).toContain('...(SHOW_LAB ? [{ id: \'lab\', label: \'实验室\' }] : [])');
    expect(settings).toContain('v-if="SHOW_LAB && (tab === \'lab\' || searching)"');
    expect(settings).toMatch(/data-tab="agent" class="card cu-card"/);
    expect(settings).toMatch(/data-tab="chat" class="card">\s*<h3>图片大小控制<\/h3>/);
  });

  it('工具结果裁剪只在实验室，终末地不再出现为实验开关', () => {
    const lab = settings.match(/data-tab="lab"[\s\S]*?<\/section>/)?.[0];
    expect(lab).toContain('prefs.roundFold');
    expect(settings.match(/:checked="prefs\.roundFold"/g)).toHaveLength(1);
    expect(settings).not.toContain('endfieldTheme');
  });

  it('调试默认隐藏；版本号连点五次且相邻间隔不超过 1 秒才解锁', () => {
    expect(settings).toContain('@click="onVersionClick"');
    expect(settings).toContain('if (now - lastVersionClick > 1000) versionClicks = 0;');
    expect(settings).toContain('if (versionClicks < 5) return;');
    expect(settings).toContain('settingsApi.debugUnlock()');
    expect(settingsRoute).toContain("router.post('/debug/unlock'");
    expect(debugRoute).toContain('if (debugSession.isUnlocked()) return next();');
    expect(debugRoute).not.toContain('if (build.isDev()) return next();');
  });

  it('Computer Use「全部开放」不再置待确认弹窗标记', () => {
    expect(computerRoute).toContain('st.open_pending_ack = false;');
    expect(computerRoute).not.toMatch(/if \(on\) cuse\.setSetting\('computer_open_pending_ack', '1'\)/);
    expect(settings).not.toContain('cuAckOpen');
  });
});
