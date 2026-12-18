// 全站悬浮提示：把元素上的原生 title 临时接管成主题化浮层，避免浏览器默认的方框提示。
// 只在鼠标停留片刻后显示；移出/点击/滚动时立刻隐藏并还原 title，不影响无障碍语义。

const SHOW_DELAY = 320;

let tip = null;
let activeEl = null;
let activeText = '';
let showTimer = 0;

function ensureTip() {
  if (tip) return tip;
  tip = document.createElement('div');
  tip.className = 'kh-tip';
  tip.setAttribute('role', 'tooltip');
  tip.id = 'kh-tooltip';
  document.body.appendChild(tip);
  return tip;
}

function hideTip() {
  clearTimeout(showTimer);
  showTimer = 0;
  if (tip) tip.classList.remove('show');
}

function placeTip(el) {
  const box = ensureTip();
  box.textContent = activeText;
  box.classList.add('show');
  const r = el.getBoundingClientRect();
  const tr = box.getBoundingClientRect();
  const margin = 8;
  const maxX = Math.max(margin, window.innerWidth - tr.width - margin);
  const x = Math.min(maxX, Math.max(margin, r.left + r.width / 2 - tr.width / 2));
  let y = r.bottom + 8;
  if (y + tr.height > window.innerHeight - margin) y = r.top - tr.height - 8;
  if (y < margin) y = margin;
  box.style.left = `${Math.round(x)}px`;
  box.style.top = `${Math.round(y)}px`;
}

function restore() {
  hideTip();
  if (activeEl) {
    if (activeEl.isConnected && !activeEl.hasAttribute('title')) activeEl.setAttribute('title', activeText);
    activeEl = null;
    activeText = '';
  }
}

function onOver(e) {
  if (activeEl && activeEl.contains(e.target)) return;
  const el = e.target && e.target.closest ? e.target.closest('[title]') : null;
  if (el === activeEl) return;
  restore();
  if (!el) return;
  const text = el.getAttribute('title');
  if (!text || !text.trim()) return;
  activeEl = el;
  activeText = text;
  el.removeAttribute('title');   // 立刻去掉原生 title，浏览器就不会再弹方框
  // 按钮/标签的可见文字与 title 一模一样时视为无信息量的重复提示：直接不显示
  const visibleText = String(el.innerText || '').replace(/\s+/g, ' ').trim();
  if (visibleText && visibleText === text.replace(/\s+/g, ' ').trim()) return;
  showTimer = setTimeout(() => {
    if (activeEl !== el || !el.isConnected) return;
    placeTip(el);
  }, SHOW_DELAY);
}

function onOut(e) {
  if (!activeEl) return;
  if (e.relatedTarget && activeEl.contains(e.relatedTarget)) return;
  restore();
}

function onViewportChange() {
  if (activeEl) restore();
}

export function installTooltip() {
  if (typeof document === 'undefined' || window.__khTooltipInstalled) return;
  window.__khTooltipInstalled = true;
  document.addEventListener('pointerover', onOver, true);
  document.addEventListener('pointerout', onOut, true);
  document.addEventListener('pointerdown', onViewportChange, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') onViewportChange(); }, true);
  window.addEventListener('scroll', onViewportChange, true);
  window.addEventListener('resize', onViewportChange);
  window.addEventListener('blur', onViewportChange);
}
