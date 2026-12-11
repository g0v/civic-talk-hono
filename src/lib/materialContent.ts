export const MATERIAL_CONTENT_MAX_CHARS = 10_000

export function isMaterialContentTooLong(content: string): boolean {
  let count = 0
  for (const _character of content) {
    if (++count > MATERIAL_CONTENT_MAX_CHARS) return true
  }
  return false
}
