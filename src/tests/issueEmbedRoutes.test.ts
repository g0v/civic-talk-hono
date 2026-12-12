// 驗證議題嵌入路由、狀態碼與安全標頭。
import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { HTTPException } from 'hono/http-exception'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import app, { createApp } from '../index'
import { renderHeadTags } from '../ssr/heads'

const origin = 'https://civic.example.test'
const denied = "frame-ancestors 'none'"
const authHandler = vi.hoisted(() => vi.fn((request: Request) => {
  if (new URL(request.url).pathname.endsWith('/callback/github')) {
    return Response.redirect('https://civic.example.test/profile', 302)
  }
  return new Response('<!doctype html><title>Authentication</title>', { headers: { 'Content-Type': 'text/html' } })
}))
vi.mock('../auth/createAuth', () => ({ createAuth: () => ({ handler: authHandler }) }))

describe('主站文件防嵌入', () => {
  it.each([
    ['/admin', 200],
    ['/profile', 200],
    ['/embed/admin', 404],
    ['/issues/99?embed=1', 404],
    ['/api/auth/sign-in', 200],
    ['/api/auth/callback/github', 302],
    ['/admin.html', 301],
    ['/issue.html?id=99', 302],
  ])('%s 不是可嵌入文件', async (path, status) => {
    const env = { DB: { prepare: () => ({ bind: () => ({ first: async () => null }) }) } }
    const response = await app.request(`${origin}${path}`, undefined, env)
    expect(response.status).toBe(status)
    expect(response.headers.get('Content-Security-Policy')).toBe(denied)
    expect(response.headers.get('X-Frame-Options')).toBe('DENY')
  })

  it('ASSETS HTML 保留原有非 framing 政策，不能自行取得例外', async () => {
    const document = '<!doctype html><title>Asset</title>'
    const env = { ASSETS: { fetch: async () => new Response(document, {
      status: 403,
      headers: {
        'Content-Type': 'text/html; charset=UTF-8',
        'Content-Security-Policy': "script-src 'self'; FrAmE-AnCeStOrS *, frame-ancestors https:; img-src 'none'; report-uri /csp",
        'X-Frame-Options': 'SAMEORIGIN',
      },
    }) } }
    const response = await app.request(`${origin}/embed/admin`, undefined, env)
    expect(response.status).toBe(403)
    await expect(response.text()).resolves.toBe(document)
    expect(response.headers.get('Content-Security-Policy')).toBe("script-src 'self', img-src 'none'; report-uri /csp, frame-ancestors 'none'")
    expect(response.headers.get('X-Frame-Options')).toBe('DENY')
  })

  it.each([
    ['/styles.css', 'text/css'],
    ['/js/civic.js', 'text/javascript'],
    ['/licenses/client.txt', 'text/plain'],
  ])('%s 不加入 HTML framing 標頭', async (path, contentType) => {
    const env = { ASSETS: { fetch: async () => new Response('asset', { headers: { 'Content-Type': contentType } }) } }
    const response = await app.request(`${origin}${path}`, undefined, env)
    expect(response.headers.get('Content-Type')).toBe(contentType)
    expect(response.headers.get('Content-Security-Policy')).toBeNull()
    expect(response.headers.get('X-Frame-Options')).toBeNull()
  })

  it('維持 Auth 管理 HTTP 端點封鎖與 JSON MIME', async () => {
    authHandler.mockClear()
    const response = await app.request(`${origin}/api/auth/admin/list-users`)
    expect(response.status).toBe(404)
    expect(response.headers.get('Content-Type')).toMatch(/^application\/json\b/)
    expect(response.headers.get('Content-Security-Policy')).toBeNull()
    expect(response.headers.get('X-Frame-Options')).toBeNull()
    expect(authHandler).not.toHaveBeenCalled()
  })
})

