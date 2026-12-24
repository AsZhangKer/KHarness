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
    const at = composing ? el.selectionEnd : el.selectionStart;
    /* 不能往 mirror 里塞 \u200b 当标记：零宽空格本身是一个断行机会，会让镜像把长英文词/URL
       在光标处提前拆到第一行，而真实 textarea 仍把整个词放到第二行。表现就是自定义光标在
       第一行空白处左右移动，实际操作的却是换到第二行的文本。
       普通位置用单个文本节点 + 折叠 Range 量光标，镜像与 textarea 的换行完全一致；
       但 Electron 33（Chromium 130）的 Range 在「刚过显式换行符」的位置会返回上一行末尾，
       导致换行后光标还赖在上一行，敲了几个字才跳下去 —— 这些位置改用不带内容的空 span
       （空元素不制造断行机会）来定位；Range 返回全零矩形时也退回空 span。 */
    mirror.replaceChildren();
    let r;
    if (!el.value) {
      const marker = document.createElement('span');
      marker.textContent = '\u200b';
      mirror.append(marker);
      r = marker.getBoundingClientRect();
    } else if (at > 0 && el.value[at - 1] === '\n') {
      const marker = document.createElement('span');
      mirror.replaceChildren(document.createTextNode(el.value.slice(0, at)), marker, document.createTextNode(el.value.slice(at)));
      r = marker.getBoundingClientRect();
    } else {
      const node = document.createTextNode(el.value);
      mirror.append(node);
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at);
      r = range.getBoundingClientRect();
      if (!r.width && !r.height && !r.top && !r.left) {
        const marker = document.createElement('span');
        mirror.replaceChildren(document.createTextNode(el.value.slice(0, at)), marker, document.createTextNode(el.value.slice(at)));
        r = marker.getBoundingClientRect();
      }
    }
    const origin = mirror.getBoundingClientRect();
    const line = parseFloat(cs.lineHeight) || r.height || 16;
    const x = r.left - origin.left - el.scrollLeft + el.clientLeft;
    // 空行（尾随换行后的空 span）rect 高度为 0，此时 r.top 就是该行行盒顶部，不能再居中减半个行高。
    const y = r.height
      ? r.top - origin.top - el.scrollTop + (r.height - line) / 2 + el.clientTop
      : r.top - origin.top - el.scrollTop + el.clientTop;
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
