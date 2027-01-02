<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import AppHeader from '../components/layout/AppHeader.vue'
import AppFooter from '../components/layout/AppFooter.vue'
import AppTutorial from '../components/layout/AppTutorial.vue'
import UiSignInButtons from '../components/ui/UiSignInButtons.vue'
import UiToast from '../components/ui/UiToast.vue'
import UiModerationAppealNotice from '../components/ui/UiModerationAppealNotice.vue'
import UiMarkdownEditor from '../components/ui/UiMarkdownEditor.vue'
import UiSelect from '../components/ui/UiSelect.vue'
import { useI18n } from '../l10n'
import { postSubmissionWithDuplicateNameCheck } from '../client/submission'
import { useAuth } from '../composables/useAuth'
import { useIssueDiscussionDeadline } from '../composables/useIssueDiscussionDeadline'
import { useTutorial } from '../composables/useTutorial'
import { provideTutorialHighlight } from '../composables/useTutorialHighlight'
import type { Issue, Material } from '../db/queries'
import { eligibleTutorialIssue, startTutorial, tutorialStep } from '../lib/tutorial'
import { MATERIAL_CONTENT_MAX_CHARS, materialContentLength, normalizeMaterialContent } from '../lib/materialContent'
import {
  buildFactCheckRequestBody,
  FACT_CHECK_ENDPOINT,
  factCheckAllowsPosting,
  factCheckBlockReason,
  factCheckErrorKind,
  factCheckInputKey,
  factCheckUsesCommonSenseLabel,
  parseFactCheckResult,
  type FactCheckErrorKind,
  type FactCheckResult,
} from '../lib/factCheck'
const props = defineProps<{
  issueId: number
  issueTitle?: string
  issueInfo?: Pick<Issue, 'status' | 'abuse_flagged' | 'is_closed' | 'description'>
  initialDiscussionEndDate?: string | null
  initialDiscussionToday?: string
}>()

const { t } = useI18n()
const issue = ref({ id: props.issueId, discussion_end_date: props.initialDiscussionEndDate ?? null })
const { discussionToday, discussionEnded, consumeDiscussionEnded } = useIssueDiscussionDeadline(issue, props.initialDiscussionToday)
const tutorial = useTutorial()
const currentTutorial = computed(() => {
  const current = tutorial.progress.value
  return current?.issueId === props.issueId && current.role === 'volunteer' ? current : null
})
const guidedStep = computed(() => currentTutorial.value ? tutorialStep(currentTutorial.value) : undefined)
const tutorialIssueUnavailable = computed(() => !props.issueInfo || discussionEnded.value || !eligibleTutorialIssue(
  { ...props.issueInfo, discussion_end_date: issue.value.discussion_end_date }, 'volunteer', discussionToday.value
))
const canCopyCollectionPrompt = computed(() => !!title.value && (props.issueInfo?.abuse_flagged ?? 0) < 2)
watch([guidedStep, tutorialIssueUnavailable], ([step, unavailable]) => {
  if (step === 'contribute' && !unavailable) tutorial.advance(props.issueId, 'contribute')
})
const materialDisabledReason = computed(() => (discussionEnded.value ? t('deadline_material_disabled') : undefined))
const title = ref(props.issueTitle ?? '')
const sourceName = ref('')
const sourceUrl = ref('')
const stance = ref('unknown')
const content = ref('')
const contentLength = computed(() => materialContentLength(content.value))
const contentTooLong = computed(() => contentLength.value > MATERIAL_CONTENT_MAX_CHARS)
const licenseOk = ref(false)
const tosAgreed = ref(false)
const showEmail = ref(false)
const submitting = ref(false)
const factChecking = ref(false)
const factCheckResult = ref<FactCheckResult | null>(null)
const factCheckError = ref<FactCheckErrorKind | null>(null)
const checkedFactCheckKey = ref('')
const factCheckRequestId = ref(0)
let factCheckController: AbortController | null = null
const toast = ref<{ show: (msg: string) => void } | null>(null)
const contentInput = ref<{ focus: () => void } | null>(null)
const referenceDialog = ref<HTMLDialogElement | null>(null)
const referenceLinks = [
  { label: 'contrib_reference_laws', href: 'https://law.moj.gov.tw/' },
  { label: 'contrib_reference_legislature', href: 'https://www.ly.gov.tw/Pages/List.aspx?nodeid=102' },
  { label: 'contrib_reference_councils', href: 'https://all.cc.govapi.tw/info' },
  { label: 'contrib_reference_openfun', href: 'https://data.openfun.tw/' },
] as const

