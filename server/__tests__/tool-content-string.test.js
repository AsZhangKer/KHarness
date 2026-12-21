// 工具消息的 content 在 OpenAI 兼容线路上必须是字符串。
//
// 起因（2026-11-30 线上报错）：
//   HTTP 422 {"param":"messages.696.tool.content.str",
//             "message":"Input should be a valid string"}
// 截图类工具的回喂结果会在历史装配里变成 content 数组（text + image_url）。官方 OpenAI 收，
// 但一堆兼容网关（pydantic 校验）只收字符串，于是「只有带截图的工具结果才会炸」。
// 修法是把投影下沉到适配器（buildChatRequest 是全仓唯一上游出口），见
// protocols.projectToolContentForStringWire。

import { describe, expect, it } from 'vitest';
import protocols from '../utils/protocols.js';

const IMG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const provider = (api_style) => ({ api_style, base_url: 'https://example.test/v1', api_key: 'k' });

function msgsWithShot() {
  return [
    { role: 'user', content: '截个图' },
    { role: 'assistant', content: '', tool_calls: [
      { id: 'c1', type: 'function', function: { name: 'screenshot', arguments: '{}' } },
      { id: 'c2', type: 'function', function: { name: 'read_file', arguments: '{}' } },
    ] },
    {
      role: 'tool',
      tool_call_id: 'c1',
      content: [
        { type: 'text', text: '已截图 1920x1080' },
        { type: 'image_url', image_url: { url: IMG } },
      ],
    },
    { role: 'tool', tool_call_id: 'c2', content: '普通文本结果' },
  ];
}

describe('tool 消息 content 的线路投影', () => {
  it('openai 兼容：回执仍是字符串，图移到整批回执之后的多模态消息里', () => {
    const messages = msgsWithShot();
    const req = protocols.buildChatRequest(provider('openai'), { model: 'm', messages, stream: true });
    expect(req.body.messages.map(m => m.role)).toEqual(['user', 'assistant', 'tool', 'tool', 'user']);
    const [, , tool, second, attachment] = req.body.messages;
    expect(tool.content).toContain('已截图');
    expect(tool.content).toContain('附件');
    expect(JSON.stringify(tool)).not.toContain(IMG);
    expect(second.content).toBe('普通文本结果');
    expect(attachment.content[0].text).toContain('c1');
    expect(attachment.content[1]).toEqual({ type: 'image_url', image_url: { url: IMG } });
    expect(messages).toHaveLength(4);
    expect(messages[2].content[1].image_url.url).toBe(IMG);
  });

  it('custom：附件进入 messages，但不改变 prompt 或重复序列化图片', () => {
    const custom = { ...provider('custom'), custom: { body: { messages: '{{messages}}', prompt: '{{prompt}}' } } };
    const req = protocols.buildChatRequest(custom, { model: 'm', messages: msgsWithShot(), stream: true });
    expect(req.body.prompt).toBe('截个图');
    expect(req.body.messages.filter(m => m.role === 'tool').every(m => typeof m.content === 'string')).toBe(true);
    expect(req.body.messages.at(-1).content[1].image_url.url).toBe(IMG);
  });

  it('openai 兼容：本来就是字符串的 tool 结果原样不动（含空串）', () => {
    // 给它们配上一个带 tool_calls 的 assistant：否则这两条是「孤儿 tool 消息」，
    // 会被配对修复降级成 user 消息（那是另一条用例的事）
    const req = protocols.buildChatRequest(provider('openai'), {
      model: 'm',
      messages: [
        { role: 'assistant', content: '', tool_calls: [
          { id: 'c9', type: 'function', function: { name: 'a', arguments: '{}' } },
          { id: 'c10', type: 'function', function: { name: 'b', arguments: '{}' } },
        ] },
        { role: 'tool', tool_call_id: 'c9', content: '普通文本结果' },
        { role: 'tool', tool_call_id: 'c10', content: '' },
      ],
      stream: true,
    });
    expect(req.body.messages[1].content).toBe('普通文本结果');
    expect(req.body.messages[2].content).toBe('');
  });

  it('user 消息里的多模态数组不受影响（截图贴在用户消息上是合法形态）', () => {
    const req = protocols.buildChatRequest(provider('openai'), {
      model: 'm',
      messages: [{ role: 'user', content: [{ type: 'text', text: '看这张' }, { type: 'image_url', image_url: { url: IMG } }] }],
      stream: true,
    });
    expect(Array.isArray(req.body.messages[0].content)).toBe(true);
  });

  it('anthropic：tool 结果仍然是块数组（那边 tool_result 支持图文）', () => {
    const req = protocols.buildChatRequest(provider('anthropic'), { model: 'm', messages: msgsWithShot(), stream: true });
    const flat = JSON.stringify(req.body.messages);
    expect(flat).toContain('tool_result');
    expect(flat).toContain('image');
  });
});

