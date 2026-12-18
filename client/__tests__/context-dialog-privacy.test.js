import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, reactive } from 'vue';
import ContextDialog from '../src/features/chat/ContextDialog.vue';

const { exportContext, download } = vi.hoisted(() => ({ exportContext: vi.fn(), download: vi.fn() }));
vi.mock('../src/api', () => ({ aiApi: { exportContext }, settingsApi: {} }));
vi.mock('../src/features/chat/contextDownload', () => ({ downloadContext: download }));

let app, host;
function mount(shareOnly = false) {
  const props = reactive({ open: true, chatId: 7, shareOnly });
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({ render: () => h(ContextDialog, props) });
  app.mount(host);
  return props;
}
const modal = () => document.querySelector('.k-modal-root');
const save = () => [...modal().querySelectorAll('button')].find(b => b.textContent.includes('下载文件'));
function toggle(i) { modal().querySelectorAll('input[type=checkbox]')[i].click(); return nextTick(); }
afterEach(() => {
  app?.unmount(); host?.remove();
  document.querySelectorAll('.k-modal-root').forEach(el => el.remove());
  exportContext.mockReset(); download.mockClear();
});

describe('导出窗口的隐私状态', () => {
  it('原样导出需要单独确认，关闭重开后不继承授权', async () => {
    exportContext.mockResolvedValue({ redacted: false, messages: [] });
    const props = mount();
    await toggle(0);
    expect(save().disabled).toBe(true);
    await toggle(1);
    save().click();
    await vi.waitFor(() => expect(download).toHaveBeenCalledTimes(1));
    expect(exportContext).toHaveBeenCalledWith(7, true, false);
    props.open = false;
    await nextTick();
    props.open = true;
    await nextTick();
    expect([...document.querySelectorAll('.k-modal-root input[type=checkbox]')].every(x => !x.checked)).toBe(true);
  });

  it('切换会话后旧分享结果不下载；未标记脱敏的结果也不下载', async () => {
    let resolve;
    exportContext.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
    const props = mount(true);
    expect(modal().querySelector('input[type=checkbox]')).toBeNull();
    save().click();
    props.chatId = 8;
    await nextTick();
    resolve({ redacted: true, messages: [] });
    await vi.waitFor(() => expect(save()).toBeDefined());
    expect(download).not.toHaveBeenCalled();
    expect(exportContext).toHaveBeenCalledWith(7, false, true);
    exportContext.mockResolvedValueOnce({ redacted: false, messages: [] });
    save().click();
    await nextTick();
    await nextTick();
    expect(exportContext).toHaveBeenCalledWith(8, false, true);
    expect(download).not.toHaveBeenCalled();
  });
});
