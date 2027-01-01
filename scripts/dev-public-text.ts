import { existsSync, readFileSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { Plugin } from 'vite'

// Vite 直接提供 public 檔案時會略過 Cloudflare。只同步本專案使用的
// Content-Type 規則，支援精確路徑與一個可跨目錄的 *。
function readContentTypes(file: string) {
  const rules = new Map<string, string>()
  if (!existsSync(file)) return rules
  let pattern = ''
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const text = line.trim()
    if (!text || text.startsWith('#')) continue
    if (!/^\s/.test(line)) {
      pattern = text.indexOf('*') === text.lastIndexOf('*') ? text : ''
      continue
    }
    const match = /^content-type:\s*(.+)$/i.exec(text)
    if (match && pattern.startsWith('/')) rules.set(pattern, match[1])
  }
  return rules
}

function matches(pattern: string, pathname: string) {
  const [prefix, suffix] = pattern.split('*')
  if (suffix === undefined) return pathname === prefix
  return pathname.length >= prefix.length + suffix.length && pathname.startsWith(prefix) && pathname.endsWith(suffix)
}

export function devPublicText(): Plugin {
  return {
    name: 'civic-dev-public-text',
    configureServer(server) {
      const { publicDir } = server.config
      const file = resolve(publicDir, '_headers')
      let rules = readContentTypes(file)
      server.watcher.on('all', (_, changed) => {
        if (resolve(changed) === file) rules = readContentTypes(file)
      })

      server.middlewares.use(async (request, response, next) => {
        if (request.method !== 'GET' && request.method !== 'HEAD') return next()
        const url = request.url ?? ''
        const [path, query] = url.split('?')
        if (/(^|&)(raw|url|import)(=|&|$)/.test(query ?? '')) return next()

        let pathname: string
        try {
          pathname = decodeURI(path)
        } catch {
          return next()
        }
        if (!pathname.startsWith('/') || pathname.includes('\\') || pathname.split('/').includes('..')) return next()

        for (const [pattern, contentType] of rules) {
          if (!matches(pattern, pathname)) continue
          const entry = await stat(join(publicDir, pathname)).catch(() => undefined)
          if (entry?.isFile()) response.setHeader('Content-Type', contentType)
          break
        }
        next()
      })
    },
  }
}
