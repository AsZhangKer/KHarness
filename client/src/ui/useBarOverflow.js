import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue';

/**
 * 返回一排 flex 子项实际需要的宽度。
 * Chrome 在 overflow:visible 的容器上可能漏算伸出盒子的子项，因此这里累加可见子项宽度。
 */
export function rowNeed(el, gap = 8) {
  const kids = Array.from(el.children).filter((c) => getComputedStyle(c).display !== 'none' && !c.classList.contains('bar-spacer'));
  if (!kids.length) return el.scrollWidth;
  return kids.reduce((s, c) => s + c.offsetWidth, 0) + Math.max(0, kids.length - 1) * gap;
}

/**
 * 根据容器实测宽度决定是否收起按钮文字。宽度不足时切换为 compact 状态，恢复空间后重新展开。
 *
 * 同一排在会话标题、模型名或分支名变化时需要不同宽度，因此不使用固定媒体查询。
 * 收起后保留已测需求，直到可用宽度超过需求加 recover，避免在阈值附近反复切换。
 * 默认读取容器的 scrollWidth；若同排存在可收缩的兄弟元素，由调用方通过 need 返回实际所需宽度。
 */
export function useBarOverflow(barRef, opts = {}) {
  const { margin = 2, recover = 48, need = null } = opts;
  const compact = ref(false);
  let needed = 0;
  let ro = null;
  let settleTimer = null;

  const widthNeeded = (el) => (need ? need(el) : el.scrollWidth);

  function measure() {
    const el = barRef.value;
    if (!el) return;
    // clientWidth 包含 padding。扣掉左右内边距后，剩余部分才可放置按钮。
    const cs = getComputedStyle(el);
    const avail = el.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
    if (!avail) return;
    if (ro) for (const c of el.children) ro.observe(c);
    const before = compact.value;
    if (!compact.value) {
      needed = widthNeeded(el);
      if (needed > avail + margin) compact.value = true;
    } else if (needed <= avail - recover) {
      compact.value = false;
      needed = 0;
    }
    // 每次改状态后一定再量一遍：降级会改变这一排需要的宽度，
    // 而「尺寸变了」不一定真的触发 ResizeObserver（曾经就这么卡在错误状态下）
    if (before !== compact.value) settle();
  }

  function settle() {
    if (settleTimer) clearTimeout(settleTimer);
    settleTimer = setTimeout(() => { settleTimer = null; measure(); }, 120);
  }

  /** 内容变了（换模型、切会话、分支名长度变化）之后叫一声，重新评估 */
  function remeasure() { nextTick(measure); }

  onMounted(() => {
    if (typeof ResizeObserver !== 'undefined' && barRef.value) {
      ro = new ResizeObserver(measure);
      ro.observe(barRef.value);
      for (const c of barRef.value.children) ro.observe(c);
    }
    window.addEventListener('resize', measure);
    measure();
    settle();                                 // 栏宽、字体、主题都是挂载后才定型的，稍后再量一次
  });
  onBeforeUnmount(() => {
    if (ro) ro.disconnect();
    if (settleTimer) clearTimeout(settleTimer);
    window.removeEventListener('resize', measure);
  });

  return { compact, remeasure };
}
