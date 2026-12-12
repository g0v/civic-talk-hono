// 驗證台北日期跨日後議題截止狀態的更新。
import { createRenderer, ref } from 'vue'
import { expect, it, vi } from 'vite-plus/test'
import { useIssueDiscussionDeadline } from '../composables/useIssueDiscussionDeadline'
import type { Issue } from '../db/queries'

it('reopens participation when the page becomes visible without a window focus event', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-03T16:00:00Z'))
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  vi.stubGlobal('document', document)
  vi.stubGlobal('window', new EventTarget())
  const issue = ref<Issue>({
    id: 1, title: 'Test issue', description: null, status: 'published', polis_id: null, created_at: '',
    discussion_end_date: '2026-12-03', tags: [], is_closed: 0, closure_reason: null, closure_changed_at: null,
    abuse_flagged: 0, author_name: null, author_email: null,
  })
  const get = vi.fn(async () => Response.json({ issue: { ...issue.value, discussion_end_date: null } }))
  vi.stubGlobal('fetch', get)
  const refreshVotes = vi.fn(async () => true)
  const renderer = createRenderer({
    createElement: () => ({}), createComment: () => ({}), createText: () => ({}),
    insert() {}, remove() {}, patchProp() {}, setText() {}, setElementText() {},
    parentNode: () => null, nextSibling: () => null,
  })
  let deadline: ReturnType<typeof useIssueDiscussionDeadline> | undefined
  const app = renderer.createApp({
    setup() {
      deadline = useIssueDiscussionDeadline(issue, '2026-12-04', refreshVotes)
      return () => null
    },
  })
  try {
    app.mount({})
    expect(deadline?.discussionEnded.value).toBe(true)
    document.visibilityState = 'hidden'
    document.dispatchEvent(new Event('visibilitychange'))
    expect(get).not.toHaveBeenCalled()
    document.visibilityState = 'visible'
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(0)
    expect(get).toHaveBeenCalledExactlyOnceWith('/api/issues/1', { signal: expect.any(AbortSignal) })
    expect(deadline?.discussionEnded.value).toBe(false)
    expect(refreshVotes).toHaveBeenCalledTimes(1)
  } finally {
    app.unmount()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  }
})
