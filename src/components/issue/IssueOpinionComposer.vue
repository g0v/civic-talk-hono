<script setup lang="ts">
import UiMarkdownEditor from '../ui/UiMarkdownEditor.vue'
import UiModerationAppealNotice from '../ui/UiModerationAppealNotice.vue'
import UiSignInButtons from '../ui/UiSignInButtons.vue'
import type { AuthState } from '../../composables/useAuth'
import type { ModerationAppealType } from '../../db/queries'
import { useI18n } from '../../l10n'
import { useTutorialHighlight } from '../../composables/useTutorialHighlight'

defineProps<{
  commentAction: 'commit' | 'ai_help'
  opinionCount: number
  discussionEnded: boolean
  opinionDisabledReason?: string
  authState: AuthState
  loginCallbackUrl: string
  sessionExpired: boolean
  moderationNotice: { appealType: ModerationAppealType; reportId?: number; policyCode?: string; rationale?: string } | null
  duplicateNameRequiresEmail: boolean
  email: string
  opinionSubmitting: boolean
  tutorialPromptRequired?: boolean
}>()

defineEmits<{
  changeAction: [action: 'ai_help' | 'browse']
  copyOpinionMd: []
  downloadOpinionMd: []
  submit: []
}>()

const opinionInput = defineModel<string>('opinionInput', { required: true })
const opinionTosAgreed = defineModel<boolean>('opinionTosAgreed', { required: true })
const opinionShowEmail = defineModel<boolean>('opinionShowEmail', { required: true })
const { t } = useI18n()
const highlight = useTutorialHighlight()
</script>

<template>
  <h2 class="mt-0 mb-2 font-serif text-xl">{{ commentAction === 'commit' ? t('op_commit_title') : t('op_ai_help_title') }}</h2>
  <p v-if="commentAction === 'ai_help' && !discussionEnded" class="mb-6 text-muted">{{ t('op_ai_help_desc') }}</p>
  <div class="card mb-6">
    <p v-if="discussionEnded" class="mt-0 text-muted" role="status">{{ opinionDisabledReason }}</p>
    <div v-if="commentAction === 'ai_help'" class="mb-6 flex flex-col gap-3 sm:flex-row">
      <button type="button" class="btn btn-secondary" :data-tutorial-highlight="highlight('copy-opinion')" :disabled="discussionEnded" :title="opinionDisabledReason" @click="$emit('copyOpinionMd')">{{ t('op_copy_btn') }}</button>
      <button type="button" class="btn btn-secondary" :disabled="discussionEnded" :title="opinionDisabledReason" @click="$emit('downloadOpinionMd')">{{ t('op_download_btn') }}</button>
    </div>
    <button v-if="discussionEnded && authState !== 'signed-in' && !opinionInput" type="button" class="btn btn-primary" disabled :title="opinionDisabledReason">
      {{ t('op_submit_btn') }}
    </button>
    <template v-else-if="authState === 'loading'">
      <p class="m-0 text-muted">{{ t('loading') }}</p>
    </template>
    <template v-else-if="authState === 'anonymous' && !discussionEnded">
      <p class="mb-4 text-muted">{{ t('op_login_desc') }}</p>
      <UiSignInButtons :callback-url="loginCallbackUrl" />
      <p class="mt-4 mb-0 text-sm text-muted">{{ t('login_shared_account_hint') }}</p>
    </template>
    <template v-else>
      <UiModerationAppealNotice
        v-if="moderationNotice"
        :appeal-type="moderationNotice.appealType"
        :report-id="moderationNotice.reportId"
        :policy-code="moderationNotice.policyCode"
        :rationale="moderationNotice.rationale"
      />
      <div v-if="sessionExpired && !discussionEnded" class="alert alert-warn mb-4">
        <p class="mt-0 mb-3">{{ t('login_expired_hint') }}</p>
        <UiSignInButtons :callback-url="loginCallbackUrl" />
      </div>
      <div class="form-group" :data-tutorial-highlight="highlight('opinion-editor')">
        <label for="opinion-content">
          <span v-if="commentAction === 'ai_help'">{{ t('op_label_summary') }}</span>
          <span class="label-hint">{{ t('op_hint_summary') }}</span>
        </label>
        <UiMarkdownEditor
          id="opinion-content"
          v-model="opinionInput"
          :rows="5"
          :placeholder="commentAction === 'ai_help' ? t('op_ph_summary') : t('op_ph_summary_direct')"
          :label="commentAction === 'ai_help' ? t('op_label_summary') : t('op_commit_title')"
          :readonly="discussionEnded"
        />
      </div>
      <div class="form-group">
        <label class="flex items-start gap-2 font-normal">
          <input v-model="opinionTosAgreed" type="checkbox" class="mt-1 w-auto" :data-tutorial-highlight="highlight('opinion-terms')" :disabled="discussionEnded" :title="opinionDisabledReason" />
          <span
            >{{ t('tos_agree_prefix') }}<a href="/terms" target="_blank" class="underline">{{ t('tos_terms_link') }}</a
            >{{ t('tos_agree_mid') }}<a href="/privacy" target="_blank" class="underline">{{ t('tos_privacy_link') }}</a
            >{{ t('tos_agree_suffix') }}</span
          >
        </label>
      </div>
      <div v-if="duplicateNameRequiresEmail" class="alert alert-info">
        {{ t('duplicate_name_email_required', { email: email }) }}
      </div>
      <div v-else class="form-group">
        <label class="flex items-start gap-2 font-normal">
          <input v-model="opinionShowEmail" type="checkbox" class="mt-1 w-auto" :disabled="discussionEnded" :title="opinionDisabledReason" />
          <span
            >{{ t('show_email_label', { email: email }) }} <span class="text-muted">{{ t('show_email_hint') }}</span></span
          >
        </label>
      </div>
      <div class="flex flex-col gap-3 sm:flex-row sm:justify-center">
        <button v-if="commentAction === 'commit'" type="button" class="btn btn-wheat-yellow" :data-tutorial-highlight="highlight('ai-help')" :disabled="discussionEnded" :title="opinionDisabledReason" @click="$emit('changeAction', 'ai_help')">
          {{ t('op_ai_help_title') }}
        </button>
        <button type="button" class="btn btn-primary" :data-tutorial-highlight="highlight('post-opinion')" :disabled="opinionSubmitting || discussionEnded || tutorialPromptRequired" :title="opinionDisabledReason" @click="$emit('submit')">
          {{ opinionSubmitting ? t('submitting_pending') : t('op_submit_btn') }}
        </button>
      </div>
    </template>
    <div v-if="discussionEnded" class="mt-4">
      <button type="button" class="btn btn-jade-green" @click="$emit('changeAction', 'browse')">{{ t('op_start_browse', { count: opinionCount }) }}</button>
    </div>
  </div>
</template>
