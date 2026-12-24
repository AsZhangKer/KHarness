import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

describe('输入框：单次换行只占一行，不跳第三行', () => {
  const composer = read('client/src/features/chat/ChatComposer.vue');

  it('textarea 不再用 rows=3 预留三行高度，按主题基准高度自动长高', () => {
    expect(composer).toContain('rows="1"');
    expect(composer).not.toContain('rows="3"');
    expect(composer).toContain('const TA_BASE_EF = 62;');
    expect(composer).toContain('const taBase = computed');
  });

  it('Shift+Enter 自己插入恰好一个换行符，并重置光标与高度', () => {
    expect(composer).toMatch(/if \(e\.key === 'Enter' && e\.shiftKey\)[\s\S]*?insertLineBreak\(\);/);
    expect(composer).toContain('function insertLineBreak()');
    expect(composer).toMatch(/\$\{cur\.slice\(0, start\)\}\\n\$\{cur\.slice\(end\)\}/);
    expect(composer).toContain('const caret = start + 1;');
  });
});

describe('切换到自由会话后不残留上一条会话的 Git 下拉', () => {
  const page = read('client/src/features/chat/ChatPage.vue');

  it('切换会话/目录先清掉旧 Git 状态，并按请求序号丢弃迟到响应', () => {
    expect(page).toContain('function clearGit()');
    expect(page).toContain('if (key !== gitKey)');
    expect(page).toContain('if (seq !== gitSeq) return;');
    expect(page).toContain("if (!cwd) return;");
    expect(page).toContain("watch(() => [store.state.chatId, store.state.cwd], loadGit, { immediate: true });");
  });

  it('gitStatus 请求带上当前会话和目录，不用无路径兜底', () => {
    expect(page).toContain('const info = await aiApi.gitStatus({ path: cwd, chat_id: chatId || undefined });');
    expect(page).not.toContain('const info = await aiApi.gitStatus({ path: store.state.cwd || undefined');
  });
});
