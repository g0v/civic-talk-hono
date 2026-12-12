<script setup lang="ts">
import { computed, ref } from 'vue'
import { renderSVG } from 'uqr'
import type { Briefing, Issue } from '../db/queries'
import { formatDate, useI18n } from '../l10n'
import { bookletBriefingSections } from '../lib/issueBooklet'
import GeneralAuthorName from './GeneralAuthorName.vue'
import IssueOpinionSynthesis from './IssueOpinionSynthesis.vue'
import IssueReadingMarkdown from './IssueReadingMarkdown.vue'

const props = defineProps<{
  issue: Issue
  briefing: Briefing | null
  canPrint: boolean
  reportEnabled?: boolean
}>()
defineEmits<{ back: [] }>()

const { t, locale } = useI18n()
const includeIssueQr = ref(true)
const issueUrl = computed(() => `https://civic.vtaiwan.tw/issues/${props.issue.id}`)
const issueQrSrc = computed(() =>
  props.canPrint && includeIssueQr.value
    ? `data:image/svg+xml,${encodeURIComponent(renderSVG(issueUrl.value, { border: 4, pixelSize: 1, ecc: 'M' }))}`
    : null
)
const reportLoading = ref(true)
const waitingForReport = computed(() => Boolean(props.reportEnabled && reportLoading.value))

function printBooklet() {
  if (props.canPrint && !waitingForReport.value) window.print()
}
</script>

<template>
  <main class="issue-booklet page-container max-w-3xl py-6 wrap-anywhere">
    <div class="mb-6 flex flex-wrap items-center justify-between gap-3 print:hidden">
      <button type="button" class="btn btn-secondary min-h-11 whitespace-normal" @click="$emit('back')">{{ t('issue_booklet_back') }}</button>
      <div class="flex flex-wrap items-center gap-x-2 gap-y-2 sm:gap-x-4">
        <label class="inline-flex min-h-11 cursor-pointer items-center gap-2">
          <input v-model="includeIssueQr" type="checkbox" class="size-4 shrink-0 accent-vt-democratic-red" />
          {{ t('issue_booklet_include_qr') }}
        </label>
        <button
          type="button"
          class="btn btn-primary min-h-11 whitespace-normal"
          :disabled="!canPrint || waitingForReport"
          :title="canPrint ? undefined : t('issue_booklet_requires_briefing')"
          :aria-describedby="!canPrint || waitingForReport ? 'issue-booklet-status' : undefined"
          @click="printBooklet"
        >
          {{ t('issue_booklet_print') }}
        </button>
      </div>
    </div>
    <p v-if="!canPrint" id="issue-booklet-status" class="alert alert-warn mb-6 print:hidden">{{ t('issue_booklet_requires_briefing') }}</p>
    <p v-if="waitingForReport" :id="canPrint ? 'issue-booklet-status' : undefined" class="mb-6 text-sm text-muted print:hidden" role="status">{{ t('loading') }}</p>

    <article :class="{ 'print:hidden': !canPrint }">
      <header class="issue-booklet-section" :class="{ 'issue-booklet-cover-with-qr': issueQrSrc }">
        <p class="mb-2 text-sm text-muted print:hidden">{{ t('issue_booklet_title') }}</p>
        <h1 id="issue-booklet-heading" tabindex="-1" class="m-0 font-serif text-3xl font-bold">
          {{ issue.abuse_flagged === 0 ? issue.title : t('moderation_hidden_placeholder') }}
        </h1>
        <p v-if="issue.abuse_flagged === 0 && issue.author_name" class="mt-4 mb-0 text-sm">
          {{ t('issue_author_label') }}：<GeneralAuthorName :name="issue.author_name" :public-id="issue.author_public_id" />
        </p>
        <p class="mt-4 mb-0 text-sm text-muted">{{ t('footer_content_license') }}</p>
        <a v-if="issueQrSrc" :href="issueUrl" class="issue-booklet-cover-qr">
          <span>{{ t('issue_booklet_qr_invitation') }}</span>
          <img :src="issueQrSrc" alt="" />
        </a>
      </header>
      <section class="issue-booklet-section">
        <h2 class="mt-0 mb-4 font-serif text-2xl">{{ t('idx_label_desc') }}</h2>
        <IssueReadingMarkdown v-if="issue.abuse_flagged === 0 && issue.description?.trim()" :source="issue.description" />
        <p v-else class="m-0 text-muted">{{ t('issue_booklet_section_empty') }}</p>
      </section>
      <section v-for="{ field, label } in bookletBriefingSections" :key="field" class="issue-booklet-section">
        <h2 class="mt-0 mb-4 font-serif text-2xl">{{ t(label) }}</h2>
        <IssueReadingMarkdown v-if="briefing?.[field]?.trim()" :source="briefing[field]" />
        <p v-else class="m-0 text-muted">{{ t('issue_booklet_section_empty') }}</p>
        <p v-if="field === 'narrative' && briefing" class="mt-4 mb-0 text-sm text-muted">
          {{ t('brief_version_prefix') }}{{ briefing.version }} · {{ t('brief_updated') }}
          <time :datetime="briefing.created_at">{{ formatDate(briefing.created_at, locale) }}</time>
          <template v-if="briefing.author_name"> · {{ t('brief_author_label') }}：<GeneralAuthorName :name="briefing.author_name" :public-id="briefing.author_public_id" /></template>
        </p>
      </section>
      <section v-if="reportEnabled" class="issue-booklet-section">
        <h2 class="mt-0 mb-4 font-serif text-2xl">{{ t('issue_booklet_report') }}</h2>
        <IssueOpinionSynthesis :issue-id="issue.id" booklet @loading="reportLoading = $event" />
      </section>
    </article>
  </main>
</template>
