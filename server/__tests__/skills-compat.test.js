/**
 * 技能格式兼容：KH 以前只认「扁平 .md + 单行 frontmatter」，
 * 而主流 agent（~/.agents/skills、Claude Code、Codex）用的是
 * 「<name>/SKILL.md + references/*.md」，且 description 常写成 YAML 折叠块 `>`。
 *
 * 两处不兼容都会让技能「看见了等于没看见」：
 *   · 目录形态扫不到 → 技能根本不进清单；
 *   · 折叠块解析成 ">" → 描述是空的，模型不知道它干什么，永远不会 load。
 *
 * 这里直接调源码里的三个纯函数验证（它们没有副作用，只吃路径和文本）。
 */
import { afterAll, describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SRC = fs.readFileSync(path.resolve(__dirname, '../routes/ai.js'), 'utf8');

import api from '../utils/agent-skills.js';

describe('frontmatter', () => {
  it('单行描述（KH 原生形态）', () => {
    const { meta } = api.parseFrontmatter('---\nname: x\ndescription: 一句话\ntechnologies: [a, b]\n---\nbody');
    expect(meta.name).toBe('x');
    expect(meta.description).toBe('一句话');
  });

  it('折叠块 > 把多行拼成一句（主流形态）', () => {
    const raw = ['---', 'name: agent-reach', 'description: >', '  第一行', '  第二行', '  第三行', '---', '正文'].join('\n');
    const { meta, body } = api.parseFrontmatter(raw);
    expect(meta.description.trim()).toBe('第一行 第二行 第三行');
    expect(body.trim()).toBe('正文');
  });

  it('字面块 | 保留换行', () => {
    const raw = ['---', 'name: x', 'description: |', '  第一行', '  第二行', '---', ''].join('\n');
    expect(api.parseFrontmatter(raw).meta.description).toBe('第一行\n第二行\n');
  });

  it('剥掉引号', () => {
    expect(api.parseFrontmatter('---\nname: "带引号"\n---\n').meta.name).toBe('带引号');
  });

  it('没有 frontmatter 时整篇都是正文', () => {
    const r = api.parseFrontmatter('就是一段正文');
    expect(r.meta).toEqual({});
    expect(r.body).toBe('就是一段正文');
  });
});

describe('parseSkillFile', () => {
  it('目录形态：名字取 frontmatter，dir 记下技能目录', () => {
    const dir = path.resolve('/tmp/skills/agent-reach');
    const s = api.parseSkillFile(path.join(dir, 'SKILL.md'), '---\nname: agent-reach\ndescription: d\n---\n正文', dir);
    expect(s.name).toBe('agent-reach');
    expect(s.dir).toBe(dir);
    expect(s.body).toBe('正文');
  });

  it('扁平形态：没有 frontmatter 名字时用文件名', () => {
    const s = api.parseSkillFile(path.resolve('/tmp/skills/git-commit.md'), '正文');
    expect(s.name).toBe('git-commit');
    expect(s.dir).toBe(null);
  });
});

describe('readSkillEntries', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-skills-'));
  fs.mkdirSync(path.join(tmp, 'agent-reach', 'references'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'agent-reach', 'SKILL.md'), '---\nname: agent-reach\n---\n');
  fs.writeFileSync(path.join(tmp, 'agent-reach', 'references', 'search.md'), '# search');
  fs.writeFileSync(path.join(tmp, 'flat.md'), '---\nname: flat\n---\n');
  fs.mkdirSync(path.join(tmp, 'no-skillmd'), { recursive: true });

  const ents = api.readSkillEntries(tmp);
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('目录形态：<name>/SKILL.md 被识别，且带 dir', () => {
    const hit = ents.find((e) => e.file.endsWith(path.join('agent-reach', 'SKILL.md')));
    expect(hit).toBeTruthy();
    expect(hit.dir).toBe(path.join(tmp, 'agent-reach'));
  });

  it('扁平 .md 也被识别', () => {
    expect(ents.some((e) => e.file.endsWith('flat.md'))).toBe(true);
  });

  it('references/*.md 不会被当成独立技能', () => {
    expect(ents.some((e) => e.file.includes('references'))).toBe(false);
  });

  it('没有 SKILL.md 的目录被忽略', () => {
    expect(ents.some((e) => e.file.includes('no-skillmd'))).toBe(false);
  });
});

describe('技能来源', () => {
  it('skillSourceDirs 里含 ~/.agents/skills 且排在自定义之后（后者覆盖前者）', () => {
    const fnSrc = SRC.slice(SRC.indexOf('function skillSourceDirs('), SRC.indexOf('function listSkills('));
    expect(fnSrc).toContain(".agents");
    const iCustom = fnSrc.indexOf("SKILLS_CUSTOM_DIR");
    const iAgents = fnSrc.indexOf(".agents");
    expect(iAgents).toBeGreaterThan(iCustom);
  });

  it('listSkills 给每项都打上 source 与 source_dir', () => {
    // listSkills 依赖真实目录，这里只校验源码里确实赋了这两个字段
    const fnSrc = SRC.slice(SRC.indexOf('function listSkills('), SRC.indexOf('async function skillMentionsIn('));
    expect(fnSrc).toContain('s.source = src.label');
    expect(fnSrc).toContain('s.source_dir = src.dir');
  });
});

/**
 * 「包 + 子技能」结构：remotion 那套装法是入口技能目录里带着 11 个子技能副本，
 * 顶层又各装一份。清单里 15 个名字平铺 → 模型随手挑一个试错；
 * 认出父子后清单只列入口，子技能折进括号。
 */
describe('父子技能识别', () => {
  it('listSkills 的源码里用「子目录名 == 顶层技能名」做判据', () => {
    const fn = SRC.slice(SRC.indexOf('function listSkills('), SRC.indexOf('async function skillMentionsIn('));
    expect(fn).toContain('byNameLower');
    expect(fn).toContain('child.parent = s.name');
    // 不能用「子目录里有 SKILL.md」判：包里的子目录放的是 REFERENCE.md
    expect(fn).not.toContain("path.join(childDir, 'SKILL.md')");
  });

  it('system prompt 只列入口，并说明子技能数量', () => {
    expect(SRC).toContain('个入口 / 共');
    expect(SRC).toContain('先 load 它，再按它里面的指引取子技能');
  });


});
