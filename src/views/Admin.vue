<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import AdminFeedbackTab from '../components/admin/AdminFeedbackTab.vue'
import AdminIssuesTab from '../components/admin/AdminIssuesTab.vue'
import AdminMaterialsTab from '../components/admin/AdminMaterialsTab.vue'
import AdminModerationTab from '../components/admin/AdminModerationTab.vue'
import AdminOpinionsTab from '../components/admin/AdminOpinionsTab.vue'
import AdminReportsTab from '../components/admin/AdminReportsTab.vue'
import AppHeader from '../components/layout/AppHeader.vue'
import AppFooter from '../components/layout/AppFooter.vue'
import UiSignInButtons from '../components/ui/UiSignInButtons.vue'
import UiIssueDeadlineInput from '../components/ui/UiIssueDeadlineInput.vue'
import UiToast from '../components/ui/UiToast.vue'
import UiSelect from '../components/ui/UiSelect.vue'
import { useI18n } from '../l10n'
import type { MessageKey } from '../l10n/zh-TW'
import { useAuth } from '../composables/useAuth'
import { useDiscussionToday } from '../composables/useDiscussionToday'
import { postSubmissionWithDuplicateNameCheck } from '../client/submission'
import { isAdminSession } from '../client/auth-session'
import { parseIssueTagsInput } from '../lib/issueTags'
import { discussionDaysLeft } from '../lib/discussionDeadline'
import type { AbuseReport, BriefingWithAuthor, Feedback, IssueListItemWithAuthor, IssueStatus, MaterialWithAuthor, ModerationAppeal, OpinionWithAuthor } from '../db/queries'

type AdminTab = 'issues' | 'materials' | 'opinions' | 'reports' | 'moderation' | 'feedback'

const { t } = useI18n()
const discussionToday = useDiscussionToday()
const toast = ref<{ show: (msg: string) => void } | null>(null)

/**
 * 登入狀態走全站共用的 useAuth（與 AppHeader 共用同一次 /api/me）。'loading' 是 SSR 與
 * hydration 首幀共用的狀態——伺服器端不知道也不該猜登入狀態，兩邊都先畫同一個骨架，
 * 等 onMounted 打 /api/me 才分岔，避免 hydration mismatch。
 *
 * 管理頁多一個 'forbidden'（登入了但角色不足）：從共用的 session 推導出來，
 * 因為只有這一頁在乎角色。
 */
const { authState, session, authFailed, ensureAuthSession, signOutAndReload } = useAuth()
const adminView = computed<'loading' | 'anonymous' | 'forbidden' | 'admin'>(() => {
  if (authState.value === 'loading') return 'loading'
  if (authState.value === 'anonymous' || !session.value) return 'anonymous'
  return isAdminSession(session.value) ? 'admin' : 'forbidden'
})
const isSuperAdmin = computed(() => session.value?.role === 'super-admin')
const duplicateNameRequiresEmail = computed(() => session.value?.hasDuplicateDisplayName === true)
const activeTab = ref<AdminTab>('feedback')
const stats = ref({ issues: 0, materials: 0, opinions: 0, briefings: 0 })
// 管理端讀取完整作者快照；一般讀取者只取得公開投影。
const issues = ref<IssueListItemWithAuthor[]>([])
const materials = ref<MaterialWithAuthor[]>([])
const opinions = ref<OpinionWithAuthor[]>([])
const abuseReports = ref<AbuseReport[]>([])
const moderationAppeals = ref<ModerationAppeal[]>([])
const feedback = ref<Feedback[]>([])
const feedbackLoading = ref(false)
const feedbackError = ref(false)
const feedbackLoaded = ref(false)
const matIssueId = ref<number | ''>('')
const opIssueId = ref<number | ''>('')
const materialSearch = ref('')
const opinionSearch = ref('')

const modalEdit = ref(false)
const modalNew = ref(false)
const modalBriefing = ref(false)
const closureIssue = ref<IssueListItemWithAuthor | null>(null)
const closureReason = ref('')
const closurePending = ref(false)
const closureError = ref('')
const closureDialog = ref<HTMLDialogElement | null>(null)
const closureReasonInput = ref<HTMLTextAreaElement | null>(null)
let closureTrigger: HTMLElement | null = null
let closureDraft: { issueId: number; reason: string } | null = null
const editId = ref<number | null>(null)
const formTitle = ref('')
const formDesc = ref('')
const formTags = ref('')
const formDeadline = ref('')
const newDeadlineInput = ref<InstanceType<typeof UiIssueDeadlineInput> | null>(null)
const creatingIssue = ref(false)
const deadlineIssue = ref<IssueListItemWithAuthor | null>(null)
const deadlineDate = ref('')
const deadlinePending = ref(false)
const deadlineError = ref('')
const deadlineDialog = ref<HTMLDialogElement | null>(null)
const deadlineInput = ref<InstanceType<typeof UiIssueDeadlineInput> | null>(null)
const formStatus = ref<IssueStatus>('collecting')
const formTutorial = ref(false)
const savingIssue = ref(false)
const formTermsAgreed = ref(false)
const formShowEmailConfirmed = ref(false)
const briefConsensus = ref('')
const briefDisputes = ref('')
const briefPositions = ref('')
const briefNarrative = ref('')
const briefingIssueId = ref<number | null>(null)
const briefingAuthor = ref<BriefingWithAuthor | null>(null)

