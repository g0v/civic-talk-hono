<script setup lang="ts">
import { computed } from 'vue'
import GeneralMarkdownEditor from './GeneralMarkdownEditor.vue'
import GeneralModerationAppealNotice from './GeneralModerationAppealNotice.vue'
import GeneralSignInButtons from './GeneralSignInButtons.vue'
import IssueBriefingFields, { type IssueBriefingDraft } from './IssueBriefingFields.vue'
import IssueEvidenceSummary from './IssueEvidenceSummary.vue'
import type { AuthSession } from '../client/auth-session'
import type { AuthState } from '../composables/useAuth'
import type { ModerationAppealType } from '../db/queries'
import { useI18n } from '../l10n'

defineProps<{
  visible: boolean
  issueId: number
  discussionEndDate: string | null
  discussionEnded: boolean
  briefingDisabledReason?: string
  authState: AuthState
  session: Pick<AuthSession, 'user' | 'banned' | 'hasDuplicateDisplayName'> | null
  loginCallbackUrl: string
  sessionExpired: boolean
  moderationNotice: { appealType: ModerationAppealType; reportId?: number; policyCode?: string; rationale?: string } | null
  canSummarize: boolean
  eligibleMaterialCount: number
  promptText: Readonly<Record<string, string>>
  promptVisible: Readonly<Record<string, boolean>>
  summary: IssueBriefingDraft
  synthesis: IssueBriefingDraft
  summarySubmitting: boolean
  synthesisDone: boolean
}>()

type PromptType = 'summarize' | 'narrative' | 'synthesis'

defineEmits<{
  loadPrompt: [type: PromptType]
  copyPrompt: [type: PromptType]
  editSummary: [field: keyof IssueBriefingDraft, value: string]
  editSynthesis: [field: keyof IssueBriefingDraft, value: string]
  submitSummarize: [copyNarrative?: boolean]
  submitNarrative: []
  submitSynthesis: []
  notify: [message: string]
  sessionExpired: []
  banned: []
  discussionEnded: [endDate: string | null]
}>()

const showEmail = defineModel<boolean>('showEmail', { required: true })
const narrative = defineModel<string>('narrative', { required: true })
const showEvidenceSummary = import.meta.env.DEV
const { t, locale } = useI18n()
const isJapanese = computed(() => locale.value === 'ja')
</script>

