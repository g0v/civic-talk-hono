import { expect, it } from 'vite-plus/test'
import { advanceTutorial, parseTutorial, startTutorial, tutorialOptions, tutorialStep } from '../lib/tutorial'

it('prefers eligible designated issues and falls back only within the chosen role', () => {
  const open = { abuse_flagged: 0, is_closed: 0, discussion_end_date: null, opinion_count: 1 } as const
  const today = '2026-12-18'
  const issues = [
    { ...open, id: 1, status: 'published' },
    { ...open, id: 2, status: 'published', discussion_end_date: today },
    { ...open, id: 3, status: 'collecting' },
    { ...open, id: 4, status: 'summarizing' },
    { ...open, id: 5, status: 'published', is_closed: 1 },
    { ...open, id: 6, status: 'published', discussion_end_date: '2026-12-17' },
    { ...open, id: 7, status: 'collecting', abuse_flagged: 1 },
    { ...open, id: 8, status: 'published', opinion_count: 0 },
  ] as const
  const designated = tutorialOptions(issues, [2, 5, 6, 7, 8], 'citizen', today)
  expect(designated).toEqual({ available: [issues[1]], fallback: false })
  expect(tutorialOptions(issues, [2, 7], 'volunteer', today)).toEqual({ available: [issues[2], issues[3]], fallback: true })
  expect(tutorialOptions(issues, [3, 5, 6, 8], 'citizen', today)).toEqual({ available: [issues[0], issues[1]], fallback: true })
  expect(tutorialOptions(issues.slice(4), [5, 6, 7, 8], 'citizen', today)).toEqual({ available: [], fallback: false })
})

it('cannot skip a step, credit another issue, or share an opinion before a successful guided post', () => {
  const chosen = { ...startTutorial('citizen'), issueId: 10 }
  const entered = advanceTutorial(chosen, 10, 'enter')
  expect(advanceTutorial(entered, 10, 'vote')).toBe(entered)
  const read = advanceTutorial(entered, 10, 'background')
  expect(advanceTutorial(read, 99, 'vote')).toBe(read)
  const voted = advanceTutorial(read, 10, 'vote')
  expect(advanceTutorial(voted, 10, 'post', 25)).toBe(voted)
  const copiedPrompt = { ...voted, copiedOpinionPrompt: true }
  expect(advanceTutorial(copiedPrompt, 10, 'post')).toBe(copiedPrompt)
  const posted = advanceTutorial(copiedPrompt, 10, 'post', 25)
  expect(parseTutorial(JSON.stringify(posted))).toEqual(posted)
  expect(posted.opinionId).toBe(25)
  expect(advanceTutorial(posted, 10, 'synthesis')).toBe(posted)
  const shared = advanceTutorial(posted, 10, 'share')
  expect(tutorialStep(shared)).toBe('synthesis')
  expect(tutorialStep(advanceTutorial(shared, 10, 'synthesis'))).toBeUndefined()
  expect(parseTutorial(JSON.stringify({ ...posted, issueId: null }))).toBeNull()
})

it('keeps the tutorial minimized when an action advances it and the next page restores it', () => {
  const reading = { ...startTutorial('citizen'), issueId: 10, completed: 1, minimized: true }
  const voting = advanceTutorial(reading, 10, 'background')
  const restored = parseTutorial(JSON.stringify(voting))
  expect(restored?.minimized).toBe(true)
  expect(restored && tutorialStep(restored)).toBe('vote')
})

it('opens a new tutorial or an older saved tutorial expanded', () => {
  const fresh = startTutorial('citizen')
  expect(fresh.minimized).toBe(false)
  expect(parseTutorial(JSON.stringify({ ...fresh, minimized: undefined }))).toEqual(fresh)
})

it('hands off to a clean citizen tutorial only after the volunteer sequence', () => {
  let progress: ReturnType<typeof startTutorial> = { ...startTutorial('volunteer'), issueId: 20, fallback: true, minimized: true }
  for (const step of ['enter', 'library', 'contribute', 'prompt', 'submit'] as const) {
    expect(advanceTutorial(progress, 20, 'citizen')).toBe(progress)
    progress = advanceTutorial(progress, 20, step)
  }
  expect(advanceTutorial(progress, 20, 'citizen')).toEqual({ ...startTutorial('citizen'), minimized: true })
})
