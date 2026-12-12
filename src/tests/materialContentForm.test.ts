// 驗證素材正文表單的字數限制與查核守門。
import { renderToString } from '@vue/server-renderer'
import { createSSRApp, ref } from 'vue'
import { expect, it, vi } from 'vite-plus/test'
import { provideI18n } from '../l10n'
import ContributeView from '../views/Contribute.vue'

vi.mock('../composables/useAuth', () => ({
  useAuth: () => ({ authState: ref('signed-in'), session: ref(null), authFailed: ref(false) }),
}))

it('素材表單保留草稿，縮短後依 trim 後的字數恢復查核與投稿', async () => {
  const content = '𠮷'.repeat(9995) + '😀 字\n末'
  const draft = ` \n${content}\n　`
  const fetch = vi.fn(async (url: string, _init?: RequestInit) =>
    url === '/api/fact-check'
      ? Response.json({ status: 'completed', moderation: { decision: 'allow' }, verdict: 'supported', factuality: 0.9, confidence: 0.8, feedback: '' })
      : Response.json({ moderation: { hidden: true } }, { status: 201 })
  )
  let editor!: {
    content: string
    contentTooLong: boolean
    sourceName: string
    sourceUrl: string
    licenseOk: boolean
    tosAgreed: boolean
    checkFact: () => Promise<void>
    submitMaterial: () => Promise<void>
  }
  const render = async (initialContent: string) => {
    const app = createSSRApp(ContributeView, { issueId: 1 })
    provideI18n(app, 'zh-TW')
    app.mixin({
      created() {
        if (this.$.parent !== null) return
        const instance = this.$ as unknown as { setupState: typeof editor }
        editor = instance.setupState
        editor.content = initialContent
        editor.sourceName = '來源'
        editor.sourceUrl = 'https://example.com'
        editor.licenseOk = true
        editor.tosAgreed = true
      },
    })
    return renderToString(app)
  }

  try {
    const atLimit = await render(draft)
    expect(atLimit).toContain('10000/10000')
    expect(atLimit).not.toContain('已超過 10000 字上限')
    expect(atLimit).toMatch(/<button(?![^>]*\bdisabled\b)[^>]*>先做事實查核<\/button>/)
    expect(atLimit).toContain(draft)

    const overLimit = await render(` \n${content}字\n　`)
    expect(overLimit).toContain('10001/10000')
    expect(overLimit).toContain('已超過 10000 字上限')
    expect(overLimit).toMatch(/<button[^>]*\bdisabled\b[^>]*>先做事實查核<\/button>/)
    expect(overLimit).toMatch(/<button[^>]*\bdisabled\b[^>]*>✅ 提交素材<\/button>/)

    vi.stubGlobal('fetch', fetch)
    vi.stubGlobal('window', { setTimeout, clearTimeout })
    await editor.checkFact()
    await editor.submitMaterial()
    expect(fetch).not.toHaveBeenCalled()

    editor.content = draft
    expect(editor.contentTooLong).toBe(false)
    await editor.checkFact()
    await editor.submitMaterial()
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/api/fact-check', '/api/issues/1/materials'])
    await expect(new Response(fetch.mock.calls[0]?.[1]?.body).json()).resolves.toMatchObject({ text: content })
    await expect(new Response(fetch.mock.calls[1]?.[1]?.body).json()).resolves.toMatchObject({ content })
    expect(editor.content).toBe(draft)
  } finally {
    vi.unstubAllGlobals()
  }
})