function openReferenceDialog() {
  referenceDialog.value?.showModal()
}

function closeReferenceDialog() {
  referenceDialog.value?.close()
}

function closeReferenceOnBackdropClick(event: MouseEvent) {
  const element = referenceDialog.value
  if (!element || event.target !== element) return
  const bounds = element.getBoundingClientRect()
  if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) closeReferenceDialog()
}

/**
 * 登入狀態走全站共用的 useAuth（與 AppHeader 共用同一次 /api/me）。'loading' 是 SSR 與
 * hydration 首幀共用的狀態——伺服器端不猜登入狀態，兩邊先畫同一個骨架，避免 mismatch。
 */
const { authState, session, authFailed, ensureAuthSession } = useAuth()
const duplicateNameRequiresEmail = computed(() => session.value?.hasDuplicateDisplayName === true)
/**
 * 「填表填到一半 session 過期」專用的旗標，**刻意不重用 authState**——
 * authState 切回 'anonymous' 會把表單整個換成登入卡片，使用者剛打完的素材就沒了。
 * 這裡改成表單留在原地，只在上方多出一列重新登入的提示。
 */
const sessionExpired = ref(false)
const moderationNotice = ref<{ appealType: 'rejected_submission' | 'account_ban'; reportId?: number; policyCode?: string; rationale?: string } | null>(null)

const backHref = computed(() => `/issues/${props.issueId}`)
const missingFields = computed(() =>
  (
    [
      { value: sourceName.value, label: 'contrib_label_source' },
      { value: sourceUrl.value, label: 'contrib_label_url' },
      { value: content.value, label: 'contrib_label_content' },
    ] as const
  )
    .filter(field => !field.value.trim())
    .map(field => t('contrib_field_required', { field: t(field.label) }))
)
// 登入後導回這一頁，使用者可以接著把剛才想投的素材貼上
const loginCallbackUrl = computed(() => `/contribute/${props.issueId}`)
const factCheckKey = computed(() => factCheckInputKey(content.value, sourceUrl.value))
const factCheckVerdictLabel = computed(() => {
  const result = factCheckResult.value
  if (result && factCheckUsesCommonSenseLabel(result)) return t('factcheck_verdict_common_sense_refuted')
  switch (result?.verdict) {
    case 'supported':
      return t('factcheck_verdict_supported')
    case 'mostly_supported':
      return t('factcheck_verdict_mostly_supported')
    case 'mixed':
      return t('factcheck_verdict_mixed')
    case 'mostly_refuted':
      return t('factcheck_verdict_mostly_refuted')
    case 'refuted':
      return t('factcheck_verdict_refuted')
    case 'insufficient_evidence':
      return t('factcheck_verdict_insufficient_evidence')
    default:
      return t('factcheck_verdict_unknown')
  }
})
const factCheckReason = computed(() => (factCheckResult.value ? factCheckBlockReason(factCheckResult.value) : null))
const factCheckLocked = computed(() => factChecking.value || factCheckResult.value !== null)

async function editFactCheckInput() {
  factCheckRequestId.value += 1
  factCheckController?.abort()
  factCheckController = null
  factChecking.value = false
  factCheckResult.value = null
  factCheckError.value = null
  checkedFactCheckKey.value = ''
  contentInput.value?.focus()
}

watch(
  [content, sourceUrl],
  () => {
    factCheckRequestId.value += 1
    factCheckController?.abort()
    factCheckController = null
    factChecking.value = false
    factCheckResult.value = null
    factCheckError.value = null
    checkedFactCheckKey.value = ''
  },
  { flush: 'sync' }
)

