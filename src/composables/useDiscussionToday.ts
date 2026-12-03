import { onMounted, onUnmounted, ref } from 'vue'
import { taipeiDate } from '../lib/discussionDeadline'

export function useDiscussionToday(initial?: string) {
  const today = ref(initial ?? taipeiDate())
  let timer: ReturnType<typeof setTimeout> | undefined

  function refreshToday() {
    clearTimeout(timer)
    const now = new Date()
    today.value = taipeiDate(now)
    // 台北現行 UTC+08:00；從今天起點算到下一個台北午夜。
    const nextMidnight = Date.parse(`${today.value}T00:00:00+08:00`) + 86_400_000
    timer = setTimeout(refreshToday, nextMidnight - now.getTime())
  }

  onMounted(() => {
    refreshToday()
    window.addEventListener('focus', refreshToday)
  })
  onUnmounted(() => {
    clearTimeout(timer)
    window.removeEventListener('focus', refreshToday)
  })
  return today
}
