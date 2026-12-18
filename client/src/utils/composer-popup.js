// Space above the input's top edge, excluding the header and the menu gap.
export function composerPopupHeight(anchorTop, headerBottom = 0, gap = 8) {
  return Math.max(0, Math.min(280, Math.floor(anchorTop - Math.max(0, headerBottom) - gap * 2)));
}

export function revealPopupItem(menu, item) {
  const panel = menu.getBoundingClientRect();
  const row = item.getBoundingClientRect();
  const top = panel.top + menu.clientTop;
  const bottom = top + menu.clientHeight;
  // Scroll the popup itself, not the surrounding conversation or the window.
  if (row.top < top) menu.scrollTop -= top - row.top;
  else if (row.bottom > bottom) menu.scrollTop += row.bottom - bottom;
}
