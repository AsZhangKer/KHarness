export const PASTE_MARKER = /\[\[(?:img:([a-f0-9]+)|paste:[a-f0-9]{32}:([1-9]\d*)|source:([^\]\r\n]{1,8192}))\]\]/g;
export const PASTE_ONLY = /\[\[paste:[a-f0-9]{32}:[1-9]\d*\]\]/g;
export const MAX_PASTE_FILES = 5;
export const MAX_PASTE_BYTES = 2 * 1024 * 1024;

export function shouldAttachPaste(text) {
  if (typeof text !== 'string' || text.length <= 256 || !text.trim()) return false;
  let count = 0;
  for (const ch of text) if (++count > 256) return true;
  return false;
}
