import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

describe('1.5.52 标题栏、思考 Markdown 与 API 中转界面接线', () => {
  const winbar = read('client/src/ui/WindowBar.vue');
  const rail = read('client/src/features/chat/ChatRail.vue');
  const settings = read('client/src/features/settings/SettingsPage.vue');
  const defaults = read('server/data/defaults.js');
  const settingsRoute = read('server/routes/settings.js');
  const prefs = read('client/src/stores/prefs.js');
  const msg = read('client/src/features/chat/ChatMessage.vue');
  const shell = read('client/src/layouts/AppShell.vue');
  const router = read('client/src/router/index.js');
  const relayPage = read('client/src/features/relay/RelayPage.vue');

  it('标题栏与左栏品牌不再带 NewUI', () => {
    expect(winbar).not.toContain('NewUI');
    expect(rail).not.toContain('NewUI');
  });

  it('思考内容 Markdown 解析默认开，开关接入服务端设置和界面', () => {
    expect(defaults).toContain("reason_markdown: '1'");
    expect(settingsRoute).toContain('reason_markdown: boolSetting');
    expect(prefs).toContain('reasonMarkdown: true');
    expect(prefs).toContain("reasonMarkdown: 'reason_markdown'");
    expect(settings).toContain('思考内容 Markdown 解析');
    expect(msg).toContain("v-if=\"prefs.reasonMarkdown\"");
    expect(msg).toContain('class="reason-md md"');
    expect(msg).toContain('v-rich-markdown');
  });

  it('关于页有 API 中转总开关卡片；开启后侧栏模型分组出现转运入口', () => {
    expect(defaults).toContain("relay_enabled: '0'");
    expect(settings).toContain('基于 KHarness 的 API 中转');
    expect(settings).toContain('class="row relay-switch-row"');
    expect(settings).toContain('toggleRelay(!relayStore.state.enabled)');
    expect(shell).toContain("if (relayStore.state.enabled) modelItems.push({ to: '/relay', label: '中转'");
    expect(router).toContain("path: '/relay'");
    expect(router).toContain("features/relay/RelayPage.vue");
  });

  it('中转页具备端口 / API Key / 新建编辑删除 / 合并 / 透传 / 限流 / 思考上限 UI', () => {
    for (const text of ['出口端口', 'API Key（全局）', '新建中转', '合并选中', '透传上游', '最大思考等级', 'RPM（每分钟）', 'RPH（每小时）', 'RPD（每天）', '编辑', '删除']) {
      expect(relayPage).toContain(text);
    }
  });
});
