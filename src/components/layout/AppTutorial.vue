<script setup lang="ts">
import { computed } from 'vue'
import { useI18n, type MessageKey } from '../../l10n'
import { useTutorialSpotlight } from '../../composables/useTutorialSpotlight'
import { tutorialSteps, type TutorialProgress } from '../../lib/tutorial'

const props = defineProps<{
  progress: TutorialProgress
  notice?: MessageKey
  canSwitchIssue?: boolean
  inlineOnMobile?: boolean
}>()
defineEmits<{ exit: []; switchIssue: [] }>()

const { bubble, content, spotlight, placement, inline } = useTutorialSpotlight(() => props.inlineOnMobile)
const { t } = useI18n()
const labels = computed(() => tutorialSteps[props.progress.role].map(step => `tutorial_${props.progress.role}_${step}` as MessageKey))
const current = computed(() => labels.value[props.progress.completed])
</script>

<template>
  <Teleport to="body" :disabled="inline">
    <aside data-tutorial :class="{ 'tutorial-inline': inline }" :aria-label="t('tutorial_title')">
      <ol class="tutorial-checklist fixed top-24 left-3 m-0 hidden w-44 list-none space-y-2 rounded-xl border border-vt-border bg-vt-bg-1/95 p-3 text-xs leading-snug 2xl:block">
        <li v-for="(label, index) in labels" :key="label" class="flex gap-2" :class="{ 'font-bold': index === progress.completed }" :aria-current="index === progress.completed ? 'step' : undefined">
          <input type="checkbox" class="mt-0.5 size-3 shrink-0" :checked="index < progress.completed" disabled :aria-label="t(label)" />
          <span aria-hidden="true">{{ t(label) }}</span>
        </li>
      </ol>
      <div
        v-if="spotlight !== undefined"
        aria-hidden="true"
        class="tutorial-spotlight rounded-xl"
        :class="{ 'tutorial-spotlight-away': spotlight === null }"
        :style="spotlight ? {
          left: spotlight.left - 8 + 'px', top: spotlight.top - 8 + 'px',
          width: spotlight.right - spotlight.left + 16 + 'px',
          height: spotlight.bottom - spotlight.top + 16 + 'px',
        } : undefined"
      ></div>
      <div
        ref="bubble"
        class="tutorial-bubble rounded-xl border-2 border-vt-wheat-yellow text-sm shadow-sm"
        :class="inline ? 'bg-vt-bg-1' : 'bg-vt-bg-1/55'"
        :style="placement ? { top: placement.top + 'px', left: placement.left + 'px', bottom: 'auto', transform: 'none' } : undefined"
      >
        <span
          v-if="placement?.arrow !== undefined"
          aria-hidden="true"
          class="tutorial-arrow absolute size-3 rotate-45 rounded-br-sm border-r-2 border-b-2 border-vt-wheat-yellow bg-vt-bg-1/55"
          :class="{ 'tutorial-arrow-up': placement.flip }"
          :style="{ left: placement.arrow + 'px' }"
        ></span>
        <div ref="content" class="tutorial-content relative p-3" :style="placement ? { maxHeight: placement.height - 4 + 'px' } : undefined">
          <div role="status" class="relative">
            <p class="m-0 font-bold">
              {{ t('tutorial_title') }} · {{ t(progress.role === 'citizen' ? 'idx_role_citizen' : 'idx_role_volunteer') }} ·
              {{ current ? t('tutorial_progress', { step: progress.completed + 1, total: labels.length }) : t('tutorial_done') }}
            </p>
            <p v-if="current" class="mt-1 mb-0">{{ t(current) }}</p>
            <p class="mt-2 mb-0 rounded-sm px-2 py-1" :class="progress.fallback ? 'border-2 border-vt-wheat-yellow bg-vt-wheat-yellow/20 font-bold' : 'bg-vt-bg-2/45 text-vt-fg-2'">
              {{ t(progress.fallback ? 'tutorial_fallback' : 'tutorial_warning') }}
            </p>
            <p v-if="notice || progress.pendingReview" class="mt-2 mb-0 font-semibold">{{ t(notice ?? 'tutorial_pending_review') }}</p>
          </div>
          <div class="relative mt-2 flex flex-wrap items-center gap-2">
            <button v-if="canSwitchIssue" type="button" class="btn btn-secondary btn-sm min-h-11" @click="$emit('switchIssue')">{{ t('tutorial_switch_issue') }}</button>
            <button type="button" class="btn btn-ghost btn-sm min-h-11" @click="$emit('exit')">{{ t('tutorial_exit') }}</button>
          </div>
        </div>
      </div>
    </aside>
  </Teleport>
</template>
