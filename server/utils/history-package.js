const { estimateTokens } = require('./agentsmd');
const { stripLegacyToolLog } = require('./chat-history');
const protocols = require('./protocols');
const sessionRefs = require('./session-references');
const texttool = require('./texttool');
const paste = require('./paste-documents');
const IMAGE_TOKEN_ESTIMATE = 1500;
const HISTORY_MAX_MESSAGES = 4096;

function createHistoryReader(db, { getImage = () => null, pasteDocs = paste.createPasteDocuments(), redactSecrets = String } = {}) {
  function buildUpstreamContent(role, content) {
    if (role === 'assistant') return { role, content };
    if (role === 'user' && content.includes('[[source:')) {
      content = content.replace(/\[\[source:([^\]\r\n]{1,8192})\]\]/g, (_marker, encoded) => {
        try {
          const source = decodeURIComponent(encoded);
          if (!source || /[\x00-\x1f]/.test(source)) return '[源文件路径无效]';
          return `[本机文本文件引用，未附正文；需要内容时通过 read_file 并遵循路径审批：${JSON.stringify(redactSecrets(source))}]`;
        } catch { return '[源文件路径无效]'; }
      });
    }
    if (role === 'user' && content.includes('[[paste:')) content = content.replace(paste.MARKER, (_marker, id, index) => pasteDocs.describe(id, index));
    const matches = [...content.matchAll(/\[\[img:([a-f0-9]+)\]\]/g)];
    if (matches.length === 0) return { role, content };
    const parts = [];
    let last = 0;
    for (const match of matches) {
      const before = content.slice(last, match.index).trim();
      if (before) parts.push({ type: 'text', text: before });
      const img = getImage(match[1]);
      parts.push(img
        ? { type: 'image_url', image_url: { url: img.dataUrl } }
        : { type: 'text', text: '[图片已销毁]' });
      last = match.index + match[0].length;
    }
    const tail = content.slice(last).trim();
    if (tail) parts.push({ type: 'text', text: tail });
    if (parts.length === 1 && parts[0].type === 'text') return { role, content: parts[0].text };
    return { role, content: parts };
  }

  /** 某个会话所有未归档回合的部件，按写入顺序分组：Map<turnId, part[]> */
  function loadChatParts(chatId, fromTurn) {
    const out = new Map();
    try {
      const rows = db.prepare(
        `SELECT p.id, p.turn_id, p.kind, p.call_id, p.name, p.payload, p.meta
           FROM ai_chat_parts p
           JOIN ai_chat_messages m ON m.id = p.turn_id AND m.chat_id = p.chat_id
          WHERE p.chat_id = ? AND COALESCE(m.archived, 0) = 0 ${fromTurn == null ? '' : 'AND p.turn_id >= ?'}
          ORDER BY p.id ASC`
      ).all(...(fromTurn == null ? [chatId] : [chatId, fromTurn]));
      for (const r of rows) {
        let meta = {};
        try { meta = r.meta ? JSON.parse(r.meta) : {}; } catch (e) { meta = {}; }
        const p = { id: r.id, turn_id: r.turn_id, kind: r.kind, call_id: r.call_id, name: r.name, payload: r.payload || '', meta };
        if (!out.has(r.turn_id)) out.set(r.turn_id, []);
        out.get(r.turn_id).push(p);
      }
    } catch (e) { /* 旧库还没建表：当作没有部件 */ }
    return out;
  }

  /**
   * 把一个回合的部件重放成上游消息。
   *
   * 与实时发出去的那一包**同形**：
   *   原生协议 → assistant(content + tool_calls) → tool(结果) → assistant(...) …
   *   文本协议 → assistant(正文，里面就是 JSON 调用) → user(结果壳) → …
   * 思考内容跟着 text 部件的 meta.reasoning 走：DeepSeek 思考模式硬性要求带 tool_calls 的
   * assistant 回传 reasoning_content，缺了整包 400。
   */
  function replayTurnParts(parts, push) {
    let text = '';
    let reasoning = '';
    let calls = [];
    // 记最近推出去的那条：判断「这条工具结果是不是要给带 tool_calls 的 assistant 配对」
    let last = null;
    // origin 只给「用量分项统计」用：assistant 正文 / tool 往返 / subagent 返回
    const out = (m, origin) => { push(m, origin); last = m; };
    const flush = () => {
      if (!text && !calls.length) return;
      if (calls.length) {
        out(protocols.assistantToolCallMessage(text, calls, reasoning), 'tool');
      } else {
        out({ role: 'assistant', content: text }, 'assistant');
      }
      text = '';
      reasoning = '';
      calls = [];
    };
    for (const p of parts) {
      if (p.kind === 'text') {
        text = text ? text + '\n' + p.payload : p.payload;
        if (p.meta && p.meta.reasoning) reasoning = p.meta.reasoning;
      } else if (p.kind === 'tool_call') {
        calls.push({ id: p.call_id, type: 'function', function: { name: p.name, arguments: p.payload || '{}' } });
        if (p.meta && p.meta.reasoning) reasoning = p.meta.reasoning;
      } else if (p.kind === 'tool_result') {
        flush();
        /* 这条结果原本是按**文本协议**存下的（meta.text），但紧邻的上一条是带 tool_calls 的
         * assistant —— 说明这一轮中途从 native 切到了 text（上游 400 后自动降级）或反过来。
         * 这时还按「用户消息壳」推，就会留下 assistant(tool_calls) 后面没有 tool 消息的历史，
         * 上游从下一轮起每发必 400（insufficient tool messages following tool_calls message）。
         * 有配对需求时优先保证配对：推标准的 tool 消息，内容仍用原来的 payload，一个字不丢。 */
        const needsPair = last && last.role === 'assistant' && Array.isArray(last.tool_calls)
          && last.tool_calls.some((c) => c && c.id === p.call_id);
        if (p.meta && p.meta.text && !needsPair) {
          // 文本协议：没有 tool 通道，结果是用户消息形态的壳
          out({ role: 'user', content: buildUpstreamContent('user', texttool.textToolResultMessage(p.name, { output: p.payload })).content }, /^agent_/i.test(String(p.name || '')) ? 'subagent' : 'tool');
        } else {
          out({ role: 'tool', tool_call_id: p.call_id, content: buildUpstreamContent('tool', p.payload).content }, /^agent_/i.test(String(p.name || '')) ? 'subagent' : 'tool');
        }
      }
    }
    flush();
  }

  /**
   * 装配「下一发要发出去的正文基底」——**全仓唯一一份「什么进上下文」的定义**。
   *
   * 顺序：摘要对 → 每条未归档 user 消息 → 该回合的部件（工具往返）→ 该回合的 assistant 正文。
   * 有部件的回合**只用部件还原**（正文也在部件里），不再重复拼 message.content ——
   * 否则「同一句话在上下文里出现两次」这种账，模型会当成自己说过两遍。
   *
   * 返回 { msgs, tok, count, images, parts, prunedParts }：
   *   msgs 是**新对象**（调用方会就地改写，绝不能把共享引用交出去）；
   *   tok 与 packageTokens 同口径，供用量显示直接读。
   *   prunedParts 恒为 0（118 轮起装配不再做任何清理，字段留着是为了不改调用方与旧日志的形状）。
   */
  /* opts.skipPartsTurnId：装配时**跳过这一回合的部件重放**（用户消息照常进）。
   *
   * 给「回合中途重建基底」用的：本轮的工具往返已经以 live 形式追加在 upstreamMsgs 尾部
   * （feedResult 边跑边 push），同时它们也已入库（appendToolResultPart 立即写库）。
   * 重建基底如果照常重放部件，同一批工具往返就会出现两份 —— 这正是「上下文污染」。
   * 重建时传 userMsgId，库里那份跳过，尾部这份保留，两边互补不重不漏。 */
  function assembleHistoryBase(chatId, opts = {}) {
    const meta = db.prepare('SELECT summary FROM ai_chats WHERE id = ?').get(chatId) || {};
    let rows = [];
    try {
      rows = db.prepare(
        'SELECT id, role, content, session_refs_json FROM ai_chat_messages WHERE chat_id = ? AND COALESCE(archived, 0) = 0 ORDER BY id DESC LIMIT ?'
      ).all(chatId, HISTORY_MAX_MESSAGES);
    } catch (e) { rows = []; }
    rows.reverse();   // 取最新 N 条再正序：真撞上防呆上限时，留下的是最近的
    // 截断后开头若是悬挂的 assistant，丢弃到最近一条 user 为止（畸形上下文比少几条更糟）
    const firstUser = rows.findIndex(r => r.role === 'user');
    rows = firstUser < 0 ? [] : rows.slice(firstUser);
    const partsByTurn = rows.length ? loadChatParts(chatId, rows[0].id) : new Map();

    /* 装配阶段**不做**任何工具结果清理。
     *
     * 以前这里还有一份「总量超预算就把最旧的换成占位符（不写库）」的实现，和
     * pruneToolParts（写库那份）是同一件事的两份拷贝 —— 于是「库里是全文、发出去是占位符、
     * 界面显示又是另一份」三处对不上，数字随装配次数跳。第一百一十八轮统一成一条路：
     *   · 单条裁剪在**写入时**做（appendToolResultPart → pruneToolOutput）；
     *   · 历史总量削减（pruneToolParts）现在**没有自动调用点**了：到压缩线直接压缩会话，
     *     不再先用剪裁顶替（见 maybeAutoCompress ①）。函数留着给手动调用/测试；
     *   · 装配只负责原样重放库里的事实。
     */

    const msgs = [];
    let tok = 0;
    const img = { n: 0 };
    // 分项统计（「上下文用量」弹窗用）：与总量同一把尺、同一次装配，
    // 所以各项加起来只会等于 or 小于总量 —— 不会再出现「单项 506%」那种账。
    // 必须定义在摘要之前：摘要那两条也要走 pushMsg 才会计进 by。
    const by = { user: 0, assistant: 0, tool: 0, subagent: 0, summary: 0 };
    const pushMsg = (m, origin) => {
      if (!opts.measureOnly) msgs.push(m);
      const t = assembledMsgTokens(m, img);
      tok += t;
      if (origin && Object.prototype.hasOwnProperty.call(by, origin)) by[origin] += t;
    };
    if (meta.summary) {
      // 摘要按「一对消息」的形状发出去：只发一段 user 会让模型以为用户亲口说了那段话
      const head = { role: 'user', content: '[此前对话的摘要，供你参考]\n' + meta.summary };
      const ack = { role: 'assistant', content: '明白，我已了解之前的对话内容，请继续。' };
      pushMsg(head, 'summary');
      pushMsg(ack, 'summary');
    }
    let activeTurn = 0;
    for (const r of rows) {
      if (r.role === 'user') {
        activeTurn = r.id;
        const readable = sessionRefs.replaceSessionMentions(stripLegacyToolLog(r.content), label => `[会话引用：${label.replaceAll('[', '［').replaceAll(']', '］')}]`);
        const message = buildUpstreamContent(r.role, readable);
        const cited = sessionRefs.renderSessionSnapshot(sessionRefs.readSessionSnapshot(r.session_refs_json));
        // Keep the snapshot after the user's text, before any tool replay. A single user
        // message also works with custom providers that consume only the last user prompt.
        if (cited) {
          if (Array.isArray(message.content)) message.content.push({ type: 'text', text: cited });
          else message.content += `\n\n${cited}`;
        }
        pushMsg(message, 'user');
        const parts = partsByTurn.get(r.id);
        // 回合中途重建基底时（opts.skipPartsTurnId = 本轮 user 消息 id），这一轮的工具往返
        // **不在这里重放** —— 它们已经以 live 形式追加在 upstreamMsgs 尾部，两边互补不重复。
        if (parts && parts.length && r.id !== opts.skipPartsTurnId) {
          replayTurnParts(parts, (m, origin) => pushMsg(m, origin));
        }
        continue;
      }
      // assistant：这一回合有部件时，工具往返已经从部件重放过了（含每一轮的正文），
      // 这里只需补上**最终回复**。最终回复的正文存在消息行里（界面要显示完整气泡），
      // 而它 = 各中间轮正文 + 最后一轮正文的累加；中间那些已经从部件发过一次，
      // 所以先把前缀剥掉再去重，避免同一句话在上下文里出现两遍。
      if (activeTurn !== opts.skipPartsTurnId && partsByTurn.has(activeTurn) && partsByTurn.get(activeTurn).length) {
        /* 去重要**逐段扣除**，不能只剥前缀（2026-12-01 实测到的污染）。
         *
         * 原来是一句一句 startsWith 往下剥，一旦第一段对不上就 break，然后把整段 content 又发一遍 ——
         * 部件里已经发过的中间正文于是出现第二次。实测造的两条回合：
         *   · content = 中间正文 + 最终正文        → 前缀能剥，正常；
         *   · content = "[本轮被手动停止] " + …    → 前缀对不上，整段重复（模型看到自己说过两遍）。
         * 回合被中断（rescued 拼了 [思考过程…]/[本轮被手动停止]）、或正文被 trim 过，都会走到后者。
         *
         * 现在的规则：把每个 text 部件的 payload 从 content 里**按第一次出现的位置**扣掉，
         * 剩下的就是还没进过上下文的净增量；扣完为空就不推，别让同一句话在上下文里躺着两份。
         */
        let rest = stripLegacyToolLog(r.content);
        for (const p of partsByTurn.get(activeTurn)) {
          if (p.kind !== 'text') continue;
          if (!p.payload) continue;
          const at = rest.indexOf(p.payload);
          if (at < 0) continue;                          // 这段没出现在正文里（可能被裁剪），跳过
          rest = rest.slice(0, at) + rest.slice(at + p.payload.length);
        }
        rest = rest.replace(/[ \t]+\n/g, '\n').trim();
        if (rest) pushMsg(buildUpstreamContent('assistant', rest), 'assistant');
        continue;
      }
      pushMsg(buildUpstreamContent(r.role, stripLegacyToolLog(r.content)), r.role === 'user' ? 'user' : 'assistant');
    }
    // 图片只算「真会发出去的那几张」：buildChatRequest 只保留最近 MAX_IMAGES_PER_REQUEST 张，
    // 更早的不会出现在这一发里。每张权重相同，所以把超出预算的那几张一次性减掉即可。
    const maxImg = protocols.MAX_IMAGES_PER_REQUEST || 1;
    if (img.n > maxImg) tok -= (img.n - maxImg) * IMAGE_TOKEN_ESTIMATE;
    return { msgs, tok, count: rows.length, images: img.n, parts: partsByTurn.size, prunedParts: 0, by };
  }

  return { assembleHistoryBase, buildUpstreamContent, loadChatParts, replayTurnParts };
}

/** 与 packageTokens 同口径量一条**已装配好**的消息（图片按通用口径记一笔固定量） */
function assembledMsgTokens(msg, img) {
  const c = msg && msg.content;
  if (Array.isArray(c)) {
    let n = 0;
    for (const part of c) {
      if (!part || typeof part !== 'object') continue;
      if (part.type === 'text') n += estimateTokens(String(part.text || ''));
      else if (part.type === 'image_url') { n += IMAGE_TOKEN_ESTIMATE; if (img) img.n++; }   // 与 packageTokens 同一个口径
    }
    return n;
  }
  return estimateTokens(typeof c === 'string' ? c : JSON.stringify(c || ''))
    + (msg && msg.tool_calls ? estimateTokens(JSON.stringify(msg.tool_calls)) : 0);
}

module.exports = { createHistoryReader, IMAGE_TOKEN_ESTIMATE, HISTORY_MAX_MESSAGES };
