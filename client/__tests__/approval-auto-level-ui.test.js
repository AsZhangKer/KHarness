import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

describe('自动审批权限等级：独立设置项，不进入审批模式列表', () => {
  const comp = read('client/src/features/settings/management/ApprovalReviewSettings.vue');
  const modes = read('client/src/utils/approval-modes.js');
  const defaults = read('server/data/defaults.js');
  const settings = read('server/routes/settings.js');
  const ai = read('server/routes/ai.js');

  it('审批模式与标签保持原样', () => {
    expect(modes).toContain("export const APPROVAL_MODES = ['default', 'strict', 'auto', 'exempt', 'fullsend'];");
    expect(modes).toContain("default: '默认审批', strict: '严格审批', auto: '自动审批', exempt: '宽松审批', fullsend: '免除审批'");
    expect(modes).not.toContain('严格自动审批');
  });

  it('审批模型下方有四级自动审批权限等级', () => {
    expect(comp).toContain('自动审批权限等级');
    for (const label of ['严格自动审批', '普通自动审批', '宽松自动审批', '自动免除审批']) {
      expect(comp).toContain(label);
    }
    expect(comp).toContain("settings?.approval_auto_level");
    expect(comp).toContain('settingsApi.update({ approval_auto_level: level })');
    expect(comp).toContain('数据库只读查询和终止进程请求也交给审批模型裁决');
  });

  it('服务端独立保存并校验等级，自动审批按等级复用对应模式范围', () => {
    expect(defaults).toMatch(/approval_auto_level:\s*'default'/);
    expect(settings).toMatch(/approval_auto_level:\s*v\s*=>/);
    expect(ai).toContain("const AUTO_APPROVAL_LEVELS = ['strict', 'default', 'exempt', 'fullsend'];");
    expect(ai).toContain('function getAutoApprovalLevel()');
    expect(ai).toContain('const policy = isAuto ? getAutoApprovalLevel() : mode;');
    expect(ai).toContain('isAuto && policy === \'fullsend\'');
    expect(ai).toContain('requestOperationReview');
  });
});
