import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

describe('1.5.54 定时任务增强、Agent 工具、远程连接入口与 tok/s', () => {
  const page = read('client/src/features/scheduled/ScheduledTasksPage.vue');
  const store = read('server/utils/scheduled-store.js');
  const ai = read('server/routes/ai.js');
  const schemas = read('server/utils/schemas.js');
  const chatPage = read('client/src/features/chat/ChatPage.vue');
  const composer = read('client/src/features/chat/ChatComposer.vue');

  it('定时任务表单具备名称、执行位置、工作区、仅一次、时区与 RRULE', () => {
    for (const s of ['任务名称', '执行位置', '关联工作区', '新建会话并复用', '每次新建会话', '使用已有会话', '仅一次', '自定义规则（RRULE）', '时区', 'exec_mode', 'project_id', 'run_date', 'rrule']) {
      expect(page).toContain(s);
    }
    expect(store).toContain('DTSTART');
    expect(store).toContain('RRULE');
  });

  it('Agent 内置 scheduled_task 工具（增删改查）及参数定义齐全', () => {
    expect(ai).toContain("name: 'scheduled_task'");
    expect(ai).toContain("case 'scheduled_task'");
    expect(schemas).toContain('scheduled_task:');
    expect(store).toContain('function execTool');
    for (const s of ['list', 'get', 'create', 'update', 'delete']) expect(store).toContain(s);
  });

  it('定时任务工具在非免除审批模式下强制审批', () => {
    expect(ai).toContain("if (name === 'scheduled_task')");
    expect(ai).toContain('除「免除审批」模式外都需要你确认');
    const full = ai.indexOf("if (policy === 'fullsend') return");
    const mandatory = ai.indexOf("if (name === 'scheduled_task')");
    expect(mandatory).toBeGreaterThan(full);
  });

  it('主页新建弹窗新增远程连接入口', () => {
    expect(chatPage).toContain("chooseCreate('remote')");
    expect(chatPage).toContain('<strong>远程连接</strong>');
    expect(chatPage).toContain('openHostModal(null)');
  });

  it('输入框上方恢复 tok/s 且不带中文前缀', () => {
    expect(composer).toContain('{{ tokPerSecText }} tok/s');
    expect(composer).toContain('const tokPerSecText');
    expect(composer).not.toContain('生成速度 {{ tokPerSecText }}');
  });
});
