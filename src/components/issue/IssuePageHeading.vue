<script setup lang="ts">
import UiAuthorEmailLink from '../ui/UiAuthorEmailLink.vue'
import UiAuthorName from '../ui/UiAuthorName.vue'
import UiIssueDeadlineBadge from '../ui/UiIssueDeadlineBadge.vue'
import UiStatusBadge from '../ui/UiStatusBadge.vue'
import IssueEmbedHelp from './IssueEmbedHelp.vue'
import type { Issue } from '../../db/queries'
import { formatDate, useI18n } from '../../l10n'
import type { IssueStep } from '../../lib/issueNavigation'

defineProps<{
  issueId: number
  issue: Issue
  materialCount: number
  activeStep: IssueStep | null
  discussionToday: string | undefined
  discussionEnded: boolean
}>()

defineEmits<{ copyRssUrl: [] }>()
const { t, locale } = useI18n()
</script>

<template>
  <section v-if="issue.closure_reason" class="mb-2 shrink-0 rounded-lg border border-border bg-vt-bg-2 px-3 py-2 text-sm" :aria-label="t('issue_closure_label')">
    <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
      <strong>{{ t(issue.is_closed === 1 ? 'idx_tab_closed' : 'issue_reopened') }}</strong>
      <time v-if="issue.closure_changed_at" class="text-muted" :datetime="issue.closure_changed_at">{{ formatDate(issue.closure_changed_at, locale) }}</time>
    </div>
    <p class="my-1 max-h-24 overflow-y-auto whitespace-pre-wrap break-words">{{ issue.closure_reason }}</p>
    <p class="m-0 text-muted">{{ t('issue_closure_participation_hint') }}</p>
  </section>
  <div class="issue-page-heading mb-6">
    <div v-if="activeStep && activeStep !== 'comments'" class="hidden sm:flex">
      <UiStatusBadge :status="issue.status" />
    </div>
    <h1 class="mt-3 mb-2 font-serif font-bold" :class="activeStep === 'comments' ? 'text-lg sm:text-xl' : 'text-xl'">
      {{ issue.abuse_flagged === 3 ? t('moderation_hidden_placeholder') : issue.title }}
    </h1>
    <UiIssueDeadlineBadge v-if="!activeStep" class="mb-2" :end-date="issue.discussion_end_date" :today="discussionToday" :ended="discussionEnded" />
    <p class="m-0 text-sm text-muted" :class="{ 'hidden sm:block': activeStep === 'comments' }" v-show="!activeStep || activeStep === 'comments'">
      {{ t('issue_created') }} {{ formatDate(issue.created_at, locale) }} · {{ materialCount }} {{ t('issue_materials_unit') }} · {{ t('issue_author_label') }}：<UiAuthorName
        :name="issue.author_name"
        :public-id="issue.author_public_id"
      />
      <template v-if="issue.author_email"> <UiAuthorEmailLink :email="issue.author_email" :name="issue.author_name" /></template>
    </p>
    <div class="mt-3 flex-col items-start gap-2 sm:flex-row sm:flex-wrap sm:items-center" :class="activeStep === 'comments' ? 'hidden sm:flex' : 'flex'">
      <button type="button" class="btn btn-secondary btn-sm min-h-11 whitespace-normal" @click="$emit('copyRssUrl')">
        {{ t('issue_rss_subscribe') }}
      </button>
      <template v-if="issue.abuse_flagged === 0">
        <IssueEmbedHelp :issue-id="issueId" />
        <slot name="briefing-action" />
      </template>
    </div>
  </div>
</template>
