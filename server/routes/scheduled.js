const express = require('express');
const { db } = require('../database');
const { ok, fail, wrap } = require('../utils/respond');
const scheduler = require('../utils/scheduler');
const store = require('../utils/scheduled-store');

const router = express.Router();

// 关闭新聊天时可选的执行器会话（项目会话与自由会话都列出，带模型信息）
router.get('/chat-options', wrap((req, res) => {
  ok(res, { chats: store.chatOptions() });
}));

router.get('/tasks', wrap((req, res) => {
  ok(res, { tasks: store.listTasks(), running: scheduler.listRunning(), now: Date.now() });
}));

router.post('/tasks', wrap((req, res) => {
  const r = store.createTask(req.body);
  if (r.error) return fail(res, 400, r.error);
  ok(res, { task: r.task }, '定时任务已创建');
}));

router.put('/tasks/:id', wrap((req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return fail(res, 400, '无效的任务ID');
  const r = store.updateTask(id, req.body);
  if (r.error) return fail(res, r.status || 400, r.error);
  ok(res, { task: r.task }, '定时任务已保存');
}));

router.delete('/tasks/:id', wrap((req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return fail(res, 400, '无效的任务ID');
  if (scheduler.isRunning(id)) return fail(res, 409, '任务正在运行，请稍后再删除');
  const r = store.deleteTask(id);
  if (r.error) return fail(res, r.status || 400, r.error);
  ok(res, { id }, '定时任务已删除');
}));

router.post('/tasks/:id/run', wrap(async (req, res) => {
  const id = Number(req.params.id);
  const task = Number.isInteger(id) ? db.prepare('SELECT id FROM scheduled_tasks WHERE id = ?').get(id) : null;
  if (!task) return fail(res, 404, '定时任务不存在');
  const result = await scheduler.runTask(id, { source: 'manual' });
  if (!result.ok && result.error === '任务正在运行中') return fail(res, 409, result.error);
  ok(res, { ...result, task: store.readTask(id) }, result.ok ? '任务已运行' : `任务运行失败：${result.error || ''}`);
}));

module.exports = router;
