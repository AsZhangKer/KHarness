import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const src = fs.readFileSync(path.resolve(__dirname, '../routes/ai.js'), 'utf8');

describe('消息队列立刻插话（服务端软中断）', () => {
  it('按会话登记插话入口，写入缓冲后软中断当前上游流', () => {
    expect(src).toContain("router.post('/chats/:id/interject'");
    expect(src).toContain('interject: interjectTurn');
    expect(src).toMatch(/const interjectTurn = \(\) => \{[\s\S]*?interjectPending = true;[\s\S]*?softFetch\?\.abort\(\)/);
    expect(src).toContain('AbortSignal.any([controller.signal, soft.signal])');
  });

  it('Agent 与普通对话都能在插话后保留半段正文并继续同一回合', () => {
    expect(src).toMatch(/handoff\.__khInterject = true/);
    expect(src).toMatch(/if \(e && e\.__khInterject\) continue/);
    expect(src).toMatch(/if \(e && e\.__khInterject\) \{ injectPlain\(\); mi--; continue; \}/);
    expect(src).toMatch(/if \(r0\.aborted && r0\.interjected && !controller\.signal\.aborted\)/);
    expect(src).toContain('interjected: interjectPending && !controller.signal.aborted');
    expect(src).toContain('assistantForUpstream');
  });

  it('插话缓冲区与 /insert 共用但不截断合法长消息', () => {
    expect(src).toMatch(/function appendInsertBuffer\(chatId, text, maxChars = INSERT_MAX_CHARS\)/);
    expect(src).toContain('const INTERJECT_MAX_CHARS = 20000;');
    expect(src).toMatch(/appendInsertBuffer\(chatId, req\.body\?\.text, INTERJECT_MAX_CHARS\)/);
  });
});
