<script setup lang="ts">
import { computed } from 'vue'
import { useI18n, type MessageKey } from '../../l10n'
import { tutorialSteps, type TutorialProgress } from '../../lib/tutorial'

const props = defineProps<{
  progress: TutorialProgress
  notice?: MessageKey
  canSwitchIssue?: boolean
}>()
defineEmits<{ exit: []; switchIssue: [] }>()

const { t } = useI18n()
const labels = computed(() => tutorialSteps[props.progress.role].map(step => `tutorial_${props.progress.role}_${step}` as MessageKey))
const current = computed(() => labels.value[props.progress.completed])
</script>

<template>
  <aside class="my-3" data-tutorial :aria-label="t('tutorial_title')">
    <ol class="fixed top-24 left-3 z-20 m-0 hidden w-44 list-none space-y-2 rounded-xl border border-vt-border bg-vt-bg-1/95 p-3 text-xs leading-snug 2xl:block">
      <li v-for="(label, index) in labels" :key="label" class="flex gap-2" :class="{ 'font-bold': index === progress.completed }" :aria-current="index === progress.completed ? 'step' : undefined">
        <input type="checkbox" class="mt-0.5 size-3 shrink-0" :checked="index < progress.completed" disabled :aria-label="t(label)" />
        <span aria-hidden="true">{{ t(label) }}</span>
      </li>
    </ol>
    <div class="relative rounded-xl border-2 border-vt-wheat-yellow bg-vt-bg-1 p-3 text-sm shadow-sm">
      <span aria-hidden="true" class="absolute -bottom-1.5 left-7 size-3 rotate-45 rounded-br-sm border-r-2 border-b-2 border-vt-wheat-yellow bg-vt-bg-1"></span>
      <div role="status" class="relative">
        <p class="m-0 font-bold">
          {{ t('tutorial_title') }} · {{ t(progress.role === 'citizen' ? 'idx_role_citizen' : 'idx_role_volunteer') }} ·
          {{ current ? t('tutorial_progress', { step: progress.completed + 1, total: labels.length }) : t('tutorial_done') }}
        </p>
        <p v-if="current" class="mt-1 mb-0">{{ t(current) }}</p>
        <p class="mt-2 mb-0 rounded-sm px-2 py-1" :class="progress.fallback ? 'border-2 border-vt-wheat-yellow bg-vt-wheat-yellow/20 font-bold' : 'bg-vt-bg-2 text-vt-fg-2'">
          {{ t(progress.fallback ? 'tutorial_fallback' : 'tutorial_warning') }}
        </p>
        <p v-if="notice || progress.pendingReview" class="mt-2 mb-0 font-semibold">{{ t(notice ?? 'tutorial_pending_review') }}</p>
      </div>
      <div class="relative mt-2 flex flex-wrap items-center gap-2">
        <button v-if="canSwitchIssue" type="button" class="btn btn-secondary btn-sm min-h-11" @click="$emit('switchIssue')">{{ t('tutorial_switch_issue') }}</button>
        <button type="button" class="btn btn-ghost btn-sm min-h-11" @click="$emit('exit')">{{ t('tutorial_exit') }}</button>
      </div>
    </div>
  </aside>
</template>
