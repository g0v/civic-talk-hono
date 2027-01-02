<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import AppHeader from '../components/layout/AppHeader.vue'
import AppFooter from '../components/layout/AppFooter.vue'
import FaqIllustratedDiagram from '../components/faq/FaqIllustratedDiagram.vue'
import { faqs, faqIllustrations } from '../data/faq'
import { useI18n } from '../l10n'
import { renderSafeMarkdown } from '../markdown/renderSafeMarkdown'

const { t, locale } = useI18n()
const expanded = ref<Set<number>>(new Set())
const current = ref<number | null>(null)
const progress = ref(0)
const copyState = ref<'idle' | 'copied' | 'failed'>('idle')
const questions = computed(() =>
  faqs.map((faq, index) => ({
    anchor: `q${index + 1}`,
    question: t(faq.question),
    answerHtml: renderSafeMarkdown(t(faq.answer)),
    illustration: faqIllustrations[index],
  }))
)
const copyLabel = computed(() => {
  switch (copyState.value) {
    case 'idle':
      return t('faq_illustrated_copy')
    case 'copied':
      return t('faq_illustrated_copied')
    case 'failed':
      return t('faq_illustrated_copy_failed')
  }
})

function readProgress() {
  const max = document.documentElement.scrollHeight - window.innerHeight
  progress.value = max > 0 ? Math.round((window.scrollY / max) * 100) : 0
  let nearest: number | null = null
  let distance = Infinity
  questions.value.forEach((question, index) => {
    if (!expanded.value.has(index)) return
    const bounds = document.getElementById(question.anchor)?.getBoundingClientRect()
    if (!bounds || bounds.bottom < 120 || bounds.top > window.innerHeight * 0.75) return
    const delta = Math.abs(bounds.top - 120)
    if (delta < distance) {
      nearest = index
      distance = delta
    }
  })
  if (current.value !== nearest) copyState.value = 'idle'
  current.value = nearest
}

watch(locale, readProgress, { flush: 'post' })

function writeUrl(active: number | null) {
  const url = new URL(window.location.href)
  const anchors = [...expanded.value].map(index => questions.value[index].anchor)
  if (anchors.length > 1) url.searchParams.set('open', anchors.join(','))
  else url.searchParams.delete('open')
  url.hash = active === null ? '' : questions.value[active].anchor
  if (url.href !== window.location.href) window.history.pushState(null, '', url)
  copyState.value = 'idle'
}

async function reveal(index: number) {
  expanded.value = new Set([...expanded.value, index])
  writeUrl(index)
  await nextTick()
  document.getElementById(`illustrated-question-${index + 1}`)?.focus({ preventScroll: true })
  document.getElementById(questions.value[index].anchor)?.scrollIntoView({
    block: 'start',
    behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
  })
  readProgress()
}

async function toggle(index: number, focus = false) {
  const next = new Set(expanded.value)
  if (next.has(index)) next.delete(index)
  else next.add(index)
  expanded.value = next
  writeUrl(next.has(index) ? index : ([...next].at(-1) ?? null))
  await nextTick()
  if (focus) document.getElementById(`illustrated-question-${index + 1}`)?.focus()
  readProgress()
}

async function restoreUrl() {
  const url = new URL(window.location.href)
  const anchors = new Set((url.searchParams.get('open') ?? '').split(','))
  anchors.add(url.hash.slice(1))
  expanded.value = new Set(questions.value.flatMap((question, index) => (anchors.has(question.anchor) ? [index] : [])))
  copyState.value = 'idle'
  await nextTick()
  const active = questions.value.find(question => question.anchor === url.hash.slice(1))
  if (active) document.getElementById(active.anchor)?.scrollIntoView({ block: 'start', behavior: 'instant' })
  readProgress()
}

async function copyLink() {
  if (current.value === null) return
  const index = current.value
  const url = new URL(window.location.href)
  url.searchParams.delete('open')
  url.hash = questions.value[index].anchor
  try {
    await navigator.clipboard.writeText(url.href)
    if (current.value === index) copyState.value = 'copied'
  } catch (error) {
    if (!(error instanceof Error)) throw error
    if (current.value === index) copyState.value = 'failed'
  }
}

onMounted(() => {
  void restoreUrl()
  window.addEventListener('popstate', restoreUrl)
  window.addEventListener('hashchange', restoreUrl)
  window.addEventListener('scroll', readProgress, { passive: true })
  window.addEventListener('resize', readProgress)
})
onUnmounted(() => {
  window.removeEventListener('popstate', restoreUrl)
  window.removeEventListener('hashchange', restoreUrl)
  window.removeEventListener('scroll', readProgress)
  window.removeEventListener('resize', readProgress)
})
</script>

