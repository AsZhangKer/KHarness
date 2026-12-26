/**
 * 1.5.56 默认设置总校准（新库 / 恢复出厂口径）。
 *
 * 锁住用户点名的那一份默认值：服务端种子、读取时的兜底、关键行为入口的默认必须一致，
 * 不能改了一处、另一处又按旧数字走。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'module';

const nodeRequire = createRequire(import.meta.url);
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-defaults80-'));
process.env.KH_DATA_DIR = T;

let db;
let ai;
let cuse;

beforeAll(() => {
  const database = nodeRequire('../database.js');
  database.initDatabase();
  db = database.db;
  ai = nodeRequire('../routes/ai.js');
  cuse = nodeRequire('../utils/cuse.js');
});

afterAll(() => {
  try { db.close(); } catch (e) { /* 已关 */ }
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* 交给系统 */ }
});

const setting = (key) => db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value;

const EXPECTED = {
  // 超时 / 重试 / 上下文 / 压缩
  cmd_timeout_seconds: '360',
  default_context_limit: '1000000',
  compress_threshold: '75',
  upstream_timeout_sec: '600',
  rl_retry_max: '8',
  gw_retry_max: '8',
  upstream_timeout_retry_max: '8',
  // 提示音 / 压缩保留 / 审批 / 并发 / 死循环 / 工具
  sound_enabled: '1',
  sound_volume: '1',
  compress_keep_messages: '2',
  approval_timeout_seconds: '180',
  approval_mode: 'default',
  repeat_break_enabled: '0',
  repeat_break_threshold: '3',
  subagent_max_parallel: '0',
  stall_guard_enabled: '1',
  stall_min_chars: '180',
  tool_capability_map: '1',
  round_tool_fold: '0',
  // 显示 / 折叠 / 粘贴 / 材质 / 开屏 / 代理 / 中转 / 图片
  reasoning_default_open: '0',
  long_reply_collapse: '0',
  tool_call_collapse: '1',
  sidebar_hover_expand: '1',
  locator_length: '100',
  composer_auto_grow: '1',
  composer_grow_max: '150',
  reason_markdown: '1',
  paste_as_document: '1',
  material_enabled: '0',
  floating_enabled: '0',
  floating_style: 'window',
  floating_visibility: 'always',
  floating_ball_top: '0',
  material_transparency: '5',
  material_blur: '18',
  boot_plate: '1',
  proxy_disabled: '0',
  system_proxy_url: '',
  relay_enabled: '0',
  img_max_side: '0',
  // Computer Use
  computer_use_enabled: '0',
  computer_open_all: '1',
  computer_hotkey: 'f8',
};

describe('新库默认种子', () => {
  it('用户点名的每一项默认值都落在 settings 表里', () => {
    for (const [k, v] of Object.entries(EXPECTED)) {
      expect(setting(k), `${k} 的默认值`).toBe(v);
    }
  });

  it('代码里的兜底与种子一致（设置行缺失时也不回旧值）', () => {
    expect(ai._internal.compressThresholdPct()).toBe(75);
    expect(ai._internal.upstreamTimeoutRetryMax()).toBe(8);
    expect(cuse.isOpenAll()).toBe(true);
    expect(cuse.isEnabled()).toBe(false);
    expect(cuse.state().hotkey).toBe('f8');
  });

  it('已有用户改过的值不会被种子覆盖（INSERT OR IGNORE）', () => {
    db.prepare("UPDATE settings SET value = '42' WHERE key = 'compress_threshold'").run();
    const src = fs.readFileSync(path.resolve(__dirname, '../database.js'), 'utf8');
    const fn = src.slice(src.indexOf('function insertDefaultData'), src.indexOf('let initialized'));
    expect(fn).toContain('INSERT OR IGNORE INTO settings (key, value)');
    expect(fn).not.toMatch(/ON CONFLICT\(key\) DO UPDATE/);
    expect(setting('compress_threshold')).toBe('42');
  });
});
