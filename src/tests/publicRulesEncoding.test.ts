// 驗證公開社群守則以 UTF-8 的 markdown 類型提供，避免瀏覽器直接開啟時出現亂碼。
import { describe, expect, it } from 'vite-plus/test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = process.cwd()

describe('公開社群守則的編碼', () => {
  it('public/_headers 為 rules/community-guidelines.md 指定 UTF-8 的 Content-Type', () => {
    const headers = readFileSync(join(root, 'public/_headers'), 'utf8')
    const blocks = headers
      .split(/\r?\n\s*\r?\n/)
      .map(block =>
        block
          .split(/\r?\n/)
          .map(line => line.trim())
          .filter(Boolean)
      )
      .filter(lines => lines.length > 0)
    const rule = blocks.find(lines => lines[0] === '/rules/community-guidelines.md')
    expect(rule).toBeDefined()
    const contentType = rule?.find(line => line.toLowerCase().startsWith('content-type:'))
    expect(contentType?.toLowerCase()).toMatch(/text\/markdown;\s*charset=utf-8/)
  })

  it('public/rules/community-guidelines.md 是有效的 UTF-8', () => {
    const bytes = readFileSync(join(root, 'public/rules/community-guidelines.md'))
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    expect(text).toContain('# Civic Talk 社群守則')
    expect(text).not.toContain('\uFFFD')
  })
})
