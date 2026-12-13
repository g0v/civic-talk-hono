<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { faqIllustration, type FaqIllustrationKind } from '../../lib/faqIllustrations'
import { useI18n } from '../../l10n'
import type { MessageKey } from '../../l10n/zh-TW'
import type { FaqLegendEntry } from '../../data/faq'

const props = defineProps<{
  kind: FaqIllustrationKind
  lead: MessageKey
  legend: readonly FaqLegendEntry[]
}>()
const { t } = useI18n()
const diagram = computed(() => faqIllustration(props.kind))
const figure = ref<HTMLElement | null>(null)
const visible = ref(false)
let observer: IntersectionObserver | undefined

onMounted(() => {
  observer = new IntersectionObserver(entries => {
    visible.value = entries.some(entry => entry.isIntersecting)
  })
  if (figure.value) observer.observe(figure.value)
})
onUnmounted(() => observer?.disconnect())
</script>

<template>
  <figure ref="figure" class="faq-illustration m-0 mb-6 rounded-lg border border-vt-border bg-vt-bg-2 p-4 sm:p-6" :class="{ 'is-visible': visible }">
    <figcaption>
      <span class="text-sm font-bold text-vt-fg-2">{{ t('faq_illustrated_figure') }}</span>
      <p class="mt-2 mb-0 text-base text-vt-fg-1">{{ t(lead) }}</p>
    </figcaption>
    <svg viewBox="0 0 600 280" class="my-4 block w-full" aria-hidden="true" focusable="false">
      <g class="faq-diagram-outlines" fill="none" stroke-width="1.5">
        <path v-for="path in diagram.outlines" :key="path" :d="path" />
        <line v-for="(edge, index) in diagram.edges" :key="index" :x1="edge.from.x" :y1="edge.from.y" :x2="edge.to.x" :y2="edge.to.y" />
      </g>
      <g class="faq-diagram-accent" fill="none" stroke-width="2">
        <path v-for="path in diagram.accents" :key="path" :d="path" />
      </g>
      <g class="faq-diagram-flow" fill="none" stroke-width="2">
        <template v-for="(edge, index) in diagram.edges" :key="index">
          <line v-if="edge.flow" :x1="edge.from.x" :y1="edge.from.y" :x2="edge.to.x" :y2="edge.to.y" />
        </template>
      </g>
      <g v-for="(dot, index) in diagram.dots" :key="index" :class="`faq-diagram-${dot.tone}`">
        <circle :cx="dot.x" :cy="dot.y" :r="dot.radius * 2.5" opacity=".12" />
        <circle class="faq-diagram-dot" :cx="dot.x" :cy="dot.y" :r="dot.radius" :style="{ animationDelay: `${(index % 7) * -0.3}s` }" />
      </g>
      <text v-for="label in diagram.labels" :key="label.text" :x="label.x" :y="label.y" class="fill-vt-fg-1 font-serif text-3xl font-bold" text-anchor="middle" dominant-baseline="middle">
        {{ label.text }}
      </text>
    </svg>
    <ul class="m-0 flex list-none flex-wrap gap-x-4 gap-y-2 p-0 text-sm text-vt-fg-2">
      <li v-for="entry in legend" :key="entry.label" class="flex min-w-0 items-baseline gap-2">
        <svg v-if="entry.tone" class="h-2 w-2 shrink-0" :class="`faq-diagram-${entry.tone}`" viewBox="0 0 8 8" aria-hidden="true" focusable="false"><circle cx="4" cy="4" r="4" /></svg>
        <span>{{ t(entry.label) }}</span>
      </li>
    </ul>
  </figure>
</template>