describe('專用嵌入入口', () => {
  const renderRoutes = createApp(async page => {
    const body = page.kind === 'issue' ? page.data.content.view : 'embed-error'
    return `<!doctype html><html lang="${page.query.language}" class="${page.query.theme}"><head>${renderHeadTags(page.head)}</head><body>${body}</body></html>`
  })
  const migrations = new URL('../../migrations/', import.meta.url)
  let sqlite: DatabaseSync

  const forbidden = vi.fn(() => { throw new Error('Embed must not use authentication, generation, or background work') })
  const context = { waitUntil: forbidden, passThroughOnException: forbidden, props: {} }
  const bindings = () => ({
    DB: { async batch(statements: { all(): Promise<unknown> }[]) { return Promise.all(statements.map(statement => statement.all())) }, prepare: (sql: string) => ({
      bind(...params: SQLInputValue[]) {
        return {
          first: async () => sqlite.prepare(sql).get(...params) ?? null,
          all: async () => ({ results: sqlite.prepare(sql).all(...params) }),
        }
      },
    }) },
    DB_AUTH: { prepare: forbidden },
    AI: { run: forbidden },
    OPINION_SYNTHESIS_WORKFLOW: { create: forbidden },
    EVIDENCE_WORKFLOW: { create: forbidden },
  })

  beforeEach(() => {
    forbidden.mockClear()
    sqlite = new DatabaseSync(':memory:')
    for (const name of readdirSync(migrations).filter(name => name.endsWith('.sql')).sort()) {
      sqlite.exec(readFileSync(new URL(name, migrations), 'utf8'))
    }
    sqlite.exec(`
      DELETE FROM ct_issues;
      INSERT INTO ct_issues (id, title, abuse_flagged) VALUES (1, '公開 & 議題', 0), (2, 'private-title', 1);
      PRAGMA query_only = ON;
    `)
  })
  afterEach(() => sqlite.close())

  it('正式 app 使用真實唯讀 SSR 殼，錯誤時也不載入互動主站', async () => {
    for (const [path, status, expected] of [
      ['/embed/issues/1?view=opinions&language=fr&theme=dark', 200, '公開 &amp; 議題'],
      ['/embed/issues/2?language=fr&theme=dark', 404, 'Civic Talk · 404'],
    ] as const) {
      const response = await app.request(`${origin}${path}`, { headers: { Cookie: 'fixture=private-cookie' } }, bindings(), context)
      expect(response.status).toBe(status)
      expectEmbedHeaders(response)
      const body = await response.text()
      expect(body).toContain(expected)
      expect(body).toMatch(/<html lang="fr"[^>]+class="dark"/)
      expect(body).toContain('href="/styles.css"')
      expect(body).not.toMatch(/<script\b|<form\b|__SSR_STATE__|fonts\.google|private-cookie|private-title/)
    }
    expect(forbidden).not.toHaveBeenCalled()
  })

  function expectEmbedHeaders(response: Response) {
    expect(response.headers.get('Content-Type')).toBe('text/html; charset=utf-8')
    expect(response.headers.get('Content-Security-Policy')?.split('; ')).toEqual([
      'frame-ancestors https:',
      "default-src 'none'",
      "style-src 'self'",
      "base-uri 'none'",
      "form-action 'none'",
      'sandbox allow-same-origin allow-top-navigation-by-user-activation',
    ])
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect(response.headers.get('Referrer-Policy')).toBe('no-referrer')
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff')
    for (const header of ['X-Frame-Options', 'Set-Cookie', 'Access-Control-Allow-Origin', 'Access-Control-Allow-Credentials']) {
      expect(response.headers.has(header)).toBe(false)
    }
  }

  it.each([
    ['', 'briefing', 'zh-TW', 'light'],
    ['?view=synthesis&language=ja', 'synthesis', 'ja', 'light'],
    ['?view=opinions&language=fr&theme=dark', 'opinions', 'fr', 'dark'],
  ])('匿名資料與 metadata 不受請求身分與父站標頭影響：%s', async (search, view, language, theme) => {
    const url = `${origin}/embed/issues/1${search}`
    const anonymous = await renderRoutes.request(url, undefined, bindings(), context)
    const credentialed = await renderRoutes.request(url, { headers: {
      Cookie: 'better-auth.session_token=private-cookie',
      Authorization: 'Bearer private-token',
      Origin: 'https://parent.example.test',
      Referer: 'https://parent.example.test/private-path',
      'Sec-Fetch-Site': 'cross-site',
    } }, bindings(), context)

    expect(anonymous.status).toBe(200)
    expect(credentialed.status).toBe(200)
    expectEmbedHeaders(anonymous)
    expect([...credentialed.headers]).toEqual([...anonymous.headers])
    const html = await anonymous.text()
    await expect(credentialed.text()).resolves.toBe(html)
    expect(html).toContain(`<html lang="${language}" class="${theme}">`)
    expect(html).toContain(`<body>${view}</body>`)
    expect(html).toContain('<title>公開 &amp; 議題 — Civic Talk</title>')
    expect(html).toContain(`<link rel="canonical" href="${origin}/issues/1" />`)
    expect(html).toContain('<meta name="robots" content="noindex" />')
    expect(html).not.toMatch(/private-cookie|private-token|parent\.example/)
    expect(forbidden).not.toHaveBeenCalled()
  })

  it.each([
    ['/embed/issues/1', 200],
    ['/embed/issues/1?theme=', 400],
    ['/embed/issues/2', 404],
  ])('HEAD 保留 GET 狀態及標頭但不送正文：%s', async (path, status) => {
    const get = await renderRoutes.request(`${origin}${path}`, undefined, bindings(), context)
    const head = await renderRoutes.request(`${origin}${path}`, { method: 'HEAD' }, bindings(), context)
    expect(head.status).toBe(status)
    expect(head.status).toBe(get.status)
    expect([...head.headers]).toEqual([...get.headers])
    expect(head.body).toBeNull()
  })

  it.each([
    '/embed/issues', '/embed/issues/', '/embed/issues/0', '/embed/issues/01', '/embed/issues/-1',
    '/embed/issues/1e0', '/embed/issues/%31', '/embed/issues/9007199254740992',
  ])('非法或缺失的 ID 不進資料庫：%s', async path => {
    const response = await renderRoutes.request(`${origin}${path}`, undefined, { DB: { prepare: forbidden } }, context)
    expect(response.status).toBe(404)
    expectEmbedHeaders(response)
    const missing = await renderRoutes.request(`${origin}/embed/issues/999`, undefined, bindings(), context)
    await expect(response.text()).resolves.toBe(await missing.text())
    expect(forbidden).not.toHaveBeenCalled()
  })

  it('非公開與不存在的議題使用相同 404 安全殼', async () => {
    const path = '/embed/issues/2'
    const response = await renderRoutes.request(`${origin}${path}`, undefined, bindings(), context)
    const missing = await renderRoutes.request(`${origin}/embed/issues/999`, undefined, bindings(), context)
    expect(response.status).toBe(404)
    expectEmbedHeaders(response)
    const html = await response.text()
    await expect(missing.text()).resolves.toBe(html)
    expect(html).toContain('<body>embed-error</body>')
    expect(html).not.toMatch(/private-title|rel="canonical"|<script/i)
  })

  it.each(['role=admin', 'origin=https://example.test', 'view=briefing&view=opinions', 'language=ko', 'theme='])('非法 query 不進資料庫：%s', async search => {
    const response = await renderRoutes.request(`${origin}/embed/issues/1?${search}`, undefined, { DB: { prepare: forbidden } }, context)
    expect(response.status).toBe(400)
    expectEmbedHeaders(response)
    expect(forbidden).not.toHaveBeenCalled()
  })

  it.each(['POST', 'OPTIONS'])('%s 只回 405 與允許方法，不進資料庫', async method => {
    const response = await renderRoutes.request(`${origin}/embed/issues/1`, { method }, { DB: { prepare: forbidden } }, context)
    expect(response.status).toBe(405)
    expect(response.headers.get('Allow')).toBe('GET, HEAD')
    expectEmbedHeaders(response)
    expect(forbidden).not.toHaveBeenCalled()
  })

  it('D1 失敗回安全 503，不揭露原始例外', async () => {
    const env = { DB: { prepare: () => { throw new Error('private-d1-error') } } }
    const response = await renderRoutes.request(`${origin}/embed/issues/1`, undefined, env, context)
    expect(response.status).toBe(503)
    expectEmbedHeaders(response)
    const html = await response.text()
    expect(html).toContain('<body>embed-error</body>')
    expect(html).not.toMatch(/private-d1-error|<script/i)
  })

  it('renderer 例外不是資料庫 503，也不能取得嵌入例外', async () => {
    const broken = createApp(async () => {
      throw new HTTPException(500, { res: new Response('<title>Failure</title>', { status: 500, headers: { 'Content-Type': 'text/html' } }) })
    })
    const response = await broken.request(`${origin}/embed/issues/1`, undefined, bindings(), context)
    expect(response.status).toBe(500)
    expect(response.headers.get('Content-Security-Policy')).toBe(denied)
    expect(response.headers.get('X-Frame-Options')).toBe('DENY')
  })

  it.each([
    ['/embed/issues/1/more', 404],
    ['/embed/issues/1/', 404],
    ['/%65mbed/issues/1', 404],
    ['/issues/1?embed=1', 200],
  ])('不靠路徑前綴或 query 豁免其他 HTML：%s', async (path, status) => {
    const response = await renderRoutes.request(`${origin}${path}`, undefined, bindings(), context)
    expect(response.status).toBe(status)
    expect(response.headers.get('Content-Security-Policy')).toBe(denied)
    expect(response.headers.get('X-Frame-Options')).toBe('DENY')
  })

  it('RSS 維持原始 MIME，無 HTML framing 標頭', async () => {
    const response = await renderRoutes.request(`${origin}/rss.xml`, undefined, bindings(), context)
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toMatch(/^application\/rss\+xml\b/)
    expect(response.headers.get('Content-Security-Policy')).toBeNull()
    expect(response.headers.get('X-Frame-Options')).toBeNull()
  })
})
