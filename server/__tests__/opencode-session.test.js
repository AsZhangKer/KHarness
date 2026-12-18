/**
 * opencode 的 x-opencode-session 请求头。
 *
 * 上游从 2026-09-05 起强制要求它，缺了直接 400：
 *   {"type":"error","error":{"type":"MissingSessionID","message":"Request is missing
 *    x-opencode-session and cannot be routed efficiently..."}}
 * 它管路由亲和（同一会话固定落到同一后端）与 prompt 缓存命中，所以必须是
 * 「同对话稳定、不同对话互不相同、区别于 trace id」的值。
 *
 * 这里盯住四条：
 *   1 base_url 含 opencode 才加，别的上游一个字节都不多塞；
 *   2 有会话上下文时用传进来的稳定 ID（同 chatId 两次调用必须一模一样）；
 *   3 无会话的单发（测速 / 列表 / 标题）给 oneshot-<随机>，满足"必须存在"即可；
 *   4 三种协议（openai / anthropic / custom）与 /models 列表都要带上。
 */
import { describe, it, expect } from 'vitest';
import protocols from '../utils/protocols.js';

const OC = { base_url: 'https://api.opencode.ai/v1', api_key: 'k', api_style: 'openai' };
const OC_ANTHROPIC = { ...OC, api_style: 'anthropic' };
const DS = { base_url: 'https://api.deepseek.com/v1', api_key: 'k', api_style: 'openai' };

const sessOf = (req) => req.headers['x-opencode-session'];

describe('x-opencode-session', () => {
  it('opencode 上游：无会话上下文时给一次性 ID', () => {
    const s = sessOf(protocols.buildChatRequest(OC, { model: 'm', messages: [] }));
    expect(String(s)).toMatch(/^oneshot-.+/);
  });

  it('opencode 上游：传了 chatId 就用稳定 ID', () => {
    const s = sessOf(protocols.buildChatRequest(OC, { model: 'm', messages: [] }, { sessionId: 'kh-chat-42' }));
    expect(s).toBe('kh-chat-42');
  });

  it('同一个 chatId 反复调用拿到同一个值（重试不许换 ID）', () => {
    const a = sessOf(protocols.buildChatRequest(OC, { model: 'm', messages: [] }, { sessionId: 'kh-chat-7' }));
    const b = sessOf(protocols.buildChatRequest(OC, { model: 'm', messages: [] }, { sessionId: 'kh-chat-7' }));
    expect(a).toBe(b);
  });

  it('不同 chatId 拿到不同值（多会话隔离）', () => {
    const a = sessOf(protocols.buildChatRequest(OC, { model: 'm', messages: [] }, { sessionId: 'kh-chat-1' }));
    const b = sessOf(protocols.buildChatRequest(OC, { model: 'm', messages: [] }, { sessionId: 'kh-chat-2' }));
    expect(a).not.toBe(b);
  });

  it('非 opencode 上游：一个字节都不多塞', () => {
    const req = protocols.buildChatRequest(DS, { model: 'm', messages: [] }, { sessionId: 'kh-chat-1' });
    expect(sessOf(req)).toBeUndefined();
    expect(req.headers.Authorization).toBe('Bearer k');
  });

  it('anthropic 风格也带', () => {
    const req = protocols.buildChatRequest(OC_ANTHROPIC, { model: 'm', messages: [], max_tokens: 16 }, { sessionId: 'kh-chat-9' });
    expect(sessOf(req)).toBe('kh-chat-9');
    expect(req.headers['x-api-key']).toBe('k');
  });

  it('模型列表（/models）也带', () => {
    const s = sessOf(protocols.listRequest(OC));
    expect(String(s)).toMatch(/^oneshot-.+/);
    expect(sessOf(protocols.listRequest(DS))).toBeUndefined();
  });

  it('headers 没被就地改写（每次返回新对象）', () => {
    const base = { 'Content-Type': 'application/json', Authorization: 'Bearer k' };
    const out = protocols._internal.withOpencodeSession(OC, base, { sessionId: 'kh-chat-3' });
    expect(out['x-opencode-session']).toBe('kh-chat-3');
    expect(base['x-opencode-session']).toBeUndefined();
    expect(out.Authorization).toBe('Bearer k');
  });

  it('识别规则：base_url 含 opencode 才算', () => {
    const is = protocols._internal.isOpencodeProvider;
    expect(is({ base_url: 'https://api.opencode.ai/v1' })).toBe(true);
    expect(is({ base_url: 'https://opencode.ai/zen/v1' })).toBe(true);
    expect(is({ base_url: 'https://api.anthropic.com' })).toBe(false);
    expect(is({ base_url: '' })).toBe(false);
    expect(is(null)).toBe(false);
  });
});