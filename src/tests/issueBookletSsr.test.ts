// 驗證公開議題小冊的 SSR 與列印資料。
import { describe, expect, it } from 'vite-plus/test'
import type { Briefing, Issue } from '../db/queries'
import { createI18n } from '../l10n'
import { renderPage } from '../ssr/render'
import IssueView from '../views/Issue.vue'

const issue: Issue = {
  id: 42,
  title: 'Shared waterfront access',
  description: '**Public context**',
  status: 'published',
  polis_id: null,
  created_at: '2026-08-17T12:00:00.000Z',
  tags: [],
  is_closed: 0,
  discussion_end_date: null,
  closure_reason: null,
  closure_changed_at: null,
  abuse_flagged: 0,
  author_name: 'Public author',
  author_email: 'author@example.invalid',
}
const briefing: Briefing = {
  id: 7,
  issue_id: 42,
  consensus: 'Consensus body',
  disputes: 'Disputes body',
  positions: 'Positions body',
  narrative: 'Narrative body',
  opinion_prompt: 'Prompt not for the booklet',
  version: 1,
  created_at: issue.created_at,
  author_name: 'Briefing author',
  author_email: 'briefing@example.invalid',
  abuse_flagged: 0,
}
const { t } = createI18n()

async function renderBooklet(currentBriefing: Briefing | null, currentIssue = issue) {
  const html = await renderPage(
    IssueView,
    { issueId: issue.id, initialStep: 'booklet', initialDetail: { issue: currentIssue, briefing: currentBriefing, materials: [], opinions: [] } },
    { title: currentIssue.title ?? '' }
  )
  return html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/)?.[1] ?? ''
}

const printControl = (markup: string) => markup.match(new RegExp(`<button([^>]*)>${t('issue_booklet_print')}</button>`))?.[1]

describe('public issue booklet SSR (#268)', () => {
  it('renders the anonymous booklet with every public chapter and no author contact fields or prompt', async () => {
    const markup = await renderBooklet(briefing)

    expect(printControl(markup)).toBeDefined()
    expect(printControl(markup)).not.toContain('disabled')
    expect(markup).toContain('<strong>Public context</strong>')
    for (const text of [issue.title, issue.author_name, briefing.author_name, briefing.narrative, briefing.consensus, briefing.disputes, briefing.positions]) expect(markup).toContain(text)
    expect(markup).not.toMatch(/mailto:|example\.invalid|Prompt not for the booklet/)
    expect(markup).not.toContain(t('issue_booklet_report'))
  })

  it('defaults to a checked cover QR option and links the cover to the production issue', async () => {
    const markup = await renderBooklet(briefing)

    expect(markup).toMatch(/<input\b(?=[^>]*\btype="checkbox")(?=[^>]*\bchecked\b)[^>]*>/)
    expect(markup).toMatch(/<a\b[^>]*href="https:\/\/civic\.vtaiwan\.tw\/issues\/42"[^>]*>[\s\S]*?<img\b[^>]*src="data:image\/svg\+xml,/)
    expect(await renderBooklet(null)).not.toContain('data:image/svg+xml,')
  })

  it.each(['narrative', 'consensus', 'disputes', 'positions'] as const)('disables printing and shows a return control when %s alone is missing', async field => {
    const markup = await renderBooklet({ ...briefing, [field]: ' \n ' })

    expect(printControl(markup)).toContain('disabled')
    expect(printControl(markup)).toContain(`title="${t('issue_booklet_requires_briefing')}"`)
    expect(markup).toContain(t('issue_booklet_back'))
    expect(markup).toContain(t('issue_booklet_section_empty'))
  })

  it.each([1, 2, 3] as const)('does not publish moderated briefing content (%s) in the booklet', async flag => {
    const markup = await renderBooklet({ ...briefing, abuse_flagged: flag })

    expect(printControl(markup)).toContain('disabled')
    expect(markup).not.toMatch(/Narrative body|Consensus body|Disputes body|Positions body/)
  })
})
