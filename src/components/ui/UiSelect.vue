<script setup lang="ts" generic="T extends string | number">
// 原生箭頭貼齊右框且不受 padding 影響，改用自繪箭頭；強制色彩模式仍用原生箭頭，確保對比。
// id、required、disabled、class 與事件都要落在 select 本身，不是外層。
defineOptions({ inheritAttrs: false })
const model = defineModel<T>({ required: true })
</script>

<template>
  <span class="relative flex items-center max-sm:min-w-0">
    <select v-bind="$attrs" v-model="model" class="w-full cursor-pointer appearance-none text-ellipsis pr-8 forced-colors:appearance-auto">
      <slot />
    </select>
    <svg class="pointer-events-none absolute right-2 forced-colors:hidden" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="m6 9 6 6 6-6" />
    </svg>
  </span>
</template>
