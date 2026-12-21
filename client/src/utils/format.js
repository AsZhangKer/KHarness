import { marked } from 'marked';
import DOMPurify from 'dompurify';
import '../styles/hljs.css';
import { highlightCode, normalizeLang, escapeHtml, langFromPath, highlightToLines } from './highlight';

marked.setOptions({ gfm: true, breaks: true });

// Let Markdown own code spans, fenced/indented blocks and links. Math is an inline token,
// not a text replacement over already-sanitized HTML (which could touch HTML attributes).
const math = {
  name: 'khMath',
  level: 'inline',
  start(src) {
    const i = src.search(/[$\\]/);
    return i < 0 ? undefined : i;
  },
  tokenizer(src) {
    const block = src.startsWith('$$') || src.startsWith('\\[');
    const parens = src.startsWith('\\(');
    const dollar = src.startsWith('$') && !block;
    if (!block && !parens && !dollar) return;
    if (dollar && /^\$[\s$]/.test(src)) return;
    const start = dollar ? 1 : 2;
    const closer = dollar ? '$' : parens ? '\\)' : src[0] === '$' ? '$$' : '\\]';
    // Bound scanning and KaTeX work on incomplete/massive stream fragments.
    for (let i = start; i < Math.min(src.length, start + 8192); i++) {
      if (dollar && src[i] === '\n') return;
      if (src.startsWith(closer, i)) {
        const tex = src.slice(start, i);
        if (!tex.trim() || (dollar && (/\s$/.test(tex) || /[\d$]/.test(src[i + 1] || '')))) return;
        // Preserve currency in prose, without dropping numeric expressions such as $2x+1$.
        if (dollar && /^\d/.test(tex) && !/^[\d.,]+(?:[A-Za-z][\w]*|\s*[+*/^_=<>-]|\[A-Za-z])/.test(tex)) return;
        return { type: 'khMath', raw: src.slice(0, i + closer.length), tex, block };
      }
      if (src[i] === '\\') i++;
    }
  },
  renderer({ raw, tex, block }) {
    return '<span class="md-math' + (block ? ' md-math-block' : '') + '" data-display="' + Number(block) + '" data-src="' + escapeHtml(tex) + '">' + escapeHtml(raw) + '</span>';
  },
};

function renderCode(code, lang) {
  const raw = String(lang || '').trim().toLowerCase();
  const language = normalizeLang(lang);
  // mermaid 不在这里出图：出图要等 DOM 挂上、库还得分包懒加载（utils/mermaid.js），
  // 这里只留一个带源码的容器，渲染失败就永远是那段源码，不会出现空白块。
  // 判的是**原始 infostring**：normalizeLang 不认识的都归成 ''（→ 显示成 text），
  // 拿归一化后的值去比 mermaid 永远不成立（第一版就是这么错的，测试才抓出来）。
  if (raw === 'math') {
    return math.renderer({ raw: code, tex: code.trim(), block: true });
  }
  if (raw === 'mermaid') {
    // 源码只放在容器内的 <pre> 里，不走 data-* —— DOMPurify 会把自定义属性剥掉，
    // 到那时图永远画不出来、还表现为「mermaid 没装好」，很难查（第一版就栽在这）。
    return `<div class="md-mermaid"><pre class="md-mermaid-src"><code>${escapeHtml(code)}</code></pre></div>`;
  }
  const body = language ? highlightCode(code, language) : escapeHtml(code);
  const cls = 'hljs' + (language ? ` language-${language}` : '');
  return (
    `<div class="md-code"><div class="md-code-bar"><span class="md-code-lang">${escapeHtml(language || 'text')}</span></div>` +
    `<pre><code class="${cls}">${body}</code></pre></div>`
  );
}

marked.use({
  extensions: [math],
  renderer: {
    code(token, infostring) {
      const text = typeof token === 'object' && token !== null ? token.text : token;
      const lang = typeof token === 'object' && token !== null ? token.lang : infostring;
      return renderCode(String(text ?? ''), lang);
    },
  },
});

export function renderMarkdown(md) {
  if (typeof md !== 'string' || !md) return '';
  // 开发版性能采样读的就是这个计数器（stores/perfwatch.js）：一轮流式里到底重排了多少次 markdown
  const st = window.__khRenderStats || (window.__khRenderStats = { md: 0, hit: 0, miss: 0 });
  st.md++;
  const html = marked.parse(md);
  const clean = DOMPurify.sanitize(html, {
    ADD_ATTR: ['target', 'rel'],
    // KaTeX 出来的 HTML 全是 span 加 style/class，SVG 分支给 MathML 兜底用；
    // 白名单不加这些的话公式会被剥成纯文本，看起来就是「公式没渲染」。
    ADD_TAGS: ['use'],
    ADD_URI_SAFE_ATTR: ['style', 'class'],
    FORBID_TAGS: ['style', 'form', 'input', 'button', 'iframe', 'embed', 'object'],
    FORBID_ATTR: ['onerror', 'onload', 'onclick', 'onmouseover'],
  });
  return clean.replace(
    /<div class="md-code-bar">/g,
    '<div class="md-code-bar"><button type="button" class="md-copy" title="复制代码"><i class="far fa-copy"></i><span>复制</span></button>'
  );
}

export { highlightCode, highlightToLines, langFromPath, normalizeLang, escapeHtml };

export function formatTokens(n) {
  const v = Number(n) || 0;
  return v.toLocaleString();
}

/** K/M 缩写：1234 → 1.2K，1200000 → 1.2M */
export function formatCompact(n) {
  const v = Number(n) || 0;
  if (Math.abs(v) >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  if (Math.abs(v) >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
  return String(v);
}

export function formatCost(n) {
  const v = Number(n) || 0;
  return `¥ ${v.toFixed(4)}`;
}

export function shortPath(p) {
  if (!p) return '';
  const s = String(p);
  return s.length > 42 ? '…' + s.slice(-41) : s;
}
