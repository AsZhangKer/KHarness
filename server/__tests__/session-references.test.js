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
});
