<script setup lang="ts">
import GeneralAuthorName from './GeneralAuthorName.vue'
import IssueReadingMarkdown from './IssueReadingMarkdown.vue'
import { formatDate, supportedLocales, useI18n } from '../l10n'
import type { EmbedIssueData, EmbedQuery } from '../lib/issueEmbed'
import type { EmbedOpinionSynthesis } from '../opinions/synthesis'
import type { MessageKey } from '../l10n/zh-TW'

const props = defineProps<{
  issueId: number
  content: EmbedIssueData['content']
  query: EmbedQuery
}>()

const { t, locale } = useI18n()

const viewLabels = {
  briefing: 'embed_briefing',
  synthesis: 'opinion_synthesis_view',
  opinions: 'issue_tab_opinions',
} as const satisfies Record<EmbedQuery['view'], MessageKey>
const themeLabels = { light: 'embed_theme_light', dark: 'embed_theme_dark' } as const satisfies Record<EmbedQuery['theme'], MessageKey>
const synthesisEmptyLabels = {
  disabled: 'embed_synthesis_disabled',
  insufficient: 'embed_synthesis_insufficient',
  capacity: 'opinion_synthesis_capacity',
  unavailable: 'opinion_synthesis_report_unavailable',
  pending: 'opinion_synthesis_report_pending',
  failed: 'embed_synthesis_failed',
} as const satisfies Record<Exclude<EmbedOpinionSynthesis['status'], 'ready'>, MessageKey>
const synthesisSectionLabels = {
  common_ground: 'opinion_synthesis_common_ground',
  tensions: 'opinion_synthesis_tensions',
  group_perspectives: 'opinion_synthesis_group_perspectives',
} as const
const briefingSections = {
  narrative: 'brief_overview',
  consensus: 'brief_consensus',
  disputes: 'brief_disputes',
  positions: 'brief_positions',
} as const

function readingUrl(change: Partial<EmbedQuery>): string {
  const { view, language, theme } = { ...props.query, ...change }
  return `/embed/issues/${props.issueId}?${new URLSearchParams({ view, language, theme })}`
}
</script>

<template>
  <div class="min-w-0 space-y-6">
    <nav class="flex flex-wrap gap-2" :aria-label="t('issue_tabs_aria')">
      <a
        v-for="(label, view) in viewLabels"
        :key="view"
        :href="readingUrl({ view })"
        class="btn btn-secondary btn-sm min-h-11 whitespace-normal"
        :class="{ 'font-bold underline underline-offset-4': query.view === view }"
        :aria-current="query.view === view ? 'page' : undefined"
        >{{ t(label) }}</a
      >
    </nav>
    <div class="flex flex-wrap gap-x-6 gap-y-2 border-b border-border pb-3 text-sm">
      <nav class="flex flex-wrap gap-x-3" :aria-label="t('language_select')">
        <a
          v-for="{ code, labelKey } in supportedLocales"
          :key="code"
          :href="readingUrl({ language: code })"
          :lang="code"
          class="inline-flex min-h-11 items-center hover:underline"
          :class="{ 'font-bold underline underline-offset-4': query.language === code }"
          :aria-current="query.language === code ? 'page' : undefined"
          >{{ t(labelKey) }}</a
        >
      </nav>
      <nav class="flex flex-wrap gap-x-3" :aria-label="t('embed_theme')">
        <a
          v-for="(label, theme) in themeLabels"
          :key="theme"
          :href="readingUrl({ theme })"
          class="inline-flex min-h-11 items-center hover:underline"
          :class="{ 'font-bold underline underline-offset-4': query.theme === theme }"
          :aria-current="query.theme === theme ? 'page' : undefined"
          >{{ t(label) }}</a
        >
      </nav>
    </div>

    <section class="space-y-4" aria-labelledby="embed-reading-title">
      <h2 id="embed-reading-title" class="m-0 font-serif text-xl">{{ t(viewLabels[content.view]) }}</h2>
      <template v-if="content.view === 'briefing'">
        <template v-if="content.briefing">
          <div v-for="(key, field) in briefingSections" :key="field" class="space-y-2">
            <h3 class="m-0 font-serif text-lg">{{ t(key) }}</h3>
            <IssueReadingMarkdown :source="content.briefing[field]" links="text" />
          </div>
          <p class="m-0 text-sm text-muted">
            {{ t('brief_version_prefix') }}{{ content.briefing.version }} · {{ t('brief_updated') }}
            <time :datetime="content.briefing.created_at">{{ formatDate(content.briefing.created_at, locale) }}</time>
            · {{ t('brief_author_label') }}:
            <GeneralAuthorName :name="content.briefing.author_name" :public-id="content.briefing.author_public_id" target="_top" />
          </p>
        </template>
        <p v-else class="m-0 text-muted">{{ t('embed_briefing_empty') }}</p>
      </template>

      <template v-else-if="content.view === 'synthesis'">
        <template v-if="content.synthesis.status === 'ready'">
          <p class="m-0 text-sm text-muted">{{ t('opinion_synthesis_report_notice') }}</p>
          <p class="m-0 pb-4 text-sm text-muted">
            {{ t('brief_updated') }}
            <time :datetime="new Date(content.synthesis.generatedAt).toISOString()">{{ formatDate(new Date(content.synthesis.generatedAt).toISOString(), locale) }}</time>
          </p>
          <div v-for="section in content.synthesis.sections" :key="section.kind" class="space-y-2">
            <h3 class="m-0 font-serif text-lg">{{ t(synthesisSectionLabels[section.kind]) }}</h3>
            <p class="m-0 whitespace-pre-wrap">{{ section.text }}</p>
            <ul class="m-0 flex list-none flex-wrap gap-x-4 p-0 text-sm">
              <li v-for="id in section.opinionIds" :key="id">
                <a :href="`/issues/${issueId}/comment/${id}`" target="_top" rel="noopener noreferrer" class="inline-flex min-h-11 items-center underline underline-offset-4">{{
                  t('opinion_synthesis_citation', { id })
                }}</a>
              </li>
            </ul>
          </div>
        </template>
        <p v-else class="m-0 text-muted">{{ t(synthesisEmptyLabels[content.synthesis.status]) }}</p>
      </template>

      <template v-else-if="content.view === 'opinions'">
        <p v-if="!content.opinions.length" class="m-0 text-muted">{{ t('op_empty') }}</p>
        <ul v-else class="m-0 list-none divide-y divide-border p-0">
          <li v-for="opinion in content.opinions" :key="opinion.id" class="space-y-2 py-4">
            <p class="m-0 text-sm text-muted">
              <time :datetime="opinion.created_at">{{ formatDate(opinion.created_at, locale) }}</time>
              · {{ t('op_author_label') }}:
              <GeneralAuthorName :name="opinion.author_name" :public-id="opinion.author_public_id" target="_top" />
            </p>
            <details v-if="[...(opinion.summary ?? '')].length > 50">
              <summary class="min-h-11 cursor-pointer py-2 underline underline-offset-4">{{ t('long_text_expand_btn') }}</summary>
              <IssueReadingMarkdown :source="opinion.summary" links="text" />
            </details>
            <IssueReadingMarkdown v-else :source="opinion.summary" links="text" />
          </li>
        </ul>
      </template>
    </section>
  </div>
</template>
