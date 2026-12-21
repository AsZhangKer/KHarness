<script setup>
import { computed, onBeforeUnmount, ref } from 'vue';
const props = defineProps({ src: String, size: Object, locked: Boolean, sidebar: Boolean, mobile: Boolean, send: Function });
const image = ref(null), keyboard = ref(null);
const dimensions = computed(() => props.sidebar || props.mobile ? { '--web-ratio': props.mobile ? 9/16 : 16/9 } : {});
let pointerFrame = 0, pendingMove = null;
const mods = e => (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);
function coords(e) {
  const rect = image.value?.getBoundingClientRect();
  if (!rect?.width || !rect.height) return null;
  const fit = (value, length) => Math.max(0, Math.min(length - 1, value));
  return {
    x: fit(Math.floor((e.clientX - rect.left) * props.size.width / rect.width), props.size.width),
    y: fit(Math.floor((e.clientY - rect.top) * props.size.height / rect.height), props.size.height),
  };
}
function send(msg) { if (!props.locked) props.send(msg); }
function mouse(e, type) {
  if (props.locked) return;
  const pos = coords(e);
  if (!pos) return;
  if (type === 'mousePressed') {
    keyboard.value?.focus({ preventScroll: true });
    try { image.value.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
  }
  const event = { op:'user-pointer', input: { type, ...pos, button: ['left','middle','right'][e.button] || 'none',
    buttons: e.buttons, modifiers: mods(e), clickCount: e.detail || 1 } };
  if (type !== 'mouseMoved') {
    if (pointerFrame) { cancelAnimationFrame(pointerFrame); pointerFrame = 0; }
    send(event);
    return;
  }
  pendingMove = event;
  if (!pointerFrame) pointerFrame = requestAnimationFrame(() => { pointerFrame=0; send(pendingMove); });
}
function wheel(e) {
  const pos = coords(e);
  if (pos) send({op:'user-pointer',input:{type:'mouseWheel',...pos,deltaX:e.deltaX,deltaY:e.deltaY,modifiers:mods(e)}});
}
function key(e, up) {
  if (e.isComposing || e.key === 'Process') return;
  if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) return; // 则由 input / IME 只提交一次
  e.preventDefault();
  send({op:'user-key',input:{key:e.key,code:e.code,keyCode:e.keyCode,modifiers:mods(e),up}});
}
function text(e) {
  if (e.isComposing || !e.target.value) return;
  send({op:'user-key',text:e.target.value}); e.target.value='';
}
onBeforeUnmount(() => cancelAnimationFrame(pointerFrame));
</script>

<template>
  <div class="viewport" :class="{ panorama:sidebar, portrait:mobile, locked }" aria-label="浏览器可见区">
    <div class="canvas" :style="dimensions">
      <img v-if="src" ref="image" :src="src" alt="网页画面" draggable="false"
        @pointerdown.prevent="mouse($event,'mousePressed')" @pointerup.prevent="mouse($event,'mouseReleased')"
        @pointermove="mouse($event,'mouseMoved')" @pointercancel="mouse($event,'mouseReleased')" @wheel.prevent="wheel" />
      <textarea ref="keyboard" class="keyboard" aria-label="网页键盘输入" tabindex="-1" spellcheck="false"
        @keydown="key($event,false)" @keyup="key($event,true)" @input="text" @compositionend="text" />
    </div>
  </div>
</template>

<style scoped>
.viewport { position:absolute; inset:0; overflow:hidden; background:#f6f6f6; }
.viewport:is(.panorama,.portrait) { overflow:auto; container-type:size; }
/* Reserve the host scrollbar first, then fill the remaining height. */
.viewport.panorama:not(.portrait) { overflow-x:scroll; overflow-y:hidden; }
.panorama .canvas { width:calc(100cqh * var(--web-ratio)); height:100%; }
.viewport.portrait .canvas { width:min(100%,calc(100cqh * var(--web-ratio))); height:auto; aspect-ratio:var(--web-ratio); margin-inline:auto; }
.canvas { position:relative; width:100%; height:100%; }
.canvas img { display:block; width:100%; height:100%; user-select:none; touch-action:none; }
.viewport.locked img { cursor:not-allowed; }
.keyboard { position:absolute; left:0; top:0; width:1px; height:1px; opacity:0; padding:0; border:0; pointer-events:none; }
</style>
