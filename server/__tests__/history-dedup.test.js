/**
 * 历史装配不得重复正文（2026-12-01 实测到的上下文污染）。
 *
 * 一个回合里模型先说话、调工具、再说话时，中间每轮的正文都存在 ai_chat_parts 的 text 部件里，
 * 而 ai_chat_messages 那一行是这些正文的**累加**。装配时如果处理不当，同一句话会在上下文里
 * 出现两遍 —— 模型看到自己说过两遍，接着就容易复读。
 *
 * 点名的两种形状：
 *   · 正文 = 中间正文 + 最终正文              → 必须只留下「最终正文」那一段增量
 *   · 正文 = "[本轮被手动停止] " + 上面这一整段  → 前缀对不上，也必须只留包装 + 净增量
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'module';

const nodeRequire = createRequire(import.meta.url);

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-dedup-'));
const DATA = path.join(T, 'data');
fs.mkdirSync(DATA, { recursive: true });
process.env.KH_DATA_DIR = DATA;

let ctx;
let db;

const mkChat = () => Number(db.prepare("INSERT INTO ai_chats (user_id, title) VALUES (1, 't')").run().lastInsertRowid);
const mkMsg = (chatId, role, content) => Number(db.prepare(
  'INSERT INTO ai_chat_messages (chat_id, role, content) VALUES (?, ?, ?)').run(chatId, role, content).lastInsertRowid);
const mkPart = (chatId, turn, kind, payload, callId = '') => db.prepare(
  'INSERT INTO ai_chat_parts (chat_id, turn_id, kind, call_id, name, payload, meta) VALUES (?, ?, ?, ?, ?, ?, ?)'
).run(chatId, turn, kind, callId, kind === 'tool_call' || kind === 'tool_result' ? 'list_dir' : '', payload, '{}');

/** 造一个「说了话 → 调工具 → 再说话」的回合；assistantText 是那一行累加正文 */
function makeTurn(assistantText) {
  const c = mkChat();
  const turn = mkMsg(c, 'user', '看看目录');
  mkPart(c, turn, 'text', '我先看看当前目录。');
  mkPart(c, turn, 'tool_call', '{"path":"."}', 'call_1');
  mkPart(c, turn, 'tool_result', 'a.txt\nb.txt', 'call_1');
  mkPart(c, turn, 'text', '目录里有两个文件。');
  mkMsg(c, 'assistant', assistantText);
  return c;
}

const textsOf = (msgs) => msgs.filter((m) => m.role === 'assistant').map((m) => String(m.content || ''));

beforeAll(() => {
  const database = nodeRequire('../database');
  database.initDatabase();
  db = database.db;
  ctx = nodeRequire('../routes/ai')._internal;
});

afterAll(() => {
  try { db.close(); } catch (e) { /* 已关 */ }
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* 留给系统清 */ }
});

describe('带工具回合的历史装配', () => {
  it('正文 = 中间正文 + 最终正文时，只推净增量（不重复中间那几句）', () => {
    const c = makeTurn('我先看看当前目录。目录里有两个文件。');
    const all = textsOf(ctx.assembleHistoryBase(c).msgs).join('\n');
    expect(all).toContain('我先看看当前目录。');
    expect(all).toContain('目录里有两个文件。');
    // 整个上下文里「我先看看当前目录。」只能出现一次
    expect(all.split('我先看看当前目录。').length - 1).toBe(1);
    expect(all.split('目录里有两个文件。').length - 1).toBe(1);
  });

  it('正文前面多了一段包装（[本轮被手动停止]）时，同样不重复', () => {
    const c = makeTurn('[本轮被手动停止] 我先看看当前目录。目录里有两个文件。');
    const all = textsOf(ctx.assembleHistoryBase(c).msgs).join('\n');
    expect(all.split('我先看看当前目录。').length - 1).toBe(1);
    expect(all.split('目录里有两个文件。').length - 1).toBe(1);
  });

  it('工具回执只出现一次，且与 assistant 的 tool_calls 配对', () => {
    const c = makeTurn('我先看看当前目录。目录里有两个文件。');
    const msgs = ctx.assembleHistoryBase(c).msgs;
    const toolMsgs = msgs.filter((m) => m.role === 'tool');
    expect(toolMsgs.length).toBe(1);
    expect(toolMsgs[0].tool_call_id).toBe('call_1');
    const withCalls = msgs.filter((m) => m.role === 'assistant' && m.tool_calls);
    expect(withCalls.length).toBe(1);
    expect(withCalls[0].tool_calls[0].id).toBe('call_1');
  });
});
