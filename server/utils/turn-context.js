const REF = /(?:^|[\s(（\[{【「『，。；：、!?！？])@(?:"((?:""|[^"\r\n])*)"|(tool:|\$)?([^\s@$()）\]}】」』，。；：、!?！？'"`<>]+))/gu;
const SOURCES = /\[\[source:([^\]\r\n]{1,8192})\]\]/g;

const { replaceSessionMentions } = require('./session-references');

function describeTurnContext({ text = '', redactor = String, agent = false, instructions = [], instructionText = '', sessionSkills = [], turnSkills = [], sessionReferences = [], docs = 0, bypass = false, skillLimit = 20000 } = {}) {
  const rows = [];
  let remaining = 48000;
  const add = (kind, label, body = '') => {
    if (rows.length >= 40) return;
    const safe = redactor(String(body));
    const cap = Math.min(remaining, 5000);
    const content = safe.slice(0, cap);
    remaining -= content.length;
    rows.push({ kind, label: redactor(String(label)).slice(0, 300), content, truncated: safe.length > cap });
  };
  for (const ref of sessionReferences) {
    const rounds = Array.isArray(ref.roundIndexes)
      ? ref.roundIndexes
      : (Number.isInteger(ref.roundIndex) ? [ref.roundIndex] : []);
    const roundNote = ref.roundOnly && (rounds.length > 1
      ? `按引用参数仅发送所选 ${rounds.length} 轮原文`
      : `按引用参数仅发送倒数第 ${(Number(rounds[0]) || 0) + 1} 轮原文`);
    const notes = [roundNote,
      ref.summary && `已有摘要\n${ref.summary}`,
      ...ref.messages.map(m => `${m.role === 'user' ? '用户' : '助手'}\n${m.text}`),
      ref.omittedMessages && `未附上 ${ref.omittedMessages} 条消息`,
      ref.truncated && '部分内容因上下文预算被截短'].filter(Boolean);
    add('session', `会话引用 · ${ref.label} · ${ref.uuid.slice(0, 8)}`, notes.join('\n\n') || '该会话没有可引用的对话正文。');
  }
  if (!bypass) {
    if (agent) add('system', 'Agent 系统提示词', '本轮启用了 Agent 指令与工具说明。内部运行指令不在此处展开。');
    if (instructionText) {
      const scopes = [...new Set(instructions.filter(f => f?.content).map(f => f.scope).filter(Boolean))];
      add('instructions', scopes.length ? `指令文件 · ${scopes.join(' / ')}` : '指令文件', instructionText);
    }
    for (const skill of sessionSkills.slice(0, 12)) if (skill?.body) add('skill', `会话技能 · ${skill.name}`, String(skill.body).slice(0, skillLimit));
    for (const skill of turnSkills.slice(0, 6)) if (skill?.body) add('skill', `本轮技能 · ${skill.name}`, String(skill.body).slice(0, skillLimit));
  }
  const loaded = new Set(turnSkills.map(s => String(s.name).toLowerCase()));
  for (const m of replaceSessionMentions(text, () => ' ').matchAll(REF)) {
    const [, quoted, prefix, value] = m;
    if (prefix === '$' || (!prefix && !quoted && loaded.has(String(value).toLowerCase()))) continue;
    const label = quoted != null ? quoted.replaceAll('""', '"') : value;
    const legacyPath = !!label && (label.includes('/') || label.includes('\\') || /[^.\s]\.[^./\\\s]+$/u.test(label));
    if (!label || (prefix === 'tool:' && !/^[\w-]+$/u.test(label)) || (!prefix && quoted == null && (label.startsWith('session:') || !legacyPath))) continue;
    add(prefix === 'tool:' ? 'tool' : 'reference', prefix === 'tool:' ? `工具引用 · ${label}` : `路径引用 · ${label}`);
  }
  for (const m of String(text).matchAll(SOURCES)) {
    try {
      const source = decodeURIComponent(m[1]);
      if (source && !/[\x00-\x1f]/.test(source)) add('reference', `源文件引用 · ${source}`);
    } catch { /* Ignore malformed references. */ }
  }
  if (docs) add('reference', `粘贴文档引用 · ${docs} 份`);
  return rows.length ? rows : null;
}

module.exports = { describeTurnContext };
