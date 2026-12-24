import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

describe('输入框自定义光标：长词/URL 软换行时不能把镜像换行拆开', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '../src/ui/useSmoothCaret.js'), 'utf8');

  it('非空输入用单个文本节点 + 折叠 Range 量光标，不往单词中间塞零宽空格', () => {
    expect(src).toContain('document.createRange()');
    expect(src).toContain('range.setStart(node, at)');
    expect(src).not.toContain('mirror.replaceChildren(el.value.slice(0, at), marker, el.value.slice(at));');
    // ZWSP 只允许用于空输入的光标占位；非空输入不应走这条分支
    expect(src).toMatch(/if \(!el\.value\)\s*\{[^}]*\\u200b/s);
  });

  it('换行符后的光标位置不走 Chromium 130 会返回上一行的 Range，改用空 span 标记', () => {
    expect(src).toContain("at > 0 && el.value[at - 1] === '\\n'");
    expect(src).toContain('document.createTextNode(el.value.slice(0, at)), marker, document.createTextNode(el.value.slice(at))');
  });

  it('Range 返回全零矩形时也退回空 span，零高标记按行盒顶部定位', () => {
    expect(src).toContain('if (!r.width && !r.height && !r.top && !r.left)');
    expect(src).toContain('const y = r.height');
    expect(src).toContain(': r.top - origin.top - el.scrollTop + el.clientTop;');
  });
});
