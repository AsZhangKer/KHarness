import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, reactive } from 'vue';
import CodeDiff from '../src/features/chat/CodeDiff.vue';
import { diffStats } from '../src/utils/diffview';

const { highlightToLines } = vi.hoisted(() => ({ highlightToLines: vi.fn(() => []) }));
vi.mock('../src/utils/highlight', async (importOriginal) => ({
  ...await importOriginal(), highlightToLines,
}));

let app, host;
function mount(props) {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({ render: () => h(CodeDiff, props) });
  app.mount(host);
}
afterEach(() => { app?.unmount(); host?.remove(); highlightToLines.mockClear(); });

const input = Array.from({ length: 401 }, (_, i) => ({ t: 'add', text: `line ${i + 1}` }));
const next = () => [...host.querySelectorAll('button')].find(b => b.textContent === '下一页');
const lines = () => host.querySelectorAll('.diff-line');

describe('差异审阅与高亮预算', () => {
  it('只高亮并渲染当前页，原先 400 行以后的改动也能查看', async () => {
    const props = reactive({ rows: input, path: 'fixture.js' });
    mount(props);
    expect(lines()).toHaveLength(160);
    expect(highlightToLines.mock.calls[0][0]).not.toContain('line 161');
    next().click();
    await nextTick();
    expect(lines()[0].textContent).toContain('line 161');
    next().click();
    await nextTick();
    expect(lines()).toHaveLength(81);
    expect(lines()[80].textContent).toContain('line 401');
    expect(next().disabled).toBe(true);
    props.rows = [{ t: 'del', text: 'another file' }];
    await nextTick();
    expect(lines()[0].textContent).toContain('another file');
  });

  it('紧凑预览最多 80 行，宽行保留原文且不执行自动语言识别', () => {
    const wide = '<img src=x>' + 'a'.repeat(31_000);
    mount({ rows: [{ t: 'add', text: wide }, ...input], path: 'fixture.js', compact: true });
    expect(lines()).toHaveLength(80);
    expect(highlightToLines).not.toHaveBeenCalled();
    expect(lines()[0].querySelector('img')).toBeNull();
    expect(lines()[0].querySelector('.code').textContent).toBe(wide);
    expect(diffStats(['--- a', '+++ b', '-old', { type: 'insert', text: 'new' }])).toEqual({ added: 1, removed: 1 });
  });
});
