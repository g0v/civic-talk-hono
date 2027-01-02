// 驗證常見問題內容及其在地化契約。
import { renderToString } from '@vue/server-renderer'
import { createSSRApp } from 'vue'
import { describe, expect, it } from 'vite-plus/test'
import app from '../index'
import { provideI18n, supportedLocales } from '../l10n'
import { faqs } from '../data/faq'
import AboutView from '../views/About.vue'
import FaqView from '../views/Faq.vue'

describe('常見問答', () => {
  it.each(supportedLocales)('$code 依理念、流程、操作排序，並提供可存取的展開控制與完整答案', async ({ code }) => {
    const vueApp = createSSRApp(FaqView)
    const { t } = provideI18n(vueApp, code)
    const html = await renderToString(vueApp)

    expect(html).toContain(t('faq_title'))
    const questionOrder = [...html.matchAll(/<button[^>]*id="faq-question-(\d+)"/g)].map(match => Number(match[1]))
    expect(questionOrder).toEqual([5, 1, 9, 2, 8, 6, 3, 4, 7, 10])
    for (const { id, question } of faqs) {
      expect(html).toContain(t(question))
      expect(html).toMatch(new RegExp(`<button[^>]*id="faq-question-${id}"[^>]*aria-controls="faq-answer-${id}"[^>]*aria-expanded="false"`))
      expect(html).toMatch(new RegExp(`<div[^>]*id="faq-answer-${id}"[^>]*aria-labelledby="faq-question-${id}"[^>]*hidden`))
    }
    expect(html).toContain('href="https://join.gov.tw/"')
    expect(html).toContain('href="https://civic.vtaiwan.tw/"')
    const platformComparison = html.match(/id="faq-answer-10"[\s\S]*?<\/article>/)?.[0]
    expect(platformComparison).toContain('<a href="https://polis.tw/">Polis.tw</a>')
    for (const license of ['by', 'by-sa', 'by-nc', 'by-nd']) {
      expect(html).toContain(`href="https://creativecommons.org/licenses/${license}/4.0/deed.${code === 'zh-TW' ? 'zh-hant' : code}"`)
    }
  })

  it.each(supportedLocales)('$code 的長篇解答呈現 Markdown 與可點擊來源', async ({ code }) => {
    const vueApp = createSSRApp(FaqView)
    provideI18n(vueApp, code)

    const html = await renderToString(vueApp)
    const broadListening = html.match(/id="faq-answer-5"[\s\S]*?<\/article>/)?.[0]

    expect(broadListening).toContain('<strong>')
    expect(html).toContain('<code>OPINION.md</code>')
    expect(broadListening).toContain('href="https://www.vtaiwan.tw/uber-x-report"')
    expect(broadListening).toContain('href="https://archive.tw/2025-07-22-interview-with-nikkei-asia#s622250"')
    expect(html).toContain('href="https://law.moj.gov.tw/LawClass/LawAll.aspx?PCode=J0070017"')
    expect(html).not.toContain('[^')
  })

  it.each(supportedLocales)('$code 的 About 正文提供 FAQ 站內入口', async ({ code }) => {
    const vueApp = createSSRApp(AboutView)
    const { t } = provideI18n(vueApp, code)

    const html = await renderToString(vueApp)
    const main = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/)?.[1]

    expect(main).toContain(t('abt_faq_prefix'))
    expect(main).toMatch(new RegExp(`<a href="/faq"[^>]*>${t('abt_faq_link')}</a>`))
  })

  it('公開 FAQ 不需認證或資料庫，保留可分享的頁面 metadata', async () => {
    const response = await app.request('https://civic.example/faq')
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/html')
    const html = await response.text()
    expect(html).toContain('<title>常見問答 — Civic Talk</title>')
    expect(html).toContain('property="og:url" content="https://civic.example/faq"')
    expect(html).toContain('aria-current="page"')
    expect(html).toContain('href="https://join.gov.tw/"')
  })
})
