<script setup lang="ts">
import { useI18n } from '../../l10n'
import { useTutorialHighlight } from '../../composables/useTutorialHighlight'

defineProps<{
  action: 'start' | 'celebrate'
  opinionCount: number
  discussionEnded: boolean
  opinionDisabledReason?: string
  postedOpinionHref?: string
}>()

defineEmits<{
  changeAction: [action: 'start' | 'commit' | 'ai_help' | 'browse']
  back: []
}>()

const { t } = useI18n()
const highlight = useTutorialHighlight()
</script>

<template>
  <div v-if="action === 'start'" class="comment-action-panel">
    <h2 class="mt-0 mb-3 font-serif text-xl">{{ t('op_start_title') }}</h2>
    <p class="mb-6 text-muted">{{ opinionDisabledReason ?? t('op_start_desc') }}</p>
    <div class="flex flex-col gap-3 sm:mx-auto sm:max-w-sm sm:gap-4">
      <button type="button" class="btn btn-primary" :data-tutorial-highlight="highlight('ai-help', 'compact')" :disabled="discussionEnded" :title="opinionDisabledReason" @click="$emit('changeAction', 'commit')">
        <span class="sm:hidden">{{ t('op_start_continue') }}</span>
        <span class="hidden sm:inline">{{ t('op_start_commit') }}</span>
      </button>
      <button type="button" class="btn btn-wheat-yellow hidden sm:inline-flex" :data-tutorial-highlight="highlight('ai-help')" :disabled="discussionEnded" :title="opinionDisabledReason" @click="$emit('changeAction', 'ai_help')">
        {{ t('op_ai_help_title') }}
      </button>
      <button type="button" class="btn btn-jade-green" :data-tutorial-highlight="highlight('browse')" @click="$emit('changeAction', 'browse')">{{ t('op_start_browse', { count: opinionCount }) }}</button>
      <button type="button" class="btn btn-ghost" @click="$emit('back')">{{ t('op_back_to_issue') }}</button>
    </div>
  </div>
  <div v-else class="comment-action-panel text-center">
    <div class="comment-celebration-emoji mb-4" aria-hidden="true">🎉</div>
    <h2 class="mt-0 mb-3 font-serif text-2xl">{{ t('op_celebrate_title') }}</h2>
    <div class="flex flex-col gap-3 sm:flex-row sm:justify-center">
      <a v-if="postedOpinionHref" :href="postedOpinionHref" class="btn btn-secondary" :data-tutorial-highlight="highlight('share-created')">{{ t('op_celebrate_open_post') }}</a>
      <button type="button" class="btn btn-primary" @click="$emit('changeAction', 'start')">{{ t('op_back_to_start') }}</button>
      <button v-if="opinionCount > 0" type="button" class="btn btn-secondary" :data-tutorial-highlight="highlight('browse')" @click="$emit('changeAction', 'browse')">{{ t('op_celebrate_browse') }}</button>
    </div>
  </div>
</template>
