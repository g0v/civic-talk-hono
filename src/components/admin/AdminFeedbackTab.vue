<script setup lang="ts">
import { formatDate, useI18n } from '../../l10n'
import type { MessageKey } from '../../l10n/zh-TW'
import type { Feedback } from '../../db/queries'

defineProps<{
  readonly feedback: readonly Feedback[]
  readonly feedbackLoading: boolean
  readonly feedbackError: boolean
}>()
const emit = defineEmits<{ retry: [] }>()
const { t, locale } = useI18n()

const FEEDBACK_CATEGORY_LABELS: Record<Feedback['category'], MessageKey> = {
  bug: 'feedback_category_bug',
  usability: 'feedback_category_usability',
  suggestion: 'feedback_category_suggestion',
}

function isSafeFeedbackPagePath(pagePath: string): boolean {
  if (typeof pagePath !== 'string' || !pagePath.startsWith('/') || pagePath.startsWith('//') || /[\\#]/.test(pagePath)) return false
  for (const char of pagePath) {
    const code = char.charCodeAt(0)
    if (code <= 0x1f || code === 0x7f) return false
  }
  try {
    const url = new URL(pagePath, 'https://civic-talk.invalid')
    return url.origin === 'https://civic-talk.invalid' && !url.hash
  } catch {
    return false
  }
}
</script>

<template>
  <section>
    <div class="mb-4 flex flex-wrap items-center justify-between gap-3">
      <h2 class="m-0 font-serif text-xl">{{ t('feedback_title') }}</h2>
      <a href="https://github.com/g0v/civic-talk-hono/issues" target="_blank" rel="noopener noreferrer" class="btn btn-secondary btn-sm">
        {{ t('feedback_github') }}
      </a>
    </div>
    <div v-if="feedbackLoading" class="empty">{{ t('feedback_loading') }}</div>
    <div v-else-if="feedbackError" class="empty">
      <p>{{ t('feedback_load_error') }}</p>
      <button type="button" class="btn btn-secondary btn-sm" @click="emit('retry')">
        {{ t('feedback_retry') }}
      </button>
    </div>
    <div v-else-if="!feedback.length" class="empty">{{ t('feedback_empty') }}</div>
    <div v-else class="space-y-3">
      <article v-for="item in feedback" :key="item.id" class="card min-w-0">
        <div class="mb-2 flex flex-wrap items-start justify-between gap-2">
          <strong>{{ t(FEEDBACK_CATEGORY_LABELS[item.category]) }}</strong>
          <time class="text-sm text-muted" :datetime="item.created_at"> {{ t('feedback_created_at') }} · {{ formatDate(item.created_at, locale) }} </time>
        </div>
        <a v-if="isSafeFeedbackPagePath(item.page_path)" :href="item.page_path" target="_blank" rel="noopener noreferrer" class="mb-3 inline-block max-w-full wrap-break-word text-sm underline">
          {{ t('feedback_page') }}: {{ item.page_path }}
        </a>
        <div class="min-w-0">
          <strong class="text-sm">{{ t('feedback_description') }}</strong>
          <div class="mt-1 whitespace-pre-wrap wrap-break-word text-sm">{{ item.description }}</div>
        </div>
      </article>
    </div>
  </section>
</template>
