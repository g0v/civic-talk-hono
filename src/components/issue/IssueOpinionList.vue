<script setup lang="ts">
import { computed } from 'vue'
import UiAuthorEmailLink from '../ui/UiAuthorEmailLink.vue'
import UiAuthorName from '../ui/UiAuthorName.vue'
import UiOpinionVote from '../ui/UiOpinionVote.vue'
import UiSelect from '../ui/UiSelect.vue'
import type { AuthState } from '../../composables/useAuth'
import { useTutorialHighlight } from '../../composables/useTutorialHighlight'
import type { Issue, Opinion, OpinionVoteState } from '../../db/queries'
import { formatDate, useI18n } from '../../l10n'
import { writeIssueOpinionAnchor } from '../../lib/issueNavigation'
import { renderSafeMarkdown } from '../../markdown/renderSafeMarkdown'

const props = defineProps<{
  issueId: number
  issue: Pick<Issue, 'title' | 'abuse_flagged' | 'discussion_end_date'>
  opinions: readonly (Opinion & Partial<OpinionVoteState>)[]
  opinionsLoading: boolean
  expandedFlagged: ReadonlySet<string>
  expandedOpinions: ReadonlySet<number>
  authState: AuthState
  loginCallbackUrl: string
  discussionEnded: boolean
  tutorialOpinionId?: number
}>()

defineEmits<{
  searchInput: []
  sortChange: []
  toggleFlagged: [id: number]
  toggleOpinion: [id: number]
  report: [id: number]
  voteUpdate: [id: number, state: OpinionVoteState]
  signInRequired: [id: number]
  discussionEnded: []
}>()

const commentSearch = defineModel<string>('commentSearch', { required: true })
const opinionSort = defineModel<'recent' | 'responses'>('opinionSort', { required: true })
const { t, locale } = useI18n()
const highlight = useTutorialHighlight()
const renderedOpinions = computed(() => new Map(props.opinions.map(opinion => [opinion.id, renderSafeMarkdown(opinion.summary)])))
const isLongOpinion = (summary: string | null) => [...(summary ?? '')].length > 50
const opinionPreview = (summary: string | null) => `${[...(summary ?? '')].slice(0, 50).join('')}…`
const filteredOpinions = computed(() => {
  const keyword = commentSearch.value.trim().toLowerCase()
  if (!keyword) return props.opinions
  return props.opinions.filter(opinion => [opinion.summary ?? '', opinion.author_name ?? ''].some(value => value.toLowerCase().includes(keyword)))
})
</script>

