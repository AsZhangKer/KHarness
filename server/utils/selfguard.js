/**
 * 防误杀 KHarness 本体（v2，2026-12-10 夜重做）。
 *
 * v1 是对**整条命令**做文本匹配，桌面那份《kharness_kill_test_报告》暴露了两个问题：
 *
 *   ① 误伤：命令里只要出现 `kharness` 字样（包括往 `kharness_kill_test.log` 写日志、
 *      读一份叫 kharness 的文档）就硬拒 —— 保护变成了「这个词不能用」。
 *   ② 软防护：报告里已验证 `Get-Process | Where-Object { $_.Name -like "*arness*" }`
 *      这类写法不含完整名称也照样放行，属于「命令文本黑名单」，能被绕过。
 *
 * v2 改口径：**只看「杀进程这个动作的目标」**，不看整条命令正文。
 *   - 先把命令按 ; && || | 换行 切成段；
 *   - 只认「杀进程动词」那几段（taskkill / tskill / Stop-Process / kill / pkill / killall / wmic delete）；
 *   - 从段里解析目标（/PID、/IM、-Id、-Name、pkill 的模式、kill 的 pid 列表）；
 *     - 目标 = 我们自己的 PID（本进程 / 父进程）→ hard，直接拒；
 *     - 目标名里含 kharness，或等于我们的可执行文件名 → hard；
 *     - 目标含通配符（* ?）、变量（$ %）、管道输入、或「先取进程再杀」→ soft，
 *       强制高风险审批（FULL / bypass 也照弹），因为静态判断不了它到底会杀谁；
 *   - 其余命令（含写 kharness 名字的文件、只读查进程）**一律放行**。
 *
 * 仍然只是「读命令 + 保守判定」的静态防护，不可能 100% 挡住精心构造的绕过；
 * 但它保证了两件事：正常操作不被误伤；真指向本体的动作要么被拒、要么必须用户点头。
 */

const path = require('path');

/** 本进程与「上一层」的身份。server 与打包后的 KHarness.exe 是父子关系。 */
function selfIdentities() {
  const pids = new Set();
  if (process.pid) pids.add(Number(process.pid));
  if (process.ppid) pids.add(Number(process.ppid));
  const envPid = Number(process.env.KH_PARENT_PID || 0);
  if (Number.isInteger(envPid) && envPid > 0) pids.add(envPid);

  const names = new Set(['kharness', 'kharness.exe']);
  try {
    const exe = path.basename(process.execPath || '').toLowerCase();
    if (exe) names.add(exe);
  } catch (e) { /* 拿不到 exe 名就只按 kharness 与 pid 判 */ }
  return { pids, names };
}