async function checkFact() {
  if (discussionEnded.value || factChecking.value || contentTooLong.value) return
  const text = normalizeMaterialContent(content.value)
  if (missingFields.value.length) {
    toast.value?.show(missingFields.value.join(' '))
    return
  }
  if (text.length < 30) {
    toast.value?.show(t('contrib_toast_too_short'))
    return
  }
  factCheckController?.abort()
  const controller = new AbortController()
  factCheckController = controller
  const requestId = ++factCheckRequestId.value
  factChecking.value = true
  factCheckError.value = null
  factCheckResult.value = null
  checkedFactCheckKey.value = ''
  const timeout = window.setTimeout(() => controller.abort(), 30_000)
  try {
    const res = await fetch(FACT_CHECK_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(buildFactCheckRequestBody(content.value, sourceUrl.value)),
      signal: controller.signal,
    })
    // 查核 endpoint 需要登入；保留表單內容，改顯示重新登入提示。
    if (res.status === 401) {
      if (requestId !== factCheckRequestId.value) return
      sessionExpired.value = true
      toast.value?.show(t('login_expired_toast'))
      return
    }
    if (res.status === 403) {
      if (requestId !== factCheckRequestId.value) return
      moderationNotice.value = { appealType: 'account_ban' }
      toast.value?.show(t('banned_toast'))
      return
    }
    let body: unknown = null
    try {
      body = await res.json()
    } catch {
      if (!res.ok) {
        factCheckError.value = 'generic'
        return
      }
      throw new Error('fact-check-invalid')
    }
    if (requestId !== factCheckRequestId.value) return
    const errorKind = factCheckErrorKind(body)
    if (errorKind === 'upstream_unavailable') {
      factCheckError.value = errorKind
      return
    }
    if (!res.ok) {
      factCheckError.value = 'generic'
      return
    }
    const parsed = parseFactCheckResult(body)
    if (!parsed) throw new Error('fact-check-invalid')
    if (requestId !== factCheckRequestId.value) return
    factCheckResult.value = parsed
    checkedFactCheckKey.value = factCheckKey.value
  } catch {
    if (requestId !== factCheckRequestId.value) return
    factCheckError.value = 'generic'
  } finally {
    window.clearTimeout(timeout)
    if (requestId === factCheckRequestId.value) {
      factChecking.value = false
      factCheckController = null
    }
  }
}

onMounted(() => {
  void loadTitle()
  void ensureAuthSession()
  void checkTutorialMaterialReview()
})

async function loadTitle() {
  if (title.value) return
  try {
    const res = await fetch(`/api/issues/${props.issueId}`)
    if (!res.ok) return
    const data = (await res.json()) as { issue?: { title?: string } }
    title.value = data.issue?.title ?? ''
  } catch {
    /* ignore */
  }
}

