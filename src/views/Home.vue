<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import AppHeader from '../components/layout/AppHeader.vue'
import AppFooter from '../components/layout/AppFooter.vue'
import HomeIssueCard from '../components/home/HomeIssueCard.vue'
import HomeIssuePreviewCard from '../components/home/HomeIssuePreviewCard.vue'
import AppTutorial from '../components/layout/AppTutorial.vue'
import UiIssueDeadlineInput from '../components/ui/UiIssueDeadlineInput.vue'
import UiSignInButtons from '../components/ui/UiSignInButtons.vue'
import UiToast from '../components/ui/UiToast.vue'
import UiModerationAppealNotice from '../components/ui/UiModerationAppealNotice.vue'
import UiMarkdownEditor from '../components/ui/UiMarkdownEditor.vue'
import HomeGrowthIllustration from '../components/home/HomeGrowthIllustration.vue'
import AppNatureBackdrop from '../components/layout/AppNatureBackdrop.vue'
import { useI18n } from '../l10n'
import { postSubmissionWithDuplicateNameCheck } from '../client/submission'
import { HOME_ISSUE_COUNTDOWN_SECONDS, readHomeIssueAutoEnterPreference, saveHomeIssueAutoEnterPreference, startHomeIssueCountdown } from '../client/homeIssueCountdown'
import { emptyIssueDraft, hasIssueDraft, saveIssueDraft } from '../client/issueDraft'
import { useAuth } from '../composables/useAuth'
import { useDiscussionToday } from '../composables/useDiscussionToday'
import { useIssueDraft } from '../composables/useIssueDraft'
import { useTutorial } from '../composables/useTutorial'
import { useViewerRole, type ViewerRole } from '../composables/useViewerRole'
import type { IssueListItem } from '../db/queries'
import { filterHomeIssuesByLifecycle, homeLifecycleUrl, readHomeLifecycleTab, type HomeLifecycleTab } from '../lib/homeLifecycle'
import { filterAndSortHomeIssues, sortByOrder, type SortOrder } from '../lib/homeSorting'
import { readHomeSortPreference, saveHomeSortPreference } from '../lib/homeSortPreference'
import { homeIssuePath, homeIssuePreviewUrl, readHomeIssuePreviewId } from '../lib/homeIssuePreview'
import { collectHomeTagSuggestions, homeIssueListUrl, homeSearchUrl, readHomeSearchQuery } from '../lib/homeSearch'
import { parseIssueTagsInput } from '../lib/issueTags'
import { ISSUE_DESCRIPTION_MAX_CHARS, isIssueDescriptionTooLong } from '../lib/issueDescription'
import { startTutorial, tutorialOptions } from '../lib/tutorial'

const props = defineProps<{
  initialIssues?: IssueListItem[]
  tutorialIssueIds?: number[]
  initialPreviewIssueId?: number | null
  initialSearchQuery?: string
  initialLifecycleTab?: HomeLifecycleTab
  initialDiscussionToday?: string
}>()

const { t } = useI18n()
const discussionToday = useDiscussionToday(props.initialDiscussionToday, () => {
  if (!loading.value) void loadIssues(true)
})
const issues = ref<IssueListItem[]>(props.initialIssues ?? [])
const loading = ref(!props.initialIssues)
let issuesRequest = 0
const issueTitle = ref<HTMLInputElement | null>(null)
const deadlineInput = ref<InstanceType<typeof UiIssueDeadlineInput> | null>(null)
const submitting = ref(false)
const issueTosAgreed = ref(false)
const issueShowEmail = ref(false)
const toast = ref<{ show: (msg: string) => void } | null>(null)
const homeTitle = ref<HTMLHeadingElement | null>(null)

// 全站共用的登入狀態（與 AppHeader 共用同一次 /api/me）；SSR 期間永遠是 'loading'
const { authState, session, ensureAuthSession } = useAuth()
const issueDraftAccount = () => session.value?.user.id
const { showForm, draft, draftLoading, draftStorageAvailable, draftKey, openIssueForm } = useIssueDraft(issueDraftAccount)
const descriptionTooLong = computed(() => isIssueDescriptionTooLong(draft.value.description))
const duplicateNameRequiresEmail = computed(() => session.value?.hasDuplicateDisplayName === true)
// 送出時才發現 session 過期：表單留著（別吃掉使用者打的字），只在上方補一列重新登入
const sessionExpired = ref(false)
const moderationNotice = ref<{ appealType: 'rejected_submission' | 'account_ban'; reportId?: number; policyCode?: string; rationale?: string } | null>(null)