/** 命令分段：按 ; && || | 换行切。管道也切开，但保留「前一段是不是取进程」的信息。 */
function splitSegments(cmd) {
  const out = [];
  let cur = '';
  let quote = '';
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (quote) {
      cur += ch;
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (ch === ';' || ch === '\n' || ch === '|' || ch === '&') {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
      // 跳过 && ||
      if ((ch === '&' || ch === '|') && (cmd[i + 1] === ch)) i += 1;
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

const KILL_VERB = /(?:^|[\s("'])(taskkill|tskill|stop-process|pkill|killall|kill|wmic)(?:\.exe)?(?=$|[\s("');|])/i;
const LIST_VERB = /(?:^|[\s("'])(get-process|ps|tasklist|pgrep|pslist|gwmi|get-ciminstance)(?=$|[\s("');|])/i;
/** 这些动词后面跟着的 kill/taskkill 只是**文本**（echo "kill 1234"、写文档），不该当成动作 */
const PRINT_VERB = /^\s*(echo|printf|type|cat|write-host|write-output|print|helptext)\b/i;
const DANGEROUS_TOKEN = /[*?]|\$\(|`|\$\w|%[A-Za-z_]+%/;

function escapeRe(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

/** 从一段命令里抽取「杀进程的目标」 */
function extractTargets(seg) {
  const pids = new Set();
  const names = new Set();
  let dynamic = false;

  // /PID 1234 · -Id 1234 · -pid 1234 · --pid 1234
  for (const m of seg.matchAll(/[/-](?:pid|id)\s*[:=]?\s*(\d{1,8})/gi)) pids.add(Number(m[1]));
  // kill -9 1234 4321（POSIX kill：动词后面的一串数字）
  const killM = seg.match(/(?:^|[\s|;&])kill(?:\s+-[\w-]+)*\s+([^\s|;&]+(?:\s+\d+)*)/i);
  if (killM) {
    for (const m of killM[1].matchAll(/\b(\d{1,8})\b/g)) pids.add(Number(m[1]));
  }
  // /IM name · -Name name · --name name
  for (const m of seg.matchAll(/[/-](?:im|name)\s*["']?([^"'\s]+)["']?/gi)) names.add(m[1]);
  // taskkill /FI "imagename eq X"
  for (const m of seg.matchAll(/imagename\s+(?:eq|like)\s*["']?([^"'\s]+)["']?/gi)) names.add(m[1]);
  // wmic process where name='X' delete
  for (const m of seg.matchAll(/name\s*=\s*["']([^"']+)["']/gi)) names.add(m[1]);
  // pkill [-f] pattern · killall name
  const pk = seg.match(/(?:^|[\s|;&])(?:pkill|killall)(?:\s+-[\w-]+)*\s+["']?([^"'\s]+)["']?/i);
  if (pk && pk[1] && !/^-/.test(pk[1])) names.add(pk[1]);

  // 目标里出现通配/变量/命令替换：静态判定不了 → 动态
  if (DANGEROUS_TOKEN.test(seg.replace(/\d{1,8}/g, ''))) dynamic = true;
  // Stop-Process -InputObject $p / 从管道拿进程
  if (/-inputobject|process\s*\|\s*stop-process|-\s*object/i.test(seg)) dynamic = true;

  return { pids: [...pids], names: [...names], dynamic };
}

/**
 * includeOther 报告已有规则识别到但未命中自身保护的进程终止操作。
 * @returns {null | {level:'hard'|'soft'|'other', why:string}}
 */
function inspectSelfKill(command, { includeOther = false } = {}) {
  const cmd = String(command || '');
  if (!cmd || cmd.length > 20000) return null;      // 超长输入不做扫描（性能与误判都划不来）
  if (!KILL_VERB.test(cmd)) return null;            // 连杀进程的动词都没有，直接放过

  const { pids: selfPids, names: selfNames } = selfIdentities();
  const segs = splitSegments(cmd);
  let soft = null;
  let seenKill = false;

  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    if (PRINT_VERB.test(seg)) continue;   // echo "kill 1234" 之类：kill 只是被打印的文字
    if (!KILL_VERB.test(seg)) {
      // 「取进程段」后面紧跟杀进程段时，前一段的过滤条件也要看（Get-Process x | Stop-Process）
      continue;
    }
    const isWmicDelete = /^wmic\b/i.test(seg) && /\bdelete\b/i.test(seg);
    const isTaskkillLike = /taskkill|tskill|stop-process|pkill|killall|(?:^|[\s|;&])kill\b/i.test(seg);
    if (!isWmicDelete && !isTaskkillLike) continue;
    if (/^wmic\b/i.test(seg) && !/\bdelete\b/i.test(seg)) continue;   // wmic 只读查询不算

    seenKill = true;
    const t = extractTargets(seg);

    // ① 目标里有我们自己的 PID → 硬拒
    for (const pid of t.pids) {
      if (selfPids.has(Number(pid))) {
        return { level: 'hard', why: `命令要结束 KHarness 自己的进程号 ${pid}` };
      }
    }
    // ② 目标名含 kharness → 硬拒；只是「和我们的可执行文件同名」（node.exe / electron.exe）→ 强制审批：
    //    那可能是用户真想清掉的别的同名进程，硬拒会误伤。
    for (const nm of t.names) {
      const low = String(nm).toLowerCase();
      if (/kharness/.test(low)) return { level: 'hard', why: `命令要结束 KHarness 本体（按进程名 ${nm}）` };
      for (const sn of selfNames) {
        const base = sn.replace(/\.exe$/i, '');
        if ((low === sn || low === base) && !soft) {
          soft = { level: 'soft', why: `命令按进程名（${nm}）结束进程，而 KHarness 自己就是这个可执行文件 —— 可能把自己一起杀掉` };
        }
      }
    }
    // ③ 目标动态（通配/变量/管道）→ 强制审批，不硬拒
    if (t.dynamic && !soft) {
      soft = { level: 'soft', why: `这条命令按通配/变量/管道结束进程（${seg.slice(0, 80)}），静态判断不了会杀到谁` };
    }
    // ④ 这一段没有可解析的目标（Stop-Process 裸用、xargs kill 之类）：目标来自上游管道/变量。
    //    上游里明确出现 kharness 或我们的 PID → 硬拒；否则只能强制审批。
    if (!t.pids.length && !t.names.length) {
      const upstream = segs.slice(0, i).join(' ; ');
      if (/kharness/i.test(upstream)) {
        return { level: 'hard', why: '这条命令从上游（grep/筛选）里取到 KHarness 进程再结束它' };
      }
      for (const pid of selfPids) {
        if (pid && new RegExp(`(^|[^0-9])${pid}([^0-9]|$)`).test(upstream)) {
          return { level: 'hard', why: `这条命令从上游取到 KHarness 自己的进程号 ${pid} 再结束它` };
        }
      }
      if (!soft) {
        soft = { level: 'soft', why: `这条命令结束的对象来自管道/变量（${seg.slice(0, 60)}），静态判断不了会杀到谁` };
      }
    }
    // ⑤ 前一段是「取进程」的管道：Get-Process ... | Stop-Process
    if (i > 0 && LIST_VERB.test(segs[i - 1]) && !soft) {
      soft = { level: 'soft', why: '这条命令先取进程再结束（管道），静态判断不了会杀到谁' };
    }
  }

  return soft || (includeOther && seenKill ? { level: 'other', why: '命令包含进程终止操作' } : null);
}

module.exports = { inspectSelfKill, selfIdentities, splitSegments };
