import { onBeforeUnmount, onMounted, ref } from 'vue'
import { advanceTutorial, parseTutorial, tutorialStep, type TutorialProgress, type TutorialStep } from '../lib/tutorial'

const key = 'civic_tutorial'

export function useTutorial() {
  const progress = ref<TutorialProgress | null>(null)
  const completed = ref<TutorialProgress | null>(null)

  function restore() {
    try {
      progress.value = parseTutorial(window.sessionStorage.getItem(key))
    } catch {
      // Unavailable storage must never interfere with normal site behavior.
    }
  }

  function save(next: TutorialProgress | null) {
    progress.value = next
    completed.value = null
    try {
      if (next) window.sessionStorage.setItem(key, JSON.stringify(next))
      else window.sessionStorage.removeItem(key)
    } catch {
      // Current document still works when tab storage is unavailable.
    }
  }

  function onPageShow(event: PageTransitionEvent) {
    if (event.persisted) restore()
  }

  onMounted(() => {
    restore()
    window.addEventListener('pageshow', onPageShow)
  })
  onBeforeUnmount(() => window.removeEventListener('pageshow', onPageShow))

  function advance(issueId: number, step: TutorialStep, opinionId?: number) {
    const current = progress.value
    if (!current) return
    const next = advanceTutorial(current, issueId, step, opinionId)
    if (next === current) return
    if (tutorialStep(next)) save(next)
    else {
      save(null)
      completed.value = next
    }
  }

  function setMinimized(minimized: boolean) {
    if (progress.value) save({ ...progress.value, minimized })
    else if (completed.value) completed.value = { ...completed.value, minimized }
  }

  function markOpinionPromptCopied(issueId: number) {
    const current = progress.value
    if (current?.issueId === issueId && tutorialStep(current) === 'post') save({ ...current, copiedOpinionPrompt: true })
  }

  function markReview(issueId: number, step: 'post' | 'submit', submissionId: number | undefined) {
    const current = progress.value
    if (submissionId && current?.issueId === issueId && tutorialStep(current) === step) save({ ...current, pendingReview: submissionId })
  }

  function handoffToCitizen(issueId: number) {
    if (progress.value?.issueId !== issueId || tutorialStep(progress.value) !== 'citizen') return
    advance(issueId, 'citizen')
    window.location.assign('/')
  }

  return { progress, completed, save, advance, setMinimized, markOpinionPromptCopied, markReview, handoffToCitizen }
}