watch(issueDraftAccount, () => {
  issueTosAgreed.value = false
  issueShowEmail.value = false
})

function clearIssueDraft(): void {
  deadlineInput.value?.clear()
  draft.value = emptyIssueDraft()
  issueTosAgreed.value = false
  issueShowEmail.value = false
  issueTitle.value?.focus()
}

const searchQuery = ref(props.initialSearchQuery ?? '')
const sortOrder = ref<SortOrder>('published')
const selectedIssueId = ref<number | null>(props.initialPreviewIssueId ?? null)
const autoEnterIssue = ref(true)
const previewCountdown = ref<number | 'cancelled' | null>(null)
const isPreviewCountingDown = computed(() => typeof previewCountdown.value === 'number')
let cancelPreviewCountdown: (() => void) | undefined
const lifecycleTab = ref<HomeLifecycleTab>(props.initialLifecycleTab ?? 'open')
const openLifecycleTab = ref<HTMLButtonElement | null>(null)
const closedLifecycleTab = ref<HTMLButtonElement | null>(null)
// 全站檢視角色：navbar 切換後，首頁清單立即依角色更新。
const { viewerRole, preferredViewerRole, initViewerRole, setViewerRole } = useViewerRole()
const { progress: tutorial, save: saveTutorial, setMinimized: setTutorialMinimized } = useTutorial()
const choices = computed(() => tutorialOptions(issues.value, props.tutorialIssueIds ?? [], tutorial.value?.role ?? viewerRole.value, discussionToday.value))
const selectableIssues = computed(() => new Set(choices.value.available.map(issue => issue.id)))

function beginTutorial() {
  if (!welcomeRole.value) return
  confirmWelcomeRole()
  saveTutorial(startTutorial(welcomeRole.value))
}

watch(tutorial, current => {
  if (!current) return
  showForm.value = false
  showWelcomePrompt.value = false
  cancelPreviewCountdown?.()
  if (selectedIssueId.value !== null) backToIssues()
})

// 首頁歡迎提示：角色偏好與「不再顯示」是兩個互相獨立的 localStorage 設定。
const WELCOME_PROMPT_HIDDEN_KEY = 'civic_welcome_prompt_hidden'
const showWelcomePrompt = ref(false)
const welcomeRole = ref<ViewerRole | null>(null)
const rememberWelcomeRole = ref(false)
const hideWelcomePromptNextTime = ref(false)
const welcomeDialog = ref<HTMLElement | null>(null)

function isWelcomePromptHidden(): boolean {
  if (typeof window === 'undefined') return false
  try {
    return window.localStorage.getItem(WELCOME_PROMPT_HIDDEN_KEY) === 'true'
  } catch {
    return false
  }
}

function saveWelcomePromptVisibility(): void {
  try {
    if (hideWelcomePromptNextTime.value) window.localStorage.setItem(WELCOME_PROMPT_HIDDEN_KEY, 'true')
    else window.localStorage.removeItem(WELCOME_PROMPT_HIDDEN_KEY)
  } catch {
    /* localStorage 不可用時，只關閉目前這次提示。 */
  }
}

function confirmWelcomeRole(): void {
  if (!welcomeRole.value) return
  setViewerRole(welcomeRole.value, { remember: rememberWelcomeRole.value })
  saveWelcomePromptVisibility()
  showWelcomePrompt.value = false
}

function skipWelcomePrompt(): void {
  saveWelcomePromptVisibility()
  showWelcomePrompt.value = false
}

// 建立議題表單：標題相近的既有議題提示（僅供參考，不擋送出、不做審核判斷）
const similarIssues = computed(() => {
  const q = draft.value.title.trim().toLowerCase()
  if (q.length < 2) return []
  return issues.value.filter(i => (i.title ?? '').toLowerCase().includes(q)).slice(0, 5)
})

const filteredAndSortedIssues = computed(() => {
  const current = tutorial.value
  if (!current) return filterAndSortHomeIssues(filterHomeIssuesByLifecycle(issues.value, lifecycleTab.value), viewerRole.value, sortOrder.value, searchQuery.value)
  const ordered = sortByOrder(issues.value, sortOrder.value)
  return ordered.sort((a, b) => Number(selectableIssues.value.has(b.id)) - Number(selectableIssues.value.has(a.id)))
})
const highlightedIssueIds = computed(() => {
  const current = tutorial.value
  if (!current) return new Set<number>()
  if (current.issueId !== null && selectableIssues.value.has(current.issueId)) return new Set([current.issueId])
  const count = current.completed === 0 ? 3 : 1
  return new Set(filteredAndSortedIssues.value.filter(issue => selectableIssues.value.has(issue.id)).slice(0, count).map(issue => issue.id))
})
const tagSuggestions = computed(() => collectHomeTagSuggestions(issues.value))
const selectedIssue = computed(() => issues.value.find(issue => issue.id === selectedIssueId.value) ?? null)

