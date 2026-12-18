<template>
  <div class="material-controls">
    <label class="field line">
      <input class="k-check" type="checkbox" :checked="prefs.materialEnabled" @change="save({ materialEnabled: $event.target.checked })" />
      <span>启用高级材质</span>
    </label>
    <template v-if="prefs.materialEnabled">
      <label class="field">
        <span>界面材质</span>
        <KDropdown :items="modes" :model-value="prefs.materialMode" block width="100%" @change="materialMode => save({ materialMode })" />
      </label>
      <label class="field material-slider">
        <span>{{ prefs.materialMode === 'acrylic' ? '背景透出' : '透明度' }} · {{ prefs.materialTransparency }}%</span>
        <input class="ui-slider" type="range" min="0" max="65" :value="prefs.materialTransparency"
          @input="preview('materialTransparency', $event)" @change="save({ materialTransparency: Number($event.target.value) })" />
      </label>
      <p class="muted material-note" role="status">{{ statusText }}</p>
    </template>
  </div>
</template>

<script setup>
import { computed } from 'vue';
import KDropdown from '../../ui/KDropdown.vue';
import { uiPrefs } from '../../stores/prefs';
import { materialStatus } from '../../stores/material';

const prefs = uiPrefs.state;
const save = uiPrefs.save;
const modes = [{ value: 'acrylic', label: '亚克力模糊' }, { value: 'clear', label: '直接透明化' }];
const statusText = computed(() => {
  const { material, pending, reason } = materialStatus.value;
  if (pending) return '正在应用窗口材质…';
  if (material === 'acrylic') return 'Windows 模糊窗后内容。滑块调节背景透出程度，不改变模糊半径或文字透明度。系统可能在窗口失焦时暂停效果。';
  if (material === 'clear') return '透明度作用于整个窗口，包括文字，不模糊窗后内容。';
  if (reason === 'system') return '系统已关闭透明效果或启用高对比度，窗口保留原主题背景。';
  if (reason === 'failed') return '没有成功应用材质，已保留原主题背景。可切换材质后重试。';
  return '当前环境不支持此窗口材质。原生亚克力需要 Windows 11 22H2 或更新版本。';
});
function preview(key, event) { prefs[key] = Number(event.target.value); }
</script>

<style scoped>
.material-controls { display: grid; gap: 8px; }
.field { display: flex; flex-direction: column; align-items: flex-start; gap: 6px; }
.field.line { flex-direction: row; align-items: center; }
.material-slider input { width: min(100%, 280px); }
.material-note { margin: 0; }
</style>
