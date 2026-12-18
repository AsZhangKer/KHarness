// Plain Ctrl+A/Z are shell controls, not the webpage's select-all/undo.
const SHELL_KEYS = { a: '\x01', c: '\x03', z: '\x1a' };

export function terminalKeyAction(event, { selected, desktop } = {}) {
  if (event.type !== 'keydown' || event.isComposing || event.keyCode === 229 || event.altKey || event.getModifierState?.('AltGraph')) return null;
  const key = event.key.toLowerCase();
  if (event.shiftKey && !event.ctrlKey && !event.metaKey && key === 'insert') return { kind: 'paste' };
  if (!(event.ctrlKey || event.metaKey)) return null;
  if (key === 'c' && (event.shiftKey || event.metaKey || selected)) return { kind: 'copy' };
  if (key === 'v') return { kind: desktop || event.shiftKey ? 'paste' : 'nativePaste' };
  if (key === 'a' && (event.shiftKey || event.metaKey)) return { kind: 'selectAll' };
  if (event.ctrlKey && !event.metaKey && !event.shiftKey && SHELL_KEYS[key]) return { kind: 'input', data: SHELL_KEYS[key] };
  return null;
}
