<script setup lang="ts">
import { computed, ref } from 'vue'
import UiSignInButtons from './UiSignInButtons.vue'
import { useAuth } from '../../composables/useAuth'
import { useTutorialHighlight } from '../../composables/useTutorialHighlight'
import type { Opinion, OpinionVoteState, OpinionVoteValue } from '../../db/queries'
import { useI18n } from '../../l10n'

type OpinionWithVote = Opinion & Partial<OpinionVoteState>

const props = withDefaults(
  defineProps<{
    opinion: OpinionWithVote
    callbackUrl?: string
    expanded?: boolean
    card?: boolean
    discussionEnded?: boolean
    discussionEndDate?: string | null
  }>(),
  { callbackUrl: '/', expanded: true, card: false }
)

const emit = defineEmits<{
  update: [state: OpinionVoteState, opinionId: number]
  'sign-in-required': []
  'pass-anonymous': []
  'discussion-ended': []
}>()

const { t } = useI18n()
const { authState } = useAuth()
const highlight = useTutorialHighlight()
const pending = ref(false)
const signInVisible = ref(false)
const error = ref('')

const eligible = computed(() => props.opinion.abuse_flagged !== 2 && props.opinion.abuse_flagged !== 3 && (props.opinion.abuse_flagged !== 1 || props.expanded))
const hasDistribution = computed(
  () =>
    props.opinion.can_view_vote_distribution === true && typeof props.opinion.vote_agree === 'number' && typeof props.opinion.vote_disagree === 'number' && typeof props.opinion.vote_pass === 'number'
)
const canVote = computed(() => eligible.value && props.opinion.can_vote !== false)
const showVoteButtons = computed(() => props.discussionEnded || authState.value === 'anonymous' || canVote.value)
const isAuthor = computed(() => props.opinion.is_author === true)
const voted = computed(() => props.opinion.my_vote !== null && props.opinion.my_vote !== undefined)

function highlightChoice(value: OpinionVoteValue) {
  if (signInVisible.value || isAuthor.value || props.opinion.my_vote === value || (value === 0 && authState.value !== 'signed-in')) return
  return highlight('vote')
}

function voteLabel(value: OpinionVoteValue) {
  if (value === 1) return t('vote_agree')
  if (value === -1) return t('vote_disagree')
  return t('vote_pass')
}

function voteActionTitle(value: OpinionVoteValue): string | undefined {
  if (props.discussionEnded) return t('deadline_vote_disabled')
  const current = props.opinion.my_vote
  if (current === null || current === undefined) return undefined
  return current === value ? t('vote_withdraw_title', { choice: voteLabel(value) }) : t('vote_change_title', { choice: voteLabel(value) })
}

async function choose(value: OpinionVoteValue) {
  error.value = ''
  if (props.discussionEnded || authState.value === 'loading' || pending.value || !eligible.value) return
  if (authState.value !== 'signed-in') {
    if (props.card && value === 0) {
      emit('pass-anonymous')
      return
    }
    signInVisible.value = true
    emit('sign-in-required')
    return
  }
  if (!canVote.value) return

  pending.value = true
  const opinionId = props.opinion.id
  const discussionEndDate = props.discussionEndDate
  try {
    const current = props.opinion.my_vote
    const res =
      current === value
        ? await fetch(`/api/opinions/${opinionId}/vote`, { method: 'DELETE' })
        : await fetch(`/api/opinions/${opinionId}/vote`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ value }),
          })
    if (res.status === 401) {
      signInVisible.value = true
      emit('sign-in-required')
      error.value = t('vote_session_expired')
      return
    }
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string }
      if (res.status === 409 && body.error === 'discussion_ended') {
        if (props.opinion.id === opinionId && props.discussionEndDate === discussionEndDate) {
          signInVisible.value = false
          emit('discussion-ended')
        }
        return
      }
      error.value = body.error || t('vote_error')
      return
    }
    const state = (await res.json()) as OpinionVoteState
    emit('update', state, opinionId)
  } catch {
    error.value = t('vote_error')
  } finally {
    pending.value = false
  }
}
</script>

