/**
 * 一轮生成的实时广播。
 *
 * 背景：一轮对话由**发起方**的 HTTP 请求驱动，SSE 只写给发起方。
 * 于是手机发起时电脑端什么都看不到（状态一直「就绪」），电脑发起时手机上原来也看不到
 * （后来给手机补了 lanbridge 镜像）。要做到「两端完全同步」，必须有一个与发起方无关的通道。
 *
 * 做法：/chat 每产生一帧，除了写发起方的 SSE，再往这里广播一份；
 * 两端各自订阅 /api/ai/events，收到**不是自己发起**的那一轮就照常渲染。
 *
 * 为什么不直接让两端都只订阅广播：发起方本来就有 SSE，再走一遍会重复渲染，
 * 而且发起方那条流还承担「请求生命周期」（取消、超时），不能撤。所以：
 *   帧走两路 —— 发起方收 SSE，其它端收广播；
 *   用 x-kh-client 标记来源，订阅方自己跳过自己的。
 */

const subscribers = new Set();

/** 订阅广播。返回取消订阅函数。 */
function subscribe(fn) {
  subscribers.add(fn);
  return () => subscribers.delete(fn);
}

/**
 * 广播一帧。
 * @param {object} payload { chat_id, evt, from }
 *   chat_id —— 哪条会话（订阅方据此过滤）
 *   evt     —— 原始 SSE 帧
 *   from    —— 发起方标记（desktop / phone / 空），订阅方据此跳过自己的
 */
function emit(payload) {
  if (!payload || !payload.chat_id) return;
  for (const fn of subscribers) {
    try { fn(payload); } catch (e) { /* 某个订阅者断了不影响别人 */ }
  }
}

function count() { return subscribers.size; }

module.exports = { subscribe, emit, count };
