// 驗證議題嵌入視圖的 SSR 內容與可見性。
import { defineComponent, h } from 'vue'
import { describe, expect, it } from 'vite-plus/test'
import type { EmbedIssueData, EmbedQuery } from '../lib/issueEmbed'
import { defaultEmbedQuery, embedThemes, embedViews } from '../lib/issueEmbed'
import { createI18n, supportedLocales, useI18n } from '../l10n'
import type { MessageKey } from '../l10n/zh-TW'
import { sourceMetadata } from '../source'
import { renderPage } from '../ssr/render'
import IssueView from '../views/Issue.vue'

const date = '2026-08-17T12:00:00.000Z'
const issue = {
  id: 17,
  title: 'Shared waterfront access',
  description: '[**Public context**](https://outside.invalid/context)',
  status: 'published',
  is_closed: 1,
  closure_reason: 'Public closure reason',
  closure_changed_at: '2026-08-18T12:00:00.000Z',
  discussion_end_date: '2000-01-01',
  author_name: 'Public issue author',
  author_public_id: 'issue-author',
  author_email: 'private-issue@example.invalid',
} as const satisfies EmbedIssueData['issue'] & { author_email: string }
const longOpinion = `${'完整原文'.repeat(250)} An untruncated ending.`
const briefing = {
  version: 7,
  created_at: date,
  narrative: 'Narrative body',
  consensus: 'Consensus body',
  disputes: 'Disputes body',
  positions: 'Positions body',
  author_name: 'Public briefing author',
  author_public_id: 'briefing-author',
  author_email: 'private-briefing@example.invalid',
}
const recentOpinion = {
  id: 55,
  created_at: date,
  summary: longOpinion,
  author_name: 'Public opinion author',
  author_public_id: 'opinion-author',
  author_email: 'private-opinion@example.invalid',
  vote_agree: 'private-vote-count',
}
const contents = {
  briefing: { view: 'briefing', briefing },
  synthesis: {
    view: 'synthesis',
    synthesis: {
      status: 'ready',
      generatedAt: Date.parse(date),
      sections: [
        { kind: 'common_ground', text: 'Shared access matters.', opinionIds: [55] },
        { kind: 'tensions', text: 'Timing remains disputed.', opinionIds: [54] },
        { kind: 'group_perspectives', text: 'Readers disagree about cost.', opinionIds: [55, 54] },
      ],
    },
  },
  opinions: {
    view: 'opinions',
    opinions: [recentOpinion, { ...recentOpinion, id: 54, summary: 'Older short opinion.', created_at: '2026-08-16T12:00:00.000Z' }],
  },
} as const satisfies Record<EmbedQuery['view'], EmbedIssueData['content']>

const canonical = `https://civic.example/issues/${issue.id}`
const head = { title: issue.title, links: [{ rel: 'canonical', href: canonical }] }

function renderEmbed(query: EmbedQuery, content: EmbedIssueData['content'] = contents[query.view]) {
  return renderPage(IssueView, { issueId: issue.id, embed: { query, data: { issue, content } } }, head, { embed: query })
}

function expectReadOnlyShell(html: string) {
  expect(html).not.toMatch(/<(?:script|iframe|form|input|textarea|button|img)\b|<[a-z][^>]*\son[a-z]+\s*=/i)
  expect(html).not.toMatch(/__SSR_STATE__|__PAGE__|localStorage|fonts\.(?:googleapis|gstatic)|mailto:|@[a-z-]+\.invalid|private-vote-count/i)
  expect(html.match(/<link\b[^>]*>/g)?.filter(tag => !tag.includes('rel="canonical"'))).toEqual(['<link rel="stylesheet" href="/styles.css" />'])
}

const cases = embedViews.flatMap(view => supportedLocales.flatMap(({ code: language }) => embedThemes.map(theme => ({ view, language, theme }))))

