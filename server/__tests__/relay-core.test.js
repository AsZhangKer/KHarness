import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'module';

const nodeRequire = createRequire(import.meta.url);
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-relay-core-'));
process.env.KH_DATA_DIR = path.join(T, 'data');
fs.mkdirSync(process.env.KH_DATA_DIR, { recursive: true });
let relay;
let db;

beforeAll(() => {
  const database = nodeRequire('../database');
  database.initDatabase();
  db = database.db;
  relay = nodeRequire('../utils/relay');
});

afterAll(() => {
  try { relay?.shutdown(); } catch { /* ignore */ }
  try { db?.close(); } catch { /* ignore */ }
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 2, retryDelay: 50 }); } catch { /* ignore */ }
});

describe('API 中转核心逻辑', () => {
  it('最大思考等级会把请求里更高的档位压回上限（reasoning_effort / reasoning.effort / thinking.budget_tokens）', () => {
    const p = { reasoning_effort: 'xhigh', reasoning: { effort: 'high' }, thinking: { type: 'enabled', budget_tokens: 99999 } };
    relay.applyThinkingLimit(p, 'medium');
    expect(p.reasoning_effort).toBe('medium');
    expect(p.reasoning.effort).toBe('medium');
    expect(p.thinking.budget_tokens).toBeLessThanOrEqual(65536);
    const low = { reasoning_effort: 'minimal' };
    relay.applyThinkingLimit(low, 'high');
    expect(low.reasoning_effort).toBe('minimal');
    const unlimited = { reasoning_effort: 'xhigh' };
    relay.applyThinkingLimit(unlimited, '');
    expect(unlimited.reasoning_effort).toBe('xhigh');
  });

  it('限流按中转独立计数：超过 RPM 返回 rate_limit_error', () => {
    const route = { relay_id: 9001, rpm: 2, rph: 0, rpd: 0 };
    expect(relay.rateLimitError(route)).toBeNull();
    expect(relay.rateLimitError(route)).toBeNull();
    const err = relay.rateLimitError(route);
    expect(err).toMatchObject({ limit: 'RPM', max: 2, used: 2 });
    relay._internal.rateBuckets.delete(9001);
  });

  it('非透传响应被改写成标准 OpenAI 结构：id 前缀替换、模型名使用映射名、reasoning 转为 reasoning_content', () => {
    const data = {
      id: 'upstream-id', object: 'chat.completion', created: 123, model: 'up-model',
      choices: [{ index: 0, message: { role: 'assistant', content: 'ok', reasoning: 'think' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1, completion_tokens: 2 },
    };
    const out = relay._internal.standardCompletion({ api_style: 'openai' }, data, 'alias-x', 'chatcmpl-khrelay-abc', 999);
    expect(out.id).toBe('chatcmpl-khrelay-abc');
    expect(out.object).toBe('chat.completion');
    expect(out.model).toBe('alias-x');
    expect(out.created).toBe(999);
    expect(out.choices[0].message.content).toBe('ok');
    expect(out.choices[0].message.reasoning_content).toBe('think');
    expect(out.usage.total_tokens == null).toBe(true);
  });

  it('路由闸门：默认关闭、全局端口/Key/CRUD/合并接口都在，且监听不是只绑 localhost', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../routes/relay.js'), 'utf8');
    const util = fs.readFileSync(path.resolve(__dirname, '../utils/relay.js'), 'utf8');
    const defaults = fs.readFileSync(path.resolve(__dirname, '../data/defaults.js'), 'utf8');
    for (const s of ["router.post('/enabled'", "router.post('/port'", "router.post('/api-key'", "router.post('/relays'", "router.put('/relays/:id'", "router.delete('/relays/:id'", "router.post('/relays/merge'"]) {
      expect(src).toContain(s);
    }
    expect(defaults).toContain("relay_enabled: '0'");
    expect(src).toContain('只能合并同一上游提供商的中转');
    expect(util).toContain('srv.listen(port, () =>'); // 不传 host：默认 :: 双栈，同时接收局域网与本机
    expect(util).toContain("pathname === '/v1/models'");
    expect(util).toContain("pathname === '/v1/chat/completions'");
  });
});