// 管理端請求靠同源 cookie 帶 session，不再有 X-Admin-Token
function authHeaders(): HeadersInit {
  return { 'Content-Type': 'application/json' }
}

function deadlineEnded(issue: IssueListItemWithAuthor): boolean {
  return (discussionDaysLeft(issue.discussion_end_date, discussionToday.value) ?? 0) < 0
}

function confirmIssueMutation(issueId: number | null | undefined, actionMessage?: string): boolean {
  const issue = issues.value.find(item => item.id === issueId)
  if (issue && deadlineEnded(issue)) {
    const warning = t('adm_deadline_ended_confirm')
    return window.confirm(actionMessage ? `${warning}\n\n${actionMessage}` : warning)
  }
  return !actionMessage || window.confirm(actionMessage)
}

onMounted(async () => {
  syncAdminTabFromUrl()
  window.addEventListener('popstate', syncAdminTabFromUrl)
  await ensureAuthSession()
  if (adminView.value === 'admin') {
    await bootstrap()
    await activateTab(activeTab.value)
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('popstate', syncAdminTabFromUrl)
})

async function bootstrap() {
  await Promise.all([loadStats(), loadIssues(), loadAbuseReports(), loadModeration()])
}

async function loadStats() {
  const res = await fetch('/api/admin/stats', { headers: authHeaders() })
  if (res.ok) stats.value = await res.json()
}

async function loadIssues() {
  const res = await fetch('/api/issues')
  if (res.ok) issues.value = await res.json()
  return res.ok
}

async function loadMaterials() {
  if (!matIssueId.value) {
    materials.value = []
    return
  }
  const res = await fetch(`/api/issues/${matIssueId.value}/materials`)
  if (res.ok) materials.value = await res.json()
}

async function loadOpinions() {
  if (!opIssueId.value) {
    opinions.value = []
    return
  }
  const res = await fetch(`/api/issues/${opIssueId.value}/opinions`)
  if (res.ok) opinions.value = await res.json()
}

async function onMatIssueChange() {
  materialSearch.value = ''
  await loadMaterials()
}
async function onOpIssueChange() {
  opinionSearch.value = ''
  await loadOpinions()
}

async function loadAbuseReports() {
  const res = await fetch('/api/admin/abuse-reports', { headers: authHeaders() })
  if (res.ok) abuseReports.value = await res.json()
  return res.ok
}
async function loadModeration() {
  const appealsRes = await fetch('/api/admin/moderation/appeals', { headers: authHeaders() })
  if (appealsRes.ok) moderationAppeals.value = await appealsRes.json()
}

async function loadFeedback() {
  if (feedbackLoading.value) return
  feedbackLoading.value = true
  feedbackError.value = false
  try {
    const res = await fetch('/api/admin/feedback', { headers: authHeaders() })
    if (!res.ok) throw new Error('Failed to load feedback')
    const data = (await res.json()) as unknown
    if (!Array.isArray(data)) throw new Error('Invalid feedback response')
    feedback.value = data as Feedback[]
    feedbackLoaded.value = true
  } catch {
    feedbackError.value = true
  } finally {
    feedbackLoading.value = false
  }
}

type LiveUserEntry = { name: string | null; email: string; role: string | null; banned: boolean; banReason: string | null }
// 現值查詢快取（避免同一個 userId 重複打 API）
const liveUserCache = ref<Record<string, LiveUserEntry | 'loading' | 'not_found'>>({})

async function fetchLiveUser(userId: string) {
  if (liveUserCache.value[userId]) return
  liveUserCache.value = { ...liveUserCache.value, [userId]: 'loading' }
  const res = await fetch(`/api/admin/users/${encodeURIComponent(userId)}`, { headers: authHeaders() })
  if (res.ok) {
    const data = (await res.json()) as LiveUserEntry
    liveUserCache.value = { ...liveUserCache.value, [userId]: data }
  } else {
    liveUserCache.value = { ...liveUserCache.value, [userId]: 'not_found' }
  }
}

async function confirmModerationMutation(reportId: number | null, messages: { confirm: MessageKey; failed: MessageKey }): Promise<boolean> {
  let report = abuseReports.value.find(item => item.id === reportId)
  try {
    // 管理端各清單平行載入；寫入不能把仍未載入的關聯誤當成沒有關聯。
    if (reportId !== null && !report) {
      if (!(await loadAbuseReports())) {
        toast.value?.show(t(messages.failed))
        return false
      }
      report = abuseReports.value.find(item => item.id === reportId)
    }
    const issueId = report?.target_issue_id
    if (issueId != null && !issues.value.some(issue => issue.id === issueId) && !(await loadIssues())) {
      toast.value?.show(t(messages.failed))
      return false
    }
    return confirmIssueMutation(issueId, t(messages.confirm))
  } catch {
    toast.value?.show(t(messages.failed))
    return false
  }
}

async function resolveReport(report: AbuseReport, action: 'false_report' | 'confirmed_abuse' | 'confirmed_broken', banUser = true) {
  const confirmKey =
    action === 'false_report'
      ? banUser
        ? 'adm_rpt_confirm_false'
        : 'adm_rpt_confirm_false_no_ban'
      : action === 'confirmed_abuse'
        ? banUser
          ? 'adm_rpt_confirm_abuse'
          : 'adm_rpt_confirm_abuse_no_ban'
        : 'adm_rpt_confirm_broken'
  if (!(await confirmModerationMutation(report.id, { confirm: confirmKey, failed: 'adm_rpt_toast_fail' }))) return
  const res = await fetch(`/api/admin/abuse-reports/${report.id}/resolve`, {
    method: 'PATCH',
    headers: authHeaders(),
    body: JSON.stringify({ action, banUser }),
  })
  if (res.ok) {
    toast.value?.show(t('adm_rpt_toast_resolved'))
    await loadAbuseReports()
  } else {
    let msg = t('adm_rpt_toast_fail')
    try {
      const data = (await res.json()) as { error?: string }
      if (data.error) msg = data.error
    } catch {
      /* 忽略 */
    }
    toast.value?.show(msg)
  }
}

async function resolveAppeal(appeal: ModerationAppeal, action: 'uphold' | 'overturn') {
  const confirmKey = action === 'uphold' ? 'adm_mod_confirm_uphold' : 'adm_mod_confirm_overturn'
  if (!(await confirmModerationMutation(appeal.abuse_report_id, { confirm: confirmKey, failed: 'adm_mod_toast_fail' }))) return
  const res = await fetch(`/api/admin/moderation/appeals/${appeal.id}/resolve`, {
    method: 'PATCH',
    headers: authHeaders(),
    body: JSON.stringify({ action }),
  })
  if (res.ok) {
    toast.value?.show(t('adm_mod_toast_done'))
    await loadModeration()
  } else {
    let msg = t('adm_mod_toast_fail')
    try {
      const data = (await res.json()) as { error?: string }
      if (data.error) msg = data.error
    } catch {
      /* 忽略 */
    }
    toast.value?.show(msg)
  }
}

function openNew() {
  formTitle.value = ''
  formDesc.value = ''
  formTags.value = ''
  formDeadline.value = ''
  formTermsAgreed.value = false
  formShowEmailConfirmed.value = false
  modalNew.value = true
}

function openEdit(issue: IssueListItemWithAuthor) {
  editId.value = issue.id
  formTitle.value = issue.title ?? ''
  formDesc.value = issue.description ?? ''
  formTags.value = issue.tags.join(', ')
  formStatus.value = issue.status
  formTutorial.value = issue.tutorial === 1
  modalEdit.value = true
}

async function openBriefing(issue: IssueListItemWithAuthor) {
  briefingIssueId.value = issue.id
  const res = await fetch(`/api/issues/${issue.id}/briefing`)
  const b = (res.ok ? await res.json() : null) as BriefingWithAuthor | null
  briefingAuthor.value = b
  briefConsensus.value = b?.consensus ?? ''
  briefDisputes.value = b?.disputes ?? ''
  briefPositions.value = b?.positions ?? ''
  briefNarrative.value = b?.narrative ?? ''
  modalBriefing.value = true
}

async function createIssue() {
  if (creatingIssue.value || newDeadlineInput.value?.invalid) return
  if (!formTitle.value.trim()) {
    toast.value?.show(t('adm_toast_title_required'))
    return
  }
  if (!formTermsAgreed.value) {
    toast.value?.show(t('tos_required_toast'))
    return
  }
  creatingIssue.value = true
  try {
    const res = await postSubmissionWithDuplicateNameCheck(
      '/api/issues',
      {
        title: formTitle.value.trim(),
        description: formDesc.value,
        tags: parseIssueTagsInput(formTags.value),
        show_email: formShowEmailConfirmed.value,
        terms_accepted: formTermsAgreed.value,
        discussion_end_date: formDeadline.value || null,
      },
      () => window.confirm(t('duplicate_name_submission_confirm', { email: session.value?.user.email || '' }))
    )
    if (!res) return
    if (!res.ok) {
      const data = res.status === 400 ? await res.json().catch(() => null) : null
      toast.value?.show(t(data?.error === 'invalid_discussion_end_date' ? 'deadline_date_invalid' : 'idx_toast_create_fail'))
      return
    }
    toast.value?.show(t('adm_toast_create'))
    modalNew.value = false
  } catch {
    toast.value?.show(t('idx_toast_create_fail'))
    return
  } finally {
    creatingIssue.value = false
  }
  await bootstrap()
}

async function saveIssue() {
  if (savingIssue.value) return
  if (!editId.value || !formTitle.value.trim()) {
    toast.value?.show(t('adm_toast_title_required'))
    return
  }
  if (!confirmIssueMutation(editId.value)) return
  const issue = issues.value.find(issue => issue.id === editId.value)
  const tutorialChanged = formTutorial.value !== (issue?.tutorial === 1)
  savingIssue.value = true
  try {
    const res = await fetch(`/api/issues/${editId.value}`, {
      method: 'PUT',
      headers: authHeaders(),
      body: JSON.stringify({
        title: formTitle.value.trim(),
        description: formDesc.value,
        tags: parseIssueTagsInput(formTags.value),
        status: formStatus.value,
        polis_id: issue?.polis_id ?? null,
        tutorial: tutorialChanged ? (formTutorial.value ? 1 : 0) : undefined,
      }),
    })
    if (!res.ok) {
      toast.value?.show(t('adm_toast_save_failed'))
      return
    }
  } catch {
    toast.value?.show(t('adm_toast_save_failed'))
    return
  } finally {
    savingIssue.value = false
  }
  toast.value?.show(t('adm_toast_save'))
  modalEdit.value = false
  await bootstrap()
}

function openDeadline(issue: IssueListItemWithAuthor) {
  deadlineIssue.value = issue
  deadlineDate.value = issue.discussion_end_date ?? ''
  deadlineError.value = ''
  void nextTick(() => deadlineDialog.value?.showModal())
}

function closeDeadline() {
  if (deadlinePending.value) return
  deadlineDialog.value?.close()
  deadlineIssue.value = null
}

async function saveDeadline() {
  const issue = deadlineIssue.value
  const endDate = deadlineDate.value || null
  if (!issue || deadlinePending.value || deadlineInput.value?.invalid || endDate === issue.discussion_end_date) return
  if (!confirmIssueMutation(issue.id)) return
  deadlinePending.value = true
  deadlineError.value = ''
  try {
    const res = await fetch(`/api/issues/${issue.id}/deadline`, {
      method: 'PATCH',
      headers: authHeaders(),
      body: JSON.stringify({ discussion_end_date: endDate }),
    })
    if (!res.ok) {
      const data = res.status === 400 ? await res.json().catch(() => null) : null
      deadlineError.value = t(data?.error === 'invalid_discussion_end_date' ? 'deadline_date_invalid' : 'adm_deadline_save_failed')
      return
    }
    issues.value = issues.value.map(item => (item.id === issue.id ? { ...item, discussion_end_date: endDate } : item))
    deadlinePending.value = false
    closeDeadline()
    toast.value?.show(t('adm_toast_save'))
  } catch {
    deadlineError.value = t('adm_deadline_save_failed')
  } finally {
    deadlinePending.value = false
  }
}

function openClosure(issue: IssueListItemWithAuthor, event: MouseEvent) {
  closureIssue.value = issue
  closureReason.value = closureDraft?.issueId === issue.id ? closureDraft.reason : ''
  closureError.value = ''
  closureTrigger = event.currentTarget as HTMLElement | null
  void nextTick(() => {
    closureDialog.value?.showModal()
    closureReasonInput.value?.focus()
  })
}

function closeClosure() {
  if (closurePending.value) return
  if (closureIssue.value) closureDraft = { issueId: closureIssue.value.id, reason: closureReason.value }
  closureDialog.value?.close()
  closureIssue.value = null
  void nextTick(() => closureTrigger?.focus())
}

function closeClosureOnBackdropClick(event: MouseEvent) {
  const element = closureDialog.value
  if (!element || event.target !== element) return
  const bounds = element.getBoundingClientRect()
  if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) closeClosure()
}

