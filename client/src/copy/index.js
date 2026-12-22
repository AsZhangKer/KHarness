/**
 * 界面文案入口。
 *
 * 用 `txt('settings.shell.note')` 读取文案，用 `txt('chat.agent.stopAllConfirm', { n: 3 })` 填充占位。
 * 缺少键时返回 `⟦键名⟧` 并记录错误，便于在调试窗口中定位。
 * 新增模块时，在本目录创建 `<模块>.js` 并导出扁平键对象，再加入 MODULES。
 */
import common from './common';
import settings from './settings';
import chat from './chat';

const MODULES = { common, settings, chat };

const TABLE = new Map();
export const DUP_KEYS = [];
for (const [name, obj] of Object.entries(MODULES)) {
  for (const [k, v] of Object.entries(obj)) {
    if (TABLE.has(k)) DUP_KEYS.push(`${k}（同时出现在 ${TABLE.get(k).__from} 与 ${name}）`);
    TABLE.set(k, { text: String(v), __from: name });
  }
}

export function has(key) { return TABLE.has(String(key)); }
export function keys() { return [...TABLE.keys()].sort(); }

export function txt(key, params) {
  const hit = TABLE.get(String(key));
  if (!hit) {
    console.error(`[copy] 文案表里没有这个键：${key}`);
    return `⟦${key}⟧`;
  }
  let s = hit.text;
  if (params) {
    for (const [k, v] of Object.entries(params)) s = s.split(`{${k}}`).join(String(v));
  }
  return s;
}
