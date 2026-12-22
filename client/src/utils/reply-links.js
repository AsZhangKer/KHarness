// Only rendered text is eligible. Local links are activated after a desktop existence check.
const TOKENS = /https?:\/\/[^\s<>"'`，。；、！？]+|(?:[A-Za-z]:[\\/]|\.{1,2}[\\/]|\/(?!\/)|\\\\)[^\s<>"'`，。；、！？]*/gi;
const WHOLE_PATH = /^(?:[A-Za-z]:[\\/]|\.{1,2}[\\/]|\/(?!\/)|\\\\)[^\r\n<>"|?*]*$/;
const relativeCodePath = /^(?:[\p{L}\p{N}_. -]+[\\/])+[\p{L}\p{N}_. -]+[\\/]?$/u;
const detectedPaths = new WeakMap();
const renders = new WeakMap();
export const replyPathOf = node => detectedPaths.get(node?.closest?.('.reply-path'));
export const isReplyPath = text => WHOLE_PATH.test(text);

export function stopReplyPathSelection(event) {
  if (event.button === 0 && event.shiftKey && replyPathOf(event.target)) event.preventDefault();
}

export async function decorateReplyLinks(root, { check, cwd = '' } = {}) {
  const last = renders.get(root);
  const render = { check, cwd };
  renders.set(root, render);
  if (last && (last.cwd !== cwd || last.check !== check)) {
    for (const node of root.querySelectorAll('.reply-path')) {
      if (!detectedPaths.has(node)) continue;
      detectedPaths.delete(node);
      if (node.tagName === 'SPAN') node.replaceWith(root.ownerDocument.createTextNode(node.textContent));
      else {
        node.classList.remove('reply-path');
        delete node.dataset.khReplyPath;
        node.removeAttribute('title');
      }
    }
    root.normalize();
  }

  const doc = root.ownerDocument;
  const codeCandidates = [];
  const candidates = new Set();
  if (check) for (const code of root.querySelectorAll('code:not(pre code)')) {
    const text = code.textContent.trim();
    if ((!isReplyPath(text) && !relativeCodePath.test(text)) || code.closest('a,.reply-path')) continue;
    codeCandidates.push([code, text]);
    candidates.add(text);
  }
  const walker = doc.createTreeWalker(root, 4);
  const nodes = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!n.parentElement?.closest('a,pre,code,.reply-path,.md-math,.md-mermaid,svg') && /[\\/]/.test(n.data)) nodes.push(n);
  }
  const replacements = [];
  for (const node of nodes) {
    const parts = [];
    for (const match of node.data.matchAll(TOKENS)) {
      const text = match[0].replace(/[.,;:!?)}\]]+$/, '');
      if (!text || (match.index && /[\w:/\\]/.test(node.data[match.index - 1]))) continue;
      const web = /^https?:\/\//i.test(text);
      if (web) {
        try { if (!new URL(text).hostname) continue; } catch { continue; }
      } else {
        if (!check || text === '/' || !isReplyPath(text)) continue;
        candidates.add(text);
      }
      parts.push({ text, index: match.index, web });
    }
    if (parts.length) replacements.push({ node, parts });
  }
  // Keep web links responsive even if the filesystem is slow. Each local batch is bounded.
  const pending = applyReplacements(replacements, part => part.web);
  for (const a of root.querySelectorAll('a[href]')) {
    const href = a.getAttribute('href');
    if (!/^https?:\/\//i.test(href)) continue;
    const text = a.textContent;
    const cut = text.search(/[，。；、！？]/);
    if (cut >= 0 && (href === text || href === encodeURI(text))) {
      const literal = text.slice(0, cut);
      try {
        new URL(literal);
        a.href = literal;
        a.textContent = literal;
        a.after(doc.createTextNode(text.slice(cut)));
      } catch { /* 保留原始链接 */ }
    }
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
  }
  if (!candidates.size) return;
  const requested = [...candidates].slice(0, 64);
  let verified;
  try { verified = new Set(await check(requested, cwd)); } catch { return; }
  if (renders.get(root) !== render) return;
  for (const [code, text] of codeCandidates) {
    if (root.contains(code) && code.textContent.trim() === text && verified.has(text)) markPath(code, text);
  }
  applyReplacements(pending, part => verified.has(part.text));

  function applyReplacements(entries, shouldReplace) {
    const remaining = [];
    for (const entry of entries) {
      const { node, parts } = entry;
      if (!root.contains(node)) continue;
      if (!parts.some(shouldReplace)) { remaining.push(entry); continue; }
      let from = 0;
      let skipped = [];
      const fragment = doc.createDocumentFragment();
      const appendText = end => {
        const segment = doc.createTextNode(node.data.slice(from, end));
        if (skipped.length) remaining.push({ node: segment, parts: skipped });
        skipped = [];
        fragment.append(segment);
      };
      for (const part of parts) {
        if (!shouldReplace(part)) { skipped.push({ ...part, index: part.index - from }); continue; }
        appendText(part.index);
        const tag = doc.createElement(part.web ? 'a' : 'span');
        tag.textContent = part.text;
        if (part.web) tag.href = part.text;
        else markPath(tag, part.text);
        fragment.append(tag);
        from = part.index + part.text.length;
      }
      appendText(node.data.length);
      node.replaceWith(fragment);
    }
    return remaining;
  }
}

function markPath(el, text) {
  el.classList.add('reply-path');
  detectedPaths.set(el, text);
  el.dataset.khReplyPath = text;
  el.title = 'Ctrl + 点击打开；Shift + 点击定位';
}
