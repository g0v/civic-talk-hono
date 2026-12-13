<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from '../../l10n'

const props = defineProps<{ issueId: number }>()
const { t, locale } = useI18n()
const dialog = ref<HTMLDialogElement | null>(null)
const origin = ref('')
const copyState = ref<'idle' | 'copied' | 'failed'>('idle')

const example = computed(() => {
  const src = `${origin.value}/embed/issues/${props.issueId}?view=briefing&amp;language=${locale.value}&amp;theme=light`
  return [
    '<iframe',
    `  src="${src}"`,
    `  title="${t('issue_embed_action')}"`,
    '  width="100%" height="640"',
    '  referrerpolicy="no-referrer"',
    '  sandbox="allow-same-origin allow-top-navigation-by-user-activation"',
    '></iframe>',
  ].join('\n')
})

function openHelp() {
  origin.value = window.location.origin
  copyState.value = 'idle'
  dialog.value?.showModal()
}

async function copyExample() {
  try {
    await navigator.clipboard.writeText(example.value)
    copyState.value = 'copied'
  } catch {
    copyState.value = 'failed'
  }
}
</script>

<template>
  <button type="button" class="btn btn-secondary btn-sm min-h-11 whitespace-normal" aria-haspopup="dialog" @click="openHelp">
    {{ t('issue_embed_action') }}
  </button>
  <dialog
    ref="dialog"
    class="modal m-auto max-h-[90dvh] max-w-[calc(100%-2rem)] border border-vt-border text-left text-vt-fg-1 backdrop:bg-black/50"
    aria-labelledby="issue-embed-help-title"
  >
    <h2 id="issue-embed-help-title" class="mt-0 mb-3 font-vt-serif text-xl">{{ t('issue_embed_action') }}</h2>
    <p class="my-3">{{ t('issue_embed_instructions') }}</p>
    <p class="my-3 text-sm"><strong>{{ t('issue_embed_read_only') }}</strong></p>
    <pre class="my-4 max-w-full rounded-lg border border-border bg-vt-bg-2 p-3 text-sm break-all whitespace-pre-wrap"><code>{{ example }}</code></pre>
    <div class="flex flex-wrap items-center justify-end gap-2">
      <button type="button" class="btn btn-primary min-h-11" @click="copyExample">{{ t('issue_embed_copy') }}</button>
      <form method="dialog">
        <button type="submit" class="btn btn-secondary min-h-11" autofocus>{{ t('footer_license_close') }}</button>
      </form>
    </div>
    <p v-if="copyState === 'copied'" class="mb-0 text-sm" role="status">{{ t('vol_toast_copied') }}</p>
    <p v-else-if="copyState === 'failed'" class="mb-0 text-sm" role="alert">{{ t('issue_embed_copy_failed') }}</p>
  </dialog>
</template>
