// 註冊可嵌入的議題閱讀與綜整路由。
import type { App } from '../api/types'
import { defaultEmbedQuery, loadEmbedIssue, parseEmbedQuery } from '../lib/issueEmbed'
import type { EmbedIssueData, EmbedQuery } from '../lib/issueEmbed'
import { headForEmbedError, headForEmbedIssue } from '../ssr/heads'
import type { HeadConfig } from '../ssr/heads'
import { embedHtml } from './headers'

type EmbedErrorStatus = 400 | 404 | 405 | 503
type EmbedPage = {
  readonly query: EmbedQuery
  readonly head: HeadConfig
} & ({ readonly kind: 'issue'; readonly issueId: number; readonly data: EmbedIssueData } | { readonly kind: 'error'; readonly status: EmbedErrorStatus })
export type EmbedRenderer = (page: EmbedPage) => Promise<string>

const collectionPath = '/embed/issues'
const issuePrefix = `${collectionPath}/`

export function registerEmbedRoutes(app: App, render: EmbedRenderer): void {
  app.on('ALL', [collectionPath, issuePrefix, `${issuePrefix}:id`], async (c, next) => {
    const url = new URL(c.req.url)
    // 路由器可能先解碼路徑；只有字面上的專用路徑可以產出可嵌入 HTML。
    if (url.pathname !== collectionPath && !url.pathname.startsWith(issuePrefix)) return next()
    const rawId = url.pathname.slice(issuePrefix.length)
    const query = parseEmbedQuery(url.searchParams)
    const errorResponse = async (status: EmbedErrorStatus) => embedHtml(await render({ kind: 'error', status, query: query ?? defaultEmbedQuery, head: headForEmbedError() }), status)

    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') return errorResponse(405)
    const id = Number(rawId)
    if (!/^[1-9][0-9]*$/.test(rawId) || !Number.isSafeInteger(id)) return errorResponse(404)
    if (!query) return errorResponse(400)

    let data: EmbedIssueData | null
    try {
      data = await loadEmbedIssue({ DB: c.env.DB, OPINION_SYNTHESIS_ENABLED: c.env.OPINION_SYNTHESIS_ENABLED }, id, query)
    } catch {
      // 專用 HTTP 邊界不記錄資料庫的原始錯誤或正文。
      console.warn('issue_embed_read_failed')
      return errorResponse(503)
    }
    if (!data) return errorResponse(404)

    const head = headForEmbedIssue(data.issue.title ?? '', id, url.origin)
    return embedHtml(await render({ kind: 'issue', issueId: id, data, query, head }), 200)
  })
}
