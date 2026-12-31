<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import AppHeader from '../components/layout/AppHeader.vue'
import AppFooter from '../components/layout/AppFooter.vue'
import AppTutorial from '../components/layout/AppTutorial.vue'
import IssueBooklet from '../components/issue/IssueBooklet.vue'
import UiToast from '../components/ui/UiToast.vue'
import IssueBriefingCarousel from '../components/issue/IssueBriefingCarousel.vue'
import IssueBriefingPrompt from '../components/issue/IssueBriefingPrompt.vue'
import IssueEmbedPage from '../components/issue/IssueEmbedPage.vue'
import IssueMaterials from '../components/issue/IssueMaterials.vue'
import IssueOpinionActions from '../components/issue/IssueOpinionActions.vue'
import IssueOpinionBrowser from '../components/issue/IssueOpinionBrowser.vue'
import IssueOpinionComposer from '../components/issue/IssueOpinionComposer.vue'
import IssueOpinionDeck from '../components/issue/IssueOpinionDeck.vue'
import IssueOpinionList from '../components/issue/IssueOpinionList.vue'
import IssuePageHeading from '../components/issue/IssuePageHeading.vue'
import IssueReportDialog from '../components/issue/IssueReportDialog.vue'
import IssueVolunteerTools from '../components/issue/IssueVolunteerTools.vue'
import { postSubmissionWithDuplicateNameCheck } from '../client/submission'
import { briefingMarkdown, copyTextWhenReady, type BriefingMarkdownField } from '../client/clipboard'
import { useAuth } from '../composables/useAuth'
import { useIssueDiscussionDeadline } from '../composables/useIssueDiscussionDeadline'
import { useSubmitGuard } from '../composables/useSubmitGuard'
import { useTutorial } from '../composables/useTutorial'
import { provideTutorialHighlight, type TutorialTarget } from '../composables/useTutorialHighlight'
import { useViewerRole } from '../composables/useViewerRole'
import type { Briefing, Issue, Material, Opinion, OpinionVoteState } from '../db/queries'
import { formatDate, useI18n } from '../l10n'
import type { EmbedIssueData, EmbedQuery } from '../lib/issueEmbed'
import { bookletBriefingSections } from '../lib/issueBooklet'
import { eligibleTutorialIssue, startTutorial, tutorialStep } from '../lib/tutorial'
import {
  isIssueBackgroundSlide,
  parseIssueBriefingSlide,
  parseIssueCommentAction,
  parseIssueCommentView,
  parseIssueOpinionAnchor,
  parseIssueStep,
  writeIssueBriefingSlide,
  writeIssueCommentAction,
  writeIssueCommentSearch,
  writeIssueCommentView,
  writeIssueOpinionAnchor,
  writeIssueStep,
  type IssueCommentAction,
  type IssueCommentView,
  type IssueStep,
} from '../lib/issueNavigation'

const props = defineProps<{
  issueId: number
  embed?: { readonly data: EmbedIssueData; readonly query: EmbedQuery }
  initialDetail?: {
    issue: Issue
    materials: Material[]
    briefing: Briefing | null
    opinions: Opinion[]
  } | null
  initialStep?: IssueStep | null
  initialBriefingSlide?: number
  initialDiscussionToday?: string
  initialCommentAction?: IssueCommentAction
  initialCommentView?: IssueCommentView
  initialCommentSearch?: string
  opinionSynthesisEnabled?: boolean
}>()

const { t, locale } = useI18n()
const { viewerRole, setViewerRole } = useViewerRole()
const toast = ref<{ show: (msg: string) => void } | null>(null)

const issue = ref<Issue | null>(props.initialDetail?.issue ?? null)
const { discussionToday, discussionEnded, markDiscussionEnded, consumeDiscussionEnded } = useIssueDiscussionDeadline(issue, props.initialDiscussionToday, loadOpinions)
const tutorial = useTutorial()
const currentTutorial = computed(() => {
  const current = tutorial.progress.value
  return !props.embed && current?.issueId === props.issueId ? current : null
})
const tutorialDisplay = computed(() => currentTutorial.value ?? tutorial.completed.value)
const guidedStep = computed(() => currentTutorial.value ? tutorialStep(currentTutorial.value) : undefined)
const tutorialIssueUnavailable = computed(() => {
  const current = currentTutorial.value
  return Boolean(current && issue.value && (discussionEnded.value || !eligibleTutorialIssue(issue.value, current.role, discussionToday.value)))
})
const opinionDisabledReason = computed(() => (discussionEnded.value ? t('deadline_opinion_disabled') : undefined))
const materialDisabledReason = computed(() => (discussionEnded.value ? t('deadline_material_disabled') : undefined))
const briefingDisabledReason = computed(() => (discussionEnded.value ? t('deadline_briefing_disabled') : undefined))
const materials = ref<Material[]>(props.initialDetail?.materials ?? [])
const eligibleMaterialCount = computed(() => materials.value.reduce((count, material) => count + Number(material.abuse_flagged === 0), 0))
const canSummarize = computed(() => eligibleMaterialCount.value >= 2)
const briefing = ref<Briefing | null>(props.initialDetail?.briefing ?? null)
const publicBriefing = computed(() => (issue.value?.abuse_flagged === 0 && briefing.value?.abuse_flagged === 0 ? briefing.value : null))
const canPrintBooklet = computed(() => bookletBriefingSections.every(({ field }) => Boolean(publicBriefing.value?.[field]?.trim())))
const opinions = ref<Array<Opinion & Partial<OpinionVoteState>>>(props.initialDetail?.opinions ?? [])
const opinionSort = ref<'recent' | 'responses'>('recent')
const opinionsLoading = ref(false)
let opinionsRequest = 0
const viewerOpinionsReady = ref(false)
const opinionsError = ref(false)
const loading = ref(!props.initialDetail)
const activeStep = ref<IssueStep | null>(props.initialStep ?? null)
const commentAction = ref<IssueCommentAction>(props.initialCommentAction ?? 'start')
// #221 單頁版型：公開 API 尚未提供新版欄位，先在 dev 以 13 號議題的範例資料呈現；其餘沿用舊版輪播。
// 志願者的操作入口仍在輪播第五張，因此只套用於公民角色。
// 進行中的教學也沿用輪播，避免隱藏步驟所需的頁籤與操作入口。
const IssueOnePage = import.meta.env.DEV ? defineAsyncComponent(() => import('../components/issue/IssueOnePage.vue')) : null
const showOnePage = computed(() => IssueOnePage !== null && props.issueId === 13 && !activeStep.value && !currentTutorial.value && viewerRole.value === 'citizen')
const onePageBrowsing = computed(() => commentAction.value === 'browse' || (discussionEnded.value && commentAction.value !== 'celebrate'))
const selectedCommentView = ref<IssueCommentView>(props.initialCommentView ?? 'card')
const commentView = computed(() => (selectedCommentView.value === 'synthesis' && !props.opinionSynthesisEnabled ? 'card' : selectedCommentView.value))
const opinionBrowser = ref<InstanceType<typeof IssueOpinionBrowser> | null>(null)
const commentSearch = ref(props.initialCommentSearch ?? '')
const lastBriefingSlideIndex = 3
// SSR 固定公民角色；志願者的第五張在 hydration 後才還原。
const carouselIndex = ref(Math.min(props.initialBriefingSlide ?? 0, lastBriefingSlideIndex))
const briefingTabKeys = ['issue_tab_overview', 'issue_tab_consensus', 'issue_tab_disputes', 'issue_tab_positions'] as const
const issueActionsSlide = 4
const issueActionsTab = ref<HTMLButtonElement | null>(null)
const currentNavigationUrl = ref<string | null>(null)
const descriptionMarkdown = computed(() => (issue.value?.abuse_flagged === 3 ? '' : (issue.value?.description?.trim() ?? '')))