describe('Issue embed SSR (#261)', () => {
  it.each(cases)('renders only $view in $language/$theme with navigable reading preferences', async query => {
    const html = await renderEmbed(query)
    const { t } = createI18n(query.language)

    const lang = query.language === 'zh-TW' ? 'zh-Hant' : query.language
    expect(html).toContain(`<html lang="${lang}"${query.theme === 'dark' ? ' class="dark"' : ''}>`)
    expect(html).toContain(issue.title)
    expect(html).toContain(t('status_published'))
    expect(html).toContain(t('deadline_ended'))
    expect(html).toContain(issue.closure_reason)
    expect(html).toContain('<strong>Public context</strong>')
    expect(html).toContain(t('embed_participate'))
    expect(html).toContain(`href="/issues/${issue.id}" target="_top" rel="noopener noreferrer"`)
    expect(html).toContain('href="/contributors/issue-author" target="_top"')
    expect(html).toContain(issue.author_name)
    expect(html).toContain(`href="${canonical}"`)
    expect(html).toContain(`href="${sourceMetadata.licenseUrl ?? 'https://www.gnu.org/licenses/agpl-3.0.html'}" target="_top"`)
    if (sourceMetadata.sourceUrl) expect(html).toContain(`href="${sourceMetadata.sourceUrl}" target="_top"`)
    else expect(html).toContain(t('footer_source_unavailable'))
    expect(html).toContain('href="/licenses/client.txt" target="_top"')
    expect(html).toContain('href="/licenses/worker.txt" target="_top"')
    expect(html).not.toContain('href="https://outside.invalid/context"')
    expectReadOnlyShell(html)

    const readingLinks = [...html.matchAll(/<a\b[^>]*href="(\/embed\/issues\/17\?[^"]+)"[^>]*>/g)].map(([tag, href]) => ({
      query: Object.fromEntries(new URL(href.replaceAll('&amp;', '&'), canonical).searchParams),
      current: tag.includes('aria-current="page"'),
      target: tag.includes('target='),
    }))
    expect(readingLinks).toEqual([
      ...embedViews.map(view => ({ query: { ...query, view }, current: view === query.view, target: false })),
      ...supportedLocales.map(({ code: language }) => ({ query: { ...query, language }, current: language === query.language, target: false })),
      ...embedThemes.map(theme => ({ query: { ...query, theme }, current: theme === query.theme, target: false })),
    ])

    expect(html.includes(briefing.narrative)).toBe(query.view === 'briefing')
    expect(html.includes(contents.synthesis.synthesis.sections[0].text)).toBe(query.view === 'synthesis')
    expect(html.includes(longOpinion)).toBe(query.view === 'opinions')
  })

  it('renders four briefing sections, version, timestamp and public byline', async () => {
    const html = await renderEmbed(defaultEmbedQuery)
    const { t } = createI18n()

    for (const section of [briefing.narrative, briefing.consensus, briefing.disputes, briefing.positions]) expect(html).toContain(`<p>${section}</p>`)
    expect(html).toContain(`${t('brief_version_prefix')}${briefing.version}`)
    expect(html).toContain(`datetime="${date}"`)
    expect(html).toContain('href="/contributors/briefing-author" target="_top"')
    expect(html).toContain(briefing.author_name)
  })

  it('renders every ready synthesis section and its same-issue citation links', async () => {
    const html = await renderEmbed({ ...defaultEmbedQuery, view: 'synthesis' })

    for (const section of contents.synthesis.synthesis.sections) expect(html).toContain(section.text)
    expect(html).toContain(`datetime="${date}"`)
    expect([...html.matchAll(/href="(\/issues\/17\/comment\/\d+)" target="_top" rel="noopener noreferrer"/g)].map(([, href]) => href)).toEqual([
      '/issues/17/comment/55',
      '/issues/17/comment/54',
      '/issues/17/comment/55',
      '/issues/17/comment/54',
    ])
  })

  it('renders recent opinions in order and only folds long opinions, without truncating them', async () => {
    const html = await renderEmbed({ ...defaultEmbedQuery, view: 'opinions' })
    const folded = [...html.matchAll(/<details\b[^>]*>([\s\S]*?)<\/details>/g)].map(([, body]) => body)

    expect(folded).toHaveLength(1)
    expect(folded[0]).toContain('<summary')
    expect(folded[0]).toContain(longOpinion)
    expect(folded[0]).not.toContain('Older short opinion.')
    expect(html.indexOf(longOpinion)).toBeLessThan(html.indexOf('Older short opinion.'))
    expect(html).toContain('href="/contributors/opinion-author" target="_top"')
    expect(html).toContain(recentOpinion.author_name)
  })

  const emptyCases = [
    [{ view: 'briefing', briefing: null }, 'embed_briefing_empty'],
    [{ view: 'opinions', opinions: [] }, 'op_empty'],
    [{ view: 'synthesis', synthesis: { status: 'disabled' } }, 'embed_synthesis_disabled'],
    [{ view: 'synthesis', synthesis: { status: 'insufficient' } }, 'embed_synthesis_insufficient'],
    [{ view: 'synthesis', synthesis: { status: 'capacity' } }, 'opinion_synthesis_capacity'],
    [{ view: 'synthesis', synthesis: { status: 'unavailable' } }, 'opinion_synthesis_report_unavailable'],
    [{ view: 'synthesis', synthesis: { status: 'pending' } }, 'opinion_synthesis_report_pending'],
    [{ view: 'synthesis', synthesis: { status: 'failed' } }, 'embed_synthesis_failed'],
  ] as const satisfies readonly (readonly [EmbedIssueData['content'], MessageKey])[]

  it.each(emptyCases)('preserves the issue and explains unavailable reading content (%j)', async (content, label) => {
    const html = await renderEmbed({ ...defaultEmbedQuery, view: content.view }, content)

    expect(html).toContain(issue.title)
    expect(html).toContain(createI18n().t(label))
    expect(html).not.toMatch(/\/comment\/|Narrative body|Shared access matters\.|An untruncated ending\./)
    expectReadOnlyShell(html)
  })

  it('renders only inert Markdown link labels and escaped HTML in opinion text', async () => {
    const summary = [
      '[**Link label**](https://outside.invalid/opinion)',
      'Bare URL https://outside.invalid/bare',
      '[Reference label][ref]',
      '[ref]: https://outside.invalid/reference',
      '[unsafe](javascript:alert(1))',
      '![image](https://outside.invalid/image.png)',
      '<script>script marker</script> <iframe src="/frame"></iframe> <div onclick="handler()">event marker</div>',
    ].join('\n\n')
    const html = await renderEmbed({ ...defaultEmbedQuery, view: 'opinions' }, { view: 'opinions', opinions: [{ ...recentOpinion, summary }] })

    expect(html).toContain('<strong>Link label</strong>')
    expect(html).toContain('Bare URL https://outside.invalid/bare')
    expect(html).toContain('<p>Reference label</p>')
    expect(html).toContain('&lt;script&gt;script marker&lt;/script&gt;')
    expect(html).toContain('&lt;iframe src=')
    expect(html).toContain('&lt;div onclick=')
    expect(html).not.toMatch(/href="(?:https:\/\/outside\.invalid|javascript:)|outside\.invalid\/image\.png/)
    expectReadOnlyShell(html)
  })

  it.each([404, 503])('uses the same no-script shell for a plain %i error component', async status => {
    const ErrorPage = defineComponent({
      setup() {
        const { t } = useI18n()
        return () => h('main', [h('h1', String(status)), h('a', { href: '/', target: '_top', rel: 'noopener noreferrer' }, t('nf_home_btn'))])
      },
    })
    const html = await renderPage(
      ErrorPage,
      {},
      { title: '<script>untrusted title</script>', links: [{ rel: 'preload', href: 'https://outside.invalid/font.woff2' }] },
      { embed: { language: 'fr', theme: 'dark' } }
    )

    expect(html).toContain('<html lang="fr" class="dark">')
    expect(html).toContain(`<main><h1>${status}</h1>`)
    expect(html).toContain(createI18n('fr').t('nf_home_btn'))
    expect(html).toContain('<title>&lt;script&gt;untrusted title&lt;/script&gt;</title>')
    expect(html).not.toContain(issue.title)
    expectReadOnlyShell(html)
  })

  it('keeps the normal shell in Chinese with theme startup and hydration', async () => {
    const html = await renderPage(() => h('main', 'normal'), {}, head, { hydrate: { page: 'issue', state: { issueId: issue.id } } })

    expect(html).toContain('<html lang="zh-Hant">')
    expect(html).toContain("localStorage.getItem('civic_dark')")
    expect(html).toContain('window.__PAGE__="issue"')
    expect(html).toContain(`window.__SSR_STATE__={"issueId":${issue.id}}`)
    expect(html).toMatch(/<script type="module" src="[^"]+"><\/script>/)
  })
})
