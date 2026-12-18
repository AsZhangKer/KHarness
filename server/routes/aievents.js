/**
 * 全局事件流：GET /api/ai/events
 *
 * 一轮生成的每一帧都会广播到这里，与「谁发起的」无关。
 * 电脑端订阅它，才能在**手机发起**的一轮里实时看到流式（思考、工具调用、正文、用量），
 * 而不是等落库后靠轮询补 —— 那样流式过程是看不见的，状态也一直「就绪」。
 *
 * 订阅方各自按 payload.from 跳过自己发起的那一轮（自己那条已经有 SSE 了，再来一遍是重复渲染）。
 */
const express = require('express');
const aibroadcast = require('../utils/aibroadcast');

const router = express.Router();

router.get('/', (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(': connected\n\n');
  if (typeof res.flush === 'function') res.flush();

  const unsub = aibroadcast.subscribe((payload) => {
    try {
      res.write('data: ' + JSON.stringify(payload) + '\n\n');
      if (typeof res.flush === 'function') res.flush();
    } catch (e) { /* 连接断了，close 回调会清理 */ }
  });

  // 心跳：代理和手机网络都爱掐「长时间没数据」的连接
  const beat = setInterval(() => {
    try { res.write(': ping\n\n'); } catch (e) { /* ignore */ }
  }, 25000);

  const clean = () => { clearInterval(beat); unsub(); };
  req.on('close', clean);
  req.on('error', clean);
});

module.exports = router;
