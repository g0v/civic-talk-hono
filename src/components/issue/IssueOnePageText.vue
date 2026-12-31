<script setup lang="ts">
// 將彙整文字中的 [e1]、[e7, e10] 引用標記獨立成元素，讓樣式與日後的來源連結有處可掛。
import { computed } from 'vue'

const props = defineProps<{ text: string }>()

// 標記前的空白換成不斷行字元，避免標記單獨落在下一行行首。
const parts = computed(() =>
  props.text
    .replace(/\s*(\[e\d+(?:\s*,\s*e\d+)*\])/g, '\u2060$1')
    .split(/(\[e\d+(?:\s*,\s*e\d+)*\])/)
    .filter(Boolean)
)
</script>

<template>
  <template v-for="(part, index) in parts" :key="index"
    ><sup v-if="part.startsWith('[e')" class="one-page-cite">{{ part }}</sup
    ><template v-else>{{ part }}</template></template
  >
</template>