<template>
  <section v-show="visible" :class="{ 'max-sm:[&_label]:text-sm': isJapanese }">
    <h2 class="mt-0 mb-2 font-serif text-xl">{{ t('vol_title') }}</h2>
    <p class="mb-6 text-muted">{{ t('vol_intro') }}</p>
    <p v-if="discussionEnded" id="briefing-deadline" class="alert alert-warn mb-4" role="status">{{ briefingDisabledReason }}</p>
    <p v-if="authState === 'loading'" class="m-0 text-muted">{{ t('loading') }}</p>

    <template v-else-if="authState === 'anonymous'">
      <p class="mb-4 text-muted">{{ t('vol_login_desc') }}</p>
      <GeneralSignInButtons :callback-url="loginCallbackUrl" />
      <p class="mt-4 mb-0 text-sm text-muted">{{ t('login_shared_account_hint') }}</p>
    </template>

    <template v-else>
      <div v-if="sessionExpired" class="alert alert-warn mb-5">
        <p class="mt-0 mb-3">{{ t('login_expired_hint') }}</p>
        <GeneralSignInButtons :callback-url="loginCallbackUrl" />
      </div>
      <GeneralModerationAppealNotice
        v-if="moderationNotice"
        :appeal-type="moderationNotice.appealType"
        :report-id="moderationNotice.reportId"
        :policy-code="moderationNotice.policyCode"
        :rationale="moderationNotice.rationale"
      />
      <p class="mb-6 text-sm text-muted">{{ t('vol_step1') }} → {{ t('vol_step2') }} → {{ t('vol_step3') }}</p>
      <div v-if="session?.hasDuplicateDisplayName === true" class="alert alert-info mb-6">
        {{ t('duplicate_name_email_required', { email: session?.user.email || '' }) }}
      </div>
      <div v-else class="form-group mb-6">
        <label class="flex items-start gap-2 font-normal">
          <input v-model="showEmail" type="checkbox" class="mt-1 w-auto" />
          <span
            >{{ t('show_email_label', { email: session?.user.email || '' }) }} <span class="text-muted">{{ t('show_email_hint') }}</span></span
          >
        </label>
      </div>

      <div class="card mb-4">
        <h3 class="mt-0 mb-2 text-base">{{ t('vol_s1_title') }}</h3>
        <p class="mb-3 text-sm text-muted">{{ t('vol_s1_desc') }}</p>
        <p v-if="!canSummarize" id="summary-material-minimum" class="alert alert-warn mb-3 text-sm" role="status">{{ t('vol_min_materials', { count: eligibleMaterialCount }) }}</p>
        <div class="mb-3 flex flex-wrap gap-2">
          <button
            type="button"
            class="btn btn-primary btn-sm"
            :disabled="!canSummarize"
            :aria-describedby="!canSummarize ? 'summary-material-minimum' : undefined"
            @click="$emit('loadPrompt', 'summarize')"
          >
            {{ t('vol_gen_summarize') }}
          </button>
          <IssueEvidenceSummary
            v-if="showEvidenceSummary"
            :key="session?.user.id"
            :issue-id="issueId"
            :active="visible"
            :can-summarize="canSummarize"
            :discussion-ended="discussionEnded"
            :discussion-end-date="discussionEndDate"
            :banned="session?.banned === true"
            :session-expired="sessionExpired"
            @notify="$emit('notify', $event)"
            @session-expired="$emit('sessionExpired')"
            @banned="$emit('banned')"
            @discussion-ended="$emit('discussionEnded', $event)"
          />
          <button v-if="promptVisible.summarize" type="button" class="btn btn-secondary btn-sm" :disabled="!canSummarize" @click="$emit('copyPrompt', 'summarize')">
            {{ t('vol_copy') }}
          </button>
        </div>
        <div v-if="canSummarize && promptVisible.summarize" class="prompt-box mb-4">{{ promptText.summarize }}</div>
        <p class="mb-2 text-sm font-medium">{{ t('vol_paste_title') }}</p>
        <p class="mb-3 text-sm text-muted">{{ t('vol_paste_desc') }}</p>
        <IssueBriefingFields prefix="briefing" :draft="summary" @edit="(field, value) => $emit('editSummary', field, value)" />
        <div class="flex flex-col gap-3 sm:flex-row sm:flex-wrap" :aria-busy="summarySubmitting">
          <button
            type="button"
            class="btn btn-primary"
            :disabled="discussionEnded || summarySubmitting || !canSummarize"
            :title="briefingDisabledReason"
            :aria-describedby="discussionEnded ? 'briefing-deadline' : !canSummarize ? 'summary-material-minimum' : undefined"
            @click="$emit('submitSummarize')"
          >
            {{ summarySubmitting ? t('submitting_pending') : t('vol_submit_summarize') }}
          </button>
          <button
            type="button"
            class="btn btn-wheat-yellow whitespace-normal text-vt-black"
            :disabled="discussionEnded || summarySubmitting || !canSummarize"
            :title="briefingDisabledReason"
            :aria-describedby="discussionEnded ? 'briefing-deadline' : !canSummarize ? 'summary-material-minimum' : undefined"
            @click="$emit('submitSummarize', true)"
          >
            {{ summarySubmitting ? t('submitting_pending') : t('vol_submit_summarize_copy') }}
          </button>
        </div>
      </div>

      <div class="card mb-4">
        <h3 class="mt-0 mb-2 text-base">{{ t('vol_s2_title') }}</h3>
        <p class="mb-3 text-sm text-muted">{{ t('vol_s2_desc') }}</p>
        <div class="mb-3 flex flex-wrap gap-2">
          <button type="button" class="btn btn-primary btn-sm" @click="$emit('loadPrompt', 'narrative')">
            {{ t('vol_gen_narrative') }}
          </button>
          <button v-if="promptVisible.narrative" type="button" class="btn btn-secondary btn-sm" @click="$emit('copyPrompt', 'narrative')">
            {{ t('vol_copy') }}
          </button>
        </div>
        <div v-if="promptVisible.narrative" class="prompt-box mb-4">{{ promptText.narrative }}</div>
        <div class="form-group">
          <label for="briefing-narrative">{{ t('vol_paste_narrative') }}</label>
          <GeneralMarkdownEditor id="briefing-narrative" v-model="narrative" :label="t('vol_paste_narrative')" :rows="6" :placeholder="t('vol_ph_narrative')" />
        </div>
        <button
          type="button"
          class="btn btn-primary"
          :disabled="discussionEnded"
          :title="briefingDisabledReason"
          :aria-describedby="discussionEnded ? 'briefing-deadline' : undefined"
          @click="$emit('submitNarrative')"
        >
          {{ t('vol_submit_narrative') }}
        </button>
      </div>

      <div class="card">
        <h3 class="mt-0 mb-2 text-base">{{ t('vol_s3_title') }}</h3>
        <p class="mb-3 text-sm text-muted">{{ t('vol_s3_desc') }}</p>
        <p v-if="!canSummarize" id="synthesis-material-minimum" class="alert alert-warn mb-3 text-sm" role="status">{{ t('vol_min_materials', { count: eligibleMaterialCount }) }}</p>
        <div class="mb-3 flex flex-wrap gap-2">
          <button
            type="button"
            class="btn btn-primary btn-sm"
            :disabled="!canSummarize"
            :aria-describedby="!canSummarize ? 'synthesis-material-minimum' : undefined"
            @click="$emit('loadPrompt', 'synthesis')"
          >
            {{ t('vol_gen_synthesis') }}
          </button>
          <button v-if="promptVisible.synthesis" type="button" class="btn btn-secondary btn-sm" :disabled="!canSummarize" @click="$emit('copyPrompt', 'synthesis')">
            {{ t('vol_copy') }}
          </button>
        </div>
        <div v-if="canSummarize && promptVisible.synthesis" class="prompt-box mb-4">{{ promptText.synthesis }}</div>
        <p class="mb-2 text-sm font-medium">{{ t('vol_paste_title') }}</p>
        <div class="alert alert-info mb-3 text-sm">{{ t('vol_s3_partial_hint') }}</div>
        <IssueBriefingFields prefix="synthesis" :draft="synthesis" @edit="(field, value) => $emit('editSynthesis', field, value)" />
        <button
          type="button"
          class="btn btn-primary"
          :disabled="discussionEnded || !canSummarize"
          :title="briefingDisabledReason"
          :aria-describedby="discussionEnded ? 'briefing-deadline' : !canSummarize ? 'synthesis-material-minimum' : undefined"
          @click="$emit('submitSynthesis')"
        >
          {{ t('vol_submit_synthesis') }}
        </button>
        <div v-if="synthesisDone" class="alert alert-info mt-4 text-sm">{{ t('vol_synth_done_hint') }}</div>
      </div>
    </template>
  </section>
</template>
