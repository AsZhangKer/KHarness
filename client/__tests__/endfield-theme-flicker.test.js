/**
 * 终末地主题整屏闪烁回归：Vue scoped CSS 对 `:global(前缀) 后代` 的编译会丢掉后代选择器，
 * 把声明直接落到 <html>/:root 上。ChatComposer 的 idle 光标闪烁因此变成整页 opacity 0/1 交替。
 * 这里同时锁源码写法和实际 scoped 编译产物。
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { parse, compileStyle } from '@vue/compiler-sfc';

const SRC = path.resolve(__dirname, '../src');

function walk(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p, out);
    else if (ent.name.endsWith('.vue')) out.push(p);
  }
  return out;
}

function scopedCss(rel) {
  const file = path.resolve(SRC, rel);
  const src = fs.readFileSync(file, 'utf8');
  const { descriptor } = parse(src, { filename: file });
  return descriptor.styles
    .filter((st) => st.scoped)
    .map((st) => compileStyle({ source: st.content, filename: file, id: 'data-v-regression', scoped: true }).code)
    .join('\n');
}

const BAD_GLOBAL_PREFIX = /:global\((?:[^()'"]|'[^']*'|"[^"]*"|\([^()]*\))*\)\s+[^\s{,]/;

describe('终末地主题不再落成整页闪烁', () => {
  it('所有 scoped 样式都把后代写在 :global(...) 内部', () => {
    const bad = [];
    for (const file of walk(SRC)) {
      const src = fs.readFileSync(file, 'utf8');
      const { descriptor } = parse(src, { filename: file });
      for (const st of descriptor.styles) {
        if (!st.scoped) continue;
        const css = st.content.replace(/\/\*[\s\S]*?\*\//g, '');
        // `\s+` 同时覆盖单行/多行的 `:global(前缀) 后代` 写法。
        if (BAD_GLOBAL_PREFIX.test(css)) bad.push(path.relative(SRC, file));
      }
    }
    expect(bad).toEqual([]);
  });

  it('ChatComposer 的终末地光标与录音规则编译后仍带目标后代，不落到 :root', () => {
    const css = scopedCss('features/chat/ChatComposer.vue');
    expect(css).toMatch(/:root\[data-theme='endfield'\] \.comp-wrap\.comp \.typing-caret\.idle\s*\{[^}]*animation:/);
    expect(css).toMatch(/:root\[data-theme='endfield'\] \.voice-btn\.recording\s*\{/);
    expect(css).not.toMatch(/:root\[data-theme='endfield'\]\s*\{/);
  });

  it('MessageQueue / ChatPage / JumpRail 的终末地及关闭动效规则仍限定在后代上', () => {
    const queue = scopedCss('features/chat/MessageQueue.vue');
    expect(queue).toMatch(/:root\[data-theme='endfield'\] \.queue-wrap\s*\{[^}]*max-width:\s*none/);
    expect(queue).toMatch(/html\[data-motion='off'\] \.qb-chevron\s*\{[^}]*transition:\s*none/);

    const page = scopedCss('features/chat/ChatPage.vue');
    expect(page).toMatch(/html\[data-motion='off'\] \.ta-fold,\s*html\[data-motion='off'\] \.ta-expand i\s*\{[^}]*transition:\s*none/);

    const jump = scopedCss('components/chat/JumpRail.vue');
    expect(jump).toMatch(/html\[data-motion='off'\] \.dot\s*\{[^}]*transform:\s*none/);
  });
});
