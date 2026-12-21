import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';

const styles = ['font','fontFamily','fontSize','fontWeight','fontStyle','lineHeight','letterSpacing','wordSpacing','textIndent','textAlign','direction','tabSize','padding','overflowWrap','wordBreak','borderWidth','borderStyle'];

// Keep the actual textarea (keyboard, selection, IME and accessibility). A hidden mirror
// supplies pixel coordinates when the browser caret is safe to replace with an overlay.
export function useSmoothCaret(input, draft, motion) {
  const position = ref(null);
  const caretIdle = ref(false);
  let mirror, observer, frame = 0, composing = false, fontSet, idleTimer;
  function activity() {
    caretIdle.value = false;
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => { caretIdle.value = true; }, 440);
    update();
  }
  function measure() {
    frame = 0;
    const el = input.value;
    if (!motion() || !el || document.activeElement !== el || (!composing && el.selectionStart !== el.selectionEnd) || !el.clientWidth) {
      position.value = null;
      return;
    }
    const cs = getComputedStyle(el);
    for (const prop of styles) mirror.style[prop] = cs[prop];
    mirror.style.width = `${el.clientWidth}px`; // scrollbar excluded; border is not part of clientWidth
    mirror.style.border = '0';
    mirror.style.whiteSpace = el.wrap === 'off' ? 'pre' : 'pre-wrap';
    const marker = document.createElement('span');
    marker.textContent = '\u200b';
    const at = composing ? el.selectionEnd : el.selectionStart;
    mirror.replaceChildren(el.value.slice(0, at), marker, el.value.slice(at));
    const origin = mirror.getBoundingClientRect();
    const r = marker.getBoundingClientRect();
    const line = parseFloat(cs.lineHeight) || r.height || 16;
    const x = r.left - origin.left - el.scrollLeft + el.clientLeft;
    const y = r.top - origin.top - el.scrollTop + (r.height - line) / 2 + el.clientTop;
    position.value = y + line <= el.clientTop || y >= el.clientTop + el.clientHeight || x < 0 || x > el.clientWidth + el.clientLeft
      ? null : { x, y, line };
  }
  function update() { if (!frame && mirror) frame = requestAnimationFrame(measure); }
  function compose(value) { composing = value; activity(); }
  const events = ['focus','blur','input','scroll','click','keyup','select','compositionupdate'];
  onMounted(() => {
    mirror = document.createElement('div');
    mirror.setAttribute('aria-hidden','true');
    Object.assign(mirror.style, { position:'fixed', top:'0', left:'0', visibility:'hidden', boxSizing:'border-box', pointerEvents:'none' });
    document.body.append(mirror);
    for (const event of events) input.value?.addEventListener(event,activity);
    document.addEventListener('selectionchange',activity);
    window.addEventListener('resize',update);
    fontSet = document.fonts;
    fontSet?.addEventListener?.('loadingdone', update);
    if (typeof ResizeObserver !== 'undefined' && input.value) {
      observer = new ResizeObserver(update);
      observer.observe(input.value);
    }
    update();
  });
  onBeforeUnmount(() => {
    clearTimeout(idleTimer);
    cancelAnimationFrame(frame);
    for (const event of events) input.value?.removeEventListener(event,activity);
    document.removeEventListener('selectionchange',activity);
    window.removeEventListener('resize',update);
    fontSet?.removeEventListener?.('loadingdone',update);
    observer?.disconnect();
    mirror?.remove();
    mirror = null;
  });
  watch([draft, motion], () => { if (!motion()) position.value = null; nextTick(update); });
  return { position, compose, caretIdle };
}
