import { afterEach, expect, it, vi } from 'vitest';
import { terminalKeyAction } from '../src/features/chat/terminal-keys';
import { createTerminalInput } from '../src/features/chat/terminal-input';

const key = (key, options = {}) => ({ type: 'keydown', key, ctrlKey: true, ...options });
afterEach(() => vi.useRealTimers());

it('区分复制、中断、粘贴、全选与 Shell 本身的控制键', () => {
  expect(terminalKeyAction(key('c'))).toEqual({ kind: 'input', data: '\x03' });
  expect(terminalKeyAction(key('c'), { selected: true })).toEqual({ kind: 'copy' });
  expect(terminalKeyAction(key('C', { shiftKey: true }))).toEqual({ kind: 'copy' });
  expect(terminalKeyAction(key('v'), { desktop: true })).toEqual({ kind: 'paste' });
  expect(terminalKeyAction(key('v'), { desktop: false })).toEqual({ kind: 'nativePaste' });
  expect(terminalKeyAction(key('V', { shiftKey: true }))).toEqual({ kind: 'paste' });
  expect(terminalKeyAction(key('Insert', { shiftKey: true, ctrlKey: false }))).toEqual({ kind: 'paste' });
  expect(terminalKeyAction(key('a'))).toEqual({ kind: 'input', data: '\x01' });
  expect(terminalKeyAction(key('A', { shiftKey: true }))).toEqual({ kind: 'selectAll' });
  expect(terminalKeyAction(key('z'))).toEqual({ kind: 'input', data: '\x1a' });
  expect(terminalKeyAction(key('v', { altKey: true }))).toBeNull();
  expect(terminalKeyAction(key('v', { isComposing: true }))).toBeNull();
  expect(terminalKeyAction(key('c', { type: 'keyup' }))).toBeNull();
});

it('慢请求不会让粘贴和后续按键乱序，关闭时不会补发排队内容', async () => {
  vi.useFakeTimers();
  let finish;
  const send = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValue(undefined);
  const input = createTerminalInput(send, vi.fn());
  input.push('abc');
  await vi.advanceTimersByTimeAsync(16);
  input.push('粘贴'); input.push('\x03');
  await vi.advanceTimersByTimeAsync(100);
  expect(send.mock.calls).toEqual([['abc']]);
  finish();
  await vi.advanceTimersByTimeAsync(16);
  expect(send.mock.calls).toEqual([['abc'], ['粘贴\x03']]);
  input.push('不应发出'); input.dispose();
  await vi.advanceTimersByTimeAsync(100);
  expect(send).toHaveBeenCalledTimes(2);
});

it('发送失败有反馈，不自动重试可能已执行的指令', async () => {
  vi.useFakeTimers();
  const error = new Error('断线');
  const send = vi.fn().mockRejectedValue(error);
  const failed = vi.fn();
  const input = createTerminalInput(send, failed);
  input.push('first');
  await vi.advanceTimersByTimeAsync(100);
  expect(failed).toHaveBeenCalledWith(error);
  expect(send).toHaveBeenCalledTimes(1);
  input.dispose();
});
