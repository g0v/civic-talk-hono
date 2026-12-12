// 解析議題截止日期並以台北日期判定討論是否開放。
const dateInTaipei = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Taipei',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})
const millisecondsPerDay = 86_400_000

export function taipeiDate(now: Date = new Date()): string {
  const parts = dateInTaipei.formatToParts(now)
  const year = parts.find(part => part.type === 'year')!.value.padStart(4, '0')
  const month = parts.find(part => part.type === 'month')!.value
  const day = parts.find(part => part.type === 'day')!.value
  return `${year}-${month}-${day}`
}

export function isValidDiscussionEndDate(value: unknown, today: string): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < today) return false
  const date = new Date(`${value}T00:00:00Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export function discussionDaysLeft(end: string | null | undefined, today: string): number | null {
  if (!end) return null
  return (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / millisecondsPerDay
}
