<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useI18n } from '../../l10n'
import UiSelect from '../ui/UiSelect.vue'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()
const feedbackTabs = [
  { id: 'anonymous', label: 'feedback_tab_anonymous' },
  { id: 'github', label: 'feedback_tab_github' },
] as const
const activeTab = ref<(typeof feedbackTabs)[number]['id']>('anonymous')
const dialog = ref<HTMLDialogElement | null>(null)
const category = ref('')
const description = ref('')
const pagePath = ref('')
const submitting = ref(false)
const submitted = ref(false)
const failed = ref(false)
const invalid = ref(false)
const descriptionLength = computed(() => Array.from(description.value.trim()).length)
const githubTitle = ref('')
const githubBody = ref('')
const githubError = ref<'feedback_github_invalid' | 'feedback_github_url_too_long' | null>(null)

watch(
  () => props.open,
  open => {
    if (!dialog.value) return
    if (open) {
      pagePath.value = window.location.pathname + window.location.search
      failed.value = false
      invalid.value = false
      submitted.value = false
      githubError.value = null
      dialog.value.showModal()
    } else {
      dialog.value.close()
    }
  }
)

function close() {
  if (!submitting.value) emit('close')
}

function closeOnBackdropClick(event: MouseEvent) {
  const element = dialog.value
  if (!element || event.target !== element) return
  // 原生 dialog 的霧面點擊也以 dialog 為 target，須排除框內留白。
  const bounds = element.getBoundingClientRect()
  if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) close()
}

async function onTabKeydown(event: KeyboardEvent) {
  switch (event.key) {
    case 'ArrowLeft':
    case 'ArrowRight':
      activeTab.value = activeTab.value === 'anonymous' ? 'github' : 'anonymous'
      break
    case 'Home':
      activeTab.value = 'anonymous'
      break
    case 'End':
      activeTab.value = 'github'
      break
    default:
      return
  }
  event.preventDefault()
  await nextTick()
  dialog.value?.querySelector<HTMLButtonElement>(`#feedback-tab-${activeTab.value}`)?.focus()
}

function openGitHubIssue() {
  if (submitting.value) return
  githubError.value = null
  const title = githubTitle.value.trim()
  if (!title || !githubBody.value.trim()) {
    githubError.value = 'feedback_github_invalid'
    return
  }

  const url = new URL('https://github.com/g0v/civic-talk-hono/issues/new')
  url.searchParams.set('title', title)
  url.searchParams.set('body', githubBody.value)
  // 以編碼後的網址長度預留餘裕，避免長篇或多位元文字觸發 GitHub 414。
  if (url.href.length > 8_000) {
    githubError.value = 'feedback_github_url_too_long'
    return
  }
  window.open(url.href, '_blank', 'noopener,noreferrer')
  close()
}

function clearGitHubDraft() {
  githubTitle.value = ''
  githubBody.value = ''
  githubError.value = null
  dialog.value?.querySelector<HTMLInputElement>('#feedback-github-title')?.focus()
}

async function submit() {
  if (submitting.value) return
  invalid.value = !category.value || descriptionLength.value === 0 || descriptionLength.value > 10_000
  if (invalid.value) return
  submitting.value = true
  failed.value = false
  try {
    const response = await fetch('/api/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // 不傳送 session cookie，回報 API 也不讀取登入身分。
      credentials: 'omit',
      signal: AbortSignal.timeout(15_000),
      body: JSON.stringify({ category: category.value, description: description.value.trim(), page_path: pagePath.value }),
    })
    if (!response.ok) throw new Error('Feedback submission failed')
    submitted.value = true
    category.value = ''
    description.value = ''
  } catch {
    failed.value = true
  } finally {
    submitting.value = false
    if (submitted.value) {
      await nextTick()
      if (activeTab.value === 'anonymous') dialog.value?.querySelector('button')?.focus()
    }
  }
}
</script>