watch([currentTutorial, issue, tutorialIssueUnavailable], ([current, currentIssue, unavailable]) => {
  if (!current || !currentIssue || unavailable) return
  if (tutorialStep(current) === 'enter') tutorial.advance(props.issueId, 'enter')
})

watch([activeStep, guidedStep, tutorialIssueUnavailable], ([step, target, unavailable]) => {
  if (!unavailable && step === 'materials' && target === 'library') tutorial.advance(props.issueId, 'library')
})

watch([currentTutorial, materials], ([current, rows]) => {
  if (guidedStep.value === 'submit' && current?.pendingReview && !tutorialIssueUnavailable.value &&
    rows.some(material => material.id === current.pendingReview && material.abuse_flagged === 0)) {
    tutorial.advance(props.issueId, 'submit')
  }
})

const promptText = ref<Record<string, string>>({
  summarize: '',
  narrative: '',
  synthesis: '',
})
const promptVisible = ref<Record<string, boolean>>({
  summarize: false,
  narrative: false,
  synthesis: false,
})
const summaryDraft = ref({ consensus: '', disputes: '', positions: '' })
const narrative = ref('')
const opinionInput = ref('')
const postedOpinionId = ref<number | null>(null)
const postedOpinionHref = computed(() => {
  const id = postedOpinionId.value ?? currentTutorial.value?.opinionId
  return id ? `/issues/${props.issueId}/comment/${id}` : undefined
})
// 意見送出請求進行中，忽略重複點擊。
const { pending: opinionSubmitting, run: runOpinionSubmit } = useSubmitGuard()
const { pending: summarySubmitting, run: runSummarySubmit } = useSubmitGuard()
const opinionTosAgreed = ref(false)
const opinionShowEmail = ref(false)
// 志願者送出說明頁時的 email 公開選項
const volunteerShowEmail = ref(false)
// Step 3 再彙整的獨立輸入 ref（不與 Step 1 的 consensus/disputes/positions 共用）
const synthesisDraft = ref({ consensus: '', disputes: '', positions: '' })
// 再彙整送出成功後顯示「建議重跑 Step 2」提示
const synthesisDone = ref(false)

// 全站共用的登入狀態（與 AppHeader 共用同一次 /api/me）；SSR 期間永遠是 'loading'
const { authState, session, ensureAuthSession } = useAuth()
const duplicateNameRequiresEmail = computed(() => session.value?.hasDuplicateDisplayName === true)
// 送出時才發現 session 過期：意見框留著（別吃掉使用者打的字），只在上方補一列重新登入
const sessionExpired = ref(false)
// 志願者工具同樣需要登入；若操作時 session 過期，保留已填內容並引導重新登入。
const volunteerSessionExpired = ref(false)
type ModerationNotice = { appealType: 'rejected_submission' | 'account_ban'; reportId?: number; policyCode?: string; rationale?: string }
const volunteerModerationNotice = ref<ModerationNotice | null>(null)
const opinionModerationNotice = ref<ModerationNotice | null>(null)

async function postIssueSubmission(path: string, body: Record<string, unknown>): Promise<Response | null> {
  return postSubmissionWithDuplicateNameCheck(path, body, () => !discussionEnded.value && window.confirm(t('duplicate_name_submission_confirm', { email: session.value?.user.email || '' })))
}

async function handleModerationResult(res: Response, source: 'volunteer' | 'opinion'): Promise<boolean> {
  const notice = source === 'volunteer' ? volunteerModerationNotice : opinionModerationNotice
  if (res.status === 403) {
    notice.value = { appealType: 'account_ban' }
    toast.value?.show(t('banned_toast'))
    return true
  }
  if (!res.ok) return false
  const data = (await res.json().catch(() => ({}))) as {
    moderation?: { hidden?: boolean; policy_code?: string; rationale?: string; report_id?: number | null }
  }
  if (!data.moderation?.hidden) {
    notice.value = null
    return false
  }
  notice.value = {
    appealType: 'rejected_submission',
    reportId: data.moderation.report_id ?? undefined,
    policyCode: data.moderation.policy_code,
    rationale: data.moderation.rationale,
  }
  toast.value?.show(t('moderation_hidden_title'))
  return true
}

// 回報濫用 modal 狀態
const reportTarget = ref<{ type: 'material' | 'briefing' | 'opinion'; id: number } | null>(null)
const reportReason = ref<string>('spam')
const reportDesc = ref<string>('')
// 已展開的「折疊中」項目：key = `${type}-${id}`
const expandedFlagged = ref<Set<string>>(new Set())
const expandedOpinions = ref<Set<number>>(new Set())
const pendingOpinionId = ref<number | null>(null)

function toggleOpinion(id: number) {
  const next = new Set(expandedOpinions.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  expandedOpinions.value = next
}

function toggleFlagged(type: string, id: number) {
  const key = `${type}-${id}`
  const next = new Set(expandedFlagged.value)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  expandedFlagged.value = next
}

function openReport(type: 'material' | 'briefing' | 'opinion', id: number) {
  reportTarget.value = { type, id }
  reportReason.value = 'spam'
  reportDesc.value = ''
}

async function submitReport() {
  const target = reportTarget.value
  if (!target) return
  if (authState.value !== 'signed-in') {
    toast.value?.show(t('report_toast_no_login'))
    return
  }
  const body: Record<string, unknown> = {
    reason: reportReason.value,
    description: reportDesc.value.trim() || undefined,
  }
  body[`${target.type}_id`] = target.id
  const res = await fetch('/api/abuse-reports', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  reportTarget.value = null
  if (res.ok) {
    toast.value?.show(t('report_toast_ok'))
    await loadIssue()
  } else {
    toast.value?.show(t('report_toast_fail'))
  }
}

async function submitBrokenLinkReport(materialId: number) {
  if (authState.value !== 'signed-in') {
    toast.value?.show(t('report_toast_no_login'))
    return
  }
  const res = await fetch('/api/abuse-reports', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ material_id: materialId, reason: 'broken_link' }),
  })
  if (res.ok) {
    toast.value?.show(t('report_broken_toast_ok'))
    await loadIssue()
  } else {
    toast.value?.show(t('report_toast_fail'))
  }
}