async function submitMaterial() {
  if (discussionEnded.value || submitting.value || contentTooLong.value) return
  if (guidedStep.value === 'prompt' && !tutorialIssueUnavailable.value) return
  const text = normalizeMaterialContent(content.value)
  if (missingFields.value.length) {
    toast.value?.show(missingFields.value.join(' '))
    return
  }
  if (text.length < 30) {
    toast.value?.show(t('contrib_toast_too_short'))
    return
  }
  if (!licenseOk.value) {
    toast.value?.show(t('contrib_toast_license'))
    return
  }
  if (!tosAgreed.value) {
    toast.value?.show(t('tos_required_toast'))
    return
  }
  if (!factCheckResult.value || checkedFactCheckKey.value !== factCheckKey.value || !factCheckAllowsPosting(factCheckResult.value)) {
    toast.value?.show(t('contrib_factcheck_required'))
    return
  }
  const submittedEndDate = issue.value.discussion_end_date
  submitting.value = true
  try {
    const res = await postSubmissionWithDuplicateNameCheck(
      `/api/issues/${props.issueId}/materials`,
      {
        source_name: sourceName.value.trim(),
        source_url: sourceUrl.value.trim(),
        stance: stance.value,
        content: text,
        show_email: showEmail.value,
        terms_accepted: tosAgreed.value,
      },
      () => !discussionEnded.value && window.confirm(t('duplicate_name_submission_confirm', { email: session.value?.user.email || '' }))
    )
    if (!res) return
    if (await consumeDiscussionEnded(res, submittedEndDate)) {
      toast.value?.show(t('deadline_material_disabled'))
      return
    }
    // session 可能在填表期間過期——真正的守門在伺服器端，前端要能接住 401。
    // 注意：不要把 authState 切回 'anonymous'，那會連同表單一起消失、吃掉使用者打的內容。
    if (res.status === 401) {
      sessionExpired.value = true
      toast.value?.show(t('login_expired_toast'))
      return
    }
    // 帳號被管理員停權：保留表單內容，另提供帳號申訴入口。
    if (res.status === 403) {
      moderationNotice.value = { appealType: 'account_ban' }
      toast.value?.show(t('banned_toast'))
      return
    }
    if (!res.ok) {
      toast.value?.show(t('contrib_toast_fail'))
      return
    }
    const data = (await res.json().catch(() => ({}))) as { id?: number; moderation?: { hidden?: boolean; policy_code?: string; rationale?: string; report_id?: number | null } }
    if (data.moderation?.hidden) {
      if (!tutorialIssueUnavailable.value) tutorial.markReview(props.issueId, 'submit', data.id)
      moderationNotice.value = {
        appealType: 'rejected_submission',
        reportId: data.moderation.report_id ?? undefined,
        policyCode: data.moderation.policy_code,
        rationale: data.moderation.rationale,
      }
      toast.value?.show(t('moderation_hidden_title'))
      return
    }
    if (Number.isSafeInteger(data.id) && !tutorialIssueUnavailable.value) tutorial.advance(props.issueId, 'submit')
    toast.value?.show(t('contrib_toast_ok'))
    setTimeout(() => {
      window.location.href = `/issues/${props.issueId}`
    }, 1200)
  } catch {
    toast.value?.show(t('contrib_toast_fail'))
  } finally {
    submitting.value = false
  }
}

async function copyMaterialCollectionPrompt() {
  if (!canCopyCollectionPrompt.value) return
  try {
    await navigator.clipboard.writeText(t('mat_collection_prompt', {
      title: title.value,
      description: props.issueInfo?.description?.trim() || t('mat_collection_no_description'),
    }))
    if (!tutorialIssueUnavailable.value) tutorial.advance(props.issueId, 'prompt')
    toast.value?.show(t('vol_toast_copied'))
  } catch {
    toast.value?.show(t('mat_collection_copy_failed'))
  }
}

async function checkTutorialMaterialReview() {
  const pendingId = currentTutorial.value?.pendingReview
  if (!pendingId || guidedStep.value !== 'submit' || tutorialIssueUnavailable.value) return
  try {
    const res = await fetch(`/api/issues/${props.issueId}`)
    if (!res.ok) return
    const detail = await res.json() as { materials?: Material[] }
    if (detail.materials?.some(material => material.id === pendingId && material.abuse_flagged === 0)) {
      tutorial.advance(props.issueId, 'submit')
    }
  } catch {
    toast.value?.show(t('contrib_toast_fail'))
  }
}

function switchTutorialIssue() {
  tutorial.save(startTutorial('volunteer'))
  window.location.assign('/')
}

const highlight = provideTutorialHighlight(() => {
  if (tutorialIssueUnavailable.value || currentTutorial.value?.pendingReview) return
  if (guidedStep.value === 'citizen') return 'citizen-role'
  if (guidedStep.value === 'submit' && (authState.value === 'anonymous' || sessionExpired.value)) return 'login'
})
const enteringMaterial = computed(() => guidedStep.value === 'submit' && !tutorialIssueUnavailable.value && !currentTutorial.value?.pendingReview && !sessionExpired.value)
</script>

