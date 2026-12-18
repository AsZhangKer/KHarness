import { describe, expect, it } from 'vitest';
import { shouldAttachPaste, PASTE_ONLY } from '../src/utils/paste-documents.js';

describe('长文本粘贴', () => {
  it('只转换超过 256 个 Unicode 字符的文本', () => {
    expect(shouldAttachPaste('字'.repeat(256))).toBe(false);
    expect(shouldAttachPaste('字'.repeat(257))).toBe(true);
    expect(shouldAttachPaste('😀'.repeat(256))).toBe(false);
    expect(shouldAttachPaste('😀'.repeat(257))).toBe(true);
    expect(shouldAttachPaste(' '.repeat(1000))).toBe(false);
  });
  it('恢复草稿时只去掉临时文档标记', () => {
    const content = `前言 [[paste:${'a'.repeat(32)}:1]][[img:abcdef]]`;
    expect(content.replace(PASTE_ONLY, '')).toBe('前言 [[img:abcdef]]');
  });
});
