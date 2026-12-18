import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import paste from '../utils/paste-documents.js';

let tmp;
let docs;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-paste-test-'));
  docs = paste.createPasteDocuments({ tmp });
});
afterEach(() => { docs.clear(); fs.rmSync(tmp, { recursive: true, force: true }); });

describe('临时粘贴文档', () => {
  it('只让所属会话读取，结束后删除文件并保留无正文标记', () => {
    const content = '日志第一行\n日志第二行';
    const { id, marker } = docs.add(42, content, 1);
    const folder = fs.readdirSync(tmp)[0];
    expect(fs.readFileSync(path.join(tmp, folder, id + '.txt'), 'utf8')).toBe(content);
    expect(marker).not.toContain(content);
    expect(docs.describe(id, 1)).not.toContain(tmp);
    expect(docs.read(`kh-paste:${id}`, 7, 1, 1).error).toBeTruthy();
    expect(docs.read(`kh-paste:${id}`, 42, 1, 1).output).toContain('下一页 offset=2');
    expect(docs.read(`kh-paste:${id}`, 42, 2, 1).output).toContain('日志第二行');
    docs.drop(id);
    expect(fs.readdirSync(tmp)).toEqual([]);
    expect(docs.describe(id, 1)).toContain('已清理');
    expect(docs.read(`kh-paste:${id}`, 42).error).toBeTruthy();
  });
  it('长单行仍可分页，不扫描或删除未登记的文件', () => {
    const sentinel = path.join(tmp, 'unrelated.txt');
    fs.writeFileSync(sentinel, 'keep');
    const { id } = docs.add(1, '长'.repeat(8000) + '末尾', 1);
    expect(docs.read(`kh-paste:${id}`, 1, 16, 1).output).toContain('末尾');
    docs.clear();
    expect(fs.readFileSync(sentinel, 'utf8')).toBe('keep');
  });
  it('校验件数、总字节和输入结构', () => {
    expect(paste.validateDocuments([])).toBe(true);
    expect(paste.validateDocuments(['正文'])).toBe(true);
    expect(paste.validateDocuments(Array(6).fill('正文'))).toBe(false);
    expect(paste.validateDocuments(['字'.repeat(paste.MAX_BYTES / 2)])).toBe(false);
    expect(paste.validateDocuments([{ path: 'foo' }])).toBe(false);
  });
});
