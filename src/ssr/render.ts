// 每次請求建立 Vue SSR 應用並渲染完整 HTML 殼。
import { createSSRApp, type Component } from 'vue'
import { renderToString } from '@vue/server-renderer'
import { provideI18n, type Locale } from '../l10n'
import { sourceMetadata } from '../source'
import { renderHeadTags, type HeadConfig } from './heads'
import { serializeState } from './serialize'

export type PageName = 'home' | 'about' | 'faq' | 'faq-illustrated' | 'issue' | 'contribute' | 'admin' | 'material' | 'opinion' | 'not-found' | 'terms' | 'privacy' | 'profile' | 'appeals' | 'contributor'

export type RenderPageOptions =
  | { readonly hydrate?: { readonly page: PageName; readonly state?: Record<string, unknown> }; readonly embed?: never }
  | { readonly embed: { readonly language: Locale; readonly theme: 'light' | 'dark' }; readonly hydrate?: never }

export async function renderPage(component: Component, props: Record<string, unknown>, head: HeadConfig, options?: RenderPageOptions): Promise<string> {
  const app = createSSRApp(component, props)
  const language = options?.embed?.language ?? 'zh-TW'
  provideI18n(app, language)
  const bodyHtml = await renderToString(app)
  if (options?.embed) {
    const lang = language === 'zh-TW' ? 'zh-Hant' : language
    const themeClass = options.embed.theme === 'dark' ? ' class="dark"' : ''
    const embedHead = renderHeadTags({ ...head, links: head.links?.filter(link => link.rel === 'canonical') })
    return `<!doctype html>
<html lang="${lang}"${themeClass}>
  <head>
    ${embedHead}
    <link rel="stylesheet" href="/styles.css" />
  </head>
  <body>
    <div id="app">${bodyHtml}</div>
  </body>
</html>`
  }
  const headTags = renderHeadTags(head)

  const hydrateBits: string[] = []
  if (options?.hydrate) {
    const state = options.hydrate.state ?? props
    // Dev 模式的 client define 由 Vite 注入；SSR HTML 直接提供同一份資料，避免開發環境未注入時中斷 hydration。
    const devSource = import.meta.env.PROD ? '' : `window.__CIVIC_SOURCE__=${serializeState(sourceMetadata)};`
    hydrateBits.push(`<script>${devSource}window.__PAGE__=${JSON.stringify(options.hydrate.page)};window.__SSR_STATE__=${serializeState(state)}</script>`)
    const src = import.meta.env.PROD ? '/js/civic.js' : '/src/client/civic-entry.ts'
    hydrateBits.push(`<script type="module" src="${src}"></script>`)
  }

  return `<!doctype html>
<html lang="zh-Hant">
  <head>
    <script>
(function(){try{var s=localStorage.getItem('civic_dark');if(s==='dark'||(s===null&&matchMedia('(prefers-color-scheme: dark)').matches)){document.documentElement.classList.add('dark')}}catch(e){}})();
</script>
    ${headTags}
    <link rel="apple-touch-icon" sizes="180x180" href="/img/apple-touch-icon.png" />
    <link rel="icon" type="image/png" sizes="32x32" href="/img/favicon-32x32.png" />
    <link rel="icon" type="image/png" sizes="16x16" href="/img/favicon-16x16.png" />
    <link rel="shortcut icon" href="/favicon.ico" type="image/x-icon" />
    <link rel="manifest" href="/manifest.json" />
    <link rel="mask-icon" href="/img/safari-pinned-tab.svg" color="#d80000" />
    <meta name="msapplication-TileColor" content="#d80000" />
    <meta name="theme-color" content="#ffffff" />
    <link rel="preconnect" href="https://fonts.googleapis.com" />
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
    <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Noto+Sans+TC:wght@400;500;700&family=Noto+Serif+TC:wght@400;700;900&display=swap" />
    <link rel="stylesheet" href="/styles.css" />
  </head>
  <body>
    <div id="app">${bodyHtml}</div>
    ${hydrateBits.join('\n    ')}
  </body>
</html>`
}
