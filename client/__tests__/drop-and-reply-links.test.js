import { expect, it } from 'vitest';
import { decorateReplyLinks } from '../src/utils/reply-links';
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
it('opens only HTTP(S) links and decorates paths without assigning a file href', () => {
  const node = document.createElement('div');
  node.innerHTML = renderMarkdown('地址 https://example.com。另见 `C:\\my dir\\a.md` 和 /tmp/demo.txt。\n\n```js\nconst ref = "/tmp/demo.txt";\n```');
  decorateReplyLinks(node);
  expect(node.querySelector('a').href).toBe('https://example.com/');
  expect(node.querySelector('a').target).toBe('_blank');
  expect([...node.querySelectorAll('.reply-path')].map(x=>x.dataset.khReplyPath)).toEqual(['C:\\my dir\\a.md','/tmp/demo.txt']);
  expect(node.querySelector('.reply-path').hasAttribute('href')).toBe(false);
});
it('renders math fences and numeric expressions but not prices', () => {
  expect(renderMarkdown('```math\nx^2\n```')).toContain('data-src="x^2"');
  expect(renderMarkdown('$2x+1$')).toContain('data-src="2x+1"');
  expect(renderMarkdown('花 $5 买了 $10 的东西')).not.toContain('md-math');
});
