<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import AppHeader from '../components/AppHeader.vue'
import AppFooter from '../components/AppFooter.vue'
import AuthorEmailLink from '../components/AuthorEmailLink.vue'
import AuthorName from '../components/AuthorName.vue'
import OpinionVote from '../components/OpinionVote.vue'
import StatusBadge from '../components/StatusBadge.vue'
import { formatDate, useI18n } from '../l10n'
import { useAuth } from '../composables/useAuth'
import { useDiscussionToday } from '../composables/useDiscussionToday'
import type { Issue, Opinion, OpinionVoteState } from '../db/queries'
import { discussionDaysLeft } from '../lib/discussionDeadline'
import { renderSafeMarkdown } from '../markdown/renderSafeMarkdown'

const props = defineProps<{
  issueId: number
  opinionId: number
  initialDiscussionToday?: string
  initialData?: {
    opinion: Opinion
    issue: Issue
  } | null
}>()

const { t, locale } = useI18n()
const { authState, ensureAuthSession } = useAuth()

const opinion = ref<Opinion | null>(props.initialData?.opinion ?? null)
const issue = ref<Issue | null>(props.initialData?.issue ?? null)
const discussionToday = useDiscussionToday(props.initialDiscussionToday)
const refusedDiscussionEnd = ref<string | null>()
const discussionEnded = computed(() => {
  const end = issue.value?.discussion_end_date
  return (discussionDaysLeft(end, discussionToday.value) ?? 0) < 0 || (refusedDiscussionEnd.value !== undefined && end === refusedDiscussionEnd.value)
})
watch(
  () => issue.value?.discussion_end_date,
  () => {
    refusedDiscussionEnd.value = undefined
  },
  { flush: 'sync' }
)
const renderedSummary = computed(() => (opinion.value?.abuse_flagged === 3 ? '' : renderSafeMarkdown(opinion.value?.summary ?? null)))
const loading = ref(!props.initialData)
const notFound = ref(false)
const linkCopied = ref(false)
const shareUrl = ref('')

async function load(deadlineOnly = false) {
  const snapshot = issue.value
  if (!deadlineOnly) loading.value = true
  try {
    // 從議題詳情端點撈全部意見，再根據 opinionId 找到目標
    const res = await fetch(`/api/issues/${props.issueId}`)
    if (!res.ok) {
      if (!deadlineOnly) notFound.value = true
      return
    }
    const data = (await res.json()) as {
      issue: Issue
      opinions?: Opinion[]
    }
    if (deadlineOnly) {
      if (issue.value === snapshot) {
        issue.value = data.issue
        if (snapshot?.discussion_end_date !== data.issue.discussion_end_date && !discussionEnded.value && authState.value === 'signed-in') await loadViewerOpinion()
      }
      return
    }
    issue.value = data.issue
    const found = (data.opinions ?? []).find(o => o.id === props.opinionId)
    if (!found) {
      notFound.value = true
      return
    }
    opinion.value = found
  } finally {
    if (!deadlineOnly) loading.value = false
  }
}

async function refreshDiscussionDeadline() {
  if (!issue.value || refusedDiscussionEnd.value !== undefined) return
  refusedDiscussionEnd.value = issue.value.discussion_end_date
  try {
    await load(true)
  } catch {
    // 刷新失敗仍依伺服器剛拒絕的狀態停用投票，保留頁面與分布。
  }
}

async function loadViewerOpinion() {
  const res = await fetch(`/api/issues/${props.issueId}/opinions?sort=recent`)
  if (!res.ok) return
  const rows = (await res.json()) as Opinion[]
  const found = rows.find(row => row.id === props.opinionId)
  if (found) opinion.value = found
}

function updateOpinionVote(state: OpinionVoteState) {
  if (opinion.value) opinion.value = { ...opinion.value, ...state }
}

onMounted(async () => {
  shareUrl.value = window.location.href
  if (!props.initialData) await load()
  await ensureAuthSession()
  if (authState.value === 'signed-in') await loadViewerOpinion()
})

async function copyLink() {
  if (typeof navigator === 'undefined') return
  try {
    await navigator.clipboard.writeText(shareUrl.value)
    linkCopied.value = true
    setTimeout(() => {
      linkCopied.value = false
    }, 2000)
  } catch {
    // clipboard 拒絕（非 https 環境）：fallback 至選取
  }
}
</script>

<template>
  <div>
    <AppHeader current="issue" />

    <main class="py-2">
      <div class="page-container">
        <!-- 載入中 -->
        <div v-if="loading" class="empty">
          <div class="empty-icon">⏳</div>
          {{ t('loading') }}
        </div>

        <!-- 找不到 -->
        <div v-else-if="notFound" class="empty">
          <div class="empty-icon">🔍</div>
          {{ t('op_detail_not_found') }}
          <div class="mt-4">
            <a :href="`/issues/${issueId}`" class="btn btn-secondary btn-sm">{{ t('op_detail_back') }}</a>
          </div>
        </div>

        <template v-else-if="opinion && issue">
          <!-- 麵包屑 / 所屬議題 -->
          <div class="mb-6">
            <a :href="`/issues/${issue.id}`" class="text-sm text-muted hover:underline">
              {{ t('op_detail_back') }}
            </a>
            <p class="mt-2 mb-0 text-sm text-muted">
              {{ t('op_detail_issue_label') }}：
              <a :href="`/issues/${issue.id}`" class="font-medium hover:underline">{{ issue.title }}</a>
              <span class="ml-2"><StatusBadge :status="issue.status" /></span>
            </p>
          </div>

          <!-- 意見主卡 -->
          <div class="card mb-6">
            <h1 class="mt-0 mb-3 font-serif text-2xl font-bold">{{ t('op_detail_page_title') }}</h1>
            <p class="mb-4 text-sm text-muted">
              {{ t('issue_created') }} {{ formatDate(opinion.created_at, locale) }} · {{ t('op_author_label') }}：<AuthorName :name="opinion.author_name" :public-id="opinion.author_public_id" />
              <template v-if="opinion.author_email"> <AuthorEmailLink :email="opinion.author_email" :name="opinion.author_name" /></template>
            </p>

            <div v-if="opinion.abuse_flagged === 3" class="whitespace-pre-wrap leading-relaxed text-muted">{{ t('moderation_hidden_placeholder') }}</div>
            <div v-else class="markdown-content leading-relaxed" v-html="renderedSummary"></div>
            <OpinionVote
              :opinion="opinion"
              :callback-url="`/issues/${issue.id}/comment/${opinion.id}`"
              :discussion-ended="discussionEnded"
              :discussion-end-date="issue.discussion_end_date"
              @update="updateOpinionVote"
              @discussion-ended="refreshDiscussionDeadline"
            />
          </div>

          <!-- 分享區塊 -->
          <div class="card mb-6">
            <p class="mt-0 mb-2 text-sm text-muted">{{ t('op_detail_share_hint') }}</p>
            <div class="flex flex-wrap items-center gap-2">
              <code class="flex-1 truncate rounded bg-gray-100 dark:bg-gray-800 px-3 py-1.5 text-xs text-muted">
                {{ shareUrl }}
              </code>
              <button type="button" class="btn btn-secondary btn-sm shrink-0" @click="copyLink">
                {{ linkCopied ? t('op_detail_link_copied') : t('op_detail_copy_link') }}
              </button>
            </div>
          </div>

          <!-- 返回連結 -->
          <a :href="`/issues/${issue.id}#opinions`" class="btn btn-secondary btn-sm">
            {{ t('op_detail_back') }}
          </a>
        </template>
      </div>
    </main>

    <AppFooter />
  </div>
</template>