<template>
  <div>
    <AppHeader
      current="contribute"
      :back-href="backHref"
      :back-label="t('contrib_back')"
      @select-role="$event === 'citizen' && !tutorialIssueUnavailable && tutorial.handoffToCitizen(issueId)"
    />

    <main class="py-9">
      <div class="page-container">
        <h1 class="page-title">{{ t('contrib_title') }}</h1>
        <p class="page-subtitle">{{ t('contrib_issue_prefix') }}{{ title || t('loading') }}</p>
        <p v-if="discussionEnded" id="contribute-deadline" class="alert alert-warn mb-5" role="status">{{ materialDisabledReason }}</p>

        <button
          type="button"
          class="btn btn-wheat-yellow mb-5 min-h-11 text-vt-black"
          :data-tutorial-highlight="guidedStep === 'prompt' && !tutorialIssueUnavailable ? '' : undefined"
          :disabled="!canCopyCollectionPrompt"
          @click="copyMaterialCollectionPrompt"
        >
          {{ t('mat_collection_copy_btn') }}
        </button>

        <div class="alert alert-info mb-7">
          <strong>{{ t('contrib_alert_strong') }}</strong>
          {{ t('contrib_alert') }}
          <button
            type="button"
            class="cursor-pointer text-vt-fg-1 underline underline-offset-4 hover:decoration-2"
            aria-haspopup="dialog"
            aria-controls="material-reference-links"
            @click="openReferenceDialog"
          >
            {{ t('contrib_reference_links') }}
          </button>
        </div>

        <AppTutorial
          v-if="currentTutorial"
          :progress="currentTutorial"
          :notice="tutorialIssueUnavailable ? 'tutorial_no_issue' : undefined"
          :inline-on-mobile="enteringMaterial && authState === 'signed-in'"
          can-switch-issue
          @set-minimized="tutorial.setMinimized"
          @exit="tutorial.save(null)"
          @switch-issue="switchTutorialIssue"
        />

        <!-- 讀取 session 中：SSR 與 hydration 首幀共用這個骨架 -->
        <div v-if="authState === 'loading'" class="card">
          <p class="m-0 text-muted">{{ t('loading') }}</p>
        </div>

        <!-- 未登入時顯示登入提示，不顯示表單；提交由伺服器守門。 -->
        <div v-else-if="authState === 'anonymous'" class="card">
          <template v-if="!discussionEnded">
            <h2 class="mt-0 mb-2 font-serif text-xl">{{ t('contrib_login_title') }}</h2>
            <p class="mb-4 text-muted">{{ t('contrib_login_desc') }}</p>
            <UiSignInButtons :callback-url="loginCallbackUrl" />
            <p v-if="authFailed" class="mt-3 mb-0 text-sm text-red">{{ t('login_err') }}</p>
            <p class="mt-4 mb-0 text-sm text-muted">{{ t('contrib_login_hint') }}</p>
          </template>
          <div class="mt-4">
            <a :href="backHref" class="btn btn-secondary">{{ t('contrib_back') }}</a>
          </div>
        </div>

        <div v-else class="card" :data-tutorial-spotlight="enteringMaterial ? '' : undefined">
          <!-- 填表期間 session 過期：表單留著（內容不能丟），只在上面補一列重新登入 -->
          <div v-if="sessionExpired && !discussionEnded" class="alert alert-warn mb-5">
            <p class="mt-0 mb-3">{{ t('login_expired_hint') }}</p>
            <UiSignInButtons :callback-url="loginCallbackUrl" />
          </div>
          <UiModerationAppealNotice
            v-if="moderationNotice"
            :appeal-type="moderationNotice.appealType"
            :report-id="moderationNotice.reportId"
            :policy-code="moderationNotice.policyCode"
            :rationale="moderationNotice.rationale"
          />
          <!-- 登出鈕在 AppHeader，這裡只交代「你會以誰的身分投稿」 -->
          <p class="mb-5 border-b border-border pb-3 text-sm text-muted">
            {{ t('contrib_signed_in_as', { name: session?.user.name || session?.user.email || '' }) }}
          </p>
          <div class="form-group">
            <label for="material-source-name">
              <span>{{ t('contrib_label_source') }}</span>
              <span class="label-hint">{{ t('contrib_hint_source') }}</span>
            </label>
            <input id="material-source-name" v-model="sourceName" type="text" required :placeholder="t('contrib_ph_source')" :data-tutorial-highlight="enteringMaterial && !sourceName.trim() ? '' : undefined" />
          </div>
          <div class="form-group">
            <label for="material-source-url">
              <span>{{ t('contrib_label_url') }}</span>
              <span class="label-hint">{{ t('contrib_hint_url') }}</span>
            </label>
            <input
              id="material-source-url"
              v-model="sourceUrl"
              type="url"
              required
              :placeholder="t('contrib_ph_url')"
              :readonly="factCheckLocked"
              :aria-readonly="factCheckLocked"
              :class="{ 'opacity-60': factCheckLocked }"
              :data-tutorial-highlight="enteringMaterial && sourceName.trim() && !sourceUrl.trim() ? '' : undefined"
            />
          </div>
          <div class="form-group">
            <label>
              <span>{{ t('contrib_label_stance') }}</span>
              <span class="label-hint">{{ t('contrib_hint_stance') }}</span>
            </label>
            <UiSelect v-model="stance">
              <option value="unknown">{{ t('contrib_stance_unknown') }}</option>
              <option value="pro">{{ t('contrib_stance_pro') }}</option>
              <option value="con">{{ t('contrib_stance_con') }}</option>
              <option value="neutral">{{ t('contrib_stance_neutral') }}</option>
            </UiSelect>
          </div>
          <div class="form-group" :data-tutorial-highlight="enteringMaterial && sourceName.trim() && sourceUrl.trim() && contentLength < 30 && !factCheckLocked ? '' : undefined">
            <label for="material-content">{{ t('contrib_label_content') }}</label>
            <UiMarkdownEditor
              ref="contentInput"
              v-model="content"
              id="material-content"
              :label="t('contrib_label_content')"
              :rows="12"
              :placeholder="t('contrib_ph_content')"
              :max-chars="MATERIAL_CONTENT_MAX_CHARS"
              :character-count="contentLength"
              :readonly="factCheckLocked"
              :class="{ 'opacity-60': factCheckLocked }"
            />
            <p id="material-content-hint" class="label-hint">{{ t('contrib_hint_content', { limit: MATERIAL_CONTENT_MAX_CHARS }) }}</p>
          </div>
          <div class="form-group">
            <button
              v-if="!factCheckResult"
              type="button"
              class="btn btn-secondary"
              :class="{ 'opacity-50': contentTooLong }"
              :disabled="discussionEnded || factChecking || contentTooLong || missingFields.length > 0"
              :data-tutorial-highlight="enteringMaterial && contentLength >= 30 ? '' : undefined"
              :title="materialDisabledReason"
              :aria-describedby="discussionEnded ? 'contribute-deadline' : contentTooLong ? 'material-content-hint' : undefined"
              @click="checkFact"
            >
              {{ factChecking ? t('contrib_factcheck_checking') : t('contrib_factcheck_button') }}
            </button>
            <p v-if="factCheckError === 'upstream_unavailable'" class="mt-2 mb-0 text-sm text-red">{{ t('contrib_factcheck_upstream_error') }}</p>
            <p v-else-if="factCheckError" class="mt-2 mb-0 text-sm text-red">{{ t('contrib_factcheck_error') }}</p>
            <div v-else-if="factCheckResult" class="alert mt-3" :class="factCheckAllowsPosting(factCheckResult) ? 'alert-info' : 'alert-warn'">
              <p class="mt-0 mb-2 font-medium">{{ t('contrib_factcheck_verdict') }}：{{ factCheckVerdictLabel }}</p>
              <p class="mb-2 text-sm">
                {{ t('contrib_factcheck_scores', { factuality: factCheckResult.factuality ?? '—', confidence: factCheckResult.confidence ?? '—' }) }}
              </p>
              <p v-if="factCheckResult.feedback" class="mb-0 whitespace-pre-line text-sm">{{ factCheckResult.feedback }}</p>
              <p v-if="factCheckReason === 'community_guidelines'" class="mt-2 mb-0 text-sm">{{ t('contrib_factcheck_blocked_community') }}</p>
              <p v-else-if="factCheckReason === 'factuality'" class="mt-2 mb-0 text-sm">{{ t('contrib_factcheck_blocked_factuality') }}</p>
            </div>
          </div>
          <div class="form-group">
            <label class="flex items-start gap-2 font-normal">
              <input v-model="licenseOk" type="checkbox" class="mt-1 w-auto" :data-tutorial-highlight="enteringMaterial && factCheckResult && factCheckAllowsPosting(factCheckResult) && !licenseOk ? '' : undefined" />
              <span>{{ t('contrib_license') }}</span>
            </label>
          </div>
          <div class="form-group">
            <label class="flex items-start gap-2 font-normal">
              <input v-model="tosAgreed" type="checkbox" class="mt-1 w-auto" :data-tutorial-highlight="enteringMaterial && factCheckResult && factCheckAllowsPosting(factCheckResult) && licenseOk && !tosAgreed ? '' : undefined" />
              <span
                >{{ t('tos_agree_prefix') }}<a href="/terms" target="_blank" class="underline">{{ t('tos_terms_link') }}</a
                >{{ t('tos_agree_mid') }}<a href="/privacy" target="_blank" class="underline">{{ t('tos_privacy_link') }}</a
                >{{ t('tos_agree_suffix') }}</span
              >
            </label>
          </div>
          <div v-if="duplicateNameRequiresEmail" class="alert alert-info">
            {{ t('duplicate_name_email_required', { email: session?.user.email || '' }) }}
          </div>
          <div v-else class="form-group">
            <label class="flex items-start gap-2 font-normal">
              <input v-model="showEmail" type="checkbox" class="mt-1 w-auto" />
              <span
                >{{ t('show_email_label', { email: session?.user.email || '' }) }} <span class="text-muted">{{ t('show_email_hint') }}</span></span
              >
            </label>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <button v-if="factCheckResult" type="button" class="btn btn-secondary" :data-tutorial-highlight="enteringMaterial && !factCheckAllowsPosting(factCheckResult) ? '' : undefined" @click="editFactCheckInput">
              {{ t('contrib_factcheck_edit') }}
            </button>
            <button
              type="button"
              class="btn btn-primary"
              :class="{ 'opacity-50': contentTooLong }"
              :data-tutorial-highlight="enteringMaterial && licenseOk && tosAgreed ? '' : undefined"
              :disabled="
                discussionEnded || submitting || contentTooLong || missingFields.length > 0 || !factCheckResult || !factCheckAllowsPosting(factCheckResult) || checkedFactCheckKey !== factCheckKey ||
                (guidedStep === 'prompt' && !tutorialIssueUnavailable)
              "
              :title="materialDisabledReason"
              :aria-describedby="discussionEnded ? 'contribute-deadline' : contentTooLong ? 'material-content-hint' : missingFields.length ? 'material-required-hints' : undefined"
              @click="submitMaterial"
            >
              {{ t('contrib_submit') }}
            </button>
            <a :href="backHref" class="btn btn-secondary">{{ t('cancel') }}</a>
            <div v-if="missingFields.length" id="material-required-hints" class="text-sm text-muted" aria-live="polite">
              <p v-for="message in missingFields" :key="message" class="m-0">{{ message }}</p>
            </div>
          </div>
        </div>

        <div class="card mt-6 bg-gray-50 dark:bg-gray-800">
          <h3 class="mt-0 mb-2 font-medium">{{ t('contrib_tips_title') }}</h3>
          <p class="m-0 whitespace-pre-line text-sm text-muted">{{ t('contrib_tips_body') }}</p>
        </div>
      </div>
    </main>

    <dialog
      id="material-reference-links"
      ref="referenceDialog"
      class="modal m-auto max-h-[90dvh] max-w-[calc(100%-2rem)] border border-vt-border text-left text-vt-fg-1 backdrop:bg-black/50"
      aria-labelledby="material-reference-links-title"
      @click="closeReferenceOnBackdropClick"
    >
      <div class="mb-4 flex items-start justify-between gap-4">
        <h2 id="material-reference-links-title" class="m-0 font-vt-serif text-xl">{{ t('contrib_reference_links') }}</h2>
        <button type="button" class="btn btn-ghost btn-sm shrink-0" :aria-label="t('contrib_reference_close')" @click="closeReferenceDialog">✕</button>
      </div>
      <ul class="m-0 list-disc space-y-3 pl-5">
        <li v-for="link in referenceLinks" :key="link.href">
          <a :href="link.href" target="_blank" rel="noopener noreferrer" class="text-vt-fg-1 underline underline-offset-4 hover:decoration-2">{{ t(link.label) }}</a>
        </li>
      </ul>
    </dialog>

    <AppFooter />
    <UiToast ref="toast" />
  </div>
</template>