<template>
  <div class="faq-illustrated">
    <AppHeader current="faq" />
    <div class="fixed top-0 left-0 z-[110] h-1 bg-vt-democratic-red" :style="{ width: `${progress}%` }" aria-hidden="true" />
    <main class="page-container py-12 pb-40">
      <div class="mx-auto max-w-3xl">
        <h1 class="mt-0 mb-4 w-fit border-b-2 border-vt-democratic-red py-2 font-serif text-3xl font-bold sm:text-4xl">{{ t('faq_illustrated_title') }}</h1>
        <p class="mt-0 mb-4 text-vt-fg-2">{{ t('faq_illustrated_description') }}</p>
        <p class="mb-8">
          <a class="underline underline-offset-4 dark:text-vt-fg-1" href="/faq">{{ t('faq_illustrated_back') }}</a>
        </p>
        <nav class="faq-question-rail" :aria-label="t('faq_illustrated_questions')">
          <a
            v-for="(question, index) in questions"
            :key="question.anchor"
            :href="`#${question.anchor}`"
            :aria-label="`Q${index + 1} ${question.question}`"
            :aria-current="current === index ? 'location' : undefined"
            :title="question.question"
            @click.prevent="reveal(index)"
          >
            <span :class="{ 'is-open': expanded.has(index) }">Q{{ index + 1 }}</span>
          </a>
        </nav>
        <div class="overflow-hidden rounded-xl border border-vt-border bg-vt-bg-1 shadow-md">
          <article v-for="(question, index) in questions" :id="question.anchor" :key="question.anchor" class="scroll-mt-32 border-t border-vt-border first:border-t-0">
            <h2 class="m-0 text-base font-bold sm:text-lg">
              <button
                :id="`illustrated-question-${index + 1}`"
                type="button"
                class="flex w-full cursor-pointer items-center gap-4 p-4 text-left text-vt-fg-1 hover:bg-vt-bg-2 focus-visible:-outline-offset-4 sm:p-6"
                :aria-controls="`illustrated-answer-${index + 1}`"
                :aria-expanded="expanded.has(index)"
                @click="toggle(index)"
              >
                <span class="min-w-0 flex-1"
                  ><span class="mr-2 text-vt-fg-2">Q{{ index + 1 }}</span
                  >{{ question.question }}</span
                >
                <span
                  class="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-vt-red-tint text-vt-democratic-red transition-transform motion-reduce:transition-none dark:text-vt-fg-1"
                  :class="{ 'rotate-45': expanded.has(index) }"
                  aria-hidden="true"
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14" /></svg>
                </span>
              </button>
            </h2>
            <div :id="`illustrated-answer-${index + 1}`" :hidden="!expanded.has(index)" role="region" :aria-labelledby="`illustrated-question-${index + 1}`" class="px-4 pb-6 sm:px-6">
              <FaqIllustratedDiagram v-if="expanded.has(index) && question.illustration" v-bind="question.illustration" />
              <div class="markdown-content max-w-prose text-vt-fg-2 dark:[&_a]:text-vt-fg-1" v-html="question.answerHtml" />
              <div class="mt-6 flex flex-wrap gap-3">
                <button type="button" class="btn-ghost min-h-11" @click="toggle(index, true)">{{ t('faq_illustrated_close') }}</button>
                <button v-if="index < questions.length - 1" type="button" class="btn-ghost min-h-11 text-left whitespace-normal" @click="reveal(index + 1)">
                  {{ t('faq_illustrated_next', { question: questions[index + 1].question }) }}
                </button>
              </div>
            </div>
          </article>
        </div>
      </div>
    </main>
    <aside v-if="current !== null" class="faq-reading-bar" :aria-label="t('faq_illustrated_progress', { percent: progress })">
      <div class="flex min-w-0 flex-1 items-center gap-3">
        <span class="shrink-0 font-bold">Q{{ current + 1 }}</span>
        <span class="min-w-0 truncate text-sm">{{ questions[current].question }}</span>
        <span class="hidden shrink-0 text-sm tabular-nums sm:inline">{{ progress }}%</span>
      </div>
      <button type="button" class="btn-ghost min-h-11 shrink-0" @click="copyLink">{{ t('faq_illustrated_copy') }}</button>
      <span v-if="copyState !== 'idle'" class="basis-full text-sm" role="status">{{ copyLabel }}</span>
    </aside>
    <AppFooter />
  </div>
</template>
