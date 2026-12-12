// 正規化素材正文並驗證 Unicode 字數上限。
export const MATERIAL_CONTENT_MAX_CHARS = 10_000

export function normalizeMaterialContent(content: string): string {
  return content.trim()
}

export function materialContentLength(content: string): number {
  let count = 0
  for (const _character of normalizeMaterialContent(content)) count++
  return count
}

export function isMaterialContentTooLong(content: string): boolean {
  return materialContentLength(content) > MATERIAL_CONTENT_MAX_CHARS
}
