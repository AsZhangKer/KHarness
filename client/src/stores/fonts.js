import { reactive } from 'vue';

export const FONT_FIELDS = [
  { id: 'ui', label: '界面字体', key: 'nu_font', css: '--kh-font-ui' },
  // 单独一份，只作用聊天输入框和用户发出的消息文本；不跟界面字体（--kh-font-ui）互相覆盖。
  { id: 'input', label: '聊天输入字体', key: 'nu_font_input', css: '--kh-font-input' },
  { id: 'reply', label: 'AI 回复字体', key: 'nu_font_reply', css: '--kh-font-reply' },
  { id: 'reason', label: 'AI 思考字体', key: 'nu_font_reason', css: '--kh-font-reason' },
  { id: 'tool', label: '工具回执字体', key: 'nu_font_tool', css: '--kh-font-tool' },
];

function read(key) { try { return localStorage.getItem(key) || ''; } catch { return ''; } }
export const fontChoices = reactive(Object.fromEntries(FONT_FIELDS.map(f => [f.id, read(f.key)])));

export function applyFonts() {
  for (const { id, css } of FONT_FIELDS) {
    const value = fontChoices[id];
    if (value && CSS.supports('font-family', value)) document.documentElement.style.setProperty(css, value);
    else document.documentElement.style.removeProperty(css);
  }
}

export function saveFont(id, value) {
  const field = FONT_FIELDS.find(f => f.id === id);
  if (!field) return;
  fontChoices[id] = value;
  try { localStorage.setItem(field.key, value); } catch { /* session-only */ }
  applyFonts();
}
