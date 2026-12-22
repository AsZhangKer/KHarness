import { expect, it, vi } from 'vitest';
import { decorateReplyLinks, replyPathOf, stopReplyPathSelection } from '../src/utils/reply-links';
import { droppedFileKind, pathMention, sourceMarker, decodeSource } from '../src/utils/dropped-files';
import { PASTE_MARKER } from '../src/utils/paste-documents';
import { readMentions } from '../src/utils/mentions';
import { renderMarkdown } from '../src/utils/format';

it('retains exact paths and treats binary, source and image drops differently', () => {
  const path = String.raw`C:\my data\a]测试.txt`;
  expect(readMentions(pathMention(path))[0].value).toBe(path);
  expect(pathMention(path).endsWith(' ')).toBe(true);
  expect(decodeSource([...sourceMarker(path).matchAll(PASTE_MARKER)][0][3])).toBe(path);
  expect(droppedFileKind({name:'data.zip'})).toBe('mention');
  expect(droppedFileKind({name:'data.csv'})).toBe('source');
  expect(droppedFileKind({name:'x.PNG'})).toBe('image');
});
it('opens HTTP(S) links and marks only verified local paths without file hrefs', async () => {
  const node = document.createElement('div');
  node.innerHTML = renderMarkdown('地址 https://example.com。另见 `C:\\my dir\\a.md` 和 /tmp/demo.txt。\n\n```js\nconst ref = "/tmp/demo.txt";\n```');
  expect(node.querySelector('.reply-path')).toBeNull();
  await decorateReplyLinks(node, { check: async paths => paths });
  expect(node.querySelector('a').href).toBe('https://example.com/');
  expect(node.querySelector('a').target).toBe('_blank');
  expect([...node.querySelectorAll('.reply-path')].map(x=>x.dataset.khReplyPath)).toEqual(['C:\\my dir\\a.md','/tmp/demo.txt']);
  expect(node.querySelector('.reply-path').hasAttribute('href')).toBe(false);
});
it('leaves nonexistent paths as text and suppresses Shift selection only on verified paths', async () => {
  const node = document.createElement('div');
  node.innerHTML = '<p>/api/settings/app-info https://example.net/ /c/repo/a <code>release-new\\unpacked</code></p>';
  await decorateReplyLinks(node, { cwd: 'C:\\repo', check: async (paths, cwd) => {
    expect(cwd).toBe('C:\\repo');
    expect(paths).toContain('/api/settings/app-info');
    return ['/c/repo/a', 'release-new\\unpacked'];
  } });
  const links = [...node.querySelectorAll('.reply-path')];
  expect(links.map(replyPathOf)).toEqual(['/c/repo/a', 'release-new\\unpacked']);
  expect(node.textContent).toContain('/api/settings/app-info');
  const prevent = vi.fn();
  stopReplyPathSelection({ target: links[0], shiftKey: true, button: 0, preventDefault: prevent });
  stopReplyPathSelection({ target: links[0], shiftKey: false, button: 0, preventDefault: prevent });
  stopReplyPathSelection({ target: node.querySelector('a'), shiftKey: true, button: 0, preventDefault: prevent });
  expect(prevent).toHaveBeenCalledTimes(1);
  await decorateReplyLinks(node, { cwd: 'C:\\different', check: async () => [] });
  expect(node.querySelector('.reply-path')).toBeNull();
});
it('ignores stale checks and validates relative code spans with Chinese names and spaces', async () => {
  const node = document.createElement('div');
  node.innerHTML = '<p>/c/old.txt</p>';
  let resolveOld;
  const old = decorateReplyLinks(node, { check: () => new Promise(resolve => { resolveOld = resolve; }) });
  node.innerHTML = '<p><code>项目 资料/试点.md</code> /c/missing.txt</p>';
  await decorateReplyLinks(node, { check: async paths => {
    expect(paths).toContain('项目 资料/试点.md');
    return ['项目 资料/试点.md'];
  } });
  resolveOld(['/c/old.txt']);
  await old;
  expect([...node.querySelectorAll('.reply-path')].map(replyPathOf)).toEqual(['项目 资料/试点.md']);
});
it('renders math fences and numeric expressions but not prices', () => {
  expect(renderMarkdown('```math\nx^2\n```')).toContain('data-src="x^2"');
  expect(renderMarkdown('$2x+1$')).toContain('data-src="2x+1"');
  expect(renderMarkdown('花 $5 买了 $10 的东西')).not.toContain('md-math');
});
