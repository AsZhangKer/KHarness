// The guest may stop answering during a resize or navigation. Bound each IPC and
// the full action (including preparation), without replaying clicks or keystrokes.
export function withinBrowserDeadline(run, ms, message) {
  let timer;
  return Promise.race([
    Promise.resolve().then(run),
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); }),
  ]).finally(() => clearTimeout(timer));
}

export async function completeBrowserAction(run, report, cleanup, budget = 25000) {
  const controller = new AbortController();
  let result;
  try {
    result = await withinBrowserDeadline(() => run(controller.signal), budget, '内嵌浏览器未在时限内完成操作。请等待页面稳定后重新检查状态。');
  } catch (e) {
    result = { error: String(e?.message || e) };
  } finally {
    controller.abort();
  }
  // Do not await resize, visibility restoration or other best-effort cleanup
  // before sending the tool receipt. Cleanup also runs if reporting fails.
  try { await report(result); } finally { await cleanup(); }
}
