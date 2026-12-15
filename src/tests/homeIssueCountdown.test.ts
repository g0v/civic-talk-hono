import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test'
import { readHomeIssueAutoEnterPreference, saveHomeIssueAutoEnterPreference, startHomeIssueCountdown } from '../client/homeIssueCountdown'

const browser = new EventTarget()
const page = new EventTarget()

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
  vi.stubGlobal('window', browser)
  vi.stubGlobal('document', page)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('counts down and enters the issue only after five seconds without interaction', () => {
  const displayed: (number | null)[] = []
  const enter = vi.fn()
  const cancel = startHomeIssueCountdown(seconds => displayed.push(seconds), enter)
  try {
    browser.dispatchEvent(new Event('scroll'))
    vi.advanceTimersByTime(4999)
    expect(displayed).toEqual([5, 4, 3, 2, 1])
    expect(enter).not.toHaveBeenCalled()

    vi.advanceTimersByTime(1)
    expect(enter).toHaveBeenCalledTimes(1)
    expect(displayed.at(-1)).toBeNull()
  } finally {
    cancel()
  }
})

it.each([
  ['wheel', browser],
  ['pointerdown', browser],
  ['touchstart', browser],
  ['keydown', browser],
  ['click', browser],
  ['focusin', browser],
  ['popstate', browser],
  ['pagehide', browser],
  ['visibilitychange', page],
] as const)('cancels at %s and never restarts the same preview', (event, target) => {
  let displayed: number | null = null
  const enter = vi.fn()
  const cancel = startHomeIssueCountdown(seconds => {
    displayed = seconds
  }, enter)
  try {
    vi.advanceTimersByTime(4999)
    expect(displayed).toBe(1)
    target.dispatchEvent(new Event(event))
    expect(displayed).toBeNull()
    vi.advanceTimersByTime(10000)
    expect(enter).not.toHaveBeenCalled()
    expect(displayed).toBeNull()
  } finally {
    cancel()
  }
})

it('defaults to automatic entry and remembers both preference changes', () => {
  const settings = new Map<string, string>()
  vi.stubGlobal('window', {
    localStorage: {
      getItem: (key: string) => settings.get(key) ?? null,
      setItem: (key: string, value: string) => settings.set(key, value),
    },
  })

  expect(readHomeIssueAutoEnterPreference()).toBe(true)
  saveHomeIssueAutoEnterPreference(false)
  expect(readHomeIssueAutoEnterPreference()).toBe(false)
  saveHomeIssueAutoEnterPreference(true)
  expect(readHomeIssueAutoEnterPreference()).toBe(true)
})