async function saveClosure() {
  if (!closureIssue.value || closurePending.value) return
  const reason = closureReason.value.trim()
  if (!reason || [...reason].length > 1000) {
    closureError.value = t('adm_closure_reason_invalid')
    return
  }
  if (!confirmIssueMutation(closureIssue.value.id)) return
  const closed = closureIssue.value.is_closed !== 1
  closurePending.value = true
  closureError.value = ''
  try {
    const res = await fetch(`/api/issues/${closureIssue.value.id}/closure`, {
      method: 'PATCH',
      headers: authHeaders(),
      body: JSON.stringify({ closed, reason }),
    })
    if (!res.ok) {
      closureError.value = t(res.status === 409 ? 'adm_closure_conflict' : 'adm_closure_failed')
      if (res.status === 409) await loadIssues()
      return
    }
    await loadIssues()
    toast.value?.show(t(closed ? 'adm_closure_closed' : 'adm_closure_reopened'))
    closurePending.value = false
    closeClosure()
    closureDraft = null
  } catch {
    closureError.value = t('adm_closure_failed')
  } finally {
    closurePending.value = false
  }
}

async function deleteIssue(issue: IssueListItemWithAuthor) {
  const msg = t('adm_confirm_delete', { title: issue.title ?? '' })
  if (!confirmIssueMutation(issue.id, msg)) return
  const res = await fetch(`/api/issues/${issue.id}`, {
    method: 'DELETE',
    headers: authHeaders(),
  })
  if (!res.ok) return
  toast.value?.show(t('adm_toast_delete'))
  await bootstrap()
}

