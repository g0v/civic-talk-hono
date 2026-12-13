<script setup lang="ts">
import { computed, ref } from 'vue'
import GeneralAppHeader from '../components/GeneralAppHeader.vue'
import GeneralAppFooter from '../components/GeneralAppFooter.vue'
import { useI18n } from '../l10n'
import { renderSafeMarkdown } from '../markdown/renderSafeMarkdown'
import { faqs } from '../data/faq'

const { t } = useI18n()
const expandedFaqId = ref<number | null>(null)
const translatedFaqs = computed(() =>
  faqs.map(faq => ({
    id: faq.id,
    question: t(faq.question),
    answerHtml: renderSafeMarkdown(t(faq.answer)),
  }))
)

function toggleFaq(id: number) {
  expandedFaqId.value = expandedFaqId.value === id ? null : id
}
</script>

<template>
  <div>
    <GeneralAppHeader current="faq" />
    <main class="page-container py-12">
      <div class="mx-auto max-w-3xl">
        <h1 class="mt-0 mb-4 w-fit border-b-2 border-vt-democratic-red py-2 font-serif text-3xl font-bold sm:text-4xl">{{ t('faq_title') }}</h1>
        <p class="mt-0 mb-6 text-vt-fg-2">{{ t('faq_description') }}</p>
        <p class="mb-6"><a href="/faq-illustrated" class="underline underline-offset-4 dark:text-vt-fg-1">{{ t('faq_illustrated_link') }}</a></p>

        <div class="overflow-hidden rounded-xl border border-vt-border bg-vt-bg-1 shadow-md">
          <article v-for="faq in translatedFaqs" :key="faq.id" class="border-t border-vt-border first:border-t-0">
            <h2 class="m-0 text-base font-bold sm:text-lg">
              <button
                :id="`faq-question-${faq.id}`"
                type="button"
                class="flex w-full cursor-pointer items-center gap-4 p-4 text-left text-vt-fg-1 hover:bg-vt-bg-2 focus-visible:-outline-offset-4 sm:p-6"
                :aria-controls="`faq-answer-${faq.id}`"
                :aria-expanded="expandedFaqId === faq.id"
                @click="toggleFaq(faq.id)"
              >
                <span class="min-w-0 flex-1">{{ faq.question }}</span>
                <span
                  class="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-vt-red-tint text-vt-democratic-red transition-transform motion-reduce:transition-none"
                  :class="{ 'rotate-45': expandedFaqId === faq.id }"
                  aria-hidden="true"
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
                    <path d="M12 5v14M5 12h14" />
                  </svg>
                </span>
              </button>
            </h2>
            <div
              :id="`faq-answer-${faq.id}`"
              role="region"
              :aria-labelledby="`faq-question-${faq.id}`"
              :hidden="expandedFaqId !== faq.id"
              class="px-4 pb-4 sm:px-6 sm:pb-6"
            >
              <div class="markdown-content text-vt-fg-2 dark:[&_a]:text-vt-fg-1" v-html="faq.answerHtml" />
            </div>
          </article>
        </div>
      </div>
    </main>
    <GeneralAppFooter />
  </div>
</template>