const dragThresholdReached = ref(false)
let carouselDragEndListening = false
let carouselDragEndFrame: number | null = null

function clearCarouselDragEndListeners() {
  if (!carouselDragEndListening || typeof document === 'undefined') return
  document.removeEventListener('touchend', finishCarouselDrag)
  carouselDragEndListening = false
}

function finishCarouselDrag() {
  clearCarouselDragEndListeners()
  if (typeof window === 'undefined') return

  // 等拖曳結束事件處理完再切換版面，避免 carousel 在事件中途卸載
  carouselDragEndFrame = window.requestAnimationFrame(() => {
    carouselDragEndFrame = null
    const shouldEnterComments = dragThresholdReached.value && viewerRole.value === 'citizen' && !activeStep.value && carouselIndex.value === lastBriefingSlideIndex
    dragThresholdReached.value = false
    if (shouldEnterComments) setIssueStep('comments')
  })
}

function listenForCarouselDragEnd() {
  if (carouselDragEndListening || typeof document === 'undefined') return
  carouselDragEndListening = true
  document.addEventListener('touchend', finishCarouselDrag, { passive: true })
}

function updateNavigationUrl(url: string, replace = false) {
  if (typeof window === 'undefined') return
  window.history[replace ? 'replaceState' : 'pushState']({}, '', url)
  currentNavigationUrl.value = `${window.location.pathname}${window.location.search}${window.location.hash}`
}

function setIssueStep(step: IssueStep | null, replace = false) {
  const enteringComments = step === 'comments' && activeStep.value !== 'comments'
  activeStep.value = step
  if (!step) dragThresholdReached.value = false
  if (step !== 'comments' || enteringComments) {
    commentAction.value = 'start'
    commentSearch.value = ''
  }
  if (typeof window === 'undefined') return
  let nextUrl = writeIssueStep(window.location.href, step)
  if (step !== 'comments' || enteringComments) {
    nextUrl = writeIssueCommentAction(nextUrl, 'start')
    nextUrl = writeIssueCommentSearch(nextUrl, '')
  }
  if (!step) nextUrl = writeIssueBriefingSlide(nextUrl, carouselIndex.value)
  updateNavigationUrl(nextUrl, replace)
}

function selectBriefingSlide(index: number) {
  carouselIndex.value = index
  setIssueStep(null)
  completeTutorialBackground(index)
}

function completeTutorialBackground(index: number) {
  if (isIssueBackgroundSlide(index) && !tutorialIssueUnavailable.value) tutorial.advance(props.issueId, 'background')
}

async function returnToIssueActions() {
  if (viewerRole.value !== 'volunteer') setViewerRole('volunteer')
  selectBriefingSlide(issueActionsSlide)
  await nextTick()
  issueActionsTab.value?.focus()
}

async function openIssueBooklet() {
  if (!canPrintBooklet.value) return
  setIssueStep('booklet')
  await nextTick()
  document.getElementById('issue-booklet-heading')?.focus()
}

function setIssueCommentAction(action: IssueCommentAction, replace = false) {
  if (discussionEnded.value && (action === 'commit' || action === 'ai_help')) return
  commentAction.value = action
  if (typeof window === 'undefined') return
  const nextUrl = writeIssueCommentAction(window.location.href, action)
  updateNavigationUrl(nextUrl, replace)
}

function setIssueCommentView(view: IssueCommentView) {
  if (view === 'synthesis' && !props.opinionSynthesisEnabled) return
  selectedCommentView.value = view
  if (typeof window === 'undefined') return
  updateNavigationUrl(writeIssueCommentView(window.location.href, view))
}

async function voteFromSynthesis() {
  if (discussionEnded.value) return
  setIssueCommentView('card')
  await nextTick()
  opinionBrowser.value?.focusCardToggle()
}

function openAllOpinions() {
  setIssueStep('comments')
  setIssueCommentAction('browse', true)
  selectedCommentView.value = 'list'
  updateNavigationUrl(writeIssueCommentView(window.location.href, 'list'), true)
}

function syncCommentSearch() {
  if (typeof window !== 'undefined') updateNavigationUrl(writeIssueCommentSearch(window.location.href, commentSearch.value), true)
}

function rememberOpinionPosition(id: number) {
  if (typeof window === 'undefined') return
  updateNavigationUrl(writeIssueOpinionAnchor(writeIssueCommentView(window.location.href, commentView.value), id), true)
}

async function restoreOpinionPosition() {
  const id = pendingOpinionId.value
  if (id === null || loading.value || opinionsLoading.value || authState.value === 'loading' || activeStep.value !== 'comments' || commentAction.value !== 'browse' || commentView.value !== 'list')
    return
  const opinion = opinions.value.find(row => row.id === id)
  if (!opinion) {
    pendingOpinionId.value = null
    return
  }
  if (opinion.abuse_flagged !== 2 && opinion.abuse_flagged !== 3) {
    expandedOpinions.value.add(id)
    if (opinion.abuse_flagged === 1) expandedFlagged.value.add(`opinion-${id}`)
  }
  await nextTick()
  if (typeof window === 'undefined' || pendingOpinionId.value !== id || opinionsLoading.value || activeStep.value !== 'comments' || commentAction.value !== 'browse') return
  const target = document.getElementById(`opinion-vote-${id}`) ?? document.getElementById(`opinion-${id}`)
  target?.scrollIntoView({ block: 'center', behavior: 'auto' })
  pendingOpinionId.value = null
}

const loginCallbackUrl = computed(() => {
  if (currentNavigationUrl.value) return currentNavigationUrl.value
  let callback = writeIssueBriefingSlide(`/issues/${props.issueId}`, props.initialBriefingSlide ?? 0)
  if (props.initialStep) callback = writeIssueStep(callback, props.initialStep)
  if (props.initialStep === 'comments') {
    callback = writeIssueCommentAction(callback, props.initialCommentAction ?? 'start')
    callback = writeIssueCommentSearch(callback, props.initialCommentSearch ?? '')
    if (commentView.value !== 'synthesis' || props.initialCommentAction === 'browse') callback = writeIssueCommentView(callback, commentView.value)
  }
  return callback
})

