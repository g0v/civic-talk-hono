// 驗證素材查核 API 的授權、輸入限制及核心服務轉送。
import { Hono } from 'hono'
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { registerApiRoutes } from '../api/routes'

const authContext = vi.hoisted(() => ({
  current: null as null | {
    user: { id: string; name: string; email: string; image: null }
    role: 'user'
    banned: boolean
    nameChangeCooldownDays: null
  },
}))

vi.mock('../auth/authorization', () => ({
  isAdminRole: () => false,
  tryGetAuthContext: vi.fn(async () => authContext.current),
}))

function testApp() {
  const app = new Hono<{ Bindings: Record<string, unknown> }>()
  registerApiRoutes(app as never)
  return app
}

function signedInUser(banned = false) {
  return {
    user: { id: 'user-1', name: 'User', email: 'user@example.com', image: null },
    role: 'user' as const,
    banned,
    nameChangeCooldownDays: null,
  }
}

describe('POST /api/fact-check', () => {
  beforeEach(() => {
    authContext.current = null
    vi.restoreAllMocks()
  })

  it('未登入時回 401，且不呼叫核心 Worker', async () => {
    const fetch = vi.fn()
    const response = await testApp().request(
      '/api/fact-check',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '待查核主張' }),
      },
      { FACT_CHECK_CORE: { fetch } } as never
    )

    expect(response.status).toBe(401)
    expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('登入後以 Service Binding 轉送 trim 後的正文，不洩漏 session Cookie', async () => {
    authContext.current = signedInUser()
    const coreBody = {
      status: 'completed',
      moderation: { decision: 'allow' },
      verdict: 'supported',
      factuality: 0.9,
      confidence: 0.8,
      feedback: 'ok',
    }
    const fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(_input).toBe('https://fact-check-core/fact-check')
      expect(init?.method).toBe('POST')
      expect(new Headers(init?.headers).get('Cookie')).toBeNull()
      expect(new Headers(init?.headers).get('Authorization')).toBeNull()
      await expect(new Response(init?.body).json()).resolves.toEqual({ text: '待查核主張', url: 'https://example.com' })
      return Response.json(coreBody, {
        headers: {
          'Cache-Control': 'no-store',
          'X-Request-Id': 'request-1',
          'X-Fact-Check-Cache': 'MISS',
        },
      })
    })

    const response = await testApp().request(
      '/api/fact-check',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: 'better-auth.session_token=secret',
          Authorization: 'Bearer test-token',
        },
        body: JSON.stringify({ text: ' \n待查核主張　', url: 'https://example.com' }),
      },
      { FACT_CHECK_CORE: { fetch } } as never
    )

    expect(fetch).toHaveBeenCalledOnce()
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(response.headers.get('X-Request-Id')).toBe('request-1')
    expect(response.headers.get('X-Fact-Check-Cache')).toBe('MISS')
    await expect(response.json()).resolves.toEqual(coreBody)
  })

  it('停權帳號回 403', async () => {
    authContext.current = signedInUser(true)
    const fetch = vi.fn()
    const response = await testApp().request('/api/fact-check', { method: 'POST', body: '{}' }, { FACT_CHECK_CORE: { fetch } } as never)

    expect(response.status).toBe(403)
    expect(fetch).not.toHaveBeenCalled()
  })

  const atLimit = `${'𠮷'.repeat(9995)}😀 字\n末`

  it.each([
    { text: atLimit.slice(2), status: 200 },
    { text: atLimit, status: 200 },
    { text: ` ${atLimit}　`, status: 200 },
    { text: `\r\n${atLimit}\n`, status: 200 },
    { text: `${atLimit}字`, status: 400 },
    { text: ' \n　', status: 400 },
  ])('以 trim 後的 Unicode 字數驗證正文（案例 %#，HTTP $status）', async ({ text, status }) => {
    authContext.current = signedInUser()
    const fetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json({ status: 'completed' }))
    const app = testApp()
    const request = (text: string) =>
      app.request('/api/fact-check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) }, { FACT_CHECK_CORE: { fetch } })

    const response = await request(text)
    expect(response.status).toBe(status)
    if (status === 400) {
      await expect(response.json()).resolves.toMatchObject({ error: 'INVALID_INPUT' })
      expect(fetch).not.toHaveBeenCalled()
    } else {
      expect(fetch).toHaveBeenCalledOnce()
      await expect(new Response(fetch.mock.calls[0]?.[1]?.body).json()).resolves.toEqual({ text: text.trim() })
    }
  })

  it.each([
    { body: '{', status: 400, error: 'INVALID_INPUT' },
    { body: JSON.stringify({ text: '主張', extra: 'x'.repeat(128_000) }), status: 413, error: 'PAYLOAD_TOO_LARGE' },
  ])('無法解析或過大的請求在轉送前回 $status', async ({ body, status, error }) => {
    authContext.current = signedInUser()
    const fetch = vi.fn()
    const response = await testApp().request('/api/fact-check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }, { FACT_CHECK_CORE: { fetch } })

    expect(response.status).toBe(status)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    await expect(response.json()).resolves.toMatchObject({ error })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('核心不使用的 JSON 欄位不會讓合格的查核請求在轉送後超過位元組上限', async () => {
    authContext.current = signedInUser()
    // 指數縮寫在重新序列化後會展開；原始 JSON 仍小於核心的 128,000 bytes。
    const body = `{"text":"主張","extra":[${'1e10,'.repeat(15_000)}0]}`
    const fetch = async (_input: RequestInfo | URL, init?: RequestInit) => {
      const bytes = await new Response(init?.body).arrayBuffer()
      return bytes.byteLength > 128_000 ? Response.json({ error: 'PAYLOAD_TOO_LARGE' }, { status: 413 }) : Response.json({ status: 'completed' })
    }
    const response = await testApp().request('/api/fact-check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }, { FACT_CHECK_CORE: { fetch } })

    expect(response.status).toBe(200)
  })

  it('非字串的來源網址在重新編碼與轉送前回 400', async () => {
    authContext.current = signedInUser()
    const body = JSON.stringify({ text: '主張', url: ['https://example.com'] })
    const fetch = vi.fn(async () => Response.json({ error: 'INVALID_INPUT' }, { status: 400 }))
    const response = await testApp().request('/api/fact-check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }, { FACT_CHECK_CORE: { fetch } })

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toMatchObject({ error: 'INVALID_INPUT' })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('Service Binding 故障時回可辨識的 503，且不快取', async () => {
    authContext.current = signedInUser()
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const fetch = vi.fn(async () => {
      throw new Error('binding unavailable')
    })

    const response = await testApp().request(
      '/api/fact-check',
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: '待查核主張' }) },
      { FACT_CHECK_CORE: { fetch } }
    )

    expect(response.status).toBe(503)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    await expect(response.json()).resolves.toMatchObject({ status: 'error', error: 'UPSTREAM_UNAVAILABLE' })
  })
})
