// Convert viewport geometry to the position of an absolute child of its host.
export function indicatorRect(host, active) {
  if (!host || !active) return null;
  const outer = host.getBoundingClientRect();
  const item = active.getBoundingClientRect();
  if (!item.width || !item.height) return null;
  return {
    x: item.left - outer.left + host.scrollLeft - host.clientLeft,
    y: item.top - outer.top + host.scrollTop - host.clientTop,
    width: item.width,
    height: item.height,
  };
}
