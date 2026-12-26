import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'module';

const nodeRequire = createRequire(import.meta.url);
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-sched-tool-'));
process.env.KH_DATA_DIR = path.join(T, 'data');
fs.mkdirSync(process.env.KH_DATA_DIR, { recursive: true });
let db; let store; let pid; let modelId; let chatId; let projectId;
let remoteHostId; let remoteProjectId; let remoteChatId;

beforeAll(() => {
  const database = nodeRequire('../database');
  database.initDatabase();
  db = database.db;
  const prov = db.prepare("INSERT INTO ai_providers (name, base_url, api_key) VALUES ('M', 'http://127.0.0.1/v1', 'k')").run();
  modelId = Number(db.prepare("INSERT INTO ai_models (provider_id, model_id, display_name) VALUES (?, 'm', 'Model M')").run(prov.lastInsertRowid).lastInsertRowid);
  projectId = Number(db.prepare("INSERT INTO projects (name, root_path) VALUES ('项目A', ?)").run(T).lastInsertRowid);
  chatId = Number(db.prepare("INSERT INTO ai_chats (user_id, model_row_id, title, project_id, thinking_level) VALUES (1, ?, '项目会话', ?, 'high')").run(modelId, projectId).lastInsertRowid);
  // 远程连接 + 远程项目 + 远程会话
  const hostId = Number(db.prepare("INSERT INTO ai_remote_hosts (name, host, port, username, auth, secret, default_cwd, home) VALUES ('远端机', '203.0.113.5', 2222, 'dev', 'password', 'x', '/srv/app', '/home/dev')").run().lastInsertRowid);
  remoteProjectId = Number(db.prepare("INSERT INTO projects (name, root_path, remote_id) VALUES ('远端项目', '/srv/app', ?)").run(hostId).lastInsertRowid);
  remoteChatId = Number(db.prepare("INSERT INTO ai_chats (user_id, model_row_id, title, project_id, cwd, thinking_level, remote_id) VALUES (1, ?, '远端项目会话', ?, '/srv/app', 'medium', ?)").run(modelId, remoteProjectId, hostId).lastInsertRowid);
  remoteHostId = hostId;
  store = nodeRequire('../utils/scheduled-store');
});

afterAll(() => {
  try { db?.close(); } catch { /* ignore */ }
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 2, retryDelay: 50 }); } catch { /* ignore */ }
});

