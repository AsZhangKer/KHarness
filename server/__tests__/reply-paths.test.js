import { expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import replyPaths from '../../desktop/reply-paths';

const { localReplyTarget, statLocalReplyTarget } = replyPaths;
it('resolves Git Bash drive paths and workspace-relative paths on Windows', () => {
  const cwd = String.raw`D:\workspace`;
  expect(localReplyTarget('/c/Users/My Name/demo.md', cwd, 'win32')).toBe(String.raw`C:\Users\My Name\demo.md`);
  expect(localReplyTarget('/e', cwd, 'win32')).toBe('E:\\');
  expect(localReplyTarget('release-new\\unpacked', cwd, 'win32')).toBe(String.raw`D:\workspace\release-new\unpacked`);
  expect(localReplyTarget('/api/settings/app-info', cwd, 'win32')).toBeNull();
  expect(localReplyTarget('\\\\host\\share', cwd, 'win32')).toBeNull();
  expect(localReplyTarget('C:\\demo.txt:stream', cwd, 'win32')).toBeNull();
  expect(localReplyTarget('/c/dev/NUL.txt', cwd, 'win32')).toBeNull();
  expect(localReplyTarget('file.txt', 'C:\\CON', 'win32')).toBeNull();
  expect(localReplyTarget('/c/repo', '/home/user', 'linux')).toBe('/c/repo');
});

it('accepts only existing local files and directories', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'kh-reply-path-'));
  try {
    await fs.writeFile(path.join(cwd, 'with spaces.txt'), 'test');
    expect((await statLocalReplyTarget('with spaces.txt', cwd)).stat.isFile()).toBe(true);
    expect((await statLocalReplyTarget(cwd)).stat.isDirectory()).toBe(true);
    expect(await statLocalReplyTarget('not-found.txt', cwd)).toBeNull();
  } finally { await fs.rm(cwd, { recursive: true, force: true }); }
});
