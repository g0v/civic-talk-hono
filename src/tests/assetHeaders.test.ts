import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vite-plus/test'

/** 取出 public/_headers 中指定路徑的標頭設定（名稱轉小寫）。 */
function headersFor(path: string): Record<string, string> {
  const source = readFileSync(new URL('../../public/_headers', import.meta.url), 'utf8')
  const headers: Record<string, string> = {}
  let current = ''
  for (const line of source.split(/\r?\n/)) {
    if (!line.trim()) continue
    if (!/^\s/.test(line)) {
      current = line.trim()
      continue
    }
    if (current !== path) continue
    const separator = line.indexOf(':')
    headers[line.slice(0, separator).trim().toLowerCase()] = line.slice(separator + 1).trim()
  }
  return headers
}

describe('靜態資產的標頭', () => {
  it('社群守則明示 UTF-8，瀏覽器直接開啟不會變成亂碼（#294）', () => {
    expect(headersFor('/rules/community-guidelines.md')['content-type']).toBe('text/markdown; charset=utf-8')
  })
})
