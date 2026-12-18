import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import skills from '../utils/agent-skills.js';

const fixtures = [];
afterEach(() => fixtures.splice(0).forEach(dir => fs.rmSync(dir, { recursive: true, force: true })));

describe('Agent Skills 标准导入', () => {
  it('从具有 BOM、折叠块和元数据的 SKILL.md 读取标识，而非采用文件名', () => {
    const content = '\uFEFF---\r\nname: code-review\r\ndescription: >-\r\n  审查变更。\r\n  识别测试缺口。\r\nmetadata:\r\n  version: "1.0"\r\n---\r\n# 审查流程\r\n';
    const result = skills.prepareSkillImport({ filename: 'SKILL.md', content });
    expect(result.name).toBe('code-review');
    const saved = skills.parseSkillFile('code-review/SKILL.md', result.text, 'code-review');
    expect(saved).toMatchObject({ standard: true, description: '审查变更。 识别测试缺口。', body: '# 审查流程' });
    expect(skills.parseFrontmatter(result.text).meta.metadata.version).toBe('1.0');
  });

  it('允许旧式普通 Markdown 经明确补充标识与用途后转为标准目录', () => {
    const result = skills.prepareSkillImport({ content: '# 检查', name: 'lint-check', description: '检查项目规范' });
    expect(result.text).toContain('name: lint-check');
    expect(skills.parseSkillFile('legacy.md', '# 旧文件')).toMatchObject({ name: 'legacy', standard: false, body: '# 旧文件' });
  });

  it.each(['Bad-name', 'foo--bar', '../escape', 'con', 'a'.repeat(65)])('拒绝不合法标识 %s', (name) => {
    expect(skills.prepareSkillImport({ content: '# 正文', description: '用途', name }).error).toContain('name');
  });

  it('拒绝缺 description、重复键，以及错误类型的元数据', () => {
    expect(skills.prepareSkillImport({ content: '# 正文', name: 'demo' }).error).toContain('description');
    expect(skills.prepareSkillImport({ content: '---\nname: demo\nname: other\n---\n正文' }).error).toContain('YAML');
    expect(skills.prepareSkillImport({ content: '---\nname: demo\ndescription: valid\nmetadata:\n  edition: 7\n---\n正文' }).error).toContain('metadata');
  });

  it('按需读取技能资源时不读取目录或二进制内容', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-skill-res-'));
    fixtures.push(root);
    fs.mkdirSync(path.join(root, 'references'));
    fs.writeFileSync(path.join(root, 'references', 'guide.md'), '# 示例');
    fs.writeFileSync(path.join(root, 'reference.bin'), Buffer.from([0, 1]));
    expect(skills.readSkillResource(root, 'references/guide.md')).toBe('# 示例');
    expect(() => skills.readSkillResource(root, 'references')).toThrow('普通文本');
    expect(() => skills.readSkillResource(root, 'reference.bin')).toThrow('文本');
    expect(() => skills.readSkillResource(root, 'references/guide.md', () => true)).toThrow('无权');
  });
});