<template>
  <p class="mt-0 mb-2 text-sm text-muted">{{ issue.abuse_flagged === 3 ? t('moderation_hidden_placeholder') : issue.title }}</p>
  <h3 class="mt-0 mb-6 font-serif text-lg">{{ t('op_browse_title') }}</h3>
  <div class="mb-4 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
    <label class="flex w-full flex-col gap-1 text-sm text-muted sm:max-w-sm">
      <span class="sr-only">{{ t('op_search_placeholder') }}</span>
      <input v-model="commentSearch" type="search" :placeholder="t('op_search_placeholder')" :aria-label="t('op_search_placeholder')" @input="$emit('searchInput')" />
    </label>
    <div class="flex flex-wrap items-center gap-3">
      <label class="flex items-center gap-2 text-sm text-muted">
        <span>{{ t('op_sort_label') }}</span>
        <UiSelect v-model="opinionSort" class="rounded border border-border bg-transparent px-2 py-1 text-base sm:text-sm" @change="$emit('sortChange')">
          <option value="recent">{{ t('op_sort_recent') }}</option>
          <option value="responses">{{ t('op_sort_responses') }}</option>
        </UiSelect>
      </label>
      <a v-if="authState === 'signed-in'" :href="`/api/issues/${issueId}/opinions/comments.csv`" class="btn btn-secondary btn-sm" download>
        {{ t('op_download_csv_btn') }}
      </a>
      <span v-else-if="authState === 'anonymous'" class="text-sm text-muted">{{ t('op_csv_login_required') }}</span>
      <a href="https://make.vtaiwan.tw" class="btn btn-secondary btn-sm" target="_blank" rel="noopener noreferrer">
        <span aria-hidden="true">💭</span>
        {{ t('op_opinion_synthesizer_btn') }}
      </a>
      <span v-if="opinionsLoading" class="text-sm text-muted">{{ t('loading') }}</span>
    </div>
  </div>
  <div v-if="!filteredOpinions.length" class="empty">
    <span v-if="opinionsLoading" class="text-sm text-muted">{{ t('loading') }}</span>
    <div v-else class="empty-icon">💬</div>
    {{ t('op_empty') }}
  </div>
  <template v-else>
    <h3 class="mb-4 font-medium">{{ t('op_count_prefix') }}{{ filteredOpinions.length }}{{ t('op_count_suffix') }}</h3>
    <div v-for="o in filteredOpinions" :id="`opinion-${o.id}`" :key="o.id" class="card mb-4">
      <!-- 已確認違規（2）：完全隱藏，無展開選項 -->
      <p v-if="o.abuse_flagged === 2" class="m-0 py-1 text-sm text-red">{{ t('flagged_confirmed') }}</p>
      <!-- AI 審查違規（3）：只顯示不可展開的佔位，不洩漏內容 -->
      <p v-else-if="o.abuse_flagged === 3" class="m-0 py-1 text-sm text-muted">{{ t('moderation_hidden_placeholder') }}</p>
      <!-- 待審核（1）：折疊 + 可展開 -->
      <div v-else-if="o.abuse_flagged === 1 && !expandedFlagged.has(`opinion-${o.id}`)" class="mb-2">
        <div class="alert alert-warn flex items-center justify-between gap-2 py-2">
          <span class="text-sm">{{ t('flagged_warning') }}</span>
          <button type="button" class="btn btn-ghost btn-sm shrink-0" @click="$emit('toggleFlagged', o.id)">
            {{ t('flagged_expand_btn') }}
          </button>
        </div>
      </div>
      <!-- 正常或待審核已展開：顯示內容 -->
      <template v-if="o.abuse_flagged !== 2 && o.abuse_flagged !== 3 && (!o.abuse_flagged || expandedFlagged.has(`opinion-${o.id}`))">
        <div v-if="o.abuse_flagged === 1" class="mb-1 flex items-center justify-between gap-2">
          <span class="text-xs text-amber-600">{{ t('flagged_warning') }}</span>
          <button type="button" class="btn btn-ghost btn-sm shrink-0 text-xs" @click="$emit('toggleFlagged', o.id)">
            {{ t('flagged_collapse_btn') }}
          </button>
        </div>
        <p class="mt-0 mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
          <span>{{ formatDate(o.created_at, locale) }}</span>
          <span>
            {{ t('op_author_label') }}：<UiAuthorName :name="o.author_name" :public-id="o.author_public_id" />
            <template v-if="o.author_email">
              <UiAuthorEmailLink :email="o.author_email" :name="o.author_name" />
            </template>
          </span>
          <a :href="`/issues/${issueId}/comment/${o.id}`" class="text-xs text-muted hover:underline" :data-tutorial-highlight="o.id === tutorialOpinionId ? highlight('share-list') : undefined"> 🔗 {{ t('card_permalink') }} </a>
          <button v-if="authState === 'signed-in' && !o.abuse_flagged" type="button" class="ml-auto text-xs text-muted hover:text-red" @click="$emit('report', o.id)">
            {{ t('report_btn') }}
          </button>
        </p>
        <button
          v-if="isLongOpinion(o.summary) && !expandedOpinions.has(o.id)"
          type="button"
          class="markdown-content mobile-readable w-full cursor-pointer text-left text-muted hover:text-teal"
          aria-expanded="false"
          @click="$emit('toggleOpinion', o.id)"
        >
          {{ opinionPreview(o.summary) }}
        </button>
        <div
          v-else-if="isLongOpinion(o.summary)"
          class="markdown-content mobile-readable cursor-pointer"
          v-html="renderedOpinions.get(o.id) ?? ''"
          aria-expanded="true"
          role="button"
          tabindex="0"
          @click="$emit('toggleOpinion', o.id)"
          @keydown.enter.prevent="$emit('toggleOpinion', o.id)"
        />
        <div v-else class="markdown-content mobile-readable" v-html="renderedOpinions.get(o.id) ?? ''" />
        <UiOpinionVote
          v-if="!isLongOpinion(o.summary) || expandedOpinions.has(o.id)"
          :opinion="o"
          :expanded="(o.abuse_flagged !== 1 || expandedFlagged.has(`opinion-${o.id}`)) && (expandedOpinions.has(o.id) || !isLongOpinion(o.summary))"
          :callback-url="writeIssueOpinionAnchor(loginCallbackUrl, o.id)"
          :discussion-ended="discussionEnded"
          :discussion-end-date="issue.discussion_end_date"
          @update="$emit('voteUpdate', o.id, $event)"
          @sign-in-required="$emit('signInRequired', o.id)"
          @discussion-ended="$emit('discussionEnded')"
        />
        <div v-if="typeof o.response_count === 'number'" class="mt-3 flex justify-end">
          <span
            role="img"
            :aria-label="t('op_response_count_label', { count: o.response_count })"
            :title="t('op_response_count_label', { count: o.response_count })"
            class="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-sm text-muted"
          >
            <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
              <path d="M2.25 12s3.5-6 9.75-6 9.75 6 9.75 6-3.5 6-9.75 6-9.75-6-9.75-6Z" />
              <circle cx="12" cy="12" r="2.5" />
            </svg>
            {{ o.response_count }}
          </span>
        </div>
      </template>
    </div>
  </template>
</template>
