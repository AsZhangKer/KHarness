import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

describe('定时任务 1.5.53 界面接线', () => {
  const page = read('client/src/features/scheduled/ScheduledTasksPage.vue');
  const route = read('server/routes/scheduled.js');
  const store = read('server/utils/scheduled-store.js');
  const scheduler = read('server/utils/scheduler.js');
  const api = read('client/src/api/index.js');

  it('说明文案改为提示词', () => {
    expect(page).toContain('aria-label="提示词"');
    expect(page).toContain('placeholder="说明任务内容和预期结果');
    expect(page).not.toContain('placeholder="说明..."');
    expect(store).toContain('请填写提示词');
  });

  it('重复包含自定义：按周多选星期、按月多选日期', () => {
    expect(page).toContain("{ value: 'custom', label: '自定义（按周/按月）' }");
    expect(page).toContain("{ value: 'weekly', label: '按周（选择星期）' }");
    expect(page).toContain("{ value: 'monthly', label: '按月（选择日期）' }");
    expect(page).toContain('每周执行的星期（可多选）');
    expect(page).toContain('每月执行的日期（可多选）');
    expect(page).toContain('v-for="d in 31"');
    expect(page).toContain('toggleWeekday');
    expect(page).toContain('toggleMonthDay');
  });

  it('时间既可用下拉选，也可直接输入 HH:MM', () => {
    expect(page).toContain('class="k-input mono time-input"');
    expect(page).toContain('aria-label="时间（HH:MM 或 HH:MM:SS）"');
    expect(page).toContain('@blur="normalizeTime"');
    expect(page).toContain(':items="timeItems"');
    expect(page).toContain('时间格式需为 HH:MM');
  });

  it('执行位置为使用已有会话时要求选已有会话，模型与强度变灰并沿用会话', () => {
    expect(page).toContain('执行器会话');
    expect(page).toContain('target_chat_id');
    expect(page).toContain(':disabled="form.exec_mode === \'existing\'"');
    expect(page).toContain('is-disabled');
    expect(page).toContain('scheduledChatOptions');
    expect(api).toContain("scheduledChatOptions: () => http.get('/scheduled/chat-options')");
    expect(route).toContain("router.get('/chat-options'");
    expect(store).toContain('必须选择一个已有会话作为执行器');
    expect(scheduler).toContain('任务未指定执行器会话');
    expect(scheduler).toContain('selectedChat.thinking_level');
  });
});
