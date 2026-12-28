<script setup lang="ts">
import { ref } from 'vue'
import type { Briefing, Issue, Material } from '../../db/queries'
import { useI18n } from '../../l10n'
import { briefingPromptLayouts, buildIssueBriefingPrompt } from '../../lib/issueBriefingPrompt'

const props = defineProps<{
  issue: Issue
  materials: readonly Material[]
  briefing: Briefing | null
}>()

const { t } = useI18n()
const dialog = ref<HTMLDialogElement | null>(null)
const layout = ref<(typeof briefingPromptLayouts)[number]>(briefingPromptLayouts[0])
const copyState = ref<'idle' | 'pending' | 'copied' | 'failed'>('idle')
const manualPrompt = ref('')

function openPrompt() {
  if (copyState.value !== 'pending') copyState.value = 'idle'
  dialog.value?.showModal()
}

async function copyPrompt() {
  if (copyState.value === 'pending') return
  const prompt = buildIssueBriefingPrompt(props, layout.value, t)
  copyState.value = 'pending'
  try {
    await navigator.clipboard.writeText(prompt)
    copyState.value = 'copied'
  } catch {
    manualPrompt.value = prompt
    copyState.value = 'failed'
  }
}
</script>

<template>
  <div class="mb-4">
    <button type="button" class="btn btn-secondary min-h-11 whitespace-normal" aria-haspopup="dialog" @click="openPrompt">
      {{ t('briefing_prompt_title') }}
    </button>
    <dialog
      ref="dialog"
      class="modal m-auto max-h-[90dvh] max-w-[calc(100%-2rem)] overflow-y-auto border border-vt-border text-left text-vt-fg-1 backdrop:bg-black/50"
      aria-labelledby="issue-briefing-prompt-title"
      aria-describedby="issue-briefing-prompt-warning"
    >
      <h2 id="issue-briefing-prompt-title" class="mt-0 mb-3 font-vt-serif text-xl">{{ t('briefing_prompt_title') }}</h2>
      <p id="issue-briefing-prompt-warning" class="my-3">{{ t('briefing_prompt_warning') }}</p>
      <fieldset class="my-4" :disabled="copyState === 'pending'" @change="copyState = 'idle'">
        <legend class="font-semibold">{{ t('briefing_prompt_layout') }}</legend>
        <div class="flex flex-wrap gap-x-4">
          <label v-for="option in briefingPromptLayouts" :key="option.value" class="flex min-h-11 cursor-pointer items-center gap-2">
            <input v-model="layout" type="radio" name="briefing-prompt-layout" :value="option" :autofocus="option.value === layout.value" />
            {{ t(option.label) }}
          </label>
        </div>
      </fieldset>
      <div class="flex flex-wrap items-center justify-end gap-2">
        <button type="button" class="btn btn-primary min-h-11 whitespace-normal" :disabled="copyState === 'pending'" @click="copyPrompt">
          {{ t('briefing_prompt_copy') }}
        </button>
        <form method="dialog">
          <button type="submit" class="btn btn-secondary min-h-11">{{ t('footer_license_close') }}</button>
        </form>
      </div>
      <p class="mb-0 text-sm" role="status">{{ copyState === 'copied' ? t('briefing_prompt_copied') : '' }}</p>
      <div v-if="copyState === 'failed'" class="mt-3">
        <p class="mb-2 text-sm" role="alert">{{ t('briefing_prompt_copy_failed') }}</p>
        <textarea class="w-full" rows="5" readonly :aria-label="t('briefing_prompt_copy')" :value="manualPrompt"></textarea>
      </div>
    </dialog>
  </div>
</template>