function handleCarouselDrag({ deltaX, deltaY }: { deltaX: number; deltaY: number }) {
  if (viewerRole.value !== 'citizen' || activeStep.value) return
  if (Math.abs(deltaX) <= Math.abs(deltaY)) {
    dragThresholdReached.value = false
    return
  }
  if (carouselIndex.value < lastBriefingSlideIndex) {
    dragThresholdReached.value = false
    return
  }
  dragThresholdReached.value = deltaX < -80
  if (dragThresholdReached.value) listenForCarouselDragEnd()
}

function handlePopState() {
  const search = window.location.search
  currentNavigationUrl.value = `${window.location.pathname}${window.location.search}${window.location.hash}`
  const nextStep = parseIssueStep(search)
  activeStep.value = nextStep
  commentAction.value = parseIssueCommentAction(search)
  selectedCommentView.value = parseIssueCommentView(search, props.opinionSynthesisEnabled === true)
  commentSearch.value = new URLSearchParams(search).get('search') ?? ''
  pendingOpinionId.value = nextStep === 'comments' && commentAction.value === 'browse' ? parseIssueOpinionAnchor(window.location.hash) : null
  // 舊登入 callback 的錨點沒有 view，繼續回到原列表中的同一則。
  if (pendingOpinionId.value !== null && !new URLSearchParams(search).has('view')) selectedCommentView.value = 'list'
  if (!nextStep) dragThresholdReached.value = false
  carouselIndex.value = Math.min(parseIssueBriefingSlide(search), viewerRole.value === 'volunteer' ? issueActionsSlide : lastBriefingSlideIndex)
}

async function loadIssue() {
  loading.value = true
  try {
    const res = await fetch(`/api/issues/${props.issueId}`)
    if (!res.ok) {
      toast.value?.show(t('vol_toast_load_fail'))
      return
    }
    const data = (await res.json()) as {
      issue: Issue
      materials?: Material[]
      briefing?: Briefing | null
      opinions?: Opinion[]
    }
    issue.value = data.issue
    materials.value = data.materials ?? []
    briefing.value = data.briefing ?? null
    opinions.value = data.opinions ?? []
  } finally {
    loading.value = false
  }
  await loadOpinions()
}

async function loadOpinions(sort: 'recent' | 'responses' = opinionSort.value) {
  const request = ++opinionsRequest
  opinionsLoading.value = true
  opinionsError.value = false
  try {
    const res = await fetch(`/api/issues/${props.issueId}/opinions?sort=${sort}`)
    if (!res.ok) throw new Error('Unable to load opinions')
    const rows = (await res.json()) as Opinion[]
    if (request !== opinionsRequest) return false
    opinions.value = rows
    viewerOpinionsReady.value = true
    const pendingId = currentTutorial.value?.pendingReview
    if (guidedStep.value === 'post' && pendingId && !tutorialIssueUnavailable.value && rows.some(opinion => opinion.id === pendingId && opinion.abuse_flagged === 0)) {
      postedOpinionId.value = pendingId
      tutorial.advance(props.issueId, 'post', pendingId)
      setIssueStep('comments', true)
      setIssueCommentAction('celebrate', true)
    }
    return true
  } catch {
    if (request === opinionsRequest) opinionsError.value = true
    return false
  } finally {
    if (request === opinionsRequest) opinionsLoading.value = false
  }
}

function updateOpinionVote(id: number, state: OpinionVoteState) {
  opinions.value = opinions.value.map(opinion => (opinion.id === id ? { ...opinion, ...state } : opinion))
  if (!tutorialIssueUnavailable.value && state.my_vote != null && !state.is_author) tutorial.advance(props.issueId, 'vote')
}

async function refreshViewerOpinions() {
  await ensureAuthSession()
  await loadOpinions()
}

onMounted(() => {
  if (props.embed) return
  void nextTick(handlePopState)
  if (!props.initialDetail) void loadIssue()
  window.addEventListener('popstate', handlePopState)
  void refreshViewerOpinions()
})

onBeforeUnmount(() => {
  if (props.embed) return
  window.removeEventListener('popstate', handlePopState)
  clearCarouselDragEndListeners()
  if (carouselDragEndFrame !== null) window.cancelAnimationFrame(carouselDragEndFrame)
})

watch(activeStep, () => {
  if (typeof window !== 'undefined') window.scrollTo({ top: 0, left: 0, behavior: 'auto' })
})

watch(commentAction, () => {
  // 單頁版型的意見欄在閱讀途中切換，不能把讀者帶回頁首。
  if (showOnePage.value) return
  if (typeof window !== 'undefined') window.scrollTo({ top: 0, left: 0, behavior: 'auto' })
})

watch(
  () => [pendingOpinionId.value, opinions.value, loading.value, opinionsLoading.value, authState.value, activeStep.value, commentAction.value, commentView.value] as const,
  () => void restoreOpinionPosition(),
  { flush: 'post' }
)

watch(carouselIndex, index => {
  if (typeof window === 'undefined' || activeStep.value) return
  const current = parseIssueBriefingSlide(window.location.search)
  if (current === index || (current === issueActionsSlide && viewerRole.value === 'citizen' && index === lastBriefingSlideIndex)) return
  // 單頁版型捲動時只更新目前網址，不逐節新增瀏覽紀錄；登入後可回到同一節。
  if (showOnePage.value) {
    const url = new URL(window.location.href)
    if (url.hash.startsWith('#one-page-')) url.hash = ''
    updateNavigationUrl(writeIssueBriefingSlide(url.href, index), true)
    return
  }
  updateNavigationUrl(writeIssueBriefingSlide(window.location.href, index))
})

function changeBriefingSlide(index: number) {
  if (index === carouselIndex.value) return
  carouselIndex.value = index
  completeTutorialBackground(index)
}

watch(viewerRole, role => {
  dragThresholdReached.value = false
  if (role === 'citizen' && carouselIndex.value > lastBriefingSlideIndex) {
    carouselIndex.value = lastBriefingSlideIndex
  }
  if (role === 'volunteer') {
    void nextTick(() => {
      if (typeof window !== 'undefined' && viewerRole.value === 'volunteer' && !activeStep.value && parseIssueBriefingSlide(window.location.search) === issueActionsSlide) {
        carouselIndex.value = issueActionsSlide
      }
    })
  }
})

function requireSummaryMaterials(): boolean {
  if (canSummarize.value) return true
  toast.value?.show(t('vol_min_materials', { count: eligibleMaterialCount.value }))
  return false
}

