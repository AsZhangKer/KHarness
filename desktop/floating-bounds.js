const PANEL_MIN = { width: 260, height: 180 };
const RESIZE_EDGES = new Set(['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw']);
const clamp = (n, min, max) => Math.max(min, Math.min(max, n));

function fitBounds(bounds, area) {
  const width = Math.min(bounds.width, area.width);
  const height = Math.min(bounds.height, area.height);
  return {
    width, height,
    x: clamp(bounds.x, area.x, area.x + area.width - width),
    y: clamp(bounds.y, area.y, area.y + area.height - height),
  };
}

function resizeBounds(start, edge, dx, dy, area) {
  const right = start.x + start.width, bottom = start.y + start.height;
  const minW = Math.min(PANEL_MIN.width, area.width), minH = Math.min(PANEL_MIN.height, area.height);
  const x = edge.includes('w') ? clamp(start.x + dx, area.x, right - minW) : start.x;
  const y = edge.includes('n') ? clamp(start.y + dy, area.y, bottom - minH) : start.y;
  const r = edge.includes('e') ? clamp(right + dx, x + minW, area.x + area.width) : right;
  const b = edge.includes('s') ? clamp(bottom + dy, y + minH, area.y + area.height) : bottom;
  return fitBounds({ x, y, width: r - x, height: b - y }, area);
}

function floatingSize(frame, expanded, custom) {
  if (frame.style === 'ball' && !expanded) {
    const size = clamp(Math.round(Number(frame.ballSize) || 68), 48, 144);
    return { width: frame.pending ? Math.max(178, size + 12) : size + 12, height: size + 12 + (frame.pending ? 30 : 0) };
  }
  return custom || { width: 386, height: frame.pending ? 402 : 300 };
}

module.exports = { fitBounds, resizeBounds, floatingSize, RESIZE_EDGES };
