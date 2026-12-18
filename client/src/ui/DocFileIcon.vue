<template>
  <svg
    class="doc-file-icon"
    :width="size"
    :height="size"
    viewBox="0 0 48 48"
    fill="none"
    aria-hidden="true"
  >
    <path
      d="M12.5 5.75h15.2L37 15.05V40a2.25 2.25 0 0 1-2.25 2.25h-22.5A2.25 2.25 0 0 1 10 40V8a2.25 2.25 0 0 1 2.5-2.25Z"
      fill="currentColor"
      fill-opacity="0.07"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linejoin="round"
    />
    <path
      d="M27.7 5.75v7.05A2.25 2.25 0 0 0 29.95 15h7.05"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linejoin="round"
    />
    <path
      d="M16.5 22.5h15M16.5 28h15M16.5 33.5h9.5"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
      opacity="0.68"
    />
  </svg>
</template>

<script setup>
defineProps({
  size: { type: [Number, String], default: 36 },
});
</script>

<style scoped>
.doc-file-icon { display: block; flex: none; }
</style>