// 源码守卫：压缩摘要流被中断时**必须抛出去**，不能把半截摘要当结果返回。
// 2026-11-30 踩过：改成 return stripThinking(acc) 之后，用户点「取消压缩」，
// 上层拿到的是「非空摘要」，于是把写了一半的摘要写进 ai_chats.summary 并归档历史 ——
// 取消的语义应该是「什么都没变」。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

describe('压缩摘要：取消不得落库', () => {
  it('callSummary 的 Abort 分支只有 throw，没有 return 半截文本', () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const src = fs.readFileSync(path.join(here, '..', 'routes', 'ai.js'), 'utf8');
    const i = src.indexOf('取消 / 停止：**必须抛出去**');
    expect(i, '找不到那段注释（被改写时请同步本测试）').toBeGreaterThan(0);
    // 只看注释块之后的真实代码：注释里就引用了那句错误写法，不能连注释一起断言
    const codeStart = src.indexOf('*/', i) + 2;
    const block = src.slice(codeStart, codeStart + 300);
    expect(block).toMatch(/throw e;/);
    expect(block).not.toMatch(/return stripThinking/);
  });
});

// 工具调用配对修复：assistant.tool_calls 必须紧跟对应的 tool 消息，否则上游每轮 400
// （2026-12-01 线上：An assistant message with 'tool_calls' must be followed by tool messages…）
describe('工具调用配对修复', () => {
  const openai = { api_style: 'openai', base_url: 'https://x/v1', api_key: 'k' };

  it('缺少 tool 回执时补一条占位 tool 消息，顺序在 assistant 之后', () => {
    const messages = [
      { role: 'user', content: '跑两个命令' },
      { role: 'assistant', content: '', tool_calls: [
        { id: 'a1', type: 'function', function: { name: 'run_command', arguments: '{}' } },
        { id: 'a2', type: 'function', function: { name: 'read_file', arguments: '{}' } },
      ] },
      { role: 'tool', tool_call_id: 'a1', content: '结果1' },
      { role: 'user', content: '[工具 read_file 返回]\n结果2' },
    ];
    const req = protocols.buildChatRequest(openai, { model: 'm', messages, stream: true });
    const seq = req.body.messages.map((m) => `${m.role}${m.tool_call_id ? `(${m.tool_call_id})` : ''}`);
    expect(seq).toEqual(['user', 'assistant', 'tool(a1)', 'tool(a2)', 'user']);
    expect(req.body.messages[3].content).toMatch(/没有留下结果/);
  });

  it('孤儿 tool 消息降级成 user，内容一个字不丢', () => {
    const messages = [
      { role: 'user', content: 'x' },
      { role: 'tool', tool_call_id: 'zz', content: '无主结果' },
    ];
    const req = protocols.buildChatRequest(openai, { model: 'm', messages, stream: true });
    expect(req.body.messages.map((m) => m.role)).toEqual(['user', 'user']);
    expect(req.body.messages[1].content).toContain('无主结果');
  });

  it('本来就配对的历史原样通过（不该被改写）', () => {
    const messages = [
      { role: 'user', content: 'q' },
      { role: 'assistant', content: '', tool_calls: [{ id: 'b1', type: 'function', function: { name: 'grep', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'b1', content: '命中 3 处' },
      { role: 'assistant', content: '答' },
    ];
    const req = protocols.buildChatRequest(openai, { model: 'm', messages, stream: true });
    expect(req.body.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant']);
    expect(req.body.messages[2].content).toBe('命中 3 处');
  });
});