<template>
  <dialog
    ref="dialog"
    class="feedback-modal modal m-auto max-w-[calc(100%-2rem)] border border-vt-border p-4 text-vt-fg-1 backdrop:bg-black/50 sm:p-5"
    aria-labelledby="feedback-title"
    :aria-describedby="activeTab === 'anonymous' ? 'feedback-privacy' : 'feedback-github-privacy'"
    @cancel.prevent="close"
    @close="emit('close')"
    @click="closeOnBackdropClick"
  >
    <div class="mb-2 flex items-start justify-between gap-4 sm:mb-4">
      <h2 id="feedback-title" class="m-0 font-vt-serif text-xl">{{ t('feedback_title') }}</h2>
      <button type="button" class="btn btn-ghost btn-sm shrink-0" :disabled="submitting" :aria-label="t('feedback_close')" @click="close">✕</button>
    </div>
    <div role="tablist" aria-labelledby="feedback-title" class="mb-4 flex gap-1 border-b border-vt-border" @keydown="onTabKeydown">
      <button
        v-for="tab in feedbackTabs"
        :id="`feedback-tab-${tab.id}`"
        :key="tab.id"
        type="button"
        role="tab"
        :aria-controls="`feedback-panel-${tab.id}`"
        :aria-selected="activeTab === tab.id"
        :tabindex="activeTab === tab.id ? 0 : -1"
        class="btn btn-ghost btn-sm rounded-b-none"
        :class="activeTab === tab.id ? 'border-b-2 border-teal font-semibold text-teal' : 'text-muted'"
        @click="activeTab = tab.id"
      >
        {{ t(tab.label) }}
      </button>
    </div>
    <div
      v-show="activeTab === 'anonymous'"
      id="feedback-panel-anonymous"
      role="tabpanel"
      aria-labelledby="feedback-tab-anonymous"
      class="feedback-panel"
    >
      <p id="feedback-privacy" class="mb-4 text-sm text-vt-fg-2">{{ t('feedback_privacy') }}</p>
      <p v-if="submitted" role="status" class="alert alert-info mb-4">{{ t('feedback_success') }}</p>
      <form v-else :aria-busy="submitting" @submit.prevent="submit">
        <fieldset :disabled="submitting" class="m-0 min-w-0 border-0 p-0">
          <div class="form-group">
            <label for="feedback-category">{{ t('feedback_category') }}</label>
            <UiSelect id="feedback-category" v-model="category" required autofocus>
              <option disabled value="">{{ t('feedback_category_placeholder') }}</option>
              <option value="bug">{{ t('feedback_category_bug') }}</option>
              <option value="usability">{{ t('feedback_category_usability') }}</option>
              <option value="suggestion">{{ t('feedback_category_suggestion') }}</option>
            </UiSelect>
          </div>
          <div class="feedback-description-group form-group">
            <label for="feedback-description">{{ t('feedback_description') }}</label>
            <textarea
              id="feedback-description"
              v-model="description"
              class="feedback-description-input"
              rows="5"
              required
              :placeholder="t('feedback_description_hint')"
              aria-describedby="feedback-limit"
            />
            <p id="feedback-limit" class="mt-2 text-sm text-vt-fg-2">{{ t('feedback_limit') }}</p>
          </div>
          <p class="mb-4 break-all text-sm text-vt-fg-2">{{ t('feedback_page') }}: {{ pagePath }}</p>
          <p v-if="invalid" role="alert" class="alert alert-warn mb-4">{{ t('feedback_invalid') }}</p>
          <p v-if="failed" role="alert" class="alert alert-warn mb-4">{{ t('feedback_submit_error') }}</p>
          <div class="flex flex-wrap justify-end gap-2">
            <button type="button" class="btn btn-secondary" @click="close">{{ t('cancel') }}</button>
            <button type="submit" class="btn btn-primary">{{ submitting ? t('submitting_pending') : t('feedback_submit') }}</button>
          </div>
        </fieldset>
      </form>
      <button v-if="submitted" type="button" class="btn btn-secondary" @click="close">{{ t('feedback_close') }}</button>
    </div>
    <div
      v-show="activeTab === 'github'"
      id="feedback-panel-github"
      role="tabpanel"
      aria-labelledby="feedback-tab-github"
      class="feedback-panel"
    >
      <p id="feedback-github-privacy" class="mb-4 text-sm text-vt-fg-2">{{ t('feedback_github_privacy') }}</p>
      <form @input="githubError = null" @submit.prevent="openGitHubIssue">
        <div class="form-group">
          <label for="feedback-github-title">{{ t('feedback_github_title') }}</label>
          <input id="feedback-github-title" v-model="githubTitle" type="text" required />
        </div>
        <div class="feedback-description-group form-group">
          <label for="feedback-github-body">{{ t('feedback_description') }}</label>
          <textarea
            id="feedback-github-body"
            v-model="githubBody"
            class="feedback-description-input"
            rows="5"
            required
            :placeholder="t('feedback_description_hint')"
          />
        </div>
        <p v-if="githubError" role="alert" class="alert alert-warn mb-4">{{ t(githubError) }}</p>
        <div class="flex flex-wrap justify-end gap-2">
          <button type="button" class="btn btn-ghost" :disabled="!githubTitle && !githubBody" @click="clearGitHubDraft">{{ t('feedback_github_clear') }}</button>
          <button type="button" class="btn btn-secondary" :disabled="submitting" @click="close">{{ t('cancel') }}</button>
          <button type="submit" class="btn btn-primary" :disabled="submitting">{{ t('feedback_github_open') }} ↗</button>
        </div>
      </form>
    </div>
  </dialog>
</template>
