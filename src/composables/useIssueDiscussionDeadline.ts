// 根據台北日期判定議題投稿及投票的截止狀態。
import { computed, onBeforeUnmount, ref, watch, type Ref } from 'vue'
import type { Issue } from '../db/queries'
import { discussionDaysLeft } from '../lib/discussionDeadline'
import { useDiscussionToday } from './useDiscussionToday'

type IssueDeadline = Pick<Issue, 'id' | 'discussion_end_date'>

export function useIssueDiscussionDeadline<T extends IssueDeadline>(issue: Ref<T | null>, initialToday: string | undefined, refreshVotes?: () => Promise<boolean>) {
  const discussionToday = useDiscussionToday(initialToday, () => void refreshDeadline())
  const refusedEndDate = ref<string | null>()
  const discussionEnded = computed(() => {
    const endDate = issue.value?.discussion_end_date
    return (discussionDaysLeft(endDate, discussionToday.value) ?? 0) < 0 || (refusedEndDate.value !== undefined && endDate === refusedEndDate.value)
  })
  let request: AbortController | undefined
  let votesNeedRefresh = false

  watch(
    () => issue.value?.discussion_end_date,
    () => {
      refusedEndDate.value = undefined
    },
    { flush: 'sync' }
  )
  onBeforeUnmount(() => request?.abort())

  async function refreshDeadline(afterRefusal = false) {
    const snapshot = issue.value
    if (!snapshot) return
    request?.abort()
    const { signal } = (request = new AbortController())
    try {
      const res = await fetch(`/api/issues/${snapshot.id}`, { signal })
      if (!res.ok) return
      const { issue: latest } = (await res.json()) as { issue: IssueDeadline }
      if (signal.aborted || issue.value !== snapshot) return
      // 切回頁面時即使日期相同，也可能已被改回原值；允許重新確認投票資格。
      if (!afterRefusal && refusedEndDate.value !== undefined) {
        refusedEndDate.value = undefined
        votesNeedRefresh = true
      }
      if (latest.discussion_end_date !== snapshot.discussion_end_date) {
        votesNeedRefresh = true
        issue.value = { ...snapshot, discussion_end_date: latest.discussion_end_date }
      }
      if (!discussionEnded.value && votesNeedRefresh && refreshVotes && (await refreshVotes()) && !signal.aborted) votesNeedRefresh = false
    } catch {
      // 暫時查詢失敗時保留既有畫面，下次切回頁面再查。
    }
  }

  function markDiscussionEnded() {
    if (!issue.value) return
    refusedEndDate.value = issue.value.discussion_end_date
    void refreshDeadline(true)
  }

  async function consumeDiscussionEnded(response: Response, submittedEndDate: string | null | undefined): Promise<boolean> {
    if (response.status !== 409) return false
    const body: unknown = await response.json().catch(() => null)
    if (typeof body !== 'object' || body === null || !('error' in body) || body.error !== 'discussion_ended') return false
    if (issue.value?.discussion_end_date === submittedEndDate) markDiscussionEnded()
    return true
  }

  return { discussionToday, discussionEnded, markDiscussionEnded, consumeDiscussionEnded }
}
