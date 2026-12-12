// 將使用者 Markdown 轉為站內可安全呈現的 HTML。
import MarkdownIt from 'markdown-it'

const markdown = new MarkdownIt({
  // 不解析投稿者提供的原始 HTML，避免 script、event handler 等標籤進入 v-html。
  html: false,
  breaks: true,
  linkify: true,
})

// Markdown 圖片也不輸出 img，避免投稿內容要求使用者的瀏覽器載入任意外部資源。
markdown.renderer.rules.image = () => ''

// 嵌入頁只略過連結標籤，保留解析器正常輸出的連結文字與行內格式。
markdown.renderer.rules.link_open = markdown.renderer.rules.link_close = (tokens, index, options, env, renderer) => (env?.links === 'text' ? '' : renderer.renderToken(tokens, index, options))

/** 將不受信任的 Markdown 轉為可安全插入頁面的 HTML。 */
export function renderSafeMarkdown(source: string | null, options?: { readonly links: 'text' }): string {
  if (!source) return ''
  return markdown.render(source, { links: options?.links })
}
