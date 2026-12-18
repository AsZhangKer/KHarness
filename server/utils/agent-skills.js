const fs = require('node:fs');
const path = require('node:path');
const YAML = require('yaml');

const MAX_SKILL_BYTES = 200 * 1024;
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

function parseFrontmatter(raw) {
  const text = String(raw ?? '').replace(/^\uFEFF/, '');
  const block = /^---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m.exec(text);
  if (!block || block.index !== 0) {
    return { meta: {}, body: text, error: /^---[ \t]*\r?\n/.test(text) ? 'YAML 元数据缺少结束分隔线。' : '' };
  }
  const body = text.slice(block[0].length);
  try {
    const meta = YAML.parse(block[1], { maxAliasCount: 0, uniqueKeys: true, strict: true, logLevel: 'error' });
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) throw new Error('mapping required');
    return { meta, body, error: '' };
  } catch {
    return { meta: {}, body, error: 'YAML 元数据无效：请检查缩进、重复键和别名。' };
  }
}

function isSkillName(name) {
  return typeof name === 'string' && name.length <= 64 && NAME.test(name) && !WINDOWS_DEVICE.test(name);
}

function validateMetadata(meta, dirName) {
  const problems = [];
  if (!isSkillName(meta.name)) problems.push('name 须为 1–64 个小写字母、数字或单连字符，且不能以连字符开头或结尾。');
  else if (dirName && meta.name !== dirName) problems.push('name 必须与技能目录名一致。');
  if (typeof meta.description !== 'string' || !meta.description.trim() || meta.description.length > 1024) problems.push('description 须为 1–1024 字符。');
  if (meta.compatibility !== undefined && (typeof meta.compatibility !== 'string' || !meta.compatibility.trim() || meta.compatibility.length > 500)) problems.push('compatibility 须为 1–500 字符。');
  if (meta.license !== undefined && typeof meta.license !== 'string') problems.push('license 须为字符串。');
  if (meta['allowed-tools'] !== undefined && typeof meta['allowed-tools'] !== 'string') problems.push('allowed-tools 须为字符串。');
  if (meta.metadata !== undefined && (!meta.metadata || typeof meta.metadata !== 'object' || Array.isArray(meta.metadata) || Object.values(meta.metadata).some(v => typeof v !== 'string'))) problems.push('metadata 须为字符串到字符串的映射。');
  return problems;
}

function prepareSkillImport({ content, name, description, filename } = {}) {
  if (typeof content !== 'string' || !content.trim()) return { error: '技能内容不能为空。' };
  if (Buffer.byteLength(content, 'utf8') > MAX_SKILL_BYTES) return { error: '技能文件大小上限为 200 KB。' };
  const { meta, body, error } = parseFrontmatter(content);
  if (error) return { error };
  const fallback = typeof filename === 'string' && !/^skill\.md$/i.test(filename) ? filename.replace(/\.(?:md|markdown)$/i, '') : '';
  const canonical = (typeof name === 'string' ? name.trim() : '') || meta.name || fallback;
  const desc = typeof description === 'string' && description.trim() ? description.trim() : (typeof meta.description === 'string' ? meta.description.trim() : meta.description);
  const normalized = { ...meta, name: canonical, description: desc };
  const problems = validateMetadata(normalized, canonical);
  if (problems.length) return { error: problems.join(' ') };
  if (!body.trim()) return { error: '技能须包含 Markdown 指令正文。' };
  const text = '---\n' + YAML.stringify(normalized, { lineWidth: 0 }) + '---\n' + body + (body.endsWith('\n') ? '' : '\n');
  if (Buffer.byteLength(text, 'utf8') > MAX_SKILL_BYTES) return { error: '规范化后的技能文件超过 200 KB。' };
  return { name: canonical, text };
}

function readSkillEntries(root) {
  const out = [];
  let items;
  try { items = fs.readdirSync(root, { withFileTypes: true }); } catch { return out; }
  // 同一个根内优先采用标准目录；继续读取旧式扁平 Markdown。
  for (const ent of items.filter(e => e.isFile()).concat(items.filter(e => e.isDirectory()))) {
    const full = path.join(root, ent.name);
    try {
      if (ent.isDirectory()) {
        const file = path.join(full, 'SKILL.md');
        if (fs.lstatSync(file).isFile()) out.push({ file, dir: full });
      } else if (/\.md$/i.test(ent.name)) out.push({ file: full, dir: null });
    } catch { /* 不完整或不可读的目录 */ }
  }
  return out;
}

function parseSkillFile(file, raw, dir = null) {
  const { meta, body, error } = parseFrontmatter(raw);
  const key = dir ? path.basename(dir) : path.basename(file).replace(/\.md$/i, '');
  const name = typeof meta.name === 'string' && meta.name.trim() ? meta.name.trim() : key;
  const diagnostics = error ? [error] : validateMetadata(meta, dir ? key : undefined);
  return {
    name, description: typeof meta.description === 'string' ? meta.description.trim() : '', body: body.trim(), dir,
    standard: !!dir && !diagnostics.length,
    diagnostics,
  };
}

function readSkillResource(dir, rel, guard) {
  if (!rel || path.isAbsolute(rel) || path.win32.isAbsolute(rel) || /^[A-Za-z]:/.test(rel)) throw new Error('请提供技能目录内的相对路径。');
  const root = fs.realpathSync(dir);
  const target = fs.realpathSync(path.resolve(root, rel));
  const within = path.relative(root, target);
  if (!within || within === '..' || within.startsWith('..' + path.sep) || path.isAbsolute(within)) throw new Error('附带文件不在技能目录内。');
  if (guard?.(target)) throw new Error('无权读取该附带文件。');
  const info = fs.statSync(target);
  if (!info.isFile() || info.size > MAX_SKILL_BYTES) throw new Error('附带文件必须是 200 KB 以内的普通文本文件。');
  const buffer = fs.readFileSync(target);
  if (buffer.includes(0)) throw new Error('该附带文件不是可直接读取的文本。');
  return buffer.toString('utf8');
}

module.exports = { parseFrontmatter, parseSkillFile, prepareSkillImport, readSkillEntries, readSkillResource, MAX_SKILL_BYTES };
