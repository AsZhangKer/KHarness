/**
 * 「模型只描述操作、没调用工具」的自动追问已移除：
 * 不再输出 `[模型] 这一轮只描述了操作、没有真正发起工具调用，已提醒它动手…`
 * 提示，也不再为这件事多发一轮上游请求。
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '../..');
const src = fs.readFileSync(path.join(ROOT, 'server/routes/ai.js'), 'utf8');

describe('移除「只描述操作」自动追问', () => {
  it('不再包含动作意图识别与追问状态', () => {
    expect(src).not.toContain('ACTION_INTENT_RX');
    expect(src).not.toContain('hasActionIntent');
    expect(src).not.toContain('toolNudgedOnce');
  });

  it('不再发送给用户看的那条 note，也不再追加逼它动手的消息', () => {
    expect(src).not.toContain('这一轮只描述了操作、没有真正发起工具调用');
    expect(src).not.toContain('已提醒它动手');
    expect(src).not.toContain('模型只描述了操作没有发起调用');
    expect(src).not.toContain('你刚才只说明了打算怎么做');
  });

  it('没有工具调用时仍然按当前正文正常收尾（保留思考空转的自愈分支）', () => {
    const at = src.indexOf('还一次工具都没调过');
    expect(src).toContain('if (calls.length === 0) {');
    expect(src).toContain('let nudgedOnce = false;');
    expect(src).toContain('本轮只输出了思考没有正文');
    expect(src).toContain("return { reply: allText, steps, used: row, usage: usageAcc.rounds ? usageAcc : null, genMs: genMsSum };");
    expect(at === -1 || src.includes('calls.length === 0')).toBe(true);
  });
});
