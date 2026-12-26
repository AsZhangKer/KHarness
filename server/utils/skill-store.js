const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { prepareSkillImport, readSkillEntries, MAX_SKILL_BYTES } = require('./agent-skills');

const SKILL_KEY = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const REV = /^[0-9a-f-]{36}$/;
const stat = (p) => fs.lstatSync(p, { throwIfNoEntry: false });
const digest = (text) => createHash('sha256').update(text).digest('hex');
function directory(p) {
  fs.mkdirSync(p, { recursive: true });
  if (!stat(p)?.isDirectory()) throw new Error('技能存储目录不可用。');
}
function atomicText(file, text, exists) {
  const tmp = path.join(path.dirname(file), `.skill-${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(tmp, text, { flag: 'wx' });
    if (exists) fs.renameSync(tmp, file);
    else fs.linkSync(tmp, file);
  } finally { fs.rmSync(tmp, { force: true }); }
}

function makeSkillStore(root, historyRoot) {
  const entries = () => {
    if (stat(root) && !stat(root).isDirectory()) throw new Error('自定义技能目录不可用。');
    return readSkillEntries(root);
  };
  function locate(key) {
    const dir = path.join(root, key);
    const flat = path.join(root, `${key}.md`);
    const standard = path.join(dir, 'SKILL.md');
    const ds = stat(dir);
    if (ds && !ds.isDirectory()) throw new Error('技能目录不可用。');
    const ss = stat(standard);
    const ls = stat(flat);
    if ((ss && !ss.isFile()) || (ls && !ls.isFile())) throw new Error('技能入口不是普通文件。');
    return { dir, flat, standard, file: ss ? standard : ls ? flat : null, ss, ls, ds };
  }
  function revision(meta, before) {
    directory(path.dirname(historyRoot));
    directory(historyRoot);
    const id = randomUUID();
    const dir = path.join(historyRoot, id);
    fs.mkdirSync(dir);
    if (before != null) fs.writeFileSync(path.join(dir, 'before.md'), before);
    fs.writeFileSync(path.join(dir, 'revision.json'), JSON.stringify({ ...meta, id, created_at: new Date().toISOString() }));
    return { id, dir };
  }
  function getHistory(id) {
    if (!REV.test(id || '') || !stat(historyRoot)?.isDirectory()) return null;
    const dir = path.join(historyRoot, id);
    const file = path.join(dir, 'revision.json');
    if (!stat(dir)?.isDirectory() || !stat(file)?.isFile()) return null;
    return { dir, meta: JSON.parse(fs.readFileSync(file, 'utf8')) };
  }
  function execute(args = {}) {
    const action = String(args.action || '').trim().toLowerCase();
    if (action === 'list') {
      return { skills: entries().map(({ file, dir }) => ({ key: dir ? path.basename(dir) : path.basename(file, path.extname(file)), format: dir ? 'standard' : 'single' })) };
    }
    const key = String(args.key || '').trim();
    if (key.length > 64 || !SKILL_KEY.test(key)) return { error: '请输入有效的技能存储名称。', status: 400 };
    entries();
    const loc = locate(key);
    const fmt = loc.ss ? 'standard' : 'single';
    if (action === 'history') {
      const ids = stat(historyRoot)?.isDirectory() ? fs.readdirSync(historyRoot) : [];
      return { revisions: ids.map(getHistory).filter(r => r?.meta.key === key).map(r => ({ ...r.meta, restored: !!stat(path.join(r.dir, 'restored')) })).sort((a, b) => b.created_at.localeCompare(a.created_at)) };
    }
    if (action === 'get') {
      if (!loc.file) return { error: '自定义技能不存在。', status: 404 };
      if (stat(loc.file).size > MAX_SKILL_BYTES) return { error: '技能入口超过 200 KB。', status: 400 };
      const content = fs.readFileSync(loc.file, 'utf8');
      return { key, content, format: fmt, version: digest(content) };
    }
    if (action === 'create' || action === 'update') {
      if (action === 'create' && loc.file) return { error: '同名技能已存在。', status: 409, exists: true };
      if (action === 'update' && !loc.file) return { error: '自定义技能不存在。', status: 404 };
      const format = args.format || (loc.file ? fmt : 'standard');
      if (!['single', 'standard'].includes(format) || (loc.file && format !== fmt)) return { error: '格式须为 single 或 standard；更新时不能改变现有格式。', status: 400 };
      const skill = prepareSkillImport({ ...args, name: key });
      if (skill.error) return { error: skill.error, status: 400 };
      directory(root);
      if (format === 'standard') directory(loc.dir);
      const file = format === 'standard' ? loc.standard : loc.flat;
      if (loc.file && stat(loc.file).size > MAX_SKILL_BYTES) return { error: '旧版技能入口超过 200 KB，请手动处理。', status: 400 };
      const before = loc.file ? fs.readFileSync(loc.file) : null;
      if (args.version && (!before || digest(before) !== args.version)) return { error: '技能已被修改，请重新读取后再试。', status: 409 };
      const rev = before && revision({ key, action: 'update', format, after: digest(skill.text) }, before);
      atomicText(file, skill.text, !!before);
      return { key, format, file, revision_id: rev?.id, version: digest(skill.text) };
    }
    if (action === 'delete') {
      if (!loc.file) return { error: '自定义技能不存在。', status: 404 };
      const rev = revision({ key, action: 'delete', format: fmt });
      const entries = [[loc.ss && loc.dir, 'standard'], [loc.ls && loc.flat, 'single.md']].filter(([from]) => from);
      const moved = [];
      try {
        for (const [from, name] of entries) { const to = path.join(rev.dir, name); fs.renameSync(from, to); moved.push([from, to]); }
      } catch (e) {
        for (const [from, to] of moved.reverse()) fs.renameSync(to, from);
        throw e;
      }
      return { key, recycled: true, revision_id: rev.id };
    }
    if (action === 'rollback') {
      const rev = getHistory(args.revision_id);
      if (!rev || rev.meta.key !== key || stat(path.join(rev.dir, 'restored'))) return { error: '找不到可恢复的修订。', status: 404 };
      if (rev.meta.action === 'update') {
        if (!loc.file || fmt !== rev.meta.format || digest(fs.readFileSync(loc.file)) !== rev.meta.after) return { error: '当前版本与该修订不连续，未覆盖技能。', status: 409 };
        const before = fs.readFileSync(path.join(rev.dir, 'before.md'));
        atomicText(loc.file, before, true);
      } else {
        directory(root);
        const entries = [['standard', loc.dir], ['single.md', loc.flat]].map(([name, to]) => [path.join(rev.dir, name), to]).filter(([from]) => stat(from));
        if (!entries.length || loc.file || entries.some(([, to]) => stat(to))) return { error: '原位置已被占用或快照不存在，未覆盖技能。', status: 409 };
        const moved = [];
        try {
          for (const [from, to] of entries) { fs.renameSync(from, to); moved.push([from, to]); }
        } catch (e) {
          for (const [from, to] of moved.reverse()) fs.renameSync(to, from);
          throw e;
        }
      }
      fs.writeFileSync(path.join(rev.dir, 'restored'), '1');
      return { key, restored: true, revision_id: rev.meta.id };
    }
    return { error: '未知技能操作。', status: 400 };
  }
  function recycleList() {
    if (!stat(historyRoot)?.isDirectory()) return [];
    return fs.readdirSync(historyRoot).map(getHistory).filter(r => r?.meta.action === 'delete'
      && !stat(path.join(r.dir, 'restored')) && (stat(path.join(r.dir, 'standard')) || stat(path.join(r.dir, 'single.md'))))
      .map(({ meta }) => ({ key: meta.key, revision_id: meta.id, created_at: meta.created_at }));
  }
  return { execute, recycleList };
}

module.exports = { makeSkillStore };
