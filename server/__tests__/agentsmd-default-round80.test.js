/**
 * 全局系统提示词：启动时若全局 AGENTS.md 不存在或为空，自动写入出厂模板。
 * 用临时目录测真实写盘，不碰本机 ~/.kharness。
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'module';

const nodeRequire = createRequire(import.meta.url);
const agentsmd = nodeRequire('../utils/agentsmd.js');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'kh-agents-default-'));
}

describe('全局系统提示词启动兜底', () => {
  it('目录/文件都不存在：写入出厂模板，四个占位符齐全', () => {
    const dir = path.join(tempDir(), 'global');
    const r = agentsmd.ensureGlobalDefaultAt(dir);
    expect(r.written).toBe(true);
    const file = path.join(dir, 'AGENTS.md');
    expect(r.file).toBe(file);
    const content = fs.readFileSync(file, 'utf8');
    expect(content).toBe(agentsmd.GLOBAL_DEFAULT_CONTENT);
    expect(content).toContain('使用用户的语言。');
    expect(content).toContain('现在是 {date}, {time}, 你在{os}上, 工作目录为 {cwd} .');
    expect(content).toContain('- 任何要安装的依赖/软件，先 ask_user 说明「装什么、为什么要、多大体积、装到哪」，等用户回答再动手。');
    expect(content).toContain('- skills存放在 ~/.agents/skills/ 下');
  });

  it('文件存在但为空 / 只有空白：照样补上模板', () => {
    const dir = tempDir();
    const file = path.join(dir, 'AGENTS.md');
    fs.writeFileSync(file, '  \n\t\n', 'utf8');
    const r = agentsmd.ensureGlobalDefaultAt(dir);
    expect(r.written).toBe(true);
    expect(fs.readFileSync(file, 'utf8')).toBe(agentsmd.GLOBAL_DEFAULT_CONTENT);
  });

  it('已有非空内容：一个字都不改，也不新建另一份', () => {
    const dir = tempDir();
    const file = path.join(dir, 'AGENTS.md');
    const custom = '我自己的全局提示词\n';
    fs.writeFileSync(file, custom, 'utf8');
    const r = agentsmd.ensureGlobalDefaultAt(dir);
    expect(r.written).toBe(false);
    expect(r.file).toBe(file);
    expect(fs.readFileSync(file, 'utf8')).toBe(custom);
  });

  it('只有 AGENT.md 且非空：沿用旧文件名，不覆盖', () => {
    const dir = tempDir();
    const legacy = path.join(dir, 'AGENT.md');
    fs.writeFileSync(legacy, '旧的全局规范\n', 'utf8');
    const r = agentsmd.ensureGlobalDefaultAt(dir);
    expect(r.written).toBe(false);
    expect(r.file).toBe(legacy);
    expect(fs.readFileSync(legacy, 'utf8')).toBe('旧的全局规范\n');
    expect(fs.existsSync(path.join(dir, 'AGENTS.md'))).toBe(false);
  });

  it('服务启动路径真的调了它（不是只写了个没人用的函数）', () => {
    const index = fs.readFileSync(path.resolve(__dirname, '../index.js'), 'utf8');
    expect(index).toMatch(/agentsmd'\)\.ensureGlobalDefault\(\)/);
    expect(index).toContain('已生成全局默认提示词');
  });
});