describe('定时任务存储与 Agent 工具', () => {
  it('新字段：名称、工作区、执行位置、仅一次、RRULE 都能保存并回读', () => {
    const once = store.createTask({
      name: '一次性任务', prompt: '做一件事', schedule_type: 'once', run_date: '2099-01-02', time_of_day: '23:06:30',
      exec_mode: 'new_reuse', project_id: projectId, model_id: modelId, thinking_level: 'low', enabled: true,
    });
    expect(once.error).toBeUndefined();
    expect(once.task.name).toBe('一次性任务');
    expect(once.task.exec_mode).toBe('new_reuse');
    expect(once.task.project_id).toBe(projectId);
    expect(once.task.project_name).toBe('项目A');
    expect(once.task.time_of_day).toBe('23:06:30');
    expect(once.task.next_run_at).toBeGreaterThan(Date.now());

    const rr = store.createTask({
      name: '规则任务', prompt: '按规则跑', schedule_type: 'rrule',
      rrule: 'DTSTART:20990101T090000\nRRULE:FREQ=WEEKLY;BYDAY=MO,WE;COUNT=3',
      exec_mode: 'new_each', model_id: modelId, enabled: true,
    });
    expect(rr.error).toBeUndefined();
    expect(rr.task.rrule).toContain('FREQ=WEEKLY');
    expect(rr.task.next_run_at).toBeGreaterThan(Date.now());

    const badOnce = store.createTask({ prompt: 'x', schedule_type: 'once', run_date: '2020-01-01', time_of_day: '09:00', model_id: modelId, enabled: true });
    expect(badOnce.error).toContain('晚于当前时间');
    const badRule = store.createTask({ prompt: 'x', schedule_type: 'rrule', rrule: 'RRULE:FREQ=DAILY', model_id: modelId, enabled: true });
    expect(badRule.error).toContain('DTSTART');
  });

  it('使用已有会话时忽略模型手动值，沿用该会话模型/强度/工作区', () => {
    const r = store.createTask({
      name: '沿用会话', prompt: '跑', schedule_type: 'daily', time_of_day: '09:00',
      exec_mode: 'existing', target_chat_id: chatId, model_id: 99999, thinking_level: 'low', enabled: true,
    });
    expect(r.error).toBeUndefined();
    expect(r.task.model_id).toBe(modelId);
    expect(r.task.thinking_level).toBe('high');
    expect(r.task.project_id).toBe(projectId);
    expect(r.task.target_chat_title).toBe('项目会话');
  });

  it('远程连接下的项目和会话：会话选项带远程主机信息，可作为执行器与远程工作区', () => {
    const opts = store.chatOptions();
    const rc = opts.find((c) => c.id === remoteChatId);
    expect(rc).toBeTruthy();
    expect(rc.project_name).toBe('远端项目');
    expect(rc.effective_remote_id).toBe(remoteHostId);
    expect(rc.remote_host_name).toBe('远端机');
    expect(rc.remote_host).toBe('203.0.113.5');

    const existing = store.createTask({
      name: '远端会话任务', prompt: '在远端跑', schedule_type: 'daily', time_of_day: '09:00',
      exec_mode: 'existing', target_chat_id: remoteChatId, enabled: true,
    });
    expect(existing.error).toBeUndefined();
    expect(existing.task.remote_id).toBe(remoteHostId);
    expect(existing.task.remote_host_name).toBe('远端机');
    expect(existing.task.remote_host_addr).toBe('203.0.113.5:2222');
    expect(existing.task.project_id).toBe(remoteProjectId);
    expect(existing.task.project_name).toBe('远端项目');

    const remoteWork = store.createTask({
      name: '远程工作区任务', prompt: '在远程项目工作', schedule_type: 'daily', time_of_day: '10:00',
      exec_mode: 'new_each', project_id: remoteProjectId, model_id: modelId, enabled: true,
    });
    expect(remoteWork.error).toBeUndefined();
    expect(remoteWork.task.remote_id).toBe(remoteHostId);
    expect(remoteWork.task.remote_host_name).toBe('远端机');
    expect(remoteWork.task.project_name).toBe('远端项目');
  });

  it('Agent 工具 scheduled_task：create / list / get / update / delete 全链路', () => {
    const tool = (args) => store.execTool(args, { chatId });
    const c = tool({
      action: 'create', name: 'Agent 建的任务', prompt: '每天总结', schedule_type: 'daily', time_of_day: '08:30',
      exec_mode: 'new_reuse', model_id: modelId, thinking_level: 'medium', enabled: true,
    });
    expect(c.error).toBeUndefined();
    const m = /#(\d+)/.exec(c.output);
    expect(m).toBeTruthy();
    const id = Number(m[1]);

    const list = tool({ action: 'list' });
    const parsed = JSON.parse(list.output);
    expect(parsed.tasks.some((x) => x.id === id && x.name === 'Agent 建的任务')).toBe(true);

    const get = JSON.parse(tool({ action: 'get', id }).output);
    expect(get.name).toBe('Agent 建的任务');
    expect(get.schedule_desc).toContain('每天 08:30');

    const upd = tool({ action: 'update', id, enabled: false, time_of_day: '09:15' });
    expect(upd.error).toBeUndefined();
    const after = JSON.parse(tool({ action: 'get', id }).output);
    expect(after.enabled).toBe(false);
    expect(after.time_of_day).toBe('09:15');
    expect(after.next_run_at).toBe(null);

    const del = tool({ action: 'delete', id });
    expect(del.error).toBeUndefined();
    expect(tool({ action: 'get', id }).error).toContain('不存在');
  });

  it('按创建会话授权，不因编辑、运行目标或模型参数转移', () => {
    const a = (args) => store.execTool(args, { chatId });
    const b = (args) => store.execTool(args, { chatId: remoteChatId });
    const created = a({ action: 'create', prompt: 'private task', enabled: false, creator_chat_uuid: null });
    const id = Number(/#(\d+)/.exec(created.output)[1]);
    const uuid = db.prepare('SELECT uuid FROM ai_chats WHERE id = ?').get(chatId).uuid;
    expect(store.readTask(id).creator_chat_uuid).toBe(uuid);
    const edited = store.updateTask(id, { name: 'user updated', exec_mode: 'existing', target_chat_id: remoteChatId });
    expect(edited.task.creator_chat_uuid).toBe(uuid);
    expect(JSON.parse(b({ action: 'list' }).output).tasks.some(t => t.id === id)).toBe(false);
    for (const action of ['get', 'update', 'delete']) expect(b({ action, id }).error).toContain('无权');
    expect(a({ action: 'get', id }).output).toContain('user updated');
    const shared = store.createTask({ prompt: 'shared', enabled: false, model_id: modelId, creator_chat_uuid: uuid }).task;
    expect(shared.creator_chat_uuid).toBeNull();
    expect(b({ action: 'update', id: shared.id, name: 'other editor' }).error).toBeUndefined();
    expect(a({ action: 'get', id: shared.id }).output).toContain('other editor');
    expect(JSON.parse(a({ action: 'options' }).output).models[0]).not.toHaveProperty('api_key');
  });
});
