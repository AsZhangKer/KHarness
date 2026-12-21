// Quoted references preserve spaces and punctuation without treating following prose as a path.
const startRE = /(?:^|[\s(（\[{【「『，。；：、!?！？])@/g;
const bareEnd = /[\s@"'`$)）\]}】」』，。；：、!?！？<>]/u;

function* spans(text) {
  const starts = new RegExp(startRE.source, 'g');
  for (let m; (m = starts.exec(text));) {
    const start = m.index + m[0].length - 1;
    const body = start + 1;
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
    starts.lastIndex = Math.max(starts.lastIndex, end);
  }
}

export function mentionAt(text, caret, selectionEnd = caret) {
  for (const span of spans(text)) {
    if (caret < span.valueStart || caret > span.valueEnd || selectionEnd > span.end) continue;
    const query = span.quoted ? span.value.replaceAll('""', '"') : span.value;
    const tool = !span.quoted && query.startsWith('tool:');
    const skill = !span.quoted && query.startsWith('$');
    const slash = tool || skill ? -1 : Math.max(query.lastIndexOf('/'), query.lastIndexOf('\\'));
    return { ...span, tool, skill, dir: query.slice(0, slash + 1), q: tool ? query.slice(5) : skill ? query.slice(1) : query.slice(slash + 1) };
  }
  return null;
}

export function insertMention(text, ctx, item) {
  let value = item.tool ? `tool:${item.name}` : item.skill ? `$${item.name}` : `${ctx.dir}${item.name}${item.dir ? '/' : ''}`;
  // Quote paths with spaces or punctuation. Windows quotes cannot occur in file names;
  // a Unix double quote is represented by a doubled quote inside the reference.
  const quoted = !item.tool && !item.skill && (ctx.quoted || Array.from(value).some(c => bareEnd.test(c)) || value.startsWith('tool:'));
  if (quoted) value = `"${value.replaceAll('"', '""')}"`;
  const after = text.slice(ctx.end);
  const spacer = item.dir || /^[\s)）\]}】」』，。；：、!?！？]/u.test(after) ? '' : ' ';
  const inserted = `@${value}${spacer}`;
  // Leave the caret inside a quoted directory so subsequent typing extends that path.
  return { text: text.slice(0, ctx.start) + inserted + after, caret: ctx.start + inserted.length - Number(quoted && item.dir) };
}

export function readMentions(text) {
  return Array.from(spans(text)).filter(x => x.value && (!x.quoted || x.closed)).map(x => ({
    ...x, tool: !x.quoted && x.value.startsWith('tool:'), skill: !x.quoted && x.value.startsWith('$'), value: x.quoted ? x.value.replaceAll('""', '"') : x.value,
  }));
}