async function handleMaterialMinimum(res: Response, notify = true): Promise<boolean> {
  if (res.status !== 422) return false
  const data = (await res
    .clone()
    .json()
    .catch(() => null)) as { error?: string; count?: number } | null
  if (data?.error !== 'insufficient_materials') return false
  if (notify) toast.value?.show(t('vol_min_materials', { count: data.count ?? eligibleMaterialCount.value }))
  return true
}

async function loadPrompt(type: 'summarize' | 'narrative' | 'synthesis', notifyError = true): Promise<string | null> {
  if (type !== 'narrative' && !requireSummaryMaterials()) return null
  const res = await fetch(`/api/issues/${props.issueId}/prompt?type=${type}`)
  if (res.status === 401) {
    volunteerSessionExpired.value = true
    if (notifyError) toast.value?.show(t('login_expired_toast'))
    return null
  }
  if (await handleMaterialMinimum(res, notifyError)) return null
  if (!res.ok) {
    const e = await res.json().catch(() => ({}))
    if (notifyError) toast.value?.show((e as { error?: string }).error || t('vol_toast_load_fail'))
    return null
  }
  const data = (await res.json()) as { prompt: string }
  promptText.value[type] = data.prompt
  promptVisible.value[type] = true
  return data.prompt
}

async function copyPrompt(type: string) {
  if ((type === 'summarize' || type === 'synthesis') && !requireSummaryMaterials()) return
  const text = promptText.value[type]
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
    toast.value?.show(t('vol_toast_copied'))
  } catch {
    toast.value?.show(t('vol_toast_load_fail'))
  }
}

async function copyMaterialCollectionPrompt() {
  const current = issue.value
  if (!current?.title || current.abuse_flagged >= 2) return
  const prompt = t('mat_collection_prompt', {
    title: current.title,
    description: current.description?.trim() || t('mat_collection_no_description'),
  })
  try {
    await navigator.clipboard.writeText(prompt)
    toast.value?.show(t('vol_toast_copied'))
  } catch {
    toast.value?.show(t('mat_collection_copy_failed'))
  }
}

async function copyRssUrl() {
  const url = `${window.location.origin}/issues/${props.issueId}/rss.xml`
  try {
    await navigator.clipboard.writeText(url)
    toast.value?.show(t('rss_copy_ok'))
  } catch {
    toast.value?.show(t('rss_copy_fail', { url }))
  }
}

async function postVolunteerBriefing(body: Record<string, string>): Promise<Response | null> {
  if (discussionEnded.value) return null
  const submittedEndDate = issue.value?.discussion_end_date
  const res = await postIssueSubmission(`/api/issues/${props.issueId}/briefing`, { ...body, show_email: volunteerShowEmail.value })
  if (!res) return null
  if (await consumeDiscussionEnded(res, submittedEndDate)) {
    toast.value?.show(t('deadline_briefing_disabled'))
    return null
  }
  if (res.status === 401) {
    volunteerSessionExpired.value = true
    toast.value?.show(t('login_expired_toast'))
    return null
  }
  return res
}

async function submitSummarize(copyNarrative = false) {
  if (discussionEnded.value || !requireSummaryMaterials()) return
  await runSummarySubmit(async () => {
    const body = {
      consensus: summaryDraft.value.consensus.trim(),
      disputes: summaryDraft.value.disputes.trim(),
      positions: summaryDraft.value.positions.trim(),
    }
    if (!body.consensus && !body.disputes && !body.positions) {
      toast.value?.show(t('vol_toast_fill_one'))
      return
    }
    let saved = false
    const preparePrompt = async (): Promise<string | null> => {
      try {
        const res = await postVolunteerBriefing(body)
        if (!res) return null
        if (await handleMaterialMinimum(res)) return null
        if (await handleModerationResult(res, 'volunteer')) return null
        if (!res.ok) {
          toast.value?.show(t('vol_toast_save_fail'))
          return null
        }
        saved = true
        return copyNarrative ? await loadPrompt('narrative', false) : null
      } catch {
        if (!saved) toast.value?.show(t('vol_toast_save_fail'))
        return null
      }
    }
    // ClipboardItem 在點擊的同一個 call stack 建立，內容等儲存與取得 prompt 後才寫入。
    const prompt = preparePrompt()
    const copying = copyNarrative ? copyTextWhenReady(prompt) : null
    const text = await prompt
    const copied = copying ? await copying : false
    if (!saved) return
    const message = !copyNarrative ? t('vol_toast_summarize_ok') : !text ? t('vol_toast_summarize_prompt_fail') : copied ? t('vol_toast_summarize_copied') : t('vol_toast_summarize_copy_fail')
    try {
      await loadIssue()
      toast.value?.show(message)
    } catch {
      toast.value?.show(`${message} ${t('vol_toast_load_fail')}`)
    }
  })
}

async function submitSynthesis() {
  if (discussionEnded.value || !requireSummaryMaterials()) return
  const body = {
    consensus: synthesisDraft.value.consensus.trim(),
    disputes: synthesisDraft.value.disputes.trim(),
    positions: synthesisDraft.value.positions.trim(),
  }
  if (!body.consensus && !body.disputes && !body.positions) {
    toast.value?.show(t('vol_toast_fill_one'))
    return
  }
  const res = await postVolunteerBriefing(body)
  if (!res) return
  if (await handleMaterialMinimum(res)) return
  if (await handleModerationResult(res, 'volunteer')) return
  if (res.ok) {
    toast.value?.show(t('vol_toast_synthesis_ok'))
    synthesisDone.value = true
    await loadIssue()
  } else toast.value?.show(t('vol_toast_save_fail'))
}

async function submitNarrative() {
  if (discussionEnded.value) return
  const text = narrative.value.trim()
  if (!text) {
    toast.value?.show(t('vol_toast_no_content'))
    return
  }
  if (typeof window !== 'undefined' && !window.confirm(t('vol_confirm_submit_narrative'))) return
  const res = await postVolunteerBriefing({ narrative: text })
  if (!res) return
  if (await handleModerationResult(res, 'volunteer')) return
  if (res.ok) {
    narrative.value = ''
    toast.value?.show(t('vol_toast_narrative_ok'))
    await loadIssue()
    setIssueStep(null)
  } else toast.value?.show(t('vol_toast_save_fail'))
}

function buildOpinionMd(): string {
  const b = briefing.value
  const iss = issue.value
  const briefingText = b
    ? `## ${t('op_md_consensus')}\n${b.consensus}\n\n## ${t('op_md_disputes')}\n${b.disputes}\n\n## ${t('op_md_positions')}\n${b.positions}\n\n## ${t('op_md_overview')}\n${b.narrative}`
    : t('op_md_unpublished')

  return t('op_md_document', {
    title: iss?.title || t('op_md_default_title'),
    briefing: briefingText,
    date: formatDate(new Date().toISOString(), locale.value),
  })
}

