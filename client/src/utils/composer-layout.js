/**
 * 输入框工具行（发送按钮左侧那一排控件）的自定义布局。
 *
 * 数据只有两项：完整顺序 order（含不可见的弹性间隔 spacer）与已删除控件清单 hidden。
 * 删除控件只写 hidden、不把它从 order 里抹掉，重新添加时才能回到原来的相对位置。
 * 发送按钮固定不可删除；spacer 只是排版用的弹性占位，不能删除也不能拖动。
 */
export const COMPOSER_CONTROLS = [
  { id: 'upload', label: '上传文件', icon: 'fas fa-upload' },
  { id: 'voice', label: '语音输入', icon: 'fas fa-microphone' },
  { id: 'approval', label: '审批模式', icon: 'fas fa-shield-halved' },
  { id: 'thinking', label: '思考强度', icon: 'fas fa-brain' },
  { id: 'git', label: 'Git 分支与操作', icon: 'fas fa-code-branch' },
  { id: 'usage', label: '上下文用量', icon: 'fas fa-chart-pie' },
  { id: 'model', label: '模型选择', icon: 'fas fa-cube' },
  { id: 'send', label: '发送', icon: 'fas fa-paper-plane' },
];
export const COMPOSER_CONTROL_MAP = Object.fromEntries(COMPOSER_CONTROLS.map((c) => [c.id, c]));
export const COMPOSER_DEFAULT_ORDER = [
  'upload', 'voice', 'approval', 'thinking', 'git', 'spacer', 'usage', 'model', 'send',
];
export const COMPOSER_LAYOUT_KEY = 'kh.composer_layout';
const VALID = new Set([...COMPOSER_CONTROLS.map((c) => c.id), 'spacer']);
const LOCKED = new Set(['send', 'spacer']);

export function normalizeComposerLayout(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const order = [];
  if (Array.isArray(src.order)) {
    for (const item of src.order) {
      const id = String(item || '');
      if (VALID.has(id) && !order.includes(id)) order.push(id);
    }
  }
  for (const id of COMPOSER_DEFAULT_ORDER) if (!order.includes(id)) order.push(id);
  const hidden = [];
  if (Array.isArray(src.hidden)) {
    for (const item of src.hidden) {
      const id = String(item || '');
      if (VALID.has(id) && !LOCKED.has(id) && !hidden.includes(id)) hidden.push(id);
    }
  }
  return { order, hidden };
}

export function loadComposerLayout() {
  try {
    const raw = JSON.parse(localStorage.getItem(COMPOSER_LAYOUT_KEY) || 'null');
    return normalizeComposerLayout(raw);
  } catch {
    return normalizeComposerLayout(null);
  }
}

export function saveComposerLayout(layout) {
  const clean = normalizeComposerLayout(layout);
  try { localStorage.setItem(COMPOSER_LAYOUT_KEY, JSON.stringify(clean)); } catch { /* 存不上也不打断界面 */ }
  return clean;
}

export function resetComposerLayout() {
  return saveComposerLayout(null);
}
