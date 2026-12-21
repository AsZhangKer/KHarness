// Decorate only rendered text, not HTML attributes or fenced code. Paths don't get hrefs:
// opening a local file requires an explicit keyboard modifier and a desktop IPC check.
const TOKENS = /https?:\/\/[^\s<>"'`，。；、！？]+|(?:[A-Za-z]:[\\/]|\.{1,2}[\\/]|\/(?!\/)|\\\\)[^\s<>"'`，。；、！？]+/gi;
const WHOLE_PATH = /^(?:[A-Za-z]:[\\/]|\.{1,2}[\\/]|\/(?!\/)|\\\\)[^\r\n<>"|?*]+$/;
export function isReplyPath(text) { return WHOLE_PATH.test(text) && !/^\/\/(?!\/)/.test(text); }
const relativeCodePath = /^(?:[\w.-]+[\\/])+[\w. -]+[\\/]?$/u;
const detectedPaths = new WeakMap();
export const replyPathOf = node => detectedPaths.get(node.closest?.('.reply-path'));

export function decorateReplyLinks(root) {
  const doc = root.ownerDocument;
  // A Markdown code span may intentionally quote a path containing spaces.
  for (const code of root.querySelectorAll('code:not(pre code)')) {
    const text = code.textContent.trim();
    if ((isReplyPath(text) || relativeCodePath.test(text)) && !code.closest('a')) markPath(code,text);
  }
  const walker = doc.createTreeWalker(root, 4);
  const nodes = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!n.parentElement?.closest('a,pre,code,.reply-path,.md-math,.md-mermaid,svg')) nodes.push(n);
  }
  for (const n of nodes) {
    if (!n.data.includes('/') && !n.data.includes('\\')) continue;
    const fragment = doc.createDocumentFragment();
    let end = 0;
    for (const match of n.data.matchAll(TOKENS)) {
      const token = match[0].replace(/[.,;:!?)}\]]+$/,'');
      if (!token || (match.index && /[\w:/\\]/.test(n.data[match.index-1]))) continue;
      const web = /^https?:\/\//i.test(token);
      if (!web && !isReplyPath(token)) continue;
      if (web) { try { if (!new URL(token).hostname) continue; } catch { continue; } }
      fragment.append(n.data.slice(end,match.index));
      const tag = doc.createElement(web ? 'a' : 'span');
      tag.textContent = token;
      if (web) tag.href = token;
      else markPath(tag,token);
      fragment.append(tag);
      end = match.index + token.length;
    }
    if (!end) continue;
    fragment.append(n.data.slice(end));
    n.replaceWith(fragment);
  }
  for (const a of root.querySelectorAll('a[href]')) {
    const href = a.getAttribute('href');
    if (!/^https?:\/\//i.test(href)) continue;
    // GFM can absorb Chinese sentence punctuation into a bare URL. Preserve explicit Markdown links.
    const text = a.textContent;
    const cut = text.search(/[，。；、！？]/);
    if (cut >= 0 && (href === text || href === encodeURI(text))) {
      const literal = text.slice(0,cut);
      try {
        new URL(literal);
        a.href = literal;
        a.textContent = literal;
        a.after(doc.createTextNode(text.slice(cut)));
      } catch { /* 保留原始链接 */ }
    }
    a.target='_blank'; a.rel='noopener noreferrer';
  }
}
function markPath(el, text) {
  el.classList.add('reply-path');
  detectedPaths.set(el,text);
  el.dataset.khReplyPath=text;
  el.title='Ctrl + 点击打开；Shift + 点击定位';
}
