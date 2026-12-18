import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

describe('1.5.55 定时任务远程支持与快速定位条提示', () => {
  const page = read('client/src/features/scheduled/ScheduledTasksPage.vue');
  const store = read('server/utils/scheduled-store.js');
  const ai = read('server/routes/ai.js');
  const jump = read('client/src/components/chat/JumpRail.vue');

  it('会话选项与工作区选项展示远程连接，并支持选择远程项目中的会话', () => {
    expect(page).toContain('getRemoteHosts');
    expect(page).toContain('remoteHostOf');
    expect(page).toContain('effective_remote_id');
    expect(page).toContain('remote_host_name');
    expect(page).toContain('远程「');
    expect(page).toContain('通过 SSH 远程执行');
    expect(store).toContain('effective_remote_id');
    expect(store).toContain('ai_remote_hosts');
    expect(store).toContain('远程连接不存在');
  });

  it('远程项目/远程会话工作链路：调度传 project_id/chat_id，新建聊天落 remote_id 并兜底项目 remote_id', () => {
    expect(store).toContain('p.remote_id AS project_remote_id');
    expect(store).toContain('proj.remote_id');
    expect(store).toContain('project_remote_id');
    expect(ai).toContain('p.remote_id AS project_remote_id');
    expect(ai).toContain('chatRow?.remote_id || chatRow?.project_remote_id');
    expect(ai).toContain('INSERT INTO ai_chats (user_id, model_row_id, title, project_id, cwd, plan_mode, context_limit, remote_id)');
  });

  it('左侧快速定位条去掉 HTML 原生 title 悬浮提示，但保留右侧自绘提示框', () => {
    expect(jump).not.toContain(':title="t.preview"');
    expect(jump).not.toContain('title="滚轮向上');
    expect(jump).not.toContain('title="滚轮向下');
    expect(jump).toContain('class="peek"');
    expect(jump).toContain('class="peek-q"');
  });
});
