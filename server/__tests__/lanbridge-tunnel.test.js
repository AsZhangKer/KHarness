/**
 * lanbridge 的 HTTP 隧道白名单。
 *
 * 手机要「远程操作电脑上的 KH」，但 KH 的 HTTP 只绑 127.0.0.1，手机在局域网里连不上；
 * 于是所有 REST / SSE 都从那条已配对的 TCP（0.0.0.0:45678）上过。
 *
 * 这条隧道的安全边界只有两件事，都在这份测试里钉住：
 *   ① 路径必须在 /api/ai/ 之下 —— 手机不该借它读别的本地服务（更不能导出数据库）；
 *   ② 方法必须是 GET/POST/PATCH/DELETE —— 挡掉 CONNECT/TRACE 这类拿来做代理的写法。
 *
 * 放宽这两条 = 把整个本机 HTTP 面暴露给同一局域网里的任何手机。
 */
import { describe, it, expect } from 'vitest';

const lb = await import('../utils/lanbridge.js');
const allowed = lb.default?._internal?.tunnelAllowed || lb._internal?.tunnelAllowed;
const METHODS = lb.default?._internal?.TUNNEL_METHODS || lb._internal?.TUNNEL_METHODS;

describe('lanbridge HTTP 隧道白名单', () => {
  it('/api/ai/ 之下放行', () => {
    expect(allowed('/api/ai/chats')).toBe(true);
    expect(allowed('/api/ai/chat')).toBe(true);
    expect(allowed('/api/ai/chat/12/messages')).toBe(true);
    expect(allowed('/api/ai/chats/3/insert')).toBe(true);
  });

  it('别的一律拒绝', () => {
    expect(allowed('/api/settings')).toBe(false);       // 设置里有密钥
    expect(allowed('/api/db/export')).toBe(false);      // 导出库
    expect(allowed('/assets/index.js')).toBe(false);    // 静态资源
    expect(allowed('/')).toBe(false);
    expect(allowed('')).toBe(false);
    expect(allowed(null)).toBe(false);
  });

  it('不许用 // 或 ../ 绕前缀', () => {
    expect(allowed('//api/ai/chats')).toBe(false);
    expect(allowed('api/ai/chats')).toBe(false);        // 相对路径一律不认
    expect(allowed('/api/ai/../../api/settings')).toBe(false); // 不是 /api/ai/ 开头就是 false（前缀判断在前）
  });

  it('方法只认 GET/POST/PATCH/DELETE', () => {
    for (const m of ['GET', 'POST', 'PATCH', 'DELETE']) expect(METHODS.has(m)).toBe(true);
    for (const m of ['CONNECT', 'TRACE', 'PUT', 'HEAD', 'OPTIONS']) expect(METHODS.has(m)).toBe(false);
  });
});