async function saveBriefing() {
  const issueId = briefingIssueId.value
  if (!issueId) return
  const body = {
    consensus: briefConsensus.value,
    disputes: briefDisputes.value,
    positions: briefPositions.value,
    narrative: briefNarrative.value,
  }
  const url = `/api/issues/${issueId}/briefing`
  const existing = await fetch(url)
  const has = existing.ok && (await existing.json())
  if (!modalBriefing.value || briefingIssueId.value !== issueId || !confirmIssueMutation(issueId)) return
  let res: Response | null
  if (has) {
    res = await fetch(url, {
      method: 'PUT',
      headers: authHeaders(),
      body: JSON.stringify(body),
    })
  } else {
    res = await postSubmissionWithDuplicateNameCheck(url, { ...body, show_email: false }, () => window.confirm(t('duplicate_name_submission_confirm', { email: session.value?.user.email || '' })))
  }
  if (!res) return
  if (!res.ok) return
  toast.value?.show(t('adm_toast_briefing_save'))
  modalBriefing.value = false
  await loadStats()
}

async function deleteMaterial(material: MaterialWithAuthor) {
  if (!confirmIssueMutation(material.issue_id, t('adm_confirm_mat'))) return
  const res = await fetch(`/api/materials/${material.id}`, {
    method: 'DELETE',
    headers: authHeaders(),
  })
  if (!res.ok) return
  toast.value?.show(t('adm_toast_delete'))
  await loadMaterials()
  await loadStats()
}

