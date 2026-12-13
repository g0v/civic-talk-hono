// 提供會在瀏覽器更新的台北日期。
import { onMounted, onUnmounted, ref } from 'vue'
import { taipeiDate } from '../lib/discussionDeadline'

export function useDiscussionToday(initial?: string, onRefresh?: () => void) {
  const today = ref(initial ?? taipeiDate())
  let timer: ReturnType<typeof setTimeout> | undefined

  function refreshToday() {
    clearTimeout(timer)
    const now = new Date()
    today.value = taipeiDate(now)
    // 台北現行 UTC+08:00；從今天起點算到下一個台北午夜。
    const nextMidnight = Date.parse(`${today.value}T00:00:00+08:00`) + 86_400_000
    timer = setTimeout(refresh, nextMidnight - now.getTime())
  }

  function refresh() {
    refreshToday()
    onRefresh?.()
  }

  function refreshWhenVisible() {
    if (document.visibilityState === 'visible') refresh()
  }

  onMounted(() => {
    const initialToday = today.value
    refreshToday()
    if (initialToday !== today.value) onRefresh?.()
    window.addEventListener('focus', refreshWhenVisible)
    document.addEventListener('visibilitychange', refreshWhenVisible)
  })
  onUnmounted(() => {
    clearTimeout(timer)
    window.removeEventListener('focus', refreshWhenVisible)
    document.removeEventListener('visibilitychange', refreshWhenVisible)
  })
  return today
}
