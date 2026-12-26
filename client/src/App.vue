<template>
  <template v-if="MODE === 'floating'">
    <FloatingAssistantPage />
    <TextContextMenu />
  </template>
  <template v-else>
  <ThemeBackdrop />
  <TextContextMenu />
  <!-- 独立浏览器窗口（URL 带 ?kh=browser）：整页只有这一栏，没有左栏 / 自绘顶栏 / 挂件 -->
  <template v-if="BARE">
    <BrowserWindowPage />
    <UiToasts />
  </template>
  <template v-else>
  <!-- 无框窗口那条顶栏（只在 Electron 里出现）。必须是 .app-root 的**兄弟**而不是它的孩子：
       .app-root 有 z-index:1 自己成一个层叠上下文，塞在它里面的任何 z-index 都比不过
       挂在 body 上的弹窗遮罩（KModal 的 .k-modal-root 是 z-index:80 的 fixed 层），
       那样一开弹窗三颗键就被遮罩吃掉点不动了。同级才比得动。 -->
  <WindowBar />
  <div class="app-root">
    <AppShell />
    <UiToasts />
    <ConfirmDialog />
    <PromptDialog />
    <ImageViewer />
    <!-- 后台日志悬浮窗：只在开发版（版本号带 d）会 open，正式版这扇窗压根不出现 -->
    <LogFloat />
    <!-- 内置浏览器只有这一份长期实例：Teleport 到聊天页右栏槽位；离开聊天页时停在隐藏区继续轮询，
         AI 调用浏览器工具也不会因为当前不在聊天页而失联。 -->
    <div class="browser-global-parking" v-show="false">
      <Teleport :to="browserHostTarget" :disabled="!browserHostEl">
        <BrowserPanel />
      </Teleport>
    </div>
  </div>
  </template>
  </template>
</template>

<script setup>
import { computed, defineAsyncComponent, onMounted } from 'vue';
import AppShell from './layouts/AppShell.vue';
import BrowserPanel from './features/chat/BrowserPanel.vue';
import { browserHost } from './features/chat/browser-host';
import WindowBar from './ui/WindowBar.vue';
import UiToasts from './ui/UiToasts.vue';
import ConfirmDialog from './ui/ConfirmDialog.vue';
import PromptDialog from './ui/PromptDialog.vue';
import ImageViewer from './ui/ImageViewer.vue';
import LogFloat from './ui/LogFloat.vue';
import ThemeBackdrop from './ui/ThemeBackdrop.vue';
import TextContextMenu from './ui/TextContextMenu.vue';
import { uiPrefs } from './stores/prefs';
import { readAppInfoForDev } from './stores/debuglog';

// 浏览器独立窗口用的是同一份前端 + URL 上多一个 ?kh=browser（主进程 loadURL 时带上）。
// 异步组件：只有那一扇窗会去拉这个 chunk，正常启动不为它多付一字节。
const MODE = new URLSearchParams(window.location.search).get('kh');
const BARE = MODE === 'browser';
const FloatingAssistantPage = defineAsyncComponent(() => import('./features/chat/FloatingAssistantPage.vue'));
const BrowserWindowPage = defineAsyncComponent(() => import('./features/chat/BrowserWindowPage.vue'));
const browserHostEl = computed(() => browserHost.el.value);
const browserHostTarget = computed(() => browserHostEl.value || 'body');

// 界面偏好（提示音、折叠方式、压缩保留条数…）开屏拉一次，深处组件直接用，不再各自读 localStorage
// 「调试」板块的显不显示也在这里一次定死：判据就是关于页那串版本号结不结尾带 d
onMounted(() => {
  if (MODE === 'floating') return;
  uiPrefs.load();
  if (!BARE && window.khDesktop?.publishFloating) import('./features/chat/floating-state').then(m => m.startFloatingState());
  readAppInfoForDev();
});
</script>

<style scoped>
/* 背景层是 fixed + z-index:0，内容抬到它上面；极光/星夜主题靠这个层级关系透出背景 */
.app-root { height: 100%; min-height: 0; position: relative; z-index: 1; }
</style>