watch(searchQuery, search => {
  if (typeof window === 'undefined') return
  const currentUrl = new URL(window.location.href)
  if (readHomeSearchQuery(currentUrl) === search) return
  window.history.replaceState({}, '', homeSearchUrl(currentUrl, search))
})

function syncHomeStateFromUrl(): void {
  const currentUrl = new URL(window.location.href)
  searchQuery.value = readHomeSearchQuery(currentUrl)
  selectedIssueId.value = tutorial.value ? null : readHomeIssuePreviewId(currentUrl)
  lifecycleTab.value = readHomeLifecycleTab(currentUrl)
  previewCountdown.value = null
}

function activateLifecycleTab(tab: HomeLifecycleTab, moveFocus = false): void {
  if (lifecycleTab.value !== tab) {
    lifecycleTab.value = tab
    window.history.pushState({}, '', homeLifecycleUrl(new URL(window.location.href), tab))
  }
  if (moveFocus) void nextTick(() => (tab === 'open' ? openLifecycleTab.value : closedLifecycleTab.value)?.focus())
}

function onLifecycleTabKeydown(event: KeyboardEvent, currentTab: HomeLifecycleTab): void {
  let nextTab: HomeLifecycleTab | undefined
  if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') nextTab = currentTab === 'open' ? 'closed' : 'open'
  else if (event.key === 'Home') nextTab = 'open'
  else if (event.key === 'End') nextTab = 'closed'
  if (nextTab) {
    event.preventDefault()
    activateLifecycleTab(nextTab, true)
  }
}

function showIssuePreview(issue: IssueListItem): void {
  const current = tutorial.value
  if (current) {
    if (!selectableIssues.value.has(issue.id)) return
    if (current.issueId !== issue.id) saveTutorial({ ...startTutorial(current.role), issueId: issue.id, fallback: choices.value.fallback, minimized: current.minimized })
    setViewerRole(current.role)
    window.location.assign(homeIssuePath(issue.id))
    return
  }
  cancelPreviewCountdown?.()
  selectedIssueId.value = issue.id
  window.history.pushState({}, '', homeIssuePreviewUrl(new URL(window.location.href), issue.id))
  window.scrollTo({ top: 0, behavior: 'smooth' })
  if (autoEnterIssue.value && !showWelcomePrompt.value && document.visibilityState === 'visible') {
    cancelPreviewCountdown = startHomeIssueCountdown(
      seconds => {
        previewCountdown.value = seconds ?? 'cancelled'
      },
      () => {
        if (selectedIssue.value?.id === issue.id) window.location.assign(homeIssuePath(issue.id))
      }
    )
  }
}

function backToIssues(): void {
  cancelPreviewCountdown?.()
  previewCountdown.value = null
  selectedIssueId.value = null
  window.history.pushState({}, '', homeIssueListUrl(new URL(window.location.href)))
  window.scrollTo({ top: 0, behavior: 'smooth' })
}

function scrollToTop(): void {
  homeTitle.value?.focus({ preventScroll: true })
  // auto 沿用 CSS 的平滑捲動，並尊重 prefers-reduced-motion。
  window.scrollTo({ top: 0, behavior: 'auto' })
}

async function loadIssues(background = false) {
  const request = ++issuesRequest
  if (!background) loading.value = true
  try {
    const res = await fetch('/api/issues', { credentials: 'omit' })
    if (!res.ok) return
    const rows = (await res.json()) as IssueListItem[]
    if (request === issuesRequest) issues.value = rows
  } catch {
    // 保留目前清單與預覽，下次切回頁面時重查。
  } finally {
    if (!background) loading.value = false
  }
}

onMounted(() => {
  sortOrder.value = readHomeSortPreference()
  autoEnterIssue.value = readHomeIssueAutoEnterPreference()
  if (!props.initialIssues) void loadIssues()
  void ensureAuthSession()
  initViewerRole()
  welcomeRole.value = preferredViewerRole.value
  rememberWelcomeRole.value = preferredViewerRole.value !== null
  showWelcomePrompt.value = !tutorial.value && !isWelcomePromptHidden()
  if (showWelcomePrompt.value) void nextTick(() => welcomeDialog.value?.focus())
  syncHomeStateFromUrl()
  window.addEventListener('popstate', syncHomeStateFromUrl)
})

