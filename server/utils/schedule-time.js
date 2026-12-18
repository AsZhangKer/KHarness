// 定时任务的时间计算（纯函数，便于单测）：全部按本机本地时区算。
const TYPES = ['daily', 'weekdays', 'weekly', 'custom', 'once', 'rrule'];
const CUSTOM_MODES = ['weekly', 'monthly'];
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0];
const WEEKDAY_CN = { 0: '日', 1: '一', 2: '二', 3: '三', 4: '四', 5: '五', 6: '六' };
const WEEKDAY_ICS = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

function validType(t) { return TYPES.includes(String(t || '')); }
function validTime(t) { return TIME_RE.test(String(t || '').trim()); }
function parseTime(t) {
  const m = TIME_RE.exec(String(t || '').trim());
  if (!m) return null;
  return { h: Number(m[1]), mi: Number(m[2]), s: Number(m[3] || 0) };
}
function validDate(d) {
  const m = DATE_RE.exec(String(d || '').trim());
  if (!m) return false;
  const y = Number(m[1]), mo = Number(m[2]), day = Number(m[3]);
  if (mo < 1 || mo > 12 || day < 1) return false;
  const dt = new Date(y, mo - 1, day);
  return dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === day;
}
function validWeekday(n) { return Number.isInteger(Number(n)) && Number(n) >= 0 && Number(n) <= 6; }
function validCustomMode(m) { return CUSTOM_MODES.includes(String(m || '')); }

function parseList(raw, min, max) {
  const arr = Array.isArray(raw) ? raw : String(raw ?? '').split(/[,，\s]+/);
  const set = new Set();
  for (const x of arr) {
    if (x === '' || x == null) continue;
    const n = Number(x);
    if (Number.isInteger(n) && n >= min && n <= max) set.add(n);
  }
  return [...set].sort((a, b) => a - b);
}
function parseWeekdays(raw) { return parseList(raw, 0, 6); }
function parseMonthDays(raw) { return parseList(raw, 1, 31); }

/* ---------------- RRULE（DTSTART + RRULE 文本） ---------------- */
function validTimeZone(tz) {
  if (!tz) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch (e) { return false; }
}
// 把指定时区的「墙上时间」换成绝对时间戳；带 TZID 的 DTSTART 不再被误当成系统时区
function wallTimeToMs(y, mo, d, h, mi, s, tz) {
  if (!tz) return new Date(y, mo - 1, d, h, mi, s).getTime();
  const target = Date.UTC(y, mo - 1, d, h, mi, s);
  let guess = target;
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });
  for (let i = 0; i < 4; i++) {
    const parts = fmt.formatToParts(new Date(guess));
    const get = (t) => Number((parts.find((p) => p.type === t) || {}).value);
    const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second'));
    const next = target - (asUtc - guess);
    if (next === guess) return guess;
    guess = next;
  }
  return guess;
}
function parseIcsDateTime(raw, tzid = '') {
  const v = String(raw || '').trim();
  let m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/i.exec(v);
  if (m) {
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    const h = Number(m[4]), mi = Number(m[5]), s = Number(m[6] || 0);
    if (m[7]) {
      return { ms: Date.UTC(y, mo - 1, d, h, mi, s), useUtc: true, tzid: '', y, mo, d, h, mi, s };
    }
    return { ms: wallTimeToMs(y, mo, d, h, mi, s, tzid), useUtc: false, tzid, y, mo, d, h, mi, s };
  }
  m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(v);
  if (m) {
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    const h = Number(m[4]), mi = Number(m[5]), s = Number(m[6] || 0);
    return { ms: wallTimeToMs(y, mo, d, h, mi, s, tzid), useUtc: false, tzid, y, mo, d, h, mi, s };
  }
  return null;
}

