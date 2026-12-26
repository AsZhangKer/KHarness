// Quoted references preserve spaces and punctuation without treating following prose as a path.
const startRE = /(?:^|[\s(（\[{【「『，。；：、!?！？])@/g;
const bareEnd = /[\s@"'`$)）\]}】」』，。；：、!?！？<>]/u;
const ROUND_VALUE = '(?:latest|0+|-\\d+)';
const ROUND_SUFFIX = `${ROUND_VALUE}(?:~(?:${ROUND_VALUE})|(?:,(?:${ROUND_VALUE}))+)?`;
const SESSION = new RegExp(
  `^@[ \\t]*\\[([^\\]\\r\\n]{1,120})\\]\\(kh-session:([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})\\)(?:[ \\t]*:(${ROUND_SUFFIX}))?`,
  'i'
);
const readableLabel = (label) => label.replaceAll('%5D', ']').replaceAll('%25', '%');
const MAX_SESSION_SPAN = 2048;

/** 按「从新到旧」的轮次下标生成引用后缀：连续选区用 ~，离散选区用逗号。 */
export function formatRoundSelection(indexes) {
  const list = [...new Set((indexes || []).map(Number).filter(n => Number.isInteger(n) && n >= 0))]
    .sort((a, b) => a - b);
  if (!list.length) return '';
  const value = n => (n === 0 ? 'latest' : `-${n}`);
  if (list.length === 1) return value(list[0]);
  const contiguous = list[list.length - 1] - list[0] + 1 === list.length;
  return contiguous ? `${value(list[0])}~${value(list[list.length - 1])}` : list.map(value).join(',');
}

export function sessionMention(title, uuid, project, suffix = '') {
  const clean = value => String(value || '').replace(/[\x00-\x1f\x7f]/g, ' ').trim();
  const name = clean(title) || '未命名会话';
  const group = clean(project);
  const escape = (value, budget) => {
    let result = '';
    for (const char of value) {
      const piece = char === '%' ? '%25' : char === ']' ? '%5D' : char;
      if (result.length + piece.length > budget) break;
      result += piece;
    }
    return result;
  };
  const prefix = group ? escape(group, 60) + '/' : '';
  const param = String(suffix || '').replace(/^:/, '');
  return `@[${prefix}${escape(name, 120 - prefix.length)}](kh-session:${uuid})${param ? `:${param}` : ''}`;
}

function* spans(text) {
  const starts = new RegExp(startRE.source, 'g');
  let adjacent = 0;
  while (true) {
    const m = text[adjacent] === '@' && adjacent > 0 ? null : starts.exec(text);
    if (!m && !(adjacent > 0 && text[adjacent] === '@')) break;
    const start = m ? m.index + m[0].length - 1 : adjacent;
    adjacent = 0;
    const body = start + 1;
    const session = SESSION.exec(text.slice(start, start + MAX_SESSION_SPAN));
    if (session) {
      const end = start + session[0].length;
      yield { start, end, value: readableLabel(session[1]), session: session[2].toLowerCase(),
        sessionParam: session[3] ? session[3].toLowerCase() : '' };
      adjacent = starts.lastIndex = end;
      continue;
    }
    const quoted = text[body] === '"';
    const valueStart = body + Number(quoted);
    let end = valueStart;
    if (quoted) {
      while (end < text.length && !['\r', '\n'].includes(text[end])) {
        if (text[end] === '"') {
          if (text[end + 1] !== '"') break;
          end++;
        }
        end++;
      }
    } else {
      if (text.startsWith('tool:', end)) end += 5;
      else if (text[end] === '$') end++;
      while (end < text.length && !bareEnd.test(text[end])) end++;
    }
    const valueEnd = end;
    const closed = quoted && text[end] === '"';
    if (closed) end++;
    yield { start, end, valueStart, valueEnd, quoted, closed, value: text.slice(valueStart, valueEnd) };
    if (closed || (!quoted && /^(?:tool:[\w-]+|\$[\w-]+)$/u.test(text.slice(valueStart, valueEnd)))) adjacent = end;
    starts.lastIndex = Math.max(start + 1, end);
  }
}

export function mentionAt(text, caret, selectionEnd = caret) {
  for (const span of spans(text)) {
    if (span.session || caret < span.valueStart || caret > span.valueEnd || selectionEnd > span.end) continue;
    const query = span.quoted ? span.value.replaceAll('""', '"') : span.value;
    const tool = !span.quoted && query.startsWith('tool:');
    const skill = !span.quoted && query.startsWith('$');
    const sessionOnly = !span.quoted && query.startsWith('session:');
    const slash = tool || skill || sessionOnly ? -1 : Math.max(query.lastIndexOf('/'), query.lastIndexOf('\\'));
    const q = tool ? query.slice(5) : skill ? query.slice(1) : sessionOnly ? query.slice(8) : query.slice(slash + 1);
    return { ...span, queryValue: query, tool, skill, sessionOnly, dir: query.slice(0, slash + 1), q,
      fileQuery: q, sessionQuery: sessionOnly ? q : query };
  }
  return null;
}

export function insertMention(text, ctx, item) {
  if (item.session) {
    const after = text.slice(ctx.end);
    const inserted = sessionMention(item.name, item.session, item.project) + (/^[\s)）\]}】」』，。；：、!?！？]/u.test(after) ? '' : ' ');
    return { text: text.slice(0, ctx.start) + inserted + after, caret: ctx.start + inserted.length };
  }
  let value = item.tool ? `tool:${item.name}` : item.skill ? `$${item.name}` : `${ctx.dir}${item.name}${item.dir ? '/' : ''}`;
  // Quote paths with spaces or punctuation. Windows quotes cannot occur in file names;
  // a Unix double quote is represented by a doubled quote inside the reference.
  // A selected file is explicit even if its name looks like ordinary prose. Keep unquoted
  // directory completion open until the user chooses a file or ends the path.
  const quoted = !item.tool && !item.skill && (ctx.quoted || !item.dir || Array.from(value).some(c => bareEnd.test(c)) || /^(?:tool|session):/.test(value));
  if (quoted) value = `"${value.replaceAll('"', '""')}"`;
  const after = text.slice(ctx.end);
  const spacer = item.dir || /^[\s)）\]}】」』，。；：、!?！？]/u.test(after) ? '' : ' ';
  const inserted = `@${value}${spacer}`;
  // Leave the caret inside a quoted directory so subsequent typing extends that path.
  return { text: text.slice(0, ctx.start) + inserted + after, caret: ctx.start + inserted.length - Number(quoted && item.dir) };
}

export function readMentions(text) {
  return Array.from(spans(text)).filter(x => {
    if (x.session) return true;
    if (x.quoted) return !!x.value && x.closed;
    const value = x.value;
    // Preserve explicit tool/skill forms and legacy path-like references. A bare @word
    // is only a completion query; it must not become a chip on its own.
    if (value.startsWith('session:')) return false;
    if (value.startsWith('tool:') || value.startsWith('$')) return /^[\w-]+$/u.test(value.replace(/^(?:tool:|\$)/, ''));
    return value.includes('/') || value.includes('\\') || /[^.\s]\.[^./\\\s]+$/u.test(value);
  }).map(x => ({
    ...x, tool: !x.session && !x.quoted && x.value.startsWith('tool:'), skill: !x.session && !x.quoted && x.value.startsWith('$'), value: x.quoted ? x.value.replaceAll('""', '"') : x.value,
  }));
}