onBeforeUnmount(() => {
  cancelPreviewCountdown?.()
  if (typeof window !== 'undefined') window.removeEventListener('popstate', syncHomeStateFromUrl)
})

async function createIssue() {
  if (submitting.value || draftLoading.value || descriptionTooLong.value || deadlineInput.value?.invalid) return
  const { title, description, tags, discussionEndDate } = draft.value
  if (!title.trim()) {
    toast.value?.show(t('idx_toast_title_required'))
    return
  }
  if (!issueTosAgreed.value) {
    toast.value?.show(t('tos_required_toast'))
    return
  }
  if (!window.confirm(t('idx_publish_confirm'))) return
  const accountId = session.value?.user.id
  const submittedDraftKey = draftKey.value
  submitting.value = true
  try {
    const res = await postSubmissionWithDuplicateNameCheck(
      '/api/issues',
      {
        title: title.trim(),
        description,
        show_email: issueShowEmail.value,
        terms_accepted: issueTosAgreed.value,
        tags: parseIssueTagsInput(tags),
        discussion_end_date: discussionEndDate || null,
      },
      () => window.confirm(t('duplicate_name_submission_confirm', { email: session.value?.user.email || '' }))
    )
    if (!res) return
    if (!res.ok && accountId !== session.value?.user.id) return
    // session 可能在填表期間過期——守門在伺服器端，前端接住 401 但保留已填內容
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
      const data = res.status === 400 ? await res.json().catch(() => null) : null
      toast.value?.show(t(data?.error === 'invalid_discussion_end_date' ? 'deadline_date_invalid' : 'idx_toast_create_fail'))
      return
    }
    const data = (await res.json()) as { id: number; moderation?: { hidden?: boolean; policy_code?: string; rationale?: string; report_id?: number | null } }
    if (accountId !== session.value?.user.id) {
      if (!data.moderation?.hidden && submittedDraftKey) saveIssueDraft(submittedDraftKey, emptyIssueDraft())
      return
    }
    if (data.moderation?.hidden) {
      moderationNotice.value = {
        appealType: 'rejected_submission',
        reportId: data.moderation.report_id ?? undefined,
        policyCode: data.moderation.policy_code,
        rationale: data.moderation.rationale,
      }
      toast.value?.show(t('moderation_hidden_title'))
      return
    }
    toast.value?.show(t('idx_toast_create_ok'))
    showForm.value = false
    draft.value = emptyIssueDraft()
    issueTosAgreed.value = false
    issueShowEmail.value = false
    setTimeout(() => {
      window.location.href = `/issues/${data.id}`
    }, 800)
  } catch {
    toast.value?.show(t('idx_toast_create_fail'))
  } finally {
    submitting.value = false
  }
}

async function copyRssUrl() {
  const url = `${window.location.origin}/rss.xml`
  try {
    await navigator.clipboard.writeText(url)
    toast.value?.show(t('rss_copy_ok'))
  } catch {
    toast.value?.show(t('rss_copy_fail', { url }))
  }
}
</script>

