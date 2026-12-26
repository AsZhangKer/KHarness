export const PANEL_WIDTHS = {
  rail: { min: 200, max: 360, initial: 260, direction: 1 },
  dock: { min: 240, max: 400, initial: 300, direction: -1 },
};

export function panelWidth(panel, initial, delta = 0) {
  const { min, max, initial: fallback, direction } = PANEL_WIDTHS[panel];
  const from = Number.isFinite(initial) && initial > 0 ? initial : fallback;
  return Math.min(max, Math.max(min, from + direction * delta));
}

export function panelDrawers(width, browserOpen, remoteOpen, rail = 260, dock = 300, browserWidth = 420) {
  // Reserve enough space for the compact composer, including its outer paddings.
  // Narrow widths use drawers without overwriting the user's manual collapse state.
  const auxiliary = remoteOpen ? dock : browserOpen ? Number(browserWidth) || 420 : 0;
  return width <= 960 || width - rail - dock - auxiliary < 260;
}
