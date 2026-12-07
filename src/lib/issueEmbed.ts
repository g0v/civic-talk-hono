import type { AppBindings } from '../api/types'
import { getEmbedBriefing, getEmbedIssue, listEmbedOpinions, type EmbedBriefing, type EmbedIssue, type EmbedOpinion } from '../db/queries'
import { supportedLocales, type Locale } from '../l10n'
import { readEmbedOpinionSynthesis, type EmbedOpinionSynthesis } from '../opinions/synthesis'

export const embedViews = ['briefing', 'synthesis', 'opinions'] as const
export const embedThemes = ['light', 'dark'] as const
export type EmbedQuery = {
  readonly view: (typeof embedViews)[number]
  readonly language: Locale
  readonly theme: (typeof embedThemes)[number]
}
export type EmbedIssueData = {
  readonly issue: EmbedIssue
  readonly content:
    | { readonly view: 'briefing'; readonly briefing: EmbedBriefing | null }
    | { readonly view: 'synthesis'; readonly synthesis: EmbedOpinionSynthesis }
    | { readonly view: 'opinions'; readonly opinions: readonly EmbedOpinion[] }
}

export const defaultEmbedQuery: EmbedQuery = { view: 'briefing', language: 'zh-TW', theme: 'light' }

export function parseEmbedQuery(params: URLSearchParams): EmbedQuery | null {
  const allowed = new Set(['view', 'language', 'theme'])
  for (const key of params.keys()) {
    if (!allowed.delete(key)) return null
  }
  const view = embedViews.find(value => value === (params.get('view') ?? defaultEmbedQuery.view))
  const language = supportedLocales.find(({ code }) => code === (params.get('language') ?? defaultEmbedQuery.language))?.code
  const theme = embedThemes.find(value => value === (params.get('theme') ?? defaultEmbedQuery.theme))
  return view && language && theme ? { view, language, theme } : null
}

export async function loadEmbedIssue(env: Pick<AppBindings, 'DB' | 'OPINION_SYNTHESIS_ENABLED'>, id: number, query: EmbedQuery): Promise<EmbedIssueData | null> {
  if (query.view === 'briefing') {
    const detail = await getEmbedBriefing(env.DB, id)
    return detail ? { issue: detail.issue, content: { view: 'briefing', briefing: detail.briefing } } : null
  }

  const issue = await getEmbedIssue(env.DB, id)
  if (!issue) return null
  const content: EmbedIssueData['content'] = query.view === 'opinions'
    ? { view: 'opinions', opinions: await listEmbedOpinions(env.DB, id) }
    : { view: 'synthesis', synthesis: await readEmbedOpinionSynthesis(env, id, query.language) }
  // 第二次讀取跨 SQL 陳述式才會發生；父議題在此期間撤下時不再交付子內容。
  const current = await getEmbedIssue(env.DB, id)
  return current ? { issue: current, content } : null
}
