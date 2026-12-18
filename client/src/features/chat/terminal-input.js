// Keep keystrokes and pasted lines in order, even when the preceding request is slow.
export function createTerminalInput(send, onError) {
  let pending = '';
  let timer = null;
  let sending = false;
  let disposed = false;

  async function flush() {
    timer = null;
    if (disposed || sending || !pending) return;
    sending = true;
    const data = pending;
    pending = '';
    try { await send(data); }
    catch (error) {
      // 不重发无法确认是否已执行的输入，也不发送它之后可能不完整的命令。
      pending = '';
      if (!disposed) onError(error);
    }
    finally {
      sending = false;
      if (!disposed && pending && timer === null) timer = setTimeout(flush, 16);
    }
  }

  return {
    push(data) {
      if (disposed) return;
      pending += data;
      if (!sending && timer === null) timer = setTimeout(flush, 16);
    },
    dispose() {
      disposed = true;
      pending = '';
      clearTimeout(timer);
      timer = null;
    },
  };
}
