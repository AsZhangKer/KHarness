import { describe, expect, it } from 'vitest';
import { contextFilename, contextMarkdown } from '../src/features/chat/contextDownload';

const ctx = {
  chat: { title: '项目讨论', cwd: 'private-cwd', model: { model_id: 'private-model' }, summary: 'private-summary' },
  redacted: true, exported_at: '2026-12-18T00:00:00Z',
  messages: [{ role: 'assistant', content: '可分享正文', reasoning: 'private-reasoning', steps: [{ type: 'tool', name: 'read_file', args: { path: 'private-path' } }] }],
};

describe('会话下载格式', () => {
  it('分享 Markdown 只输出标题和正文，无路径、模型、摘要、工具参数或推理', () => {
    const out = contextMarkdown(ctx, { shareOnly: true });
    expect(out).toContain('项目讨论');
    expect(out).toContain('## 助手');
    expect(out).toContain('可分享正文');
    expect(out).not.toContain('private-');
    expect(contextMarkdown(ctx)).toContain('private-path');
  });

  it('文件名对 Windows 保留名、路径分隔符和 Unicode 双向控制符做规整', () => {
    expect(contextFilename('COM1.txt', 'json')).toBe('会话.context.json');
    expect(contextFilename('a/b\u202e. ', 'md')).toBe('a_b_.md');
    expect(contextFilename('... ', 'md')).toBe('会话.md');
  });
});
