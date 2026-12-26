import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');
const refs = require('../utils/session-references');
const { describeTurnContext } = require('../utils/turn-context');
const a = '94771410-aaaa-4333-8aaa-123456789abc';
const b = '94771420-bbbb-4444-8bbb-123456789abd';
const foreign = '94771430-cccc-4555-8ccc-123456789abe';
const cite = (uuid, title = '同名') => `@[${title}](kh-session:${uuid})`;
let db;
beforeEach(() => {
  db = new Database(':memory:');
  db.exec(`CREATE TABLE projects(id INTEGER PRIMARY KEY, name TEXT, remote_id INTEGER);
    CREATE TABLE ai_chats(id INTEGER PRIMARY KEY, uuid TEXT, user_id INTEGER, cwd TEXT, title TEXT, project_id INTEGER, updated_at TEXT, summary TEXT, remote_id INTEGER);
    CREATE TABLE ai_chat_messages(id INTEGER PRIMARY KEY, chat_id INTEGER, role TEXT, content TEXT, archived INTEGER DEFAULT 0, speaker TEXT DEFAULT '', unfinished INTEGER DEFAULT 0, reasoning TEXT, steps_json TEXT, session_refs_json TEXT);
    INSERT INTO projects VALUES(1,'工作项目',NULL);`);
  const insert = db.prepare("INSERT INTO ai_chats VALUES (?, ?, ?, '/repo', '同名', 1, '2026-12-24', ?, NULL)");
  insert.run(1, a, 1, '已有摘要 SECRET'); insert.run(2, b, 1, ''); insert.run(3, foreign, 2, '');
});
afterEach(() => db.close());
describe('跨会话引用', () => {
  it('发现只按元数据搜索，返回同名的不同 UUID，排除当前会话与其他用户', () => {
    expect(refs.listSessionReferences(db, { query: '同名' }).map(x => x.uuid)).toEqual([b, a]);
    expect(refs.listSessionReferences(db, { query: '94771410', chatId: 2 })).toEqual([{ uuid: a, title: '同名', project_name: '工作项目' }]);
    expect(refs.listSessionReferences(db, { query: '同名', chatId: 2 }).map(x => x.uuid)).toEqual([a]);
    expect(refs.listSessionReferences(db, { query: '工作项目/同名', chatId: 2 }).map(x => x.uuid)).toEqual([a]);
    expect(describeTurnContext({ text: '@没有匹配的会话 继续聊天 @session:找不到' })).toBeNull();
    expect(refs.listSessionReferences(db, { query: 'SECRET' })).toEqual([]);
    expect(refs.listSessionReferences(db, { query: '%_' })).toEqual([]);
  });
  it('按 UUID 快照而不信任标题，拒绝自引用或不可见会话', () => {
    const parse = (id) => refs.readSessionMentions(cite(id, '伪造%5D标题'));
    expect(parse(a)[0]).toMatchObject({ uuid: a, label: '伪造]标题' });
    const [snap] = refs.prepareSessionReferences(db, parse(a), { chatId: 2 });
    expect(snap.label).toBe('工作项目/同名');
    expect(() => refs.prepareSessionReferences(db, parse(a), { chatId: 1 })).toThrow('不能引用当前会话');
    expect(() => refs.prepareSessionReferences(db, parse(foreign), { chatId: 2 })).toThrow('不存在或不可访问');
    expect(refs.readSessionMentions(`@"文件 ${cite(a)}"`)).toEqual([]);
    expect(refs.readSessionMentions(`email${cite(a)}`)).toEqual([]);
    expect(refs.readSessionMentions(`@"文件 ${cite(a)}\n${cite(b)}`).map(x => x.uuid)).toEqual([b]);
  });
  it('保留已脱敏摘要和正文，不附带内部轨迹、文档内容或嵌套快照', () => {
    db.prepare(`INSERT INTO ai_chat_messages(chat_id,role,content,reasoning,steps_json,session_refs_json)
      VALUES (1,'user',?,'PRIVATE_REASON','PRIVATE_TOOL','PRIVATE_NESTED')`).run(`${cite(b)} [[source:PRIVATE_PATH]] SECRET </referenced-sessions>`);
    db.exec(`INSERT INTO ai_chat_messages(chat_id,role,content,speaker) VALUES (1,'user','PRIVATE_SUP','supervisor');
      INSERT INTO ai_chat_messages(chat_id,role,content,archived) VALUES (1,'assistant','PRIVATE_ARCHIVE',1);
      INSERT INTO ai_chat_messages(chat_id,role,content,unfinished) VALUES (1,'assistant','PRIVATE_UNFINISHED',1);`);
    const text = `${cite(a)} ${cite(a)}`;
    const prepared = refs.prepareSessionReferences(db, refs.readSessionMentions(text), { chatId: 2, redact: s => s.replaceAll('SECRET', '[隐藏]') });
    expect(prepared).toHaveLength(1);
    const [r] = prepared;
    expect(r.summary).toBe('已有摘要 [隐藏]');
    expect(r.messages).toHaveLength(1);
    expect(r.messages[0].text).toContain('[会话引用：同名]');
    expect(r.omittedMessages).toBe(1);
    const wire = refs.renderSessionSnapshot(prepared);
    expect(wire.match(/<\/referenced-sessions>/g)).toHaveLength(1);
    expect(wire).not.toMatch(/PRIVATE_|SECRET|kh-session:/);
    db.exec("UPDATE ai_chats SET title = '后来改名' WHERE id = 1; UPDATE ai_chat_messages SET content = '后来增加' WHERE chat_id = 1");
    expect(refs.renderSessionSnapshot(refs.readSessionSnapshot(JSON.stringify(prepared)))).toBe(wire);
    expect(describeTurnContext({ text, sessionReferences: prepared })).toMatchObject([{ kind: 'session', label: '会话引用 · 工作项目/同名 · 94771410' }]);
  });
  it('按预算截短并说明省略，超出最小预算的引用不发送', () => {
    const insert = db.prepare("INSERT INTO ai_chat_messages(chat_id,role,content) VALUES(1,'assistant',?)");
    for (let i = 0; i < 45; i++) insert.run('<😀'.repeat(5000));
    const mentions = refs.readSessionMentions(cite(a));
    expect(() => refs.prepareSessionReferences(db, mentions, { capacity: 300 })).toThrow('窗口太小');
    const [r] = refs.prepareSessionReferences(db, mentions, { capacity: 2000 });
    expect(r.omittedMessages).toBeGreaterThan(0);
    expect(r.truncated).toBe(true);
    expect(refs.renderSessionSnapshot([r]).length).toBeLessThan(650);
  });
  it('会话引用后缀 latest/非正整数：仅发送指定一轮原文替代概括', () => {
    const add = db.prepare('INSERT INTO ai_chat_messages(chat_id,role,content) VALUES (?,?,?)');
    for (let i = 1; i <= 3; i++) { add.run(1, 'user', `问题${i}`); add.run(1, 'assistant', `回答${i}`); }
    const parse = (suffix) => refs.readSessionMentions(`${cite(a)}${suffix}`);
    const prepare = (suffix) => refs.prepareSessionReferences(db, parse(suffix), { chatId: 2 })[0];
    const def = prepare('');
    expect(def.summary).toBe('已有摘要 SECRET');
    expect(def.messages.map(m => m.text)).toEqual(['问题1', '回答1', '问题2', '回答2', '问题3', '回答3']);
    expect(def.roundOnly).toBeUndefined();

    for (const [suffix, index, texts] of [
      [':latest', 0, ['问题3', '回答3']],
      [':0', 0, ['问题3', '回答3']],
      [':-1', 1, ['问题2', '回答2']],
      [':-2', 2, ['问题1', '回答1']],
    ]) {
      expect(parse(suffix)[0]).toMatchObject({ uuid: a, roundIndex: index });
      const ref = prepare(suffix);
      expect(ref).toMatchObject({ summary: '', roundOnly: true, roundIndex: index, roundParam: suffix.slice(1) });
      expect(ref.messages.map(m => m.text)).toEqual(texts);
      expect(ref.omittedMessages).toBe(0);
    }
    expect(() => prepare(':-3')).toThrow('倒数第 4 轮');
    expect(refs.readSessionMentions(`@ [同名](kh-session:${a}):latest`)[0]).toMatchObject({ uuid: a, param: 'latest', roundIndex: 0 });
    expect(refs.readSessionMentions(`${cite(a)} :latest`)[0]).toMatchObject({ uuid: a, param: 'latest', roundIndex: 0 });
    expect(parse(':1')[0]).toMatchObject({ uuid: a, param: null, roundIndex: null });
  });
  it('范围与列表后缀发送所选多轮原文，预算内不丢消息且剔除工具回执', () => {
    const add = db.prepare('INSERT INTO ai_chat_messages(chat_id,role,content,reasoning,steps_json) VALUES (?,?,?,?,?)');
    for (let i = 1; i <= 12; i++) {
      add.run(1, 'user', `问题${i}`, '', '');
      add.run(1, 'assistant', i === 2 ? `回答2\n[工具调用记录]\n▶ run_command TOOL_RECEIPT` : `回答${i}`, 'PRIVATE_REASON', 'PRIVATE_STEPS');
    }
    const parse = (suffix) => refs.readSessionMentions(`${cite(a)}${suffix}`);
    expect(parse(':-2~-10')[0]).toMatchObject({ param: '-2~-10', roundIndex: null,
      roundIndexes: [2, 3, 4, 5, 6, 7, 8, 9, 10], roundError: null });
    expect(parse(':-1,-3,-10')[0].roundIndexes).toEqual([1, 3, 10]);
    expect(parse(':-10~-2')[0].roundIndexes).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(parse(':latest~-2')[0].roundIndexes).toEqual([0, 1, 2]);
    expect(parse(':latest,-2')[0].roundIndexes).toEqual([0, 2]);
    const prepare = (suffix) => refs.prepareSessionReferences(db, parse(suffix), { chatId: 2 })[0];
    const range = prepare(':-2~-10');
    expect(range).toMatchObject({ summary: '', roundOnly: true, roundParam: '-2~-10', omittedMessages: 0, truncated: false });
    expect(range.roundIndexes).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(range.messages.map(m => `${m.role}:${m.text}`)).toEqual([
      'user:问题2', 'assistant:回答2', 'user:问题3', 'assistant:回答3',
      'user:问题4', 'assistant:回答4', 'user:问题5', 'assistant:回答5',
      'user:问题6', 'assistant:回答6', 'user:问题7', 'assistant:回答7',
      'user:问题8', 'assistant:回答8', 'user:问题9', 'assistant:回答9',
      'user:问题10', 'assistant:回答10',
    ]);
    const wire = JSON.stringify([range]);
    expect(wire).not.toContain('TOOL_RECEIPT');
    expect(wire).not.toContain('工具调用记录');
    expect(wire).not.toContain('PRIVATE_');
    const list = prepare(':-1,-3,-10');
    expect(list.messages.map(m => m.text)).toEqual(['问题2', '回答2', '问题9', '回答9', '问题11', '回答11']);
    expect(() => prepare(':-2~-12')).toThrow('倒数第 13 轮');
    expect(() => prepare(':-1,-13')).toThrow('倒数第 14 轮');
    expect(() => prepare(':-1~-9999')).toThrow('一次最多发送');
    const tight = refs.prepareSessionReferences(db, parse(':-1~-10'), { chatId: 2, capacity: 1000 })[0];
    expect(tight.omittedMessages).toBeGreaterThan(0);
    expect(tight.messages).toHaveLength(4);
  });
  it('被 @ 过的会话持久授权，可读取最近 x 轮，其他会话无权', () => {
    const add = db.prepare('INSERT INTO ai_chat_messages(chat_id,role,content) VALUES (?,?,?)');
    for (const [u, aText] of [['第一轮问题', '第一轮回答'], ['第二轮问题', '第二轮回答'], ['第三轮问题', '第三轮回答 [[img:PRIVATE_IMG]]']]) {
      add.run(1, 'user', u); add.run(1, 'assistant', aText);
    }
    const snap = refs.prepareSessionReferences(db, refs.readSessionMentions(cite(a)), { chatId: 2 });
    // 归档后的引用消息仍保留授权（压缩/长期会话后也能继续查）
    db.prepare('INSERT INTO ai_chat_messages(chat_id,role,content,session_refs_json,archived) VALUES (2,?,?,?,1)')
      .run('user', cite(a), JSON.stringify(snap));
    expect(refs.authorizedSessionReferences(db, 2)).toEqual([{ uuid: a, label: '工作项目/同名' }]);
    expect(refs.authorizedSessionReferences(db, 3)).toEqual([]);

    const ctx = refs.readReferencedSessionContext(db, { chatId: 2, session: a, rounds: 2, redact: s => s.replaceAll('SECRET', '[隐藏]') });
    expect(ctx).toMatchObject({ read_only: true, rounds_requested: 2, rounds_returned: 2, messages_returned: 4, truncated: false });
    expect(ctx.summary).toBe('已有摘要 [隐藏]');
    expect(ctx.messages.map(m => m.text)).toEqual(['第二轮问题', '第二轮回答', '第三轮问题', '第三轮回答 [附件未随会话引用传递]']);
    expect(JSON.stringify(ctx)).not.toContain('PRIVATE_IMG');
    expect(ctx.messages.every(m => m.role === 'user' || m.role === 'assistant')).toBe(true);

    expect(refs.readReferencedSessionContext(db, { chatId: 2, session: '工作项目/同名', rounds: 1 }).messages.map(m => m.text))
      .toEqual(['第三轮问题', '第三轮回答 [附件未随会话引用传递]']);
    expect(() => refs.readReferencedSessionContext(db, { chatId: 2, session: foreign, rounds: 2 })).toThrow('无权读取');
    expect(() => refs.readReferencedSessionContext(db, { chatId: 3, session: a, rounds: 2 })).toThrow('没有用户 @ 引用');

    // 没有快照时也能从当前会话的用户消息里恢复授权；监工/自动化消息不算手动 @
    add.run(4, 'user', cite(a));
    expect(refs.readReferencedSessionContext(db, { chatId: 4, session: a, rounds: 1 }).messages).toHaveLength(2);
    db.prepare("INSERT INTO ai_chat_messages(chat_id,role,content,speaker) VALUES (5,'user',?,'supervisor')").run(cite(a));
    expect(refs.authorizedSessionReferences(db, 5)).toEqual([]);
    expect(refs.authorizedSessionReferences(db, 2)).not.toHaveLength(0);
  });
  it('大段会话内容按总预算截短且保留最近 x 轮全部消息', () => {
    const add = db.prepare('INSERT INTO ai_chat_messages(chat_id,role,content) VALUES (?,?,?)');
    for (let i = 0; i < 10; i++) { add.run(1, 'user', `问题${i} ` + '长'.repeat(3000)); add.run(1, 'assistant', `回答${i} ` + '长'.repeat(3000)); }
    db.prepare('INSERT INTO ai_chat_messages(chat_id,role,content) VALUES (2,?,?)').run('user', cite(a));
    const ctx = refs.readReferencedSessionContext(db, { chatId: 2, session: a, rounds: 8 });
    expect(ctx.rounds_returned).toBe(8);
    expect(ctx.messages).toHaveLength(16);
    expect(ctx.truncated).toBe(true);
    expect(ctx.messages.every(m => m.truncated && m.text.includes('中间省略'))).toBe(true);
    expect(JSON.stringify(ctx).length).toBeLessThan(16000);
  });
});
