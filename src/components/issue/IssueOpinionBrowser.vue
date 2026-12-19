<script setup lang="ts">
import { ref } from 'vue'
import IssueOpinionDeck from './IssueOpinionDeck.vue'
import IssueOpinionSynthesis from './IssueOpinionSynthesis.vue'
import type { Opinion, OpinionVoteState } from '../../db/queries'
import { useI18n } from '../../l10n'
import { useTutorialHighlight } from '../../composables/useTutorialHighlight'
import { writeIssueCommentView, type IssueCommentView } from '../../lib/issueNavigation'

defineProps<{
  issueId: number
  active: boolean
  commentView: IssueCommentView
  opinionSynthesisEnabled?: boolean
  opinions: Array<Opinion & Partial<OpinionVoteState>>
  ready: boolean
  error: boolean
  loginCallbackUrl: string
  pendingOpinionId: number | null
  discussionEnded: boolean
  discussionEndDate: string | null
}>()

defineEmits<{
  changeView: [view: IssueCommentView]
  voteUpdate: [id: number, state: OpinionVoteState]
  compose: []
  retry: []
  signInRequired: [id: number]
  discussionEnded: []
  voteFromSynthesis: []
  synthesisReady: []
}>()

const { t } = useI18n()
const highlight = useTutorialHighlight()
const opinionCardToggle = ref<HTMLButtonElement | null>(null)
defineExpose({ focusCardToggle: () => opinionCardToggle.value?.focus() })
</script>

<template>
  <div class="mb-4 flex flex-wrap items-center justify-between gap-3">
    <h2 class="m-0 font-serif text-xl">{{ t('op_start_title') }}</h2>
    <div class="flex flex-wrap gap-2" role="group" :aria-label="t('op_view_label')">
      <button ref="opinionCardToggle" type="button" class="opinion-view-toggle btn btn-secondary btn-sm min-h-11" :data-tutorial-highlight="highlight('vote-card')" :aria-pressed="commentView === 'card'" @click="$emit('changeView', 'card')">
        {{ t(discussionEnded ? 'deadline_card_view' : 'op_card_view') }}
      </button>
      <button type="button" class="opinion-view-toggle btn btn-secondary btn-sm min-h-11" :data-tutorial-highlight="commentView !== 'list' ? highlight('share-list') : undefined" :aria-pressed="commentView === 'list'" @click="$emit('changeView', 'list')">
        {{ t('op_list_view') }}
      </button>
      <button
        v-if="opinionSynthesisEnabled"
        type="button"
        class="opinion-view-toggle btn btn-secondary btn-sm min-h-11"
        :data-tutorial-highlight="commentView !== 'synthesis' ? highlight('synthesis') : undefined"
        :aria-pressed="commentView === 'synthesis'"
        @click="$emit('changeView', 'synthesis')"
      >
        {{ t('opinion_synthesis_view') }}
      </button>
    </div>
  </div>
  <IssueOpinionDeck
    v-if="commentView === 'card' && active"
    :opinions="opinions"
    :ready="ready"
    :error="error"
    :callback-url="writeIssueCommentView(loginCallbackUrl, 'card')"
    :initial-opinion-id="pendingOpinionId"
    :discussion-ended="discussionEnded"
    :discussion-end-date="discussionEndDate"
    @update="(id, vote) => $emit('voteUpdate', id, vote)"
    @compose="$emit('compose')"
    @retry="$emit('retry')"
    @sign-in-required="$emit('signInRequired', $event)"
    @discussion-ended="$emit('discussionEnded')"
  />
  <IssueOpinionSynthesis
    v-else-if="opinionSynthesisEnabled && commentView === 'synthesis' && active"
    :issue-id="issueId"
    :discussion-ended="discussionEnded"
    @vote="$emit('voteFromSynthesis')"
    @compose="$emit('compose')"
    @ready="$emit('synthesisReady')"
  />
  <slot v-else-if="commentView === 'list'" />
</template>
