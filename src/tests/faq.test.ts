import { renderToString } from '@vue/server-renderer'
import { createSSRApp } from 'vue'
import { describe, expect, it } from 'vite-plus/test'
import app from '../index'
import { provideI18n, supportedLocales } from '../l10n'
import FaqView from '../views/Faq.vue'

describe('常見問答', () => {
  it.each(supportedLocales)('$code 的問題有可存取的展開控制，完整答案與授權連結可供初始頁面使用', async ({ code }) => {
    const vueApp = createSSRApp(FaqView)
    const { t } = provideI18n(vueApp, code)
    const html = await renderToString(vueApp)

    expect(html).toContain(t('faq_title'))
    for (const id of [1, 2, 3, 4] as const) {
      expect(html).toContain(t(`faq_q${id}`))
      expect(html).toMatch(new RegExp(`<button[^>]*id="faq-question-${id}"[^>]*aria-controls="faq-answer-${id}"[^>]*aria-expanded="false"`))
      expect(html).toMatch(new RegExp(`<div[^>]*id="faq-answer-${id}"[^>]*aria-labelledby="faq-question-${id}"[^>]*hidden`))
    }
    expect(html).toContain('href="https://join.gov.tw/"')
    expect(html).toContain('href="https://civic.vtaiwan.tw/"')
    for (const license of ['by', 'by-sa', 'by-nc', 'by-nd']) {
      expect(html).toContain(`href="https://creativecommons.org/licenses/${license}/4.0/deed.${code === 'zh-TW' ? 'zh-hant' : code}"`)
    }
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