async function deleteOpinion(opinion: OpinionWithAuthor) {
  if (!confirmIssueMutation(opinion.issue_id, t('adm_confirm_op'))) return
  const res = await fetch(`/api/opinions/${opinion.id}`, {
    method: 'DELETE',
    headers: authHeaders(),
  })
  if (!res.ok) return
  toast.value?.show(t('adm_toast_delete'))
  await loadOpinions()
  await loadStats()
}

const tabs = computed(() => [
  { id: 'feedback' as const, label: t('feedback_title') },
  { id: 'reports' as const, label: t('adm_tab_reports') },
  { id: 'moderation' as const, label: t('adm_tab_moderation') },
  { id: 'issues' as const, label: t('adm_tab_issues') },
  { id: 'materials' as const, label: t('adm_tab_materials') },
  { id: 'opinions' as const, label: t('adm_tab_opinions') },
])

function parseAdminTab(search: string): AdminTab {
  const tab = new URLSearchParams(search).get('tab')
  return ['issues', 'materials', 'opinions', 'reports', 'moderation', 'feedback'].includes(tab ?? '') ? (tab as AdminTab) : 'feedback'
}

function syncAdminTabFromUrl() {
  const nextTab = parseAdminTab(window.location.search)
  if (activeTab.value === nextTab) return
  activeTab.value = nextTab
  if (adminView.value === 'admin') void activateTab(nextTab)
}

async function activateTab(id: AdminTab) {
  if (id === 'reports' && abuseReports.value.length === 0) await loadAbuseReports()
  if (id === 'moderation' && moderationAppeals.value.length === 0) await loadModeration()
  if (id === 'feedback' && !feedbackLoaded.value && !feedbackError.value) await loadFeedback()
}

async function onTabChange(id: AdminTab) {
  if (activeTab.value === id) return
  activeTab.value = id
  const nextUrl = new URL(window.location.href)
  if (id === 'feedback') nextUrl.searchParams.delete('tab')
  else nextUrl.searchParams.set('tab', id)
  window.history.pushState({}, '', `${nextUrl.pathname}${nextUrl.search}${nextUrl.hash}`)
  await activateTab(id)
}
</script>