function parseRrule(text) {
  const rawLines = String(text || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  if (!rawLines.length) return { error: '自定义规则不能为空' };
  let dtstart = null;
  let tzid = '';
  let ruleLine = '';
  for (const line of rawLines) {
    const dm = /^DTSTART(?:;TZID=([^:;]+))?(?:;VALUE=DATE)?:(.+)$/i.exec(line);
    if (dm) {
      tzid = String(dm[1] || '');
      if (tzid && !validTimeZone(tzid)) return { error: `DTSTART 的时区无法识别：${tzid}` };
      dtstart = parseIcsDateTime(dm[2], tzid);
      if (!dtstart) return { error: 'DTSTART 时间格式无法识别' };
      continue;
    }
    const rm = /^RRULE:(.+)$/i.exec(line);
    if (rm) { ruleLine = rm[1]; continue; }
  }
  if (!dtstart) return { error: '自定义规则缺少 DTSTART（例如 DTSTART;TZID=Asia/Shanghai:20261218T230600）' };
  if (!ruleLine) return { error: '自定义规则缺少 RRULE' };
  const parts = {};
  for (const seg of ruleLine.split(';')) {
    const i = seg.indexOf('=');
    if (i < 0) continue;
    parts[seg.slice(0, i).trim().toUpperCase()] = seg.slice(i + 1).trim();
  }
  const freq = String(parts.FREQ || '').toUpperCase();
  if (!['DAILY', 'WEEKLY', 'MONTHLY'].includes(freq)) return { error: 'RRULE 目前仅支持 FREQ=DAILY / WEEKLY / MONTHLY' };
  const interval = parts.INTERVAL ? parseInt(parts.INTERVAL, 10) : 1;
  if (!Number.isInteger(interval) || interval < 1) return { error: 'RRULE 的 INTERVAL 需为正整数' };
  let count = null;
  if (parts.COUNT !== undefined) {
    count = parseInt(parts.COUNT, 10);
    if (!Number.isInteger(count) || count < 1) return { error: 'RRULE 的 COUNT 需为正整数' };
  }
  let untilMs = null;
  if (parts.UNTIL) {
    const u = parseIcsDateTime(parts.UNTIL);
    if (!u) return { error: 'RRULE 的 UNTIL 时间格式无法识别' };
    untilMs = u.ms;
  }
  let byday = null;
  if (parts.BYDAY) {
    byday = [];
    for (const tok of parts.BYDAY.split(',')) {
      const key = tok.trim().toUpperCase().replace(/^[+-]?\d+/, '');
      if (WEEKDAY_ICS[key] !== undefined) byday.push(WEEKDAY_ICS[key]);
    }
    if (!byday.length) return { error: 'RRULE 的 BYDAY 无法识别（示例：MO,WE,FR）' };
    byday = [...new Set(byday)];
  }
  let bymonthday = null;
  if (parts.BYMONTHDAY) {
    bymonthday = parseList(parts.BYMONTHDAY, 1, 31);
    if (!bymonthday.length) return { error: 'RRULE 的 BYMONTHDAY 需为 1-31 的日期' };
  }
  if (freq === 'MONTHLY' && byday && !bymonthday) {
    return { error: '按月 RRULE 暂不支持 BYDAY，请改用 BYMONTHDAY' };
  }
  return {
    dtstartMs: dtstart.ms, useUtc: dtstart.useUtc, dtstart,
    tzid, freq, interval, count, untilMs, byday, bymonthday,
    ruleLine,
  };
}

function makeWall(parsed, y, mo, d, h, mi, s) {
  if (parsed.useUtc) return Date.UTC(y, mo - 1, d, h, mi, s);
  return wallTimeToMs(y, mo, d, h, mi, s, parsed.tzid || '');
}

function nextRruleMs(parsed, from) {
  if (!parsed || parsed.error) return null;
  const { dtstartMs, dtstart, freq, interval, count, untilMs } = parsed;
  const fromMs = Number(from);
  if (dtstartMs > fromMs) {
    if (untilMs != null && dtstartMs > untilMs) return null;
    return dtstartMs;
  }
  if (count === 1) return null;
  const H = dtstart.h, MI = dtstart.mi, S = dtstart.s;
  const y0 = dtstart.y, m0 = dtstart.mo, d0 = dtstart.d;

  const startDayNum = Math.floor(Date.UTC(y0, m0 - 1, d0) / 86400000);
  const ymdOf = (dayNum) => {
    const d = new Date(dayNum * 86400000);
    return { y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(), wd: d.getUTCDay() };
  };

  if (freq === 'DAILY') {
    let k = 1;
    for (let guard = 0; guard < 400000; guard++) {
      if (count != null && k + 1 > count) return null;
      const { y, mo, d } = ymdOf(startDayNum + k * interval);
      const cand = makeWall(parsed, y, mo, d, H, MI, S);
      if (untilMs != null && cand > untilMs) return null;
      if (cand > fromMs) return cand;
      k++;
    }
    return null;
  }

  if (freq === 'WEEKLY') {
    const allowed = new Set(parsed.byday && parsed.byday.length ? parsed.byday : [new Date(dtstartMs).getDay()]);
    const sdw = ymdOf(startDayNum).wd;
    const anchorMonday = startDayNum - ((sdw + 6) % 7); // 周一为一周开始
    let matched = 0;
    for (let day = 0; day < 20000; day++) {
      const dn = startDayNum + day;
      const { y, mo, d, wd } = ymdOf(dn);
      if (!allowed.has(wd)) continue;
      const weekMonday = dn - ((wd + 6) % 7);
      const weekDiff = (weekMonday - anchorMonday) / 7;
      if (weekDiff < 0 || weekDiff % interval !== 0) continue;
      const cand = makeWall(parsed, y, mo, d, H, MI, S);
      if (cand < dtstartMs) continue;
      matched++;
      if (count != null && matched > count) return null;
      if (untilMs != null && cand > untilMs) return null;
      if (cand > fromMs) return cand;
    }
    return null;
  }

  // MONTHLY
  const days = parsed.bymonthday && parsed.bymonthday.length ? parsed.bymonthday : [d0];
  let matched = 0;
  for (let moOffset = 0; moOffset < 1600; moOffset += interval) {
    const dt = new Date(Date.UTC(y0, m0 - 1 + moOffset, 1));
    const y = dt.getUTCFullYear();
    const mo = dt.getUTCMonth() + 1;
    const dim = new Date(Date.UTC(y, mo, 0)).getUTCDate();
    for (const d of [...days].sort((a, b) => a - b)) {
      if (d < 1 || d > dim) continue;
      const cand = makeWall(parsed, y, mo, d, H, MI, S);
      if (cand < dtstartMs) continue;
      matched++;
      if (count != null && matched > count) return null;
      if (untilMs != null && cand > untilMs) return null;
      if (cand > fromMs) return cand;
    }
  }
  return null;
}

function describeRrule(parsed) {
  if (!parsed || parsed.error) return '自定义规则';
  const f = parsed.freq === 'DAILY' ? `每${parsed.interval > 1 ? parsed.interval + '天' : '天'}`
    : parsed.freq === 'WEEKLY' ? `每${parsed.interval > 1 ? parsed.interval + '周' : '周'}`
    : `每${parsed.interval > 1 ? parsed.interval + '个月' : '月'}`;
  let detail = '';
  if (parsed.freq === 'WEEKLY' && parsed.byday && parsed.byday.length) {
    const cn = parsed.byday.slice().sort((a, b) => WEEKDAY_ORDER.indexOf(a) - WEEKDAY_ORDER.indexOf(b)).map((d) => WEEKDAY_CN[d]);
    detail += `（周${cn.join('、')}）`;
  }
  if (parsed.freq === 'MONTHLY' && parsed.bymonthday && parsed.bymonthday.length) {
    detail += `（${parsed.bymonthday.join('、')} 日）`;
  }
  if (parsed.count != null) detail += ` · 共 ${parsed.count} 次`;
  return `自定义规则：${f}${detail} ${parsed.dtstart ? `${String(parsed.dtstart.h).padStart(2, '0')}:${String(parsed.dtstart.mi).padStart(2, '0')}` : ''}`.trim();
}

/**
 * 从 from（毫秒时间戳）之后的下一次触发时刻；找不到返回 null。
 * weekly：weekday 0=周日 … 6=周六。
 * custom + weekly：weekdays 多个选中的星期；
 * custom + monthly：month_days 多个选中的日期（当月不存在的日期跳过，例如 31 号只会在有 31 号的月份触发）。
 * once：run_date（YYYY-MM-DD）+ time_of_day。
 * rrule：DTSTART + RRULE 文本（支持 DAILY/WEEKLY/MONTHLY）。
 */
function nextRunMs(task, from = Date.now()) {
  if (!task || !validType(task.schedule_type)) return null;
  const type = String(task.schedule_type);
  if (type === 'rrule') {
    const parsed = parseRrule(task.rrule);
    if (parsed.error) return null;
    return nextRruleMs(parsed, from);
  }
  if (!validTime(task.time_of_day)) return null;
  const time = parseTime(task.time_of_day);
  if (!time) return null;
  const { h, mi, s } = time;
  if (type === 'once') {
    if (!validDate(task.run_date)) return null;
    const [y, mo, d] = String(task.run_date).split('-').map(Number);
    const ms = new Date(y, mo - 1, d, h, mi, s, 0).getTime();
    return ms > Number(from) ? ms : null;
  }
  const base = new Date(Number(from));
  const customMode = validCustomMode(task.custom_mode) ? String(task.custom_mode) : 'weekly';
  let weekdaySet = null;
  let monthDaySet = null;
  if (type === 'custom') {
    if (customMode === 'weekly') {
      weekdaySet = new Set(parseWeekdays(task.weekdays));
      if (!weekdaySet.size) return null;
    } else {
      monthDaySet = new Set(parseMonthDays(task.month_days));
      if (!monthDaySet.size) return null;
    }
  }
  const maxDays = type === 'custom' && customMode === 'monthly' ? 800 : 15;
  for (let day = 0; day < maxDays; day++) {
    const dt = new Date(base.getFullYear(), base.getMonth(), base.getDate() + day, h, mi, s, 0);
    if (dt.getTime() <= from) continue;
    const wd = dt.getDay();
    if (type === 'weekdays' && (wd === 0 || wd === 6)) continue;
    if (type === 'weekly' && wd !== Number(task.weekday || 0)) continue;
    if (type === 'custom') {
      if (customMode === 'weekly' && !weekdaySet.has(wd)) continue;
      if (customMode === 'monthly' && !monthDaySet.has(dt.getDate())) continue;
    }
    return dt.getTime();
  }
  return null;
}

function describeSchedule(task) {
  const type = String(task.schedule_type || 'daily');
  const time = String(task.time_of_day || '');
  if (type === 'weekdays') return `工作日 ${time}`;
  if (type === 'weekly') return `每周${WEEKDAY_CN[Number(task.weekday || 0)]} ${time}`;
  if (type === 'once') return `${task.run_date || '未定日期'} ${time}（仅一次）`;
  if (type === 'rrule') return describeRrule(parseRrule(task.rrule));
  if (type === 'custom') {
    if (String(task.custom_mode || 'weekly') === 'monthly') {
      const days = parseMonthDays(task.month_days);
      return `每月 ${days.length ? days.join('、') + ' 日 ' : ''}${time}`.trim();
    }
    const wds = parseWeekdays(task.weekdays).sort((a, b) => WEEKDAY_ORDER.indexOf(a) - WEEKDAY_ORDER.indexOf(b));
    return `每周${wds.map((d) => WEEKDAY_CN[d]).join('、')} ${time}`;
  }
  return `每天 ${time}`;
}

module.exports = {
  TYPES, CUSTOM_MODES, WEEKDAY_ORDER, WEEKDAY_CN,
  validType, validTime, parseTime, validDate, validWeekday, validCustomMode,
  parseWeekdays, parseMonthDays, parseRrule, nextRruleMs,
  nextRunMs, describeSchedule,
};