<template>
  <div v-if="eligible" :id="`opinion-vote-${opinion.id}`" class="mt-4 border-t border-border pt-3">
    <div v-if="authState === 'loading' && !discussionEnded" class="flex flex-wrap items-center gap-2 text-sm text-muted" aria-hidden="true">
      <span class="h-8 w-20 animate-pulse rounded bg-gray-200 dark:bg-gray-700" />
      <span class="h-8 w-20 animate-pulse rounded bg-gray-200 dark:bg-gray-700" />
      <span class="h-8 w-20 animate-pulse rounded bg-gray-200 dark:bg-gray-700" />
    </div>

    <template v-else>
      <div v-if="card" class="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <button
          type="button"
          class="btn btn-jade-green min-h-12 gap-2 sm:order-1"
          :title="t(discussionEnded ? 'deadline_vote_disabled' : 'vote_agree')"
          :disabled="pending || discussionEnded || !canVote"
          :data-tutorial-highlight="highlightChoice(1)"
          @click="choose(1)"
        >
          <svg class="h-8 w-8 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="m5 12 4 4L19 6" />
          </svg>
          <span class="sr-only">{{ t('vote_agree') }}</span>
          <span v-if="discussionEnded && hasDistribution">{{ opinion.vote_agree }}</span>
        </button>
        <button
          type="button"
          class="btn btn-primary min-h-12 gap-2 sm:order-2"
          :title="t(discussionEnded ? 'deadline_vote_disabled' : 'vote_disagree')"
          :disabled="pending || discussionEnded || !canVote"
          :data-tutorial-highlight="highlightChoice(-1)"
          @click="choose(-1)"
        >
          <svg class="h-8 w-8 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="m6 6 12 12M6 18 18 6" /></svg>
          <span class="sr-only">{{ t('vote_disagree') }}</span>
          <span v-if="discussionEnded && hasDistribution">{{ opinion.vote_disagree }}</span>
        </button>
        <button
          type="button"
          class="btn btn-secondary col-span-2 min-h-12 gap-2 justify-self-center sm:order-3 sm:col-span-1 sm:justify-self-stretch"
          :title="t(discussionEnded ? 'deadline_vote_disabled' : 'op_card_pass')"
          :disabled="pending || discussionEnded || !canVote"
          :data-tutorial-highlight="highlightChoice(0)"
          @click="choose(0)"
        >
          <svg class="h-8 w-8 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M4 12h16m-6-6 6 6-6 6" />
          </svg>
          <span class="sr-only">{{ t(discussionEnded ? 'vote_pass' : 'op_card_pass') }}</span>
          <span v-if="discussionEnded && hasDistribution">{{ opinion.vote_pass }}</span>
        </button>
      </div>
      <template v-else>
        <div v-if="isAuthor" class="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
          <span>{{ t('vote_author_implicit') }}</span>
          <template v-if="hasDistribution && !discussionEnded">
            <span>{{ voteLabel(1) }} {{ opinion.vote_agree }}</span>
            <span>{{ voteLabel(-1) }} {{ opinion.vote_disagree }}</span>
            <span>{{ voteLabel(0) }} {{ opinion.vote_pass }}</span>
          </template>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <button
            v-if="showVoteButtons"
            type="button"
            class="btn btn-secondary btn-sm"
            :class="{ 'ring-2 ring-green-600': opinion.my_vote === 1 }"
            :title="voteActionTitle(1)"
            :disabled="pending || discussionEnded"
            :data-tutorial-highlight="highlightChoice(1)"
            @click="choose(1)"
          >
            {{ voteLabel(1) }}<span v-if="hasDistribution" class="ml-1">{{ opinion.vote_agree }}</span>
          </button>
          <button
            v-if="showVoteButtons"
            type="button"
            class="btn btn-secondary btn-sm"
            :class="{ 'ring-2 ring-red-600': opinion.my_vote === -1 }"
            :title="voteActionTitle(-1)"
            :disabled="pending || discussionEnded"
            :data-tutorial-highlight="highlightChoice(-1)"
            @click="choose(-1)"
          >
            {{ voteLabel(-1) }}<span v-if="hasDistribution" class="ml-1">{{ opinion.vote_disagree }}</span>
          </button>
          <button
            v-if="showVoteButtons"
            type="button"
            class="btn btn-secondary btn-sm"
            :class="{ 'ring-2 ring-amber-600': opinion.my_vote === 0 }"
            :title="voteActionTitle(0)"
            :disabled="pending || discussionEnded"
            :data-tutorial-highlight="highlightChoice(0)"
            @click="choose(0)"
          >
            {{ voteLabel(0) }}<span v-if="hasDistribution" class="ml-1">{{ opinion.vote_pass }}</span>
          </button>
          <span v-else-if="!isAuthor" class="text-sm text-muted">{{ t('vote_unavailable') }}</span>
        </div>
        <p v-if="voted && !isAuthor" class="mt-2 mb-0 text-sm text-muted">{{ t('vote_your_choice', { choice: voteLabel(opinion.my_vote as OpinionVoteValue) }) }}</p>
        <p v-if="!hasDistribution && voted" class="mt-1 mb-0 text-xs text-muted">{{ t('vote_distribution_visible') }}</p>
      </template>
      <p v-if="discussionEnded" class="mt-2 mb-0 text-sm text-muted" role="status">{{ t('deadline_vote_disabled') }}</p>
      <p v-if="error" class="mt-2 mb-0 text-sm text-red" role="alert">{{ error }}</p>
      <div v-if="signInVisible && !discussionEnded" class="mt-3 rounded border border-border bg-gray-50 p-3 dark:bg-gray-800">
        <p class="mt-0 mb-3 text-sm text-muted">{{ t('vote_login_prompt') }}</p>
        <UiSignInButtons :callback-url="callbackUrl" />
      </div>
    </template>
  </div>
</template>
