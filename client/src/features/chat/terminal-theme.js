// Read resolved colors from the panel: xterm's theme API can't resolve CSS var().
export function terminalTheme(el) {
  const panel = el.closest('.td');
  if (!panel) return {};
  const style = getComputedStyle(panel);
  const probe = document.createElement('span');
  probe.hidden = true;
  panel.appendChild(probe);
  function color(token) {
    probe.style.color = `var(${token})`;
    return getComputedStyle(probe).color;
  }
  try {
    return {
      background: style.backgroundColor,
      foreground: color('--text'),
      cursor: color('--accent'),
      cursorAccent: style.backgroundColor,
      selectionBackground: color('--selection'),
      black: color('--text-inverse'),
      brightBlack: color('--text-3'),
      white: color('--text-2'),
      brightWhite: color('--text'),
      red: color('--danger'),
      green: color('--ok'),
      yellow: color('--warn'),
      blue: color('--hl-heading'),
      magenta: color('--hl-entity'),
      cyan: color('--hl-const'),
    };
  } finally { probe.remove(); }
}
