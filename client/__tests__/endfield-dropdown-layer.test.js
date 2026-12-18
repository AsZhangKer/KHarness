import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick } from 'vue';
import KDropdown from '../src/ui/KDropdown.vue';
import { themeState } from '../src/stores/theme';

let app, host;
const original = themeState.id;
function mount(location) {
  themeState.id = 'endfield';
  host = document.createElement('div');
  host.className = location;
  document.body.append(host);
  app = createApp({ render: () => h(KDropdown, { items: [{ value: 'a', label: '示例' }], width: '240px' }) });
  app.mount(host);
  const trigger = host.querySelector('button');
  trigger.getBoundingClientRect = () => ({ left: 20, right: 120, top: 20, bottom: 52, width: 100, height: 32 });
  trigger.click();
  return nextTick();
}
afterEach(() => { app?.unmount(); host?.remove(); themeState.id = original; vi.restoreAllMocks(); });

describe('终末地菜单层叠', () => {
  it('弹窗中的菜单独立放置，使用指定宽度且不被容器裁切', async () => {
    await mount('k-modal-root');
    const menu = document.querySelector('.k-dd-menu');
    expect(menu.parentElement).toBe(document.body);
    expect(menu.classList.contains('k-dd-floating')).toBe(true);
    expect(menu.style.width).toBe('240px');
    expect(menu.style.top).toBe('56px');
  });
  it('普通菜单保留连体布局，不注入纵向定位', async () => {
    await mount('composer');
    const menu = host.querySelector('.k-dd-menu');
    expect(menu).not.toBeNull();
    expect(menu.style.top).toBe('');
    expect(menu.style.bottom).toBe('');
  });
});
