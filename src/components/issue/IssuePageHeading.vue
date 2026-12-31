<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import UiAuthorEmailLink from '../ui/UiAuthorEmailLink.vue'
import UiAuthorName from '../ui/UiAuthorName.vue'
import UiIssueDeadlineBadge from '../ui/UiIssueDeadlineBadge.vue'
import UiStatusBadge from '../ui/UiStatusBadge.vue'
import IssueEmbedHelp from './IssueEmbedHelp.vue'
import type { Issue } from '../../db/queries'
import { formatDate, useI18n } from '../../l10n'
import type { IssueStep } from '../../lib/issueNavigation'

const props = defineProps<{
  issueId: number
  issue: Issue
  materialCount: number
  activeStep: IssueStep | null
  discussionToday: string | undefined
  discussionEnded: boolean
  // 單頁版型：標題放大，捲過後改以小標題固定在頁首下方。
  onePage?: boolean
}>()

defineEmits<{ copyRssUrl: [] }>()
const { t, locale } = useI18n()
const title = computed(() => (props.issue.abuse_flagged === 3 ? t('moderation_hidden_placeholder') : props.issue.title))

// 單頁版型的標題只有狀態切換，動畫交給 CSS transition，不跟著捲動距離逐格變化：
// 標題碰到頁首時進入 compact，一次完成：標題縮小、作者與按鈕淡出，最後底線淡入收尾。
const COMPACT_FONT_SIZE = 20
const root = ref<HTMLElement | null>(null)
const heading = ref<HTMLElement | null>(null)
const compact = ref(false)
const multiline = ref(false)
let frame = 0

function updateTitle() {
  frame = 0
  const title = heading.value
  const meta = [...(root.value?.querySelectorAll<HTMLElement>(':scope > [data-title-meta]') ?? [])].find(element => element.offsetHeight > 0)
  if (!title || !root.value || !meta) return
  const style = getComputedStyle(title)
  const ratio = COMPACT_FONT_SIZE / parseFloat(style.fontSize)
  const stickyTop = parseFloat(style.top)
  const metaTop = meta.getBoundingClientRect().top + window.scrollY
  const compactAt = metaTop - parseFloat(style.marginBottom) - title.offsetHeight - stickyTop
  // 往回捲時晚一點才還原，避免停在交界處反覆切換。
  compact.value = window.scrollY > (compact.value ? compactAt - 12 : compactAt)
  multiline.value = title.offsetHeight > parseFloat(style.lineHeight) * 1.5
  root.value.style.setProperty('--title-ratio', String(ratio))
}

function scheduleTitle() {
  if (!frame) frame = window.requestAnimationFrame(updateTitle)
}

function stopTitle() {
  window.removeEventListener('scroll', scheduleTitle)
  window.removeEventListener('resize', scheduleTitle)
  if (frame) window.cancelAnimationFrame(frame)
  frame = 0
}

function startTitle() {
  stopTitle()
  if (!props.onePage) return
  window.addEventListener('scroll', scheduleTitle, { passive: true })
  window.addEventListener('resize', scheduleTitle)
  updateTitle()
}
onMounted(startTitle)
watch(() => props.onePage, startTitle, { flush: 'post' })
onBeforeUnmount(stopTitle)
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
  <div ref="root" class="issue-page-heading mb-6" :class="onePage && ['one-page-heading', { 'one-page-heading-compact': compact, 'one-page-heading-multiline': multiline }]">
    <div v-if="activeStep && activeStep !== 'comments'" class="hidden sm:flex">
      <UiStatusBadge :status="issue.status" />
    </div>
    <h1 ref="heading" class="mt-3 mb-2 font-serif font-bold" :class="onePage ? 'one-page-title' : activeStep === 'comments' ? 'text-lg sm:text-xl' : 'text-xl'">
      {{ title }}
    </h1>
    <!-- 大標題的視覺副本，報讀器只需讀 h1。 -->
    <div v-if="onePage" class="one-page-pinned" aria-hidden="true">
      <p class="page-container">{{ title }}</p>
    </div>
    <UiIssueDeadlineBadge v-if="!activeStep" data-title-meta class="mb-2" :end-date="issue.discussion_end_date" :today="discussionToday" :ended="discussionEnded" />
    <p data-title-meta class="m-0 text-sm text-muted" :class="{ 'hidden sm:block': activeStep === 'comments' }" v-show="!activeStep || activeStep === 'comments'">
      {{ t('issue_created') }} {{ formatDate(issue.created_at, locale) }} · {{ materialCount }} {{ t('issue_materials_unit') }} · {{ t('issue_author_label') }}：<UiAuthorName
        :name="issue.author_name"
        :public-id="issue.author_public_id"
      />
      <template v-if="issue.author_email"> <UiAuthorEmailLink :email="issue.author_email" :name="issue.author_name" /></template>
    </p>
    <div data-title-meta class="mt-3 flex-col items-start gap-2 sm:flex-row sm:flex-wrap sm:items-center" :class="activeStep === 'comments' ? 'hidden sm:flex' : 'flex'">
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
