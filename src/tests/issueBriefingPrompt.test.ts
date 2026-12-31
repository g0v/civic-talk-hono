import { describe, expect, it } from 'vite-plus/test'
import type { Briefing, Issue, Material } from '../db/queries'
import { createI18n, supportedLocales } from '../l10n'
import type { IssueStep } from '../lib/issueNavigation'
import { briefingPromptLayouts, buildIssueBriefingPrompt } from '../lib/issueBriefingPrompt'
import { renderPage } from '../ssr/render'
import IssueView from '../views/Issue.vue'

const issue: Issue = {
  id: 42,
  title: 'Shared waterfront access',
  description: 'Context with {layout}, $& and "quotes".',
  status: 'published',
  polis_id: null,
  created_at: '2026-08-17T12:00:00.000Z',
  tags: [],
  is_closed: 1,
  discussion_end_date: '2026-08-30',
  closure_reason: 'Discussion complete',
  closure_changed_at: null,
  abuse_flagged: 0,
  author_name: 'Issue author',
  author_email: 'issue@example.invalid',
}
const material: Material = {
  id: 1,
  issue_id: 42,
  source_name: 'Public planning report',
  source_url: 'https://example.invalid/report',
  stance: 'neutral',
  content: 'Report body\nwith **Markdown**.',
  verified_count: 1,
  created_at: issue.created_at,
  author_name: 'Material author',
  author_email: 'material@example.invalid',
  abuse_flagged: 0,
}
const briefing: Briefing = {
  id: 1,
  issue_id: 42,
  narrative: 'Public overview',
  consensus: 'Public consensus',
  disputes: 'Public disputes',
  positions: 'Public position map',
  opinion_prompt: 'Unrelated prompt',
  version: 1,
  created_at: issue.created_at,
  author_name: 'Briefing author',
  author_email: 'briefing@example.invalid',
  abuse_flagged: 0,
}

function promptData(prompt: string): unknown {
  return JSON.parse(prompt.slice(prompt.indexOf('\n{\n') + 1))
}

describe('issue explainer prompt', () => {
  it.each(supportedLocales)('uses the selected template and includes the source data in $code', ({ code }) => {
    const { t } = createI18n(code)
    const [threeSections, treeDiagram] = briefingPromptLayouts
    const sources = { issue, materials: [material], briefing }
    const threeSectionPrompt = buildIssueBriefingPrompt(sources, threeSections, t)
    const treePrompt = buildIssueBriefingPrompt(sources, treeDiagram, t)

    expect(threeSectionPrompt).toContain('https://civic.vtaiwan.tw/examples/example_3_sections.html')
    expect(threeSectionPrompt).not.toContain('example_tree_diagram.html')
    expect(treePrompt).toContain('https://civic.vtaiwan.tw/examples/example_tree_diagram.html')
    expect(treePrompt).not.toContain('example_3_sections.html')
    expect(promptData(threeSectionPrompt)).toEqual({
      title: issue.title,
      introduction: issue.description,
      materials: [{ source_name: material.source_name, source_url: material.source_url, stance: 'neutral', content: material.content }],
      overview: briefing.narrative,
      consensus: briefing.consensus,
      disputes: briefing.disputes,
      position_map: briefing.positions,
    })
    expect(promptData(treePrompt)).toEqual(promptData(threeSectionPrompt))
  })

  it.each([1, 2, 3] as const)('does not export moderated material or briefing (%s)', (flag) => {
    const { t } = createI18n('en')
    const sources = { issue, materials: [{ ...material, abuse_flagged: flag }], briefing: { ...briefing, abuse_flagged: flag } }
    const prompt = buildIssueBriefingPrompt(sources, briefingPromptLayouts[0], t)
    expect(promptData(prompt)).toEqual({
      title: issue.title,
      introduction: issue.description,
      materials: [],
      overview: null,
      consensus: null,
      disputes: null,
      position_map: null,
    })
  })

  it('lets anonymous readers open the dialog on a closed issue with a public briefing', async () => {
    const html = await renderIssue(issue)
    expect(html).toMatch(/<button\b[^>]*aria-haspopup="dialog"[^>]*>建立議題懶人包<\/button>/)
    const promptDialog = html.match(/<dialog\b[^>]*aria-labelledby="issue-briefing-prompt-title"[^>]*>([\s\S]*?)<\/dialog>/)?.[1]
    expect(promptDialog).toMatch(/<input\b(?=[^>]*\btype="radio")(?=[^>]*\bchecked\b)[^>]*>\s*三段式/)
  })

  it.each([
    { name: 'no briefing', currentBriefing: null },
    { name: 'a summary without a narrative', currentBriefing: { ...briefing, narrative: null } },
    { name: 'a whitespace-only narrative', currentBriefing: { ...briefing, narrative: ' \n\t' } },
    { name: 'a flagged briefing', currentBriefing: { ...briefing, abuse_flagged: 1 } },
    { name: 'a hidden briefing', currentBriefing: { ...briefing, abuse_flagged: 2 } },
    { name: 'a briefing awaiting moderation', currentBriefing: { ...briefing, abuse_flagged: 3 } },
  ] satisfies { name: string; currentBriefing: Briefing | null }[])('does not offer the prompt with $name', async ({ currentBriefing }) => {
    const { t } = createI18n('zh-TW')
    const html = await renderIssue(issue, { currentBriefing })
    expect(html).toContain(t('issue_embed_action'))
    expect(html).not.toContain(t('briefing_prompt_title'))
  })

  it('does not offer the prompt for an issue awaiting moderation', async () => {
    expect(await renderIssue({ ...issue, title: null, description: null, abuse_flagged: 3 })).not.toContain('建立議題懶人包')
  })

  it.each([0, 1])('puts the explainer action after Embed and before the carousel on slide %s', async initialBriefingSlide => {
    const html = await renderIssue(issue, { initialBriefingSlide })
    const { t } = createI18n('zh-TW')
    const carouselStart = html.indexOf(`aria-label="${t('issue_carousel_aria')}"`)
    expect(carouselStart).toBeGreaterThan(0)

    const dialogTriggers = [...html.slice(0, carouselStart).matchAll(/<button\b[^>]*aria-haspopup="dialog"[^>]*>\s*([^<]+?)\s*<\/button>/g)]
      .map(([, label]) => label)
      .filter(label => label === t('issue_embed_action') || label === t('briefing_prompt_title'))
    expect(dialogTriggers).toEqual([t('issue_embed_action'), t('briefing_prompt_title')])
    expect(html.slice(carouselStart)).not.toContain(t('briefing_prompt_title'))
  })

  it.each(['comments', 'materials', 'volunteer'] as const)('does not add the explainer action to the %s subpage', async initialStep => {
    const html = await renderIssue(issue, { initialStep })
    const { t } = createI18n('zh-TW')
    expect(html).toContain(t('issue_embed_action'))
    expect(html).not.toContain(t('briefing_prompt_title'))
  })
})

function renderIssue(currentIssue: Issue, { currentBriefing = briefing, ...navigation }: {
  currentBriefing?: Briefing | null
  initialBriefingSlide?: number
  initialStep?: IssueStep
} = {}) {
  return renderPage(IssueView, {
    issueId: currentIssue.id,
    ...navigation,
    initialDetail: { issue: currentIssue, materials: [], briefing: currentBriefing, opinions: [] },
  }, { title: currentIssue.title ?? '' })
}
