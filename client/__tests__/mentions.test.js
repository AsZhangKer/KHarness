import { describe, expect, it } from 'vitest';
import { mentionAt, insertMention, readMentions } from '../src/utils/mentions.js';

describe('@ 引用', () => {
  it('光标移到文件名中间时，选择候选会替换整个旧名字', () => {
    const input = '请读 @src/old-version.test.js 然后继续';
    const token = mentionAt(input, input.indexOf('version') + 3);
    expect(token).toMatchObject({ dir: 'src/', q: 'old-version.test.js' });
    expect(insertMention(input, token, { name: 'new version (最终).test.js' }).text)
      .toBe('请读 @"src/new version (最终).test.js" 然后继续');
  });
  it('中文标点、空格和引号在路径里完整保留，句末标点不会被吃掉', () => {
    const input = '@old.js，继续';
    const next = insertMention(input, mentionAt(input, 4), { name: '版本 2.我的「测试」"原版".txt' });
    expect(readMentions(next.text)[0].value).toBe('版本 2.我的「测试」"原版".txt');
    expect(next.text.endsWith('，继续')).toBe(true);
  });
  it('带空格目录能继续补全子文件', () => {
    const input = '@dir';
    const folder = insertMention(input, mentionAt(input, input.length), { name: 'my dir', dir: true });
    const ctx = mentionAt(folder.text, folder.caret);
    expect(ctx.dir).toBe('my dir/');
    expect(insertMention(folder.text, ctx, { name: 'notes.md' }).text).toBe('@"my dir/notes.md" ');
  });
  it('技能候选插入 @$，同名文件与带 $ 的字面路径仍可引用', () => {
    const input = '请看 @$de';
    const token = mentionAt(input, input.length);
    expect(token).toMatchObject({ skill: true, q: 'de', dir: '' });
    const result = insertMention(input, token, { name: 'demo', skill: true });
    expect(result.text).toBe('请看 @$demo ');
    expect(readMentions(result.text)[0]).toMatchObject({ skill: true, value: '$demo' });
    expect(insertMention('@demo', mentionAt('@demo', 5), { name: 'demo' }).text).toBe('@demo ');
    expect(readMentions('@"$demo"')[0]).toMatchObject({ skill: false, value: '$demo' });
  });
  it('工具名完整保留，包括比旧限制更长的名字，不误识别邮箱', () => {
    const name = 'mcp_example_' + 'long-tool_name'.repeat(25);
    const input = 'a@example.com @tool:old_name';
    expect(mentionAt(input, 6)).toBeNull();
    const result = insertMention(input, mentionAt(input, input.length - 3), { name, tool: true });
    expect(readMentions(result.text).map(x => [x.tool, x.value])).toEqual([[true, `tool:${name}`]]);
  });
});