<template>
  <div>
    <AppHeader current="home" />

    <div v-if="showWelcomePrompt" class="fixed inset-0 z-1000 flex items-center justify-center overflow-y-auto bg-black/55 p-3 sm:p-4" @click.self="skipWelcomePrompt" @keydown.esc="skipWelcomePrompt">
      <section
        ref="welcomeDialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="welcome-title"
        tabindex="-1"
        class="relative isolate my-auto max-h-[calc(100dvh-1.5rem)] w-full max-w-3xl overflow-hidden rounded-xl border border-vt-border bg-vt-bg-1 shadow-xl outline-none max-sm:flex max-sm:flex-col sm:max-h-[calc(100vh-2rem)] sm:overflow-y-auto sm:p-7"
      >
        <AppNatureBackdrop placement="welcome" />
        <button
          type="button"
          class="absolute top-3 right-3 flex h-9 w-9 items-center justify-center rounded-full text-2xl leading-none text-vt-fg-2 hover:bg-black/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-vt-democratic-red max-sm:z-10 max-sm:bg-vt-bg-1 dark:hover:bg-white/10"
          :aria-label="t('welcome_close')"
          @click="skipWelcomePrompt"
        >
          <span aria-hidden="true">×</span>
        </button>

        <div class="max-sm:min-h-0 max-sm:overflow-y-auto max-sm:p-3 sm:contents">
          <div class="mb-3 pr-10 sm:mb-5">
            <div class="section-label mb-1 flex items-center gap-2 sm:mb-2">
              <HomeGrowthIllustration variant="seedling" class="h-6 w-8 shrink-0" />
              <span>{{ t('welcome_badge') }}</span>
            </div>
            <h2 id="welcome-title" class="mt-0 mb-1 font-serif text-xl font-bold text-vt-fg-1 sm:mb-2 sm:text-2xl">{{ t('welcome_title') }}</h2>
            <p class="m-0 text-vt-fg-2 max-sm:text-sm">
              <span class="sm:hidden">{{ t('welcome_intro_mobile') }}</span>
              <span class="hidden sm:inline">{{ t('welcome_intro') }}</span>
              <a
                href="/about"
                class="ml-1 text-vt-democratic-red underline hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-vt-democratic-red dark:text-vt-fg-1 dark:focus-visible:outline-vt-fg-1"
                >{{ t('welcome_learn_more') }}</a
              >
            </p>
          </div>

          <div class="mb-3 grid gap-3 sm:mb-5 sm:grid-cols-2">
            <label
              v-for="role in ['citizen', 'volunteer'] as const"
              :key="role"
              class="cursor-pointer rounded-xl border-2 p-2 text-left transition-colors focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-vt-democratic-red max-sm:flex max-sm:items-center max-sm:gap-2 sm:p-4"
              :class="welcomeRole === role ? 'border-vt-democratic-red bg-vt-democratic-red/5' : 'border-vt-border bg-vt-bg-1 hover:border-vt-democratic-red/50'"
            >
              <input v-model="welcomeRole" type="radio" name="welcome-role" :value="role" class="sr-only" />
              <span class="w-20 shrink-0 sm:contents">
                <HomeGrowthIllustration :variant="role === 'citizen' ? 'seedling' : 'tending'" class="h-8 w-11 sm:mb-2" />
                <span class="block font-serif font-bold text-vt-fg-1 sm:mb-1 sm:text-lg">{{ t(role === 'citizen' ? 'idx_role_citizen' : 'idx_role_volunteer') }}</span>
              </span>
              <span class="block text-sm leading-snug text-vt-fg-2 max-[22rem]:[&:lang(de)]:text-xs max-sm:min-w-0 max-sm:wrap-break-word sm:leading-relaxed">{{ t(role === 'citizen' ? 'welcome_citizen_desc' : 'welcome_volunteer_desc') }}</span>
              <span class="hidden text-sm font-medium text-vt-democratic-red sm:mt-2 sm:block">{{ t(role === 'citizen' ? 'welcome_citizen_priority' : 'welcome_volunteer_priority') }}</span>
            </label>
          </div>

          <div class="space-y-1 rounded-lg bg-vt-bg-2 p-2 max-sm:text-sm sm:mb-5 sm:space-y-3 sm:p-4">
            <label class="flex cursor-pointer items-start gap-2.5">
              <input v-model="rememberWelcomeRole" type="checkbox" class="mt-1 w-auto" />
              <span>
                <span class="block font-medium text-vt-fg-1">{{ t('welcome_remember_role') }}</span>
                <span class="hidden text-sm text-vt-fg-3 sm:block">{{ t('welcome_remember_role_hint') }}</span>
              </span>
            </label>
            <label class="flex cursor-pointer items-start gap-2.5">
              <input v-model="hideWelcomePromptNextTime" type="checkbox" class="mt-1 w-auto" />
              <span>
                <span class="block font-medium text-vt-fg-1">{{ t('welcome_hide_prompt') }}</span>
                <span class="hidden text-sm text-vt-fg-3 sm:block">{{ t('welcome_hide_prompt_hint') }}</span>
              </span>
            </label>
          </div>
        </div>

        <div class="flex flex-wrap justify-end gap-2 max-sm:shrink-0 max-sm:px-3 max-sm:pb-3">
          <button type="button" class="btn btn-secondary max-sm:min-h-11 max-sm:flex-1 max-sm:px-1 max-sm:text-sm" :disabled="welcomeRole === null" @click="confirmWelcomeRole">{{ t('welcome_start') }}</button>
          <button type="button" class="btn btn-wheat-yellow max-sm:min-h-11 max-sm:flex-1 max-sm:px-1 max-sm:text-sm" :disabled="welcomeRole === null" @click="beginTutorial">{{ t('tutorial_start') }}</button>
        </div>
      </section>
    </div>

    <div class="vt-hero" v-if="!selectedIssue">
      <div class="page-container relative md:pr-40 lg:pr-56">
        <HomeGrowthIllustration variant="garden" class="absolute right-0 bottom-0 hidden w-36 md:block lg:w-48" />
        <div class="hero-tag flex items-center gap-2">
          <HomeGrowthIllustration variant="seedling" class="h-6 w-8 shrink-0 sm:hidden" />
          <span>{{ t('site_tagline') }}</span>
        </div>
        <div class="mb-3 flex items-center justify-between gap-3 sm:mb-0 sm:block">
          <h1 ref="homeTitle" tabindex="-1" class="hero-title min-w-0 max-sm:mb-0">{{ t('idx_page_title') }}</h1>
          <button
            type="button"
            v-if="!tutorial"
            class="btn btn-primary btn-sm min-h-11 shrink-0 whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:hidden"
            @click="openIssueForm"
          >
            {{ t('idx_new_issue_btn') }}
          </button>
        </div>
        <p class="hero-desc hidden sm:inline">{{ t('idx_page_subtitle') }}</p>
        <div v-if="!tutorial" class="hero-btns hidden sm:flex sm:flex-wrap sm:gap-2 p-2">
          <a href="/about" class="btn btn-outline-white">{{ t('nav_about') }}</a>
          <button type="button" class="btn btn-outline-white" @click="copyRssUrl">{{ t('rss_subscribe_btn') }}</button>
          <button type="button" class="btn btn-primary whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white" @click="openIssueForm">
            {{ t('idx_new_issue_btn') }}
          </button>
        </div>
      </div>
    </div>

    <div v-else class="page-container mt-2 mb-2 flex items-center gap-2">
      <!-- back to issues -->
      <button type="button" class="btn btn-secondary shrink-0" @click="backToIssues">
        {{ t('back_to_issues') }}
      </button>
      <!-- 取消時保留文字的版面空間，避免按下滑鼠或觸控時把目標往上推。 -->
      <span v-if="previewCountdown !== null" :class="{ invisible: !isPreviewCountingDown }" aria-hidden="true" class="min-w-0 text-sm text-vt-fg-2 tabular-nums">
        {{ t('issue_preview_countdown', { seconds: typeof previewCountdown === 'number' ? previewCountdown : HOME_ISSUE_COUNTDOWN_SECONDS }) }}
      </span>
    </div>
    <span class="sr-only" role="status">
      {{ isPreviewCountingDown ? t('issue_preview_countdown', { seconds: HOME_ISSUE_COUNTDOWN_SECONDS }) : '' }}
    </span>

    <main class="relative isolate pt-0 pb-4 sm:pt-2 sm:pb-4">
      <AppNatureBackdrop placement="issues" />
      <div class="page-container">
        <AppTutorial
          v-if="tutorial"
          :progress="tutorial.issueId === null ? { ...tutorial, fallback: choices.fallback } : tutorial"
          :notice="!loading && !choices.available.length ? 'tutorial_no_issue' : undefined"
          :can-switch-issue="tutorial.issueId !== null"
          @set-minimized="setTutorialMinimized"
          @exit="saveTutorial(null)"
          @switch-issue="saveTutorial(startTutorial(tutorial.role))"
        />
        <HomeIssuePreviewCard v-if="selectedIssue" :issue="selectedIssue" :today="discussionToday" />

        <template v-else>
          <div v-if="showForm" class="card mb-6">
            <h2 class="mb-4 mt-0 font-bold">{{ t('idx_form_title') }}</h2>

            <!-- 還在讀 session（onMounted 打 /api/me）：先不決定要出表單還是登入卡 -->
            <p v-if="authState === 'loading' || draftLoading" class="m-0 text-muted">{{ t('loading') }}</p>

            <!-- 未登入：建立議題需登入，表單不出現（守門在伺服器端） -->
            <template v-else-if="authState === 'anonymous'">
              <p class="mb-4 text-muted">{{ t('idx_login_desc') }}</p>
              <UiSignInButtons callback-url="/" />
              <p class="mt-4 mb-4 text-sm text-muted">{{ t('login_shared_account_hint') }}</p>
              <button type="button" class="btn btn-secondary" @click="showForm = false">
                {{ t('cancel') }}
              </button>
            </template>

            <template v-else>
              <!-- 填表期間 session 過期：表單留著，只補一列重新登入 -->
              <div v-if="sessionExpired" class="alert alert-warn mb-5">
                <p class="mt-0 mb-3">{{ t('login_expired_hint') }}</p>
                <UiSignInButtons callback-url="/" />
              </div>
              <UiModerationAppealNotice
                v-if="moderationNotice"
                :appeal-type="moderationNotice.appealType"
                :report-id="moderationNotice.reportId"
                :policy-code="moderationNotice.policyCode"
                :rationale="moderationNotice.rationale"
              />
              <p class="mb-4 text-sm text-muted" role="status">
                {{ t(draftStorageAvailable ? 'idx_draft_local_hint' : 'idx_draft_storage_unavailable') }}
              </p>
              <div class="form-group">
                <label for="issue-title">
                  <span>{{ t('idx_label_title') }}</span>
                  <span class="label-hint">{{ t('idx_hint_title') }}</span>
                </label>
                <input id="issue-title" ref="issueTitle" v-model="draft.title" type="text" :placeholder="t('idx_ph_title')" :readonly="submitting" />
                <ul v-if="similarIssues.length" class="mt-2 space-y-1 text-sm">
                  <li class="text-muted">{{ t('idx_similar_hint') }}</li>
                  <li v-for="s in similarIssues" :key="s.id">
                    <a :href="`/issues/${s.id}`" target="_blank" rel="noopener noreferrer">{{ s.title }}</a>
                  </li>
                </ul>
              </div>
              <div class="form-group">
                <label for="issue-description">
                  <span>{{ t('idx_label_desc') }}</span>
                  <span class="label-hint">{{ t('idx_hint_desc') }}</span>
                </label>
                <UiMarkdownEditor
                  id="issue-description"
                  v-model="draft.description"
                  :label="t('idx_label_desc')"
                  :rows="3"
                  :placeholder="t('idx_ph_desc')"
                  :max-chars="ISSUE_DESCRIPTION_MAX_CHARS"
                  :readonly="submitting"
                />
              </div>
              <div class="form-group">
                <label for="issue-tags">
                  <span>{{ t('issue_tags_label') }}</span>
                  <span class="label-hint">{{ t('issue_tags_hint') }}</span>
                </label>
                <input id="issue-tags" v-model="draft.tags" type="text" :placeholder="t('issue_tags_placeholder')" :readonly="submitting" />
              </div>
              <UiIssueDeadlineInput id="issue-deadline" ref="deadlineInput" v-model="draft.discussionEndDate" :today="discussionToday" :disabled="submitting" />
              <div class="form-group">
                <label class="flex items-start gap-2 font-normal">
                  <input v-model="issueTosAgreed" type="checkbox" class="mt-1 w-auto" />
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
                  <input v-model="issueShowEmail" type="checkbox" class="mt-1 w-auto" />
                  <span
                    >{{ t('show_email_label', { email: session?.user.email || '' }) }} <span class="text-muted">{{ t('show_email_hint') }}</span></span
                  >
                </label>
              </div>
              <div class="flex flex-wrap gap-2">
                <button type="button" class="btn btn-primary" :disabled="submitting || descriptionTooLong || deadlineInput?.invalid" @click="createIssue">
                  {{ t('idx_submit') }}
                </button>
                <button type="button" class="btn btn-secondary" @click="showForm = false">
                  {{ t('cancel') }}
                </button>
                <button type="button" class="btn btn-secondary" :disabled="submitting || !hasIssueDraft(draft)" @click="clearIssueDraft">
                  {{ t('idx_draft_clear') }}
                </button>
              </div>
            </template>
          </div>

          <div v-if="!tutorial" class="mb-4 flex flex-wrap flex-col sm:flex-row items-center gap-3">
            <div class="section-label hidden shrink-0 md:block">{{ t('issue_section_label') }}</div>
            <div role="tablist" :aria-label="t('idx_lifecycle_tabs_aria')" class="flex shrink-0 border-b border-vt-border">
              <button
                id="home-tab-open"
                ref="openLifecycleTab"
                type="button"
                role="tab"
                aria-controls="home-issues-panel"
                :aria-selected="lifecycleTab === 'open'"
                :tabindex="lifecycleTab === 'open' ? 0 : -1"
                class="btn btn-ghost btn-sm rounded-b-none"
                :class="lifecycleTab === 'open' ? 'border-b-2 border-teal font-semibold text-teal' : 'text-muted'"
                @click="activateLifecycleTab('open')"
                @keydown="onLifecycleTabKeydown($event, 'open')"
              >
                {{ t('idx_tab_open') }}
              </button>
              <button
                id="home-tab-closed"
                ref="closedLifecycleTab"
                type="button"
                role="tab"
                aria-controls="home-issues-panel"
                :aria-selected="lifecycleTab === 'closed'"
                :tabindex="lifecycleTab === 'closed' ? 0 : -1"
                class="btn btn-ghost btn-sm rounded-b-none"
                :class="lifecycleTab === 'closed' ? 'border-b-2 border-teal font-semibold text-teal' : 'text-muted'"
                @click="activateLifecycleTab('closed')"
                @keydown="onLifecycleTabKeydown($event, 'closed')"
              >
                {{ t('idx_tab_closed') }}
              </button>
            </div>
            <label for="home-issue-search" class="sr-only">{{ t('idx_search_label') }}</label>
            <div class="w-full min-w-0 sm:min-w-80 sm:flex-1 lg:w-1/2 lg:flex-none">
              <input
                id="home-issue-search"
                v-model="searchQuery"
                type="search"
                list="home-issue-tag-suggestions"
                aria-describedby="home-issue-tag-suggestions-label"
                class="block w-full min-w-0 rounded border border-gray-300 px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-vt-democratic-red/40"
                :placeholder="t('idx_search_ph')"
              />
            </div>
            <datalist id="home-issue-tag-suggestions" aria-labelledby="home-issue-tag-suggestions-label">
              <option v-for="tag in tagSuggestions" :key="tag.toLowerCase()" :value="`#${tag}`" />
            </datalist>
            <span id="home-issue-tag-suggestions-label" class="sr-only">{{ t('idx_tag_suggestions') }}</span>
            <label class="flex shrink-0 items-center gap-2 text-sm text-vt-fg-2 max-sm:max-w-full max-sm:flex-wrap max-sm:justify-center sm:whitespace-nowrap">
              <span>{{ t('idx_sort_label') }}</span>
              <!-- 原生箭頭貼齊右框且不受 padding 影響，改用自繪箭頭；強制色彩模式仍用原生箭頭，確保對比。 -->
              <span class="relative flex items-center max-sm:min-w-0">
                <select
                  v-model="sortOrder"
                  @change="saveHomeSortPreference(sortOrder)"
                  class="w-full cursor-pointer appearance-none text-ellipsis rounded border border-vt-border bg-vt-bg-1 py-1.5 pr-8 pl-3 text-sm text-vt-fg-1 focus:outline-none focus:ring-2 focus:ring-vt-democratic-red/40 forced-colors:appearance-auto"
                >
                  <option value="published">{{ t('idx_sort_published') }}</option>
                  <option value="activity">{{ t('idx_sort_activity') }}</option>
                  <option value="most">{{ t('idx_sort_most') }}</option>
                  <option value="least">{{ t('idx_sort_least') }}</option>
                </select>
                <svg class="pointer-events-none absolute right-2 forced-colors:hidden" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="m6 9 6 6 6-6" />
                </svg>
              </span>
            </label>
          </div>

          <div id="home-issues-panel" :role="tutorial ? undefined : 'tabpanel'" :tabindex="tutorial ? undefined : 0" :aria-labelledby="tutorial ? undefined : lifecycleTab === 'open' ? 'home-tab-open' : 'home-tab-closed'">
            <label v-if="!tutorial" for="home-issue-auto-enter" class="mb-2 inline-flex min-h-11 max-w-full cursor-pointer items-center gap-2 text-sm text-vt-fg-2">
              <input id="home-issue-auto-enter" v-model="autoEnterIssue" type="checkbox" class="w-auto shrink-0" @change="saveHomeIssueAutoEnterPreference(autoEnterIssue)" />
              <span>{{ t('issue_preview_auto_enter', { seconds: HOME_ISSUE_COUNTDOWN_SECONDS }) }}</span>
            </label>
            <div v-if="loading" class="empty">
              <div class="empty-icon">⏳</div>
              {{ t('loading') }}
            </div>
            <div v-else-if="!issues.length" class="empty">
              <div class="empty-icon">🌱</div>
              {{ t('idx_empty') }}
            </div>
            <div v-else-if="!filteredAndSortedIssues.length" class="empty">
              <div class="empty-icon">🔍</div>
              {{ t('idx_search_no_result', { keyword: searchQuery.trim() }) }}
            </div>
            <div v-else>
              <HomeIssueCard
                v-for="issue in filteredAndSortedIssues"
                :key="issue.id"
                :issue="issue"
                :today="discussionToday"
                :guided="!!tutorial"
                :disabled="!!tutorial && !selectableIssues.has(issue.id)"
                :data-tutorial-highlight="highlightedIssueIds.has(issue.id) ? '' : undefined"
                @select="showIssuePreview"
              />
              <div class="flex justify-center">
                <button
                  type="button"
                  class="btn btn-jade-green home-back-to-top min-h-11 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-vt-jade-green"
                  @click="scrollToTop"
                >
                  {{ t('idx_back_to_top') }}
                  <svg class="h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M12 19V5m-7 7 7-7 7 7" />
                  </svg>
                </button>
              </div>
            </div>
          </div>
        </template>
      </div>
    </main>

    <AppFooter />
    <UiToast ref="toast" />
  </div>
</template>
