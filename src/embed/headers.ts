// 定義公開嵌入頁面使用的安全與快取標頭。
import type { MiddlewareHandler } from 'hono'

const embedResponses = new WeakSet<Response>()
const embedPolicy = [
  'frame-ancestors https:',
  "default-src 'none'",
  "style-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  'sandbox allow-same-origin allow-top-navigation-by-user-activation',
].join('; ')

export function embedHtml(html: string, status: 200 | 400 | 404 | 405 | 503): Response {
  const headers = new Headers({
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': embedPolicy,
    'Cache-Control': 'private, no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
  })
  if (status === 405) headers.set('Allow', 'GET, HEAD')
  const response = new Response(html, { status, headers })
  embedResponses.add(response)
  return response
}

function isDocumentResponse(response: Response): boolean {
  const type = response.headers.get('Content-Type')?.split(';', 1)[0]?.trim().toLowerCase()
  if (type === 'text/html' || type === 'application/xhtml+xml') return true
  // Hono 舊網址和 OAuth 導向可沒有 MIME；一般非 HTML API/資產不改標頭。
  return (!type || type === 'text/plain') && [301, 302, 303, 307, 308].includes(response.status) && response.headers.has('Location')
}

export const protectDocumentFraming: MiddlewareHandler = async (c, next) => {
  await next()
  const response = c.res
  if (embedResponses.has(response) || !isDocumentResponse(response)) return

  // 保留個別 CSP 政策的邊界，避免合併後使重複的非 framing directives 失去效力。
  const policies = (response.headers.get('Content-Security-Policy') ?? '')
    .split(',')
    .map(policy =>
      policy
        .split(';')
        .map(directive => directive.trim())
        .filter(directive => directive && !/^frame-ancestors(?:[\t\n\f\r ]|$)/i.test(directive))
        .join('; ')
    )
    .filter(Boolean)
  // 不直接修改 Auth 或 ASSETS 傳回的標頭，它們可能是 immutable。
  c.header('Content-Security-Policy', [...policies, "frame-ancestors 'none'"].join(', '))
  c.header('X-Frame-Options', 'DENY')
}