function downloadOpinionMd() {
  if (discussionEnded.value) return
  const md = buildOpinionMd()

  const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' })
  const a = document.createElement('a')
  const objectUrl = URL.createObjectURL(blob)
  a.href = objectUrl
  a.download = `OPINION_${props.issueId}.md`
  a.click()
  URL.revokeObjectURL(objectUrl)
  toast.value?.show(t('op_toast_download_ok'))
}

async function copyBriefingMarkdown(field: BriefingMarkdownField) {
  if (!briefing.value) return
  try {
    await navigator.clipboard.writeText(briefingMarkdown(briefing.value, field))
    toast.value?.show(t('brief_copy_md_ok'))
  } catch {
    toast.value?.show(t('brief_copy_md_fail'))
  }
}

async function copyOpinionMd() {
  if (discussionEnded.value) return
  try {
    await navigator.clipboard.writeText(buildOpinionMd())
    if (!tutorialIssueUnavailable.value) tutorial.markOpinionPromptCopied(props.issueId)
    toast.value?.show(t('op_toast_copy_ok'))
  } catch {
    toast.value?.show(t('op_toast_copy_fail'))
  }
}

async function submitOpinion() {
  if (discussionEnded.value) return
  if (guidedStep.value === 'post' && !currentTutorial.value?.copiedOpinionPrompt && !tutorialIssueUnavailable.value) return
  const discussionEndDate = issue.value?.discussion_end_date
  const summary = opinionInput.value.trim()
  if (!summary) {
    toast.value?.show(t('op_toast_required'))
    return
  }
  if (summary.length < 20) {
    toast.value?.show(t('op_toast_too_short'))
    return
  }
  if (!opinionTosAgreed.value) {
    toast.value?.show(t('tos_required_toast'))
    return
  }
  const res = await postIssueSubmission(`/api/issues/${props.issueId}/opinions`, {
    summary,
    show_email: opinionShowEmail.value,
    terms_accepted: opinionTosAgreed.value,
  })
  if (!res) return
  if (await consumeDiscussionEnded(res, discussionEndDate)) {
    toast.value?.show(t('deadline_opinion_disabled'))
    return
  }
  // session 可能在打字期間過期——守門在伺服器端，前端接住 401 但保留已寫的意見
  if (res.status === 401) {
    sessionExpired.value = true
    toast.value?.show(t('login_expired_toast'))
    return
  }
  const submitted = res.ok
    ? (await res.clone().json().catch(() => null)) as { id?: number; moderation?: { hidden?: boolean } } | null
    : null
  if (await handleModerationResult(res, 'opinion')) {
    if (submitted?.moderation?.hidden) tutorial.markReview(props.issueId, 'post', submitted.id)
    return
  }
  if (res.ok) {
    if (typeof submitted?.id === 'number' && Number.isSafeInteger(submitted.id) && submitted.id > 0) postedOpinionId.value = submitted.id
    if (!tutorialIssueUnavailable.value) tutorial.advance(props.issueId, 'post', submitted?.id)
    toast.value?.show(t('op_toast_submit_ok'))
    opinionInput.value = ''
    opinionTosAgreed.value = false
    opinionShowEmail.value = false
    await loadIssue()
    setIssueCommentAction('celebrate')
  } else toast.value?.show(t('op_toast_submit_fail'))
}

function finishTutorialSynthesis() {
  if (activeStep.value === 'comments' && commentAction.value === 'browse' && commentView.value === 'synthesis' && !tutorialIssueUnavailable.value) {
    tutorial.advance(props.issueId, 'synthesis')
  }
}

function switchTutorialIssue() {
  if (!currentTutorial.value) return
  tutorial.save(startTutorial(currentTutorial.value.role))
  window.location.assign('/')
}

const tutorialTarget = computed<TutorialTarget | undefined>(() => {
  if (tutorialIssueUnavailable.value || currentTutorial.value?.pendingReview) return
  const inOpinions = activeStep.value === 'comments'
  switch (guidedStep.value) {
    case 'background': return 'background'
    case 'vote':
      if (!inOpinions) return 'opinions'
      if (commentAction.value !== 'browse') return 'browse'
      return commentView.value === 'card' ? 'vote' : 'vote-card'
    case 'post':
      if (!inOpinions) return 'opinions'
      if (commentAction.value === 'browse') return 'overview'
      if (commentAction.value !== 'ai_help') return 'ai-help'
      if (!currentTutorial.value?.copiedOpinionPrompt) return 'copy-opinion'
      if (authState.value === 'anonymous' || sessionExpired.value) return 'login'
      if (opinionInput.value.trim().length < 20) return 'opinion-editor'
      return opinionTosAgreed.value ? 'post-opinion' : 'opinion-terms'
    case 'share':
      if (!inOpinions) return 'opinions'
      if (commentAction.value === 'celebrate') return 'share-created'
      return commentAction.value === 'browse' ? 'share-list' : 'browse'
    case 'synthesis':
      if (!props.opinionSynthesisEnabled) return
      if (!inOpinions) return 'opinions'
      if (commentAction.value !== 'browse') return 'browse'
      return 'synthesis'
    case 'library':
      return viewerRole.value === 'volunteer' ? 'library' : 'volunteer-role'
    case 'contribute':
    case 'prompt':
    case 'submit':
      return activeStep.value === 'materials' ? 'contribute' : viewerRole.value === 'volunteer' ? 'library' : 'volunteer-role'
    case 'citizen': return 'citizen-role'
  }
})
const highlight = provideTutorialHighlight(() => tutorialTarget.value)
</script>