<template>
  <div>
    <AppHeader current="admin" />

    <main class="py-9">
      <div class="page-container">
        <!-- 讀取 session 中：SSR 與 hydration 首幀共用這個骨架 -->
        <div v-if="adminView === 'loading'" class="mx-auto max-w-md">
          <div class="card">
            <h1 class="mt-0 mb-2 font-serif text-2xl">{{ t('adm_login_title') }}</h1>
            <p class="m-0 text-muted">{{ t('loading') }}</p>
          </div>
        </div>

        <!-- 未登入 -->
        <div v-else-if="adminView === 'anonymous'" class="mx-auto max-w-md">
          <div class="card">
            <h1 class="mt-0 mb-2 font-serif text-2xl">{{ t('adm_login_title') }}</h1>
            <p class="mb-4 text-muted">{{ t('adm_login_desc') }}</p>
            <UiSignInButtons callback-url="/admin" />
            <p v-if="authFailed" class="mt-3 mb-0 text-sm text-red">{{ t('login_err') }}</p>
            <p class="mt-4 mb-0 text-sm text-muted">{{ t('adm_login_hint') }}</p>
          </div>
        </div>

        <!-- 登入了，但這個帳號沒有管理權限 -->
        <div v-else-if="adminView === 'forbidden'" class="mx-auto max-w-md">
          <div class="card">
            <h1 class="mt-0 mb-2 font-serif text-2xl">{{ t('adm_forbidden_title') }}</h1>
            <p class="mb-4 text-muted">
              {{ t('adm_forbidden_desc', { email: session?.user.email ?? '' }) }}
            </p>
            <div class="flex flex-wrap gap-2">
              <button type="button" class="btn btn-secondary" @click="signOutAndReload">
                {{ t('logout') }}
              </button>
              <a href="/" class="btn btn-ghost">{{ t('adm_back') }}</a>
            </div>
          </div>
        </div>

        <!-- Admin UI -->
        <template v-else>
          <div class="mb-6 flex flex-wrap items-center justify-between gap-3">
            <div>
              <span class="status-badge status-published">{{ t('adm_badge') }}</span>
              <h1 class="mt-2 mb-0 font-serif text-2xl">{{ t('adm_login_title') }}</h1>
            </div>
            <div class="flex flex-wrap items-center gap-2">
              <span v-if="session" class="text-sm text-muted">
                {{ t('signed_in_as', { name: session.user.name || session.user.email }) }}
              </span>
              <a href="/" class="btn btn-secondary btn-sm">{{ t('adm_back') }}</a>
            </div>
          </div>

          <div class="mb-6 grid grid-cols-2 gap-3 md:grid-cols-4">
            <div class="card text-center">
              <div class="text-2xl font-bold text-red">{{ stats.issues }}</div>
              <div class="text-sm text-muted">{{ t('adm_stat_issues') }}</div>
            </div>
            <div class="card text-center">
              <div class="text-2xl font-bold text-teal">{{ stats.materials }}</div>
              <div class="text-sm text-muted">{{ t('adm_stat_materials') }}</div>
            </div>
            <div class="card text-center">
              <div class="text-2xl font-bold text-amber">{{ stats.opinions }}</div>
              <div class="text-sm text-muted">{{ t('adm_stat_opinions') }}</div>
            </div>
            <div class="card text-center">
              <div class="text-2xl font-bold text-ink">{{ stats.briefings }}</div>
              <div class="text-sm text-muted">{{ t('adm_stat_briefings') }}</div>
            </div>
          </div>

          <div class="tabs">
            <button v-for="tab in tabs" :key="tab.id" type="button" class="tab" :class="{ active: activeTab === tab.id }" @click="onTabChange(tab.id)">
              {{ tab.label }}
            </button>
          </div>

          <AdminModerationTab v-show="activeTab === 'moderation'" :moderation-appeals="moderationAppeals" :is-super-admin="isSuperAdmin" @resolve-appeal="resolveAppeal" />
          <AdminIssuesTab
            v-show="activeTab === 'issues'"
            :issues="issues"
            :deadline-ended="deadlineEnded"
            @open-new="openNew"
            @open-edit="openEdit"
            @open-deadline="openDeadline"
            @open-briefing="openBriefing"
            @open-closure="openClosure"
            @delete-issue="deleteIssue"
          />
          <AdminMaterialsTab
            v-show="activeTab === 'materials'"
            v-model:issue-id="matIssueId"
            v-model:search="materialSearch"
            :issues="issues"
            :materials="materials"
            @issue-change="onMatIssueChange"
            @delete-material="deleteMaterial"
          />
          <AdminOpinionsTab
            v-show="activeTab === 'opinions'"
            v-model:issue-id="opIssueId"
            v-model:search="opinionSearch"
            :issues="issues"
            :opinions="opinions"
            @issue-change="onOpIssueChange"
            @delete-opinion="deleteOpinion"
          />
          <AdminReportsTab
            v-show="activeTab === 'reports'"
            :abuse-reports="abuseReports"
            :live-user-cache="liveUserCache"
            :is-super-admin="isSuperAdmin"
            :current-user-id="session?.user?.id"
            @fetch-live-user="fetchLiveUser"
            @resolve-report="resolveReport"
          />
          <AdminFeedbackTab v-show="activeTab === 'feedback'" :feedback="feedback" :feedback-loading="feedbackLoading" :feedback-error="feedbackError" @retry="loadFeedback" />
        </template>
      </div>
    </main>

    <!-- Modals -->
    <dialog
      v-if="closureIssue"
      ref="closureDialog"
      class="modal m-auto max-h-[90dvh] max-w-[calc(100%-2rem)] border border-vt-border text-vt-fg-1 backdrop:bg-black/50"
      aria-labelledby="closure-title"
      @cancel.prevent="closeClosure"
      @click="closeClosureOnBackdropClick"
    >
      <form :aria-busy="closurePending" @submit.prevent="saveClosure">
        <h2 id="closure-title" class="mt-0 mb-4 font-serif text-xl">{{ t(closureIssue.is_closed === 1 ? 'adm_issue_reopen' : 'adm_issue_close') }}</h2>
        <p class="break-words font-medium">{{ closureIssue.title }}</p>
        <p class="text-sm text-muted">{{ t('adm_closure_hint') }}</p>
        <div class="form-group">
          <label for="closure-reason">{{ t('adm_closure_reason') }}</label>
          <textarea id="closure-reason" ref="closureReasonInput" v-model="closureReason" rows="4" required :readonly="closurePending" aria-describedby="closure-reason-hint closure-error" />
          <p id="closure-reason-hint" class="mt-1 text-sm text-muted">{{ t('adm_closure_reason_hint') }}</p>
        </div>
        <p id="closure-error" class="text-sm text-red" role="alert">{{ closureError }}</p>
        <div class="flex flex-wrap gap-2">
          <button type="submit" class="btn btn-primary" :disabled="closurePending">
            {{ t(closurePending ? 'submitting_pending' : closureIssue.is_closed === 1 ? 'adm_issue_reopen' : 'adm_issue_close') }}
          </button>
          <button type="button" class="btn btn-secondary" :disabled="closurePending" @click="closeClosure">{{ t('adm_btn_cancel') }}</button>
        </div>
      </form>
    </dialog>

    <dialog
      v-if="deadlineIssue"
      ref="deadlineDialog"
      class="modal m-auto max-h-[90dvh] max-w-[calc(100%-2rem)] border border-vt-border text-vt-fg-1 backdrop:bg-black/50"
      aria-labelledby="admin-deadline-title"
      @cancel.prevent="closeDeadline"
    >
      <form :aria-busy="deadlinePending" novalidate @submit.prevent="saveDeadline">
        <h2 id="admin-deadline-title" class="mt-0 mb-4 font-serif text-xl">{{ t('adm_deadline_edit') }}</h2>
        <p class="wrap-break-word font-medium">{{ deadlineIssue.title }}</p>
        <UiIssueDeadlineInput id="admin-edit-deadline" ref="deadlineInput" v-model="deadlineDate" :today="discussionToday" :disabled="deadlinePending" />
        <p class="text-sm text-vt-fg-1" role="alert">{{ deadlineError }}</p>
        <div class="flex flex-wrap gap-2">
          <button type="submit" class="btn btn-primary min-h-11" :disabled="deadlinePending || deadlineInput?.invalid || (deadlineDate || null) === deadlineIssue.discussion_end_date">
            {{ t('adm_btn_save') }}
          </button>
          <button type="button" class="btn btn-secondary min-h-11" :disabled="deadlinePending" @click="closeDeadline">{{ t('adm_btn_cancel') }}</button>
        </div>
      </form>
    </dialog>

    <div v-if="modalNew" class="modal-overlay" @click.self="!creatingIssue && (modalNew = false)">
      <div class="modal">
        <h2 class="mt-0 mb-4 font-serif text-xl">{{ t('adm_modal_new_title') }}</h2>
        <div class="form-group">
          <label>{{ t('adm_label_title') }}</label>
          <input v-model="formTitle" type="text" :placeholder="t('adm_new_ph_title')" />
        </div>
        <div class="form-group">
          <label>{{ t('adm_label_desc') }}</label>
          <textarea v-model="formDesc" rows="3" :placeholder="t('adm_new_ph_desc')" />
        </div>
        <div class="form-group">
          <label for="admin-new-tags">{{ t('issue_tags_label') }}</label>
          <input id="admin-new-tags" v-model="formTags" type="text" :placeholder="t('issue_tags_placeholder')" aria-describedby="admin-new-tags-hint" />
          <p id="admin-new-tags-hint" class="mt-1 text-sm text-muted">{{ t('issue_tags_hint') }}</p>
        </div>
        <UiIssueDeadlineInput id="admin-new-deadline" ref="newDeadlineInput" v-model="formDeadline" :today="discussionToday" :disabled="creatingIssue" />
        <div class="form-group">
          <label class="flex items-start gap-2 font-normal">
            <input v-model="formTermsAgreed" type="checkbox" class="mt-1 w-auto" />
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
        <div class="flex gap-2">
          <button type="button" class="btn btn-primary" :disabled="creatingIssue || newDeadlineInput?.invalid" @click="createIssue">{{ t('adm_btn_create') }}</button>
          <button type="button" class="btn btn-secondary" :disabled="creatingIssue" @click="modalNew = false">{{ t('adm_btn_cancel') }}</button>
        </div>
      </div>
    </div>

    <div v-if="modalEdit" class="modal-overlay" @click.self="!savingIssue && (modalEdit = false)">
      <div class="modal">
        <h2 class="mt-0 mb-4 font-serif text-xl">{{ t('adm_modal_edit_title') }}</h2>
        <div class="form-group">
          <label>{{ t('adm_label_title') }}</label>
          <input v-model="formTitle" type="text" :disabled="savingIssue" />
        </div>
        <div class="form-group">
          <label>{{ t('adm_label_desc') }}</label>
          <textarea v-model="formDesc" rows="3" :disabled="savingIssue" />
        </div>
        <div class="form-group">
          <label for="admin-edit-tags">{{ t('issue_tags_label') }}</label>
          <input id="admin-edit-tags" v-model="formTags" type="text" :placeholder="t('issue_tags_placeholder')" aria-describedby="admin-edit-tags-hint" :disabled="savingIssue" />
          <p id="admin-edit-tags-hint" class="mt-1 text-sm text-muted">{{ t('issue_tags_hint') }}</p>
        </div>
        <div class="form-group">
          <label>{{ t('adm_label_status') }}</label>
          <UiSelect v-model="formStatus" :disabled="savingIssue">
            <option value="collecting">{{ t('status_collecting') }}</option>
            <option value="summarizing">{{ t('status_summarizing') }}</option>
            <option value="published">{{ t('status_published') }}</option>
          </UiSelect>
        </div>
        <label class="mb-3 flex min-h-8 items-center gap-2">
          <input v-model="formTutorial" type="checkbox" class="w-auto shrink-0" :disabled="savingIssue" />
          <span>{{ t('adm_label_tutorial') }}</span>
        </label>
        <div class="flex gap-2">
          <button type="button" class="btn btn-primary" :disabled="savingIssue" @click="saveIssue">{{ t('adm_btn_save') }}</button>
          <button type="button" class="btn btn-secondary" :disabled="savingIssue" @click="modalEdit = false">{{ t('adm_btn_cancel') }}</button>
        </div>
      </div>
    </div>

    <div v-if="modalBriefing" class="modal-overlay" @click.self="modalBriefing = false">
      <div class="modal">
        <h2 class="mt-0 mb-4 font-serif text-xl">{{ t('adm_modal_briefing_title') }}</h2>
        <div v-if="briefingAuthor?.author_id" class="mb-4 rounded-lg bg-gray-50 dark:bg-gray-800 p-3 text-sm text-muted">
          <p class="m-0">{{ t('adm_briefing_author') }}{{ briefingAuthor.author_name || t('adm_author_unknown') }}</p>
          <p class="m-0 text-xs">{{ t('adm_author_id') }}{{ briefingAuthor.author_id }}</p>
          <p v-if="briefingAuthor.author_email" class="m-0 text-xs">{{ t('adm_author_email') }}{{ briefingAuthor.author_email }}</p>
        </div>
        <div class="form-group">
          <label>{{ t('adm_label_consensus') }}</label>
          <textarea v-model="briefConsensus" rows="3" />
        </div>
        <div class="form-group">
          <label>{{ t('adm_label_disputes') }}</label>
          <textarea v-model="briefDisputes" rows="3" />
        </div>
        <div class="form-group">
          <label>{{ t('adm_label_positions') }}</label>
          <textarea v-model="briefPositions" rows="3" />
        </div>
        <div class="form-group">
          <label>{{ t('adm_label_narrative') }}</label>
          <textarea v-model="briefNarrative" rows="5" />
        </div>
        <div class="flex gap-2">
          <button type="button" class="btn btn-primary" @click="saveBriefing">{{ t('adm_btn_save') }}</button>
          <button type="button" class="btn btn-secondary" @click="modalBriefing = false">
            {{ t('adm_btn_cancel') }}
          </button>
        </div>
      </div>
    </div>

    <AppFooter />
    <UiToast ref="toast" />
  </div>
</template>
