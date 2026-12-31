import type { ViewerRole } from '../composables/useViewerRole'
import type { Issue } from '../db/queriesTypes'

export const tutorialSteps = {
  citizen: ['enter', 'background', 'vote', 'post', 'share', 'synthesis'],
  volunteer: ['enter', 'library', 'contribute', 'prompt', 'submit', 'citizen'],
} as const

export type TutorialStep = (typeof tutorialSteps)[ViewerRole][number]

export interface TutorialProgress {
  role: ViewerRole
  issueId: number | null
  fallback: boolean
  completed: number
  minimized: boolean
  copiedOpinionPrompt: boolean
  opinionId: number | null
  pendingReview: number | null
}

export function startTutorial(role: ViewerRole): TutorialProgress {
  return { role, issueId: null, fallback: false, completed: 0, minimized: false, copiedOpinionPrompt: false, opinionId: null, pendingReview: null }
}

export function eligibleTutorialIssue(
  issue: Pick<Issue, 'status' | 'abuse_flagged' | 'is_closed' | 'discussion_end_date'>,
  role: ViewerRole,
  today: string
): boolean {
  if (issue.abuse_flagged !== 0 || issue.is_closed === 1 || (issue.discussion_end_date && issue.discussion_end_date < today)) return false
  return role === 'citizen' ? issue.status === 'published' : issue.status === 'collecting' || issue.status === 'summarizing'
}

export function tutorialOptions<T extends Pick<Issue, 'id' | 'status' | 'abuse_flagged' | 'is_closed' | 'discussion_end_date'> & { opinion_count: number }>(
  issues: readonly T[],
  markedIds: readonly number[],
  role: ViewerRole,
  today: string
) {
  const marked = new Set(markedIds)
  const eligible = issues.filter(issue => eligibleTutorialIssue(issue, role, today) && (role !== 'citizen' || issue.opinion_count > 0))
  const designated = eligible.filter(issue => marked.has(issue.id))
  return { available: designated.length ? designated : eligible, fallback: !designated.length && eligible.length > 0 }
}

export function tutorialStep(progress: TutorialProgress): TutorialStep | undefined {
  return tutorialSteps[progress.role][progress.completed]
}

export function advanceTutorial(progress: TutorialProgress, issueId: number, step: TutorialStep, opinionId?: number): TutorialProgress {
  if (progress.issueId !== issueId || tutorialStep(progress) !== step) return progress
  if (step === 'post' && (!progress.copiedOpinionPrompt || !validId(opinionId))) return progress
  if (step === 'citizen') return { ...startTutorial('citizen'), minimized: progress.minimized }
  return { ...progress, completed: progress.completed + 1, opinionId: step === 'post' ? opinionId ?? null : progress.opinionId, pendingReview: null }
}

function validId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

export function parseTutorial(raw: string | null): TutorialProgress | null {
  if (!raw) return null
  try {
    const p = JSON.parse(raw) as Partial<TutorialProgress> | null
    if (
      !p || (p.role !== 'citizen' && p.role !== 'volunteer') ||
      (p.issueId !== null && !validId(p.issueId)) ||
      typeof p.completed !== 'number' || !Number.isInteger(p.completed) || p.completed < 0 || p.completed >= tutorialSteps[p.role].length ||
      (p.issueId === null && p.completed !== 0) ||
      typeof p.fallback !== 'boolean' || typeof p.copiedOpinionPrompt !== 'boolean' || (p.pendingReview !== null && !validId(p.pendingReview)) ||
      (p.opinionId !== null && !validId(p.opinionId))
    ) return null
    return {
      role: p.role,
      issueId: p.issueId,
      completed: p.completed,
      minimized: p.minimized === true,
      fallback: p.fallback,
      copiedOpinionPrompt: p.copiedOpinionPrompt,
      opinionId: p.opinionId,
      pendingReview: p.pendingReview,
    }
  } catch {
    return null
  }
}
