import { describe, expect, it } from 'vitest';
import { mentionAt, insertMention, readMentions, formatRoundSelection, sessionMention } from '../src/utils/mentions.js';
import { messageRoundIndexes, intersectRounds } from '../src/utils/round-selection.js';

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
    expect(insertMention('@demo', mentionAt('@demo', 5), { name: 'demo' }).text).toBe('@"demo" ');
    expect(readMentions('@"$demo"')[0]).toMatchObject({ skill: false, value: '$demo' });
  });
  it('只着色完整引用，UTF-16 范围与原文一致', () => {
    const input = '😀 @ @$ @tool: @"未闭合\n＠不是引用 @src/ @tool:read_file @$demo @"文件 名.md"';
    expect(readMentions(input).map(m => input.slice(m.start, m.end)))
      .toEqual(['@src/', '@tool:read_file', '@$demo', '@"文件 名.md"']);
  });
  it('没有选中候选的普通 @ 文本不成为引用', () => {
    const text = '请看 @这个不是会话 后面的描述 @session:不存在';
    expect(mentionAt(text, text.indexOf('不是') + 2).q).toBe('这个不是会话');
    expect(readMentions(text)).toEqual([]);
  });
  it('通过 UUID 插入会话并保留可读标题，不抢占目录、技能或工具语法', () => {
    const uuid = 'aabbccdd-1111-4222-8333-445566778899';
    const initial = '引用 @session:同名';
    const ctx = mentionAt(initial, initial.length);
    expect(ctx).toMatchObject({ sessionOnly: true, q: '同名' });
    const result = insertMention(initial, ctx, { name: '同名 [修订] 100%', project: '测试项目', session: uuid });
    expect(readMentions(result.text)).toMatchObject([{ session: uuid, value: '测试项目/同名 [修订] 100%' }]);
    const projectQuery = '@测试项目/同';
    expect(mentionAt(projectQuery, projectQuery.length)).toMatchObject({ dir: '测试项目/', sessionQuery: '测试项目/同' });
    expect(mentionAt(result.text, result.caret - 4)).toBeNull();
    expect(readMentions(`@"文件 @[会话](kh-session:${uuid})"`)[0].session).toBeUndefined();
  });
  it('同一草稿可连续选两个文件、两个技能、两个会话，且不改正文', () => {
    const u = 'aabbccdd-1111-4222-8333-445566778899';
    const v = 'aabbccdd-1111-4222-8333-445566778898';
    let draft = '比较：';
    for (const [query, item] of [
      ['@doc', { name: '说明 文档.md' }], ['@Make', { name: 'Makefile' }],
      ['@$re', { name: 'review', skill: true }], ['@$de', { name: 'demo', skill: true }],
      ['@session:一', { name: '一', session: u }], ['@session:二', { name: '二', session: v }],
    ]) {
      const input = draft + query + '，正文别改';
      draft = insertMention(input, mentionAt(input, draft.length + query.length), item).text.replace(/，正文别改$/, ' ');
    }
    const parts = readMentions(draft);
    expect(parts.map(x => x.value)).toEqual(['说明 文档.md', 'Makefile', '$review', '$demo', '一', '二']);
    const adjacent = '比较：' + parts.map(x => draft.slice(x.start, x.end)).join('') + '，正文别改';
    expect(readMentions(adjacent).map(x => x.value)).toEqual(parts.map(x => x.value));
    expect(readMentions('@src/Makefile')[0].value).toBe('src/Makefile');
  });
  it('会话引用后缀可带 :latest 或非正整数，范围覆盖后缀且不吞正整数', () => {
    const uuid = 'aabbccdd-1111-4222-8333-445566778899';
    for (const suffix of [':latest', ':0', ':00', ':-0', ':-1', ':-12', ':-2~-10', ':-10~-2', ':latest~-2', ':-1,-3,-10', ':latest,-3']) {
      const text = `请看 @ [Desktop/1](kh-session:${uuid})${suffix} 继续`;
      const [m] = readMentions(text);
      expect(m).toMatchObject({ session: uuid, value: 'Desktop/1', sessionParam: suffix.slice(1) });
      expect(text.slice(m.start, m.end)).toBe(`@ [Desktop/1](kh-session:${uuid})${suffix}`);
    }
    const spaced = `@[Desktop/1](kh-session:${uuid}) :latest 继续`;
    expect(readMentions(spaced)[0]).toMatchObject({ session: uuid, sessionParam: 'latest' });
    const positive = `@[Desktop/1](kh-session:${uuid}):1 继续`;
    const [p] = readMentions(positive);
    expect(p.sessionParam).toBe('');
    expect(positive.slice(p.start, p.end)).toBe(`@[Desktop/1](kh-session:${uuid})`);
  });
  it('多选轮次生成连续 ~ 或离散 , 后缀，并按从新到旧映射消息轮次', () => {
    expect(formatRoundSelection([2, 3, 4, 5, 6, 7, 8, 9, 10])).toBe('-2~-10');
    expect(formatRoundSelection([10, 3, 1, 3])).toBe('-1,-3,-10');
    expect(formatRoundSelection([0, 1, 2])).toBe('latest~-2');
    expect(formatRoundSelection([0, 2])).toBe('latest,-2');
    expect(formatRoundSelection([0])).toBe('latest');
    expect(formatRoundSelection([])).toBe('');
    const uuid = 'aabbccdd-1111-4222-8333-445566778899';
    expect(sessionMention('会话', uuid, '项目', '-2~-10'))
      .toBe(`@[项目/会话](kh-session:${uuid}):-2~-10`);
    const msgs = [
      { role: 'user', content: '问题1' }, { role: 'assistant', content: '回答1' },
      { role: 'user', content: '问题2' }, { role: 'assistant', content: '回答2 [[img:cache]]' },
      { role: 'user', content: '问题3' }, { role: 'assistant', content: '回答3' },
    ];
    expect(messageRoundIndexes(msgs)).toEqual([2, 2, 1, 1, 0, 0]);
    expect(messageRoundIndexes([
      { role: 'user', content: '临时消息', speaker: 'subagent' }, ...msgs,
    ])).toEqual([null, 2, 2, 1, 1, 0, 0]);
    expect(messageRoundIndexes([{ role: 'assistant', content: '只有回答' }])).toEqual([null]);
  });
  it('拖动框选按消息矩形相交命中轮次，边界相切不算', () => {
    const rects = [
      { round: 0, left: 10, top: 10, right: 100, bottom: 50 },
      { round: 1, left: 10, top: 60, right: 100, bottom: 100 },
      { round: 2, left: 10, top: 110, right: 100, bottom: 150 },
    ];
    expect(intersectRounds(rects, { left: 5, top: 5, right: 20, bottom: 70 })).toEqual([0, 1]);
    expect(intersectRounds(rects, { left: 100, top: 0, right: 200, bottom: 200 })).toEqual([]);
    expect(intersectRounds(rects, { left: 10, top: 50, right: 100, bottom: 60 })).toEqual([]);
    expect(intersectRounds(rects, { left: 10, top: 49, right: 100, bottom: 61 })).toEqual([0, 1]);
    expect(intersectRounds(rects, { left: 15, top: 120, right: 30, bottom: 130 })).toEqual([2]);
    expect(intersectRounds([], { left: 0, top: 0, right: 10, bottom: 10 })).toEqual([]);
  });
  it('工具名完整保留，包括比旧限制更长的名字，不误识别邮箱', () => {
    const name = 'mcp_example_' + 'long-tool_name'.repeat(25);
    const input = 'a@example.com @tool:old_name';
    expect(mentionAt(input, 6)).toBeNull();
    const result = insertMention(input, mentionAt(input, input.length - 3), { name, tool: true });
    expect(readMentions(result.text).map(x => [x.tool, x.value])).toEqual([[true, `tool:${name}`]]);
  });
});
