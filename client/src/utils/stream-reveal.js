// Apply a short gradient only to the newly appended text, never to the whole reply.
// Operate on the Markdown text nodes so links, tables and highlighting remain intact.
const lastSource = new WeakMap();
export function streamReveal(el, source) {
  if (typeof source !== 'string') { lastSource.delete(el); return; }
  const prev = lastSource.get(el);
  if (prev?.source === source) return;
  if (document.documentElement.dataset.motion === 'off' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    lastSource.delete(el);
    return;
  }
  // Compare rendered text rather than counting Markdown syntax as visible characters.
  const walker = el.ownerDocument.createTreeWalker(el, 4);
  const nodes = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.parentElement?.closest('.caret-dot,svg,.katex,.math,.mermaid,[data-math]')) nodes.push(node);
  }
  const rendered = nodes.map(node => node.data).join('').trimEnd();
  lastSource.set(el, { source, rendered });
  if (!prev || !source.startsWith(prev.source) || !rendered.startsWith(prev.rendered)) return;
  let remaining = Math.min(72, Array.from(rendered.slice(prev.rendered.length)).length);
  for (let i = nodes.length - 1; i >= 0 && remaining > 0; i--) {
    const node = nodes[i];
    const end = node.data.trimEnd().length;
    if (!end) continue;
    // Avoid splitting surrogate pairs. A chunk can contain more than one Markdown node.
    const tail = Array.from(node.data.slice(0, end)).slice(-remaining).join('');
    const part = node.splitText(end - tail.length);
    part.splitText(tail.length);
    const span = el.ownerDocument.createElement('span');
    span.className = 'stream-tail';
    part.replaceWith(span);
    span.append(part);
    remaining -= Array.from(tail).length;
  }
}
