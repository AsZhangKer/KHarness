import { nextTick, onMounted, onBeforeUnmount, watch } from 'vue';
import { readMentions } from '../utils/mentions';

const layoutStyles = ['font', 'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight', 'letterSpacing', 'wordSpacing', 'textIndent', 'textAlign', 'direction', 'tabSize', 'padding', 'overflowWrap', 'wordBreak'];
const highlightName = 'kh-composer-mention';
const rangesByComposer = new Map();
function updateHighlights(owner, ranges) {
  if (ranges.length) rangesByComposer.set(owner, ranges);
  else rangesByComposer.delete(owner);
  if (!rangesByComposer.size) CSS.highlights.delete(highlightName);
  else CSS.highlights.set(highlightName, new Highlight(...[...rangesByComposer.values()].flat()));
}

// A transparent-text overlay paints only reference ranges; the textarea remains the editor.
export function useMentionHighlight(input, overlay, draft, theme) {
  let frame = 0, observer, enabled = false, composing = false, el, layer, mirror;
  function measure() {
    frame = 0;
    if (!layer || !el) return;
    const mentions = composing || el.selectionStart !== el.selectionEnd ? [] : readMentions(el.value);
    if (!mentions.length || !el.clientWidth) {
      layer.hidden = true;
      updateHighlights(layer, []);
      return;
    }
    const style = getComputedStyle(el);
    for (const prop of layoutStyles) mirror.style[prop] = style[prop];
    Object.assign(layer.style, { left: `${el.offsetLeft + el.clientLeft}px`, top: `${el.offsetTop + el.clientTop}px`, width: `${el.clientWidth}px`, height: `${el.clientHeight}px` });
    Object.assign(mirror.style, { width: `${el.clientWidth}px`, whiteSpace: el.wrap === 'off' ? 'pre' : 'pre-wrap', transform: `translate(${-el.scrollLeft}px, ${-el.scrollTop}px)` });
    const node = document.createTextNode(el.value);
    mirror.replaceChildren(node);
    const ranges = mentions.map(({ start, end }) => {
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, end);
      return range;
    });
    updateHighlights(layer, ranges);
    layer.hidden = false;
  }
  function schedule() { if (enabled && !frame) frame = requestAnimationFrame(measure); }
  function compose(value) {
    composing = value;
    if (value && layer) layer.hidden = true;
    schedule();
  }
  const events = ['input', 'scroll', 'select', 'click', 'focus', 'blur'];
  onMounted(() => {
    enabled = !!globalThis.CSS?.highlights && typeof globalThis.Highlight === 'function';
    if (!enabled) return;
    el = input.value;
    layer = overlay.value;
    mirror = layer?.firstElementChild;
    if (!el || !mirror) return;
    events.forEach(event => el.addEventListener(event, schedule));
    document.addEventListener('selectionchange', schedule);
    document.fonts?.addEventListener?.('loadingdone', schedule);
    if (typeof ResizeObserver === 'function') { observer = new ResizeObserver(schedule); observer.observe(el); }
    schedule();
  });
  onBeforeUnmount(() => {
    if (!enabled) return;
    cancelAnimationFrame(frame);
    observer?.disconnect();
    events.forEach(event => el?.removeEventListener(event, schedule));
    document.removeEventListener('selectionchange', schedule);
    document.fonts?.removeEventListener?.('loadingdone', schedule);
    if (layer) updateHighlights(layer, []);
  });
  watch([draft, theme], () => nextTick(schedule));
  return compose;
}
