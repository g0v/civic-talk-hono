export const HOME_ISSUE_COUNTDOWN_SECONDS = 5
const STORAGE_KEY = 'civic_home_issue_auto_enter'

export function readHomeIssueAutoEnterPreference(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) !== 'off'
  } catch {
    return true
  }
}

export function saveHomeIssueAutoEnterPreference(enabled: boolean): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, enabled ? 'on' : 'off')
  } catch {
    // 無法儲存時，目前頁面的選擇仍生效。
  }
}

export function startHomeIssueCountdown(onTick: (seconds: number | null) => void, onElapsed: () => void): () => void {
  const listeners = new AbortController()
  const deadline = performance.now() + HOME_ISSUE_COUNTDOWN_SECONDS * 1000
  let timer: ReturnType<typeof setTimeout>

  function cancel(): void {
    if (listeners.signal.aborted) return
    clearTimeout(timer)
    listeners.abort()
    onTick(null)
  }

  function tick(): void {
    const remaining = deadline - performance.now()
    if (remaining <= 0) {
      cancel()
      onElapsed()
      return
    }
    const seconds = Math.ceil(remaining / 1000)
    onTick(seconds)
    timer = setTimeout(tick, Math.ceil(remaining - (seconds - 1) * 1000))
  }

  const options = { capture: true, passive: true, signal: listeners.signal }
  // 不監聽 scroll：開啟預覽時自己的平滑捲動不是使用者操作。
  for (const event of ['pointerdown', 'touchstart', 'wheel', 'keydown', 'click', 'focusin', 'popstate', 'pagehide']) {
    window.addEventListener(event, cancel, options)
  }
  document.addEventListener('visibilitychange', cancel, options)
  tick()
  return cancel
}
