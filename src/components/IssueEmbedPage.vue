<script setup lang="ts">
import GeneralAuthorName from './GeneralAuthorName.vue'
import GeneralIssueDeadlineBadge from './GeneralIssueDeadlineBadge.vue'
import GeneralSourceLicenseLinks from './GeneralSourceLicenseLinks.vue'
import GeneralStatusBadge from './GeneralStatusBadge.vue'
import IssueEmbedReading from './IssueEmbedReading.vue'
import IssueReadingMarkdown from './IssueReadingMarkdown.vue'
import { formatDate, useI18n } from '../l10n'
import type { EmbedIssueData, EmbedQuery } from '../lib/issueEmbed'

defineProps<{
  issueId: number
  embed: { readonly data: EmbedIssueData; readonly query: EmbedQuery }
}>()

const { t, locale } = useI18n()
</script>

<template>
  <div class="issue-embed page-container space-y-6 py-4 [overflow-wrap:anywhere]">
    <main class="mx-auto max-w-3xl space-y-6">
      <header class="space-y-3">
        <h1 class="m-0 font-serif text-2xl font-bold">{{ embed.data.issue.title }}</h1>
        <div class="flex flex-wrap gap-2">
          <GeneralStatusBadge :status="embed.data.issue.status" />
          <GeneralIssueDeadlineBadge :end-date="embed.data.issue.discussion_end_date" />
        </div>
        <p class="m-0 text-sm text-muted">{{ t('issue_author_label') }}: <GeneralAuthorName :name="embed.data.issue.author_name" :public-id="embed.data.issue.author_public_id" target="_top" /></p>
        <div v-if="embed.data.issue.is_closed === 1 || embed.data.issue.closure_reason" class="space-y-1 rounded-lg bg-vt-bg-2 px-3 py-2 text-sm">
          <strong>{{ t(embed.data.issue.is_closed === 1 ? 'idx_tab_closed' : 'issue_reopened') }}</strong>
          <time v-if="embed.data.issue.closure_changed_at" :datetime="embed.data.issue.closure_changed_at" class="ms-2 text-muted">
            {{ formatDate(embed.data.issue.closure_changed_at, locale) }}
          </time>
          <p v-if="embed.data.issue.closure_reason" class="m-0 whitespace-pre-wrap">{{ embed.data.issue.closure_reason }}</p>
        </div>
        <IssueReadingMarkdown v-if="embed.data.issue.description" :source="embed.data.issue.description.trim()" links="text" />
        <a :href="`/issues/${issueId}`" target="_top" rel="noopener noreferrer" class="btn btn-primary min-h-11 whitespace-normal">
          {{ t('embed_participate') }}
        </a>
      </header>
      <IssueEmbedReading :issue-id="issueId" :content="embed.data.content" :query="embed.query" />
    </main>
    <footer class="mx-auto max-w-3xl border-t border-border pt-3 text-sm">
      <p class="m-0 text-muted">{{ t('footer_content_license') }}</p>
      <div class="flex flex-wrap gap-x-4 [&_a]:inline-flex [&_a]:min-h-11 [&_a]:items-center [&_a]:underline [&_a]:underline-offset-4">
        <GeneralSourceLicenseLinks target="_top" />
      </div>
    </footer>
  </div>
</template>