<template>
  <IssueEmbedPage v-if="embed" :issue-id="issueId" :embed="embed" />
  <div v-else :class="{ 'issue-carousel-page': !activeStep && !showOnePage, 'issue-booklet-page': activeStep === 'booklet' }">
    <AppHeader
      current="issue"
      :callback-url="loginCallbackUrl"
      @select-role="$event === 'citizen' && !tutorialIssueUnavailable && tutorial.handoffToCitizen(issueId)"
    />

    <div v-if="tutorialDisplay" class="page-container">
      <AppTutorial
        :progress="tutorialDisplay"
        :notice="tutorialIssueUnavailable ? 'tutorial_no_issue' : guidedStep === 'synthesis' ? 'tutorial_synthesis_wait' : undefined"
        :can-switch-issue="!!currentTutorial"
        :hide-arrow="tutorialTarget === 'vote'"
        @set-minimized="tutorial.setMinimized"
        @exit="tutorial.save(null)"
        @switch-issue="switchTutorialIssue"
      />
    </div>

    <IssueBooklet
      v-if="activeStep === 'booklet' && issue"
      :issue="issue"
      :briefing="publicBriefing"
      :can-print="canPrintBooklet"
      :report-enabled="opinionSynthesisEnabled"
      @back="returnToIssueActions"
    />
    <main v-else class="py-2" :class="{ 'issue-main-carousel': !activeStep && !showOnePage }">
      <div class="page-container" :class="{ 'issue-container-carousel': !activeStep && !showOnePage }">
        <div v-if="loading && !issue" class="empty">
          <div class="empty-icon">⏳</div>
          {{ t('loading') }}
        </div>

        <template v-else-if="issue">
          <IssuePageHeading
            :issue-id="issueId"
            :issue="issue"
            :material-count="materials.length"
            :active-step="activeStep"
            :discussion-today="discussionToday"
            :discussion-ended="discussionEnded"
            :one-page="showOnePage"
            @copy-rss-url="copyRssUrl"
          >
            <template #briefing-action>
              <IssueBriefingPrompt v-if="!activeStep && publicBriefing?.narrative?.trim()" :issue="issue" :materials="materials" :briefing="publicBriefing" />
            </template>
          </IssuePageHeading>

          <nav
            v-if="!showOnePage"
            class="issue-briefing-tabs"
            :class="{ 'issue-briefing-tabs-guided': tutorialTarget === 'background' || (!activeStep && guidedStep === 'vote' && tutorialTarget === 'opinions') }"
            :aria-label="t('issue_tabs_aria')"
          >
            <button
              v-for="(key, index) in briefingTabKeys"
              :key="key"
              type="button"
              class="issue-briefing-tab"
              :aria-current="!activeStep && carouselIndex === index ? 'page' : undefined"
              :data-tutorial-highlight="index === 0 ? highlight('overview') : isIssueBackgroundSlide(index) ? highlight('background') : undefined"
              @click="selectBriefingSlide(index)"
            >
              {{ t(key) }}
            </button>
            <button
              v-if="viewerRole === 'volunteer'"
              ref="issueActionsTab"
              type="button"
              class="issue-briefing-tab"
              :aria-current="!activeStep && carouselIndex === issueActionsSlide ? 'page' : undefined"
              :data-tutorial-highlight="activeStep || carouselIndex !== issueActionsSlide ? highlight('library') : undefined"
              @click="selectBriefingSlide(issueActionsSlide)"
            >
              {{ t('issue_tab_actions') }}
            </button>
            <button type="button" class="issue-briefing-tab" :aria-current="activeStep === 'comments' ? 'page' : undefined" :data-tutorial-highlight="highlight('opinions')" @click="setIssueStep('comments')">
              {{ t('issue_tab_opinions') }}
            </button>
          </nav>

          <component :is="IssueOnePage" v-if="showOnePage" :issue-id="issueId" :section="carouselIndex" @section-change="carouselIndex = $event">
            <div class="mb-4 flex flex-wrap gap-2">
              <button
                type="button"
                class="opinion-view-toggle btn btn-secondary btn-sm min-h-11"
                :aria-pressed="!onePageBrowsing"
                :disabled="discussionEnded"
                :title="opinionDisabledReason"
                @click="setIssueCommentAction('commit')"
              >
                {{ t('op_start_commit') }}
              </button>
              <button type="button" class="opinion-view-toggle btn btn-secondary btn-sm min-h-11" :aria-pressed="onePageBrowsing" @click="setIssueCommentAction('browse')">
                {{ t('op_start_browse', { count: opinions.length }) }}
              </button>
            </div>
            <template v-if="onePageBrowsing">
              <IssueOpinionDeck
                :opinions="opinions"
                :ready="viewerOpinionsReady && !opinionsLoading"
                :error="opinionsError"
                :callback-url="loginCallbackUrl"
                :initial-opinion-id="pendingOpinionId"
                :discussion-ended="discussionEnded"
                :discussion-end-date="issue.discussion_end_date"
                @update="updateOpinionVote"
                @compose="setIssueCommentAction('commit')"
                @retry="loadOpinions()"
                @sign-in-required="rememberOpinionPosition"
                @discussion-ended="markDiscussionEnded"
              />
              <button type="button" class="btn btn-ghost btn-sm mt-3" @click="openAllOpinions">{{ t('one_page_all_opinions') }}</button>
            </template>
            <IssueOpinionActions
              v-else-if="commentAction === 'celebrate'"
              action="celebrate"
              :opinion-count="opinions.length"
              :posted-opinion-href="postedOpinionHref"
              :discussion-ended="discussionEnded"
              :opinion-disabled-reason="opinionDisabledReason"
              @change-action="setIssueCommentAction"
            />
            <IssueOpinionComposer
              v-else
              v-model:opinion-input="opinionInput"
              v-model:opinion-tos-agreed="opinionTosAgreed"
              v-model:opinion-show-email="opinionShowEmail"
              :comment-action="commentAction === 'ai_help' ? 'ai_help' : 'commit'"
              :opinion-count="opinions.length"
              :discussion-ended="discussionEnded"
              :opinion-disabled-reason="opinionDisabledReason"
              :auth-state="authState"
              :login-callback-url="loginCallbackUrl"
              :session-expired="sessionExpired"
              :moderation-notice="opinionModerationNotice"
              :duplicate-name-requires-email="duplicateNameRequiresEmail"
              :email="session?.user.email || ''"
              :opinion-submitting="opinionSubmitting"
              @change-action="setIssueCommentAction"
              @copy-opinion-md="copyOpinionMd"
              @download-opinion-md="downloadOpinionMd"
              @submit="runOpinionSubmit(submitOpinion)"
            />
          </component>
          <IssueBriefingCarousel
            v-else-if="!activeStep"
            :model-value="carouselIndex"
            :issue-id="issueId"
            :briefing="briefing"
            :description-markdown="descriptionMarkdown"
            :auth-state="authState"
            :viewer-role="viewerRole"
            :last-briefing-slide-index="lastBriefingSlideIndex"
            :issue-actions-slide="issueActionsSlide"
            :discussion-ended="discussionEnded"
            :material-disabled-reason="materialDisabledReason"
            :can-print-booklet="canPrintBooklet"
            @drag="handleCarouselDrag"
            @update:model-value="changeBriefingSlide"
            @navigate="setIssueStep"
            @copy-markdown="copyBriefingMarkdown"
            @report="openReport('briefing', $event)"
            @open-booklet="openIssueBooklet"
          />
          <div v-else :class="{ 'issue-browse-back': activeStep === 'comments' && commentAction === 'browse' }">
            <!-- back to issue details -->
            <div class="mb-2 flex items-center gap-3">
              <button type="button" class="btn btn-ghost btn-sm" :data-tutorial-highlight="['overview', 'background', 'opinions', 'library'].includes(tutorialTarget ?? '') ? 'mobile' : undefined" @click="setIssueStep(null)">
                {{ t('contrib_back') }}
              </button>
            </div>
          </div>
          <IssueMaterials
            :visible="activeStep === 'materials'"
            :issue-id="issueId"
            :issue="issue"
            :materials="materials"
            :expanded-flagged="expandedFlagged"
            :auth-state="authState"
            :discussion-ended="discussionEnded"
            :material-disabled-reason="materialDisabledReason"
            @copy-collection-prompt="copyMaterialCollectionPrompt"
            @toggle-flagged="toggleFlagged('material', $event)"
            @report-broken-link="submitBrokenLinkReport"
            @report="openReport('material', $event)"
          />

          <!-- Volunteer -->
          <IssueVolunteerTools
            v-model:show-email="volunteerShowEmail"
            v-model:narrative="narrative"
            :visible="activeStep === 'volunteer'"
            :issue-id="issueId"
            :discussion-end-date="issue.discussion_end_date"
            :discussion-ended="discussionEnded"
            :briefing-disabled-reason="briefingDisabledReason"
            :auth-state="authState"
            :session="session"
            :login-callback-url="loginCallbackUrl"
            :session-expired="volunteerSessionExpired"
            :moderation-notice="volunteerModerationNotice"
            :can-summarize="canSummarize"
            :eligible-material-count="eligibleMaterialCount"
            :prompt-text="promptText"
            :prompt-visible="promptVisible"
            :summary="summaryDraft"
            :synthesis="synthesisDraft"
            :summary-submitting="summarySubmitting"
            :synthesis-done="synthesisDone"
            @load-prompt="loadPrompt"
            @copy-prompt="copyPrompt"
            @edit-summary="(field, value) => (summaryDraft[field] = value)"
            @edit-synthesis="(field, value) => (synthesisDraft[field] = value)"
            @submit-summarize="submitSummarize"
            @submit-narrative="submitNarrative"
            @submit-synthesis="submitSynthesis"
            @notify="toast?.show($event)"
            @session-expired="volunteerSessionExpired = true"
            @banned="volunteerModerationNotice = { appealType: 'account_ban' }"
            @discussion-ended="$event === issue.discussion_end_date && markDiscussionEnded()"
          />

          <!-- Opinions -->
          <section v-if="!showOnePage" v-show="activeStep === 'comments'">
            <IssueOpinionActions
              v-if="commentAction === 'start' || commentAction === 'celebrate'"
              :action="commentAction"
              :opinion-count="opinions.length"
              :posted-opinion-href="postedOpinionHref"
              :discussion-ended="discussionEnded"
              :opinion-disabled-reason="opinionDisabledReason"
              @change-action="setIssueCommentAction"
              @back="setIssueStep(null)"
            />
            <IssueOpinionComposer
              v-else-if="commentAction === 'commit' || commentAction === 'ai_help'"
              v-model:opinion-input="opinionInput"
              v-model:opinion-tos-agreed="opinionTosAgreed"
              v-model:opinion-show-email="opinionShowEmail"
              :comment-action="commentAction"
              :opinion-count="opinions.length"
              :discussion-ended="discussionEnded"
              :opinion-disabled-reason="opinionDisabledReason"
              :auth-state="authState"
              :login-callback-url="loginCallbackUrl"
              :session-expired="sessionExpired"
              :moderation-notice="opinionModerationNotice"
              :duplicate-name-requires-email="duplicateNameRequiresEmail"
              :email="session?.user.email || ''"
              :opinion-submitting="opinionSubmitting"
              :tutorial-prompt-required="guidedStep === 'post' && !currentTutorial?.copiedOpinionPrompt && !tutorialIssueUnavailable"
              @change-action="setIssueCommentAction"
              @copy-opinion-md="copyOpinionMd"
              @download-opinion-md="downloadOpinionMd"
              @submit="runOpinionSubmit(submitOpinion)"
            />
            <template v-else-if="commentAction === 'browse'">
              <IssueOpinionBrowser
                ref="opinionBrowser"
                :issue-id="issueId"
                :active="activeStep === 'comments'"
                :comment-view="commentView"
                :opinion-synthesis-enabled="opinionSynthesisEnabled"
                :opinions="opinions"
                :ready="viewerOpinionsReady && !opinionsLoading"
                :error="opinionsError"
                :login-callback-url="loginCallbackUrl"
                :pending-opinion-id="pendingOpinionId"
                :discussion-ended="discussionEnded"
                :discussion-end-date="issue.discussion_end_date"
                @change-view="setIssueCommentView"
                @vote-update="updateOpinionVote"
                @compose="setIssueCommentAction('commit')"
                @retry="loadOpinions()"
                @sign-in-required="rememberOpinionPosition"
                @discussion-ended="markDiscussionEnded"
                @vote-from-synthesis="voteFromSynthesis"
                @synthesis-ready="finishTutorialSynthesis"
              >
                <IssueOpinionList
                  v-model:comment-search="commentSearch"
                  v-model:opinion-sort="opinionSort"
                  :issue-id="issueId"
                  :issue="issue"
                  :opinions="opinions"
                  :opinions-loading="opinionsLoading"
                  :expanded-flagged="expandedFlagged"
                  :expanded-opinions="expandedOpinions"
                  :auth-state="authState"
                  :login-callback-url="loginCallbackUrl"
                  :discussion-ended="discussionEnded"
                  :tutorial-opinion-id="currentTutorial?.opinionId ?? undefined"
                  @search-input="syncCommentSearch"
                  @sort-change="loadOpinions()"
                  @toggle-flagged="toggleFlagged('opinion', $event)"
                  @toggle-opinion="toggleOpinion"
                  @report="openReport('opinion', $event)"
                  @vote-update="updateOpinionVote"
                  @sign-in-required="rememberOpinionPosition"
                  @discussion-ended="markDiscussionEnded"
                />
              </IssueOpinionBrowser>
              <button type="button" class="btn btn-ghost" @click="setIssueCommentAction('start')">{{ t('op_back_to_start') }}</button>
            </template>
          </section>
        </template>
      </div>
    </main>

    <AppFooter :compact="!activeStep && !showOnePage" />
    <UiToast ref="toast" />

    <!-- 回報濫用 Modal -->
    <IssueReportDialog v-if="reportTarget" v-model:reason="reportReason" v-model:description="reportDesc" @submit="submitReport" @close="reportTarget = null" />
  </div>
</template>
