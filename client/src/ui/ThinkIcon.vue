<template>
  <svg
    class="kh-think"
    :class="{ live: spin }"
    :style="{ width: px, height: px }"
    viewBox="0 0 16 16"
    aria-hidden="true"
    focusable="false"
  >
    <defs>
      <clipPath :id="clipId">
        <rect x="0" y="0" width="16" height="16" />
      </clipPath>
    </defs>
    <g :clip-path="`url(#${clipId})`">
      <g transform="matrix(0.9907486438751221,0,0,0.9907486438751221,0.07401084899902344,0.07401084899902344)">
        <!-- 中心点 -->
        <path
          fill="currentColor"
          fill-opacity="1"
          d="M8,6.769999980926514 C8.678836822509766,6.769999980926514 9.229999542236328,7.321163177490234 9.229999542236328,8 C9.229999542236328,8.678836822509766 8.678836822509766,9.229999542236328 8,9.229999542236328 C7.321163177490234,9.229999542236328 6.769999980926514,8.678836822509766 6.769999980926514,8 C6.769999980926514,7.321163177490234 7.321163177490234,6.769999980926514 8,6.769999980926514z"
        />
        <!-- 花瓣/风车两道弧线（母本 Lottie 的静态形状，颜色改 currentColor 以适配深浅主题） -->
        <path
          stroke-linecap="round"
          stroke-linejoin="round"
          fill="none"
          stroke="currentColor"
          stroke-opacity="1"
          stroke-width="1.4"
          d="M10.506570816040039,10.506570816040039 C7.301570892333984,13.711570739746094 3.5820748805999756,15.186075210571289 2.197999954223633,13.802000045776367 C0.81392502784729,12.417924880981445 2.289379835128784,8.698396682739258 5.494379997253418,5.493396282196045 C8.699379920959473,2.2883963584899902 12.417924880981445,0.81392502784729 13.802000045776367,2.197999954223633 C15.186075210571289,3.5820748805999756 13.711570739746094,7.301570892333984 10.506570816040039,10.506570816040039z"
        />
        <path
          stroke-linecap="round"
          stroke-linejoin="round"
          fill="none"
          stroke="currentColor"
          stroke-opacity="1"
          stroke-width="1.4"
          d="M10.730999946594238,5.269000053405762 C13.935999870300293,8.473999977111816 15.3100004196167,12.293999671936035 13.802000045776367,13.802000045776367 C12.293999671936035,15.3100004196167 8.475000381469727,13.935999870300293 5.269999980926514,10.730999946594238 C2.065000057220459,7.526000022888184 0.6899999976158142,3.7060000896453857 2.197999954223633,2.197999954223633 C3.7060000896453857,0.6899999976158142 7.526000022888184,2.063999891281128 10.730999946594238,5.269000053405762z"
        />
      </g>
    </g>
  </svg>
</template>

<script setup>
import { computed } from 'vue';

/**
 * 思考图标（用户 2026-12-10 指定的花形 Lottie 静态形状）。
 * 母本里 fill/stroke 写死成 rgb(15,17,20)（深灰），在深色主题上等于看不见 ——
 * 这里统一换成 currentColor，深浅主题都跟着文字颜色走。
 * spin=true（正在思考）时缓慢自转，和「执行中」那种快速点阵环区分开。
 */
const props = defineProps({
  size: { type: [Number, String], default: 14 },
  spin: { type: Boolean, default: false },
});

const px = computed(() => (typeof props.size === 'number' ? props.size + 'px' : props.size));
// 同一页面里可能出现多次：clipPath id 必须唯一，否则后一个覆盖前一个（Safari 上会整块消失）
const clipId = `kh-think-clip-${Math.random().toString(36).slice(2, 9)}`;
</script>

<style scoped>
.kh-think {
  display: inline-block;
  flex: none;
  vertical-align: -0.15em;
}
.kh-think.live {
  animation: kh-think-turn 6s linear infinite;
  transform-origin: 50% 50%;
}
@keyframes kh-think-turn {
  to { transform: rotate(360deg); }
}
html[data-motion='off'] .kh-think.live { animation: none; }
</style>
