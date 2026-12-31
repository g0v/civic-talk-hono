<script setup lang="ts">
import IssueOnePageText from './IssueOnePageText.vue'

defineProps<{ points: string[] }>()
</script>

<template>
  <p v-if="points.length === 1"><IssueOnePageText :text="points[0] ?? ''" /></p>
  <ul v-else class="one-page-points">
    <li v-for="point in points" :key="point"><IssueOnePageText :text="point" /></li>
  </ul>
</template>
