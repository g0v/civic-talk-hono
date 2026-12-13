<script setup lang="ts">
import { computed } from 'vue'
import { renderSafeMarkdown } from '../../markdown/renderSafeMarkdown'

const props = defineProps<{
  source: string | null
  links?: 'text'
}>()

const html = computed(() => renderSafeMarkdown(props.source, props.links ? { links: props.links } : undefined))
</script>

<template>
  <div class="markdown-content mobile-readable" v-html="html" />
</template>
