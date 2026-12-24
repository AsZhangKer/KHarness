import { describe, it, expect, afterEach } from 'vitest';
import { createApp, h, nextTick } from 'vue';
import BusyIcon from '../src/ui/BusyIcon.vue';

let mounted = [];
afterEach(() => {
  for (const { host, app } of mounted.splice(0)) { app.unmount(); host.remove(); }
});

function mount(props = {}) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const app = createApp({ render: () => h(BusyIcon, props) });
  app.mount(host);
  mounted.push({ host, app });
  return host;
}

describe('执行中圆环图标', () => {
  it('使用单个圆角弧线，不再渲染点阵', async () => {
    const host = mount();
    await nextTick();
    expect(host.querySelectorAll('svg.kh-busy')).toHaveLength(1);
    const circles = host.querySelectorAll('circle');
    expect(circles).toHaveLength(1);
    const arc = circles[0];
    expect(arc.classList.contains('kh-busy-arc')).toBe(true);
    expect(arc.getAttribute('fill')).toBe('none');
    expect(arc.getAttribute('stroke')).toBe('currentColor');
    expect(arc.getAttribute('stroke-width')).toBe('3.8');
    expect(arc.getAttribute('stroke-linecap')).toBe('round');
    expect(arc.getAttribute('pathLength')).toBe('100');
  });

  it('尺寸、速度可调，spin=false 时暂停在半环形状', async () => {
    const host = mount({ size: '1.25em', speed: 2, spin: false });
    await nextTick();
    const svg = host.querySelector('.kh-busy');
    expect(svg.classList.contains('pause')).toBe(true);
    expect(svg.style.width).toBe('1.25em');
    expect(svg.style.getPropertyValue('--kh-busy-dur')).toBe('2s');
    expect(host.querySelector('.kh-busy-arc')).toBeTruthy();
  });
});
