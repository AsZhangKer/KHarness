/**
 * 左栏「哪几行被手动折叠了」的落点：localStorage，存的是一份**折叠清单**（不在清单里 = 展开）。
 *
 * 为什么存折叠而不是存展开：新出现的项目/连接默认就该展开。存展开清单的话「第一次见到这一行」
 * 必须猜一次默认值 —— remoteStore 原来那句 `had.size === 0 ? true : opened.has(id)` 猜的就是它，
 * 而刷新一次页面在它眼里也算「第一次」，于是折叠全丢（他第七十四轮报的「项目、远程服务器折叠没持久化」，
 * 另一半原因是 chatStore.refreshTree 每轮都直接写 open:true —— 发一条消息就全展开回来）。
 * 存折叠清单没有这个歧义，清单本身也短。
 *
 * 键前缀：p = 项目（含远程主机下面的远端项目，都是 projects 表的行），h = 远程连接，
 * cats = 左栏大类（项目 / 远程连接 / 自由会话）折叠清单。
 */
const KEY = 'kh.rail_collapsed';

function readSet() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '[]');
    return new Set(Array.isArray(raw) ? raw.map(String) : []);
  } catch {
    return new Set();
  }
}

/** 这一行现在是不是折叠的（没存过 = 展开） */
export function isCollapsed(kind, id) {
  return readSet().has(`${kind}${Number(id) || 0}`);
}

/** 记住一次折叠/展开（on=true 表示折叠起来） */
export function setCollapsed(kind, id, on) {
  const key = `${kind}${Number(id) || 0}`;
  const set = readSet();
  if (on) set.add(key);
  else set.delete(key);
  writeSet(set);
}

function writeSet(set) {
  try {
    localStorage.setItem(KEY, JSON.stringify([...set]));
  } catch { /* 存不上也只是这次不记，不该打断界面 */ }
}

const CAT_NAMES = ['projects', 'hosts', 'free'];
const RAIL_CAT_ORDER_KEY = 'kh.rail_cat_order';
/** 三大类的竖直排列顺序：默认「项目 / 远程连接 / 自由会话」，用户拖动后落 localStorage。 */
export function normalizeRailCatOrder(raw) {
  const out = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const key = String(item || '');
      if (CAT_NAMES.includes(key) && !out.includes(key)) out.push(key);
    }
  }
  for (const key of CAT_NAMES) if (!out.includes(key)) out.push(key);
  return out;
}

export function loadRailCatOrder(key = RAIL_CAT_ORDER_KEY) {
  try {
    return normalizeRailCatOrder(JSON.parse(localStorage.getItem(key) || 'null'));
  } catch {
    return normalizeRailCatOrder(null);
  }
}

export function saveRailCatOrder(order, key = RAIL_CAT_ORDER_KEY) {
  const clean = normalizeRailCatOrder(order);
  try { localStorage.setItem(key, JSON.stringify(clean)); } catch { /* 存不上只是这次不记 */ }
  return clean;
}
/**
 * 左栏大类折叠状态：和项目/连接共用同一份折叠清单。
 * 旧版单独存在 kh.rail.cats（只存布尔值，没被页面切换/重启冲掉才怪）；这里首次读取时兼容迁移。
 */
export function loadRailCats(legacyKey = 'kh.rail.cats') {
  const set = readSet();
  if (set.has('cats')) {
    return {
      projects: !set.has('cat:projects'),
      hosts: !set.has('cat:hosts'),
      free: !set.has('cat:free'),
    };
  }
  try {
    const raw = JSON.parse(localStorage.getItem(legacyKey) || 'null');
    if (raw && typeof raw === 'object') {
      const migrated = {
        projects: raw.projects !== false,
        hosts: raw.hosts !== false,
        free: raw.free !== false,
      };
      saveRailCats(migrated);
      return migrated;
    }
  } catch { /* 旧格式坏了就用默认展开 */ }
  return { projects: true, hosts: true, free: true };
}

export function saveRailCats(cats) {
  const set = readSet();
  for (const name of CAT_NAMES) {
    if (cats && cats[name] === false) set.add(`cat:${name}`);
    else set.delete(`cat:${name}`);
  }
  set.add('cats');
  writeSet(set);
}
