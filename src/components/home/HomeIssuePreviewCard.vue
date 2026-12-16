<script setup lang="ts">
import { computed } from 'vue'
import UiAuthorEmailLink from '../ui/UiAuthorEmailLink.vue'
import UiAuthorName from '../ui/UiAuthorName.vue'
import UiIssueDeadlineBadge from '../ui/UiIssueDeadlineBadge.vue'
import UiStatusBadge from '../ui/UiStatusBadge.vue'
import { formatDate, useI18n } from '../../l10n'
import type { IssueListItem } from '../../db/queries'
import { homeIssuePath } from '../../lib/homeIssuePreview'
import { renderSafeMarkdown } from '../../markdown/renderSafeMarkdown'

const props = defineProps<{
  issue: IssueListItem
  today?: string
}>()

const { t, locale } = useI18n()
const publishedDate = computed(() => formatDate(props.issue.created_at, locale.value))
const activityDate = computed(() => formatDate(props.issue.last_activity_at ?? props.issue.created_at, locale.value))
const renderedDescription = computed(() => renderSafeMarkdown(props.issue.description?.trim() ?? ''))
</script>

<template>
  <article class="card flex w-full flex-col">
    <div class="mb-3 flex flex-wrap items-center gap-2">
      <UiStatusBadge :status="issue.status" short />
      <UiIssueDeadlineBadge :end-date="issue.discussion_end_date" :today="today" />
      <span class="text-sm whitespace-nowrap text-muted">{{ t('idx_published_date', { date: publishedDate }) }}</span>
      <span class="text-sm whitespace-nowrap text-muted">{{ t('idx_activity_date', { date: activityDate }) }}</span>
    </div>

    <h2 class="mt-0 mb-3 font-serif text-2xl font-bold text-ink">{{ issue.title }}</h2>
    <div v-if="renderedDescription" class="markdown-content mb-4 max-h-64 overflow-auto text-vt-fg-2 sm:ml-2 sm:max-w-prose" v-html="renderedDescription" />

    <p class="mt-0 mb-0 text-sm text-muted">
      {{ issue.material_count }} {{ t('idx_materials_unit') }} · {{ issue.opinion_count }} {{ t('idx_opinions_unit') }} · {{ t('issue_preview_vote_count', { count: issue.vote_count }) }}
      <span> · {{ t('issue_author_label') }}：<UiAuthorName :name="issue.author_name" :public-id="issue.author_public_id" /></span>
      <template v-if="issue.author_email"> · <UiAuthorEmailLink :email="issue.author_email" :name="issue.author_name" /> </template>
    </p>

    <div class="mt-1 sm:mt-2 flex justify-center">
      <a :href="homeIssuePath(issue.id)" class="btn btn-primary">{{ t('issue_preview_enter') }}</a>
    </div>
  </article>
</template>
