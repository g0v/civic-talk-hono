// 驗證圖解 FAQ 的圖例、公開路由及五語解答與文字版一致。
import { renderToString } from '@vue/server-renderer'
import { createSSRApp } from 'vue'
import { describe, expect, it } from 'vite-plus/test'
import app from '../index'
import { provideI18n, supportedLocales } from '../l10n'
import FaqView from '../views/Faq.vue'
import FaqIllustratedView from '../views/FaqIllustrated.vue'
import FaqIllustratedDiagram from '../components/faq/FaqIllustratedDiagram.vue'
import { faqIllustrations } from '../data/faq'

describe('圖解 FAQ 的公開入口', () => {
  it('第二題圖例以紅色表示公民討論、深色表示政策管道，與圖形一致', async () => {
    const vueApp = createSSRApp(FaqIllustratedDiagram, faqIllustrations[1])
    provideI18n(vueApp, 'zh-TW')
    const html = await renderToString(vueApp)
    const legend = html.match(/<ul\b[\s\S]*?<\/ul>/)?.[0] ?? ''
    const tones = [...legend.matchAll(/<li\b[\s\S]*?<\/li>/g)].map(match => match[0].match(/faq-diagram-(red|ink|muted)/)?.[1])
    expect(tones).toEqual(['red', 'ink'])
  })

  it('第三題輸出紅色截止日直線，並保留同色圖例', async () => {
    const vueApp = createSSRApp(FaqIllustratedDiagram, faqIllustrations[2])
    provideI18n(vueApp, 'zh-TW')
    const html = await renderToString(vueApp)
    const accent = html.match(/<g class="faq-diagram-accent"[^>]*>([\s\S]*?)<\/g>/)?.[1] ?? ''
    expect(accent).toMatch(/<path d="M[\d.]+,[\d.]+V[\d.]+"/)
    const legend = html.match(/<ul\b[\s\S]*?<\/ul>/)?.[0] ?? ''
    const tones = [...legend.matchAll(/<li\b[\s\S]*?<\/li>/g)].map(match => match[0].match(/faq-diagram-(red|ink|muted)/)?.[1])
    expect(tones).toEqual(['ink', 'red'])
  })

  it.each(supportedLocales)('$code 的平台比較圖包含兩個平台，並以圖例說明匿名意見及貢獻者軌跡', async ({ code }) => {
    const vueApp = createSSRApp(FaqIllustratedDiagram, faqIllustrations[9])
    const { t } = provideI18n(vueApp, code)
    const html = await renderToString(vueApp)
    const labels = [...html.matchAll(/<text\b[^>]*>([^<]+)<\/text>/g)].map(match => match[1])
    const legend = html.match(/<ul\b[\s\S]*?<\/ul>/)?.[0]

    expect(labels).toEqual(['Polis.tw', 'Civic Talk'])
    expect(legend).toContain(t('faq_illustrated_anonymous_opinions'))
    expect(legend).toContain(t('faq_illustrated_contributor_history'))
  })

  it('無須資料庫即可取得 SSR 問答與圖解頁 hydration', async () => {
    const response = await app.request('https://civic.example/faq-illustrated')
    expect(response.status).toBe(200)
    const html = await response.text()
    expect(html).toContain('window.__PAGE__="faq-illustrated"')
    expect(html).toContain('property="og:url" content="https://civic.example/faq-illustrated"')
    expect(html).toContain('href="/faq"')
    expect([...html.matchAll(/id="q(\d+)"/g)].map(match => Number(match[1]))).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
  })

  it.each(['/faq-illustrated/', '/faq-illustrated/index.html'])('%s 保留舊入口並導向同一 Vue 頁面', async path => {
    const response = await app.request(`https://civic.example${path}?from=faq`)
    expect(response.status).toBe(301)
    expect(response.headers.get('location')).toBe('/faq-illustrated?from=faq')
  })

  it.each(supportedLocales)('$code 的文字 FAQ 提供圖解入口', async ({ code }) => {
    const vueApp = createSSRApp(FaqView)
    provideI18n(vueApp, code)
    const html = await renderToString(vueApp)
    expect(html).toContain('href="/faq-illustrated"')
  })

  it.each(supportedLocales)('$code 圖解頁與文字頁共用完整解答及可點擊的註解', async ({ code }) => {
    const render = async (view: typeof FaqView) => {
      const vueApp = createSSRApp(view)
      provideI18n(vueApp, code)
      return renderToString(vueApp)
    }
    const [text, illustrated] = await Promise.all([render(FaqView), render(FaqIllustratedView)])
    const answers = (html: string) => [...html.matchAll(/<div class="markdown-content[^"]*"[^>]*>([\s\S]*?)<\/div>/g)].map(match => match[1])
    expect(answers(illustrated)).toHaveLength(10)
    expect(answers(illustrated)).toEqual(answers(text))
    const citations = [...answers(illustrated)[0].matchAll(/<a href="([^"]+)"[^>]*>([134])<\/a>/g)]
    expect(new Set(citations.map(match => match[2]))).toEqual(new Set(['1', '3', '4']))
    expect(citations.every(match => match[1].startsWith('https://archive.tw/'))).toBe(true)
  })
})
