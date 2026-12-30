import type { Briefing, Issue, Material } from '../db/queries'
import type { I18nApi } from '../l10n'

export const briefingPromptLayouts = [
  { value: 'example_3_sections', label: 'briefing_prompt_three_sections' },
  { value: 'example_tree_diagram', label: 'briefing_prompt_tree_diagram' },
] as const

type BriefingPromptLayout = (typeof briefingPromptLayouts)[number]
type BriefingPromptSources = {
  readonly issue: Pick<Issue, 'title' | 'description'>
  readonly materials: readonly Material[]
  readonly briefing: Briefing | null
}

export function buildIssueBriefingPrompt({ issue, materials, briefing }: BriefingPromptSources, layout: BriefingPromptLayout, t: I18nApi['t']): string {
  const publishedBriefing = briefing?.abuse_flagged === 0 ? briefing : null
  return t('briefing_prompt_instructions', {
    template: `https://civic.vtaiwan.tw/examples/${layout.value}.html`,
    layout: t(layout.label),
    data: JSON.stringify({
      title: issue.title,
      introduction: issue.description,
      materials: materials
        .filter(material => material.abuse_flagged === 0)
        .map(({ source_name, source_url, stance, content }) => ({ source_name, source_url, stance, content })),
      overview: publishedBriefing?.narrative ?? null,
      consensus: publishedBriefing?.consensus ?? null,
      disputes: publishedBriefing?.disputes ?? null,
      position_map: publishedBriefing?.positions ?? null,
    }, null, 2),
  })
}
