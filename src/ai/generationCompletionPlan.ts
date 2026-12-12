// 固定補完白名單與基底指紋，核對狀態文字、群組成員及既有引用。
import { citedIds, sourceFor, validateSectionCitations } from './generationCitations'
import { assertNoDirectDisagreement, compareStrings, exactObject, generationContext, isObject, stableJson, validSection, type GenerationContext } from './generationContext'
import { contextFingerprint, contextHash, syncHash } from './generationRequest'
import { assembleGeneratedDraft } from './generationSections'
import { GENERATION_SECTIONS, type CompletionTarget, type DraftCompletionPlan, type GeneratedDraft, type GeneratedSection, type GenerationInput, type SectionStates, type StatusOverview } from './generationTypes'
import { statusOverview } from './overviewStatus'

// 立場的所有群組 ID 在 primary 驗證時都必須出現在該群意見中，可由既有引用重新推得白名單。
function positionEvidenceIds(base: GeneratedDraft, index: number): string[] {
  const prefix = `/positions/items/${index}/opinions/`
  return [...citedIds(base.citation_map.filter(entry => entry.pointer.startsWith(prefix)))].sort(compareStrings)
}

export function completionTargets(base: GeneratedDraft): CompletionTarget[] {
  const targets: CompletionTarget[] = []
  for (const section of GENERATION_SECTIONS) {
    if (base.data[section].Overview === null) {
      const prefix = `/${section}/items/`
      targets.push({ pointer: `/${section}/Overview`, evidence_ids: [...citedIds(base.citation_map.filter(entry => entry.pointer.startsWith(prefix)))].sort(compareStrings) })
    }
    if (section === 'positions') {
      for (const [index, item] of base.data.positions.items.entries()) {
        for (const field of ['name', 'Core_concern'] as const) {
          if (item[field] === null) targets.push({ pointer: `/positions/items/${index}/${field}`, evidence_ids: positionEvidenceIds(base, index) })
        }
      }
    }
  }
  return targets
}

// 狀態文字是唯一沒有來源引用的敘述；其值、分區與來源標記都必須吻合。
export function validateCompletionBase(base: GeneratedDraft, statuses: StatusOverview[], input: GenerationInput, context: GenerationContext): void {
  if (
    !exactObject(base, ['data', 'citation_map', 'evidence']) ||
    !exactObject(base.data, GENERATION_SECTIONS) ||
    !Array.isArray(base.citation_map) ||
    !Array.isArray(base.evidence) ||
    stableJson(base.evidence) !== stableJson(input.evidence) ||
    !Array.isArray(statuses)
  )
    throw new Error('generation_invalid_completion_plan')
  const statusPointers = new Set<string>()
  for (const status of statuses) {
    if (
      !exactObject(status, ['section', 'pointer', 'kind', 'status', 'origin']) ||
      !validSection(status.section) ||
      status.pointer !== `/${status.section}/Overview` ||
      status.kind !== 'status' ||
      status.origin !== 'program' ||
      !['no_findings', 'failed', 'not_started'].includes(status.status as string) ||
      statusPointers.has(status.pointer)
    )
      throw new Error('generation_invalid_completion_plan')
    statusPointers.add(status.pointer)
    const text = base.data[status.section]?.Overview
    if (
      !base.data[status.section] ||
      !Array.isArray(base.data[status.section].items) ||
      base.data[status.section].items.length !== 0 ||
      typeof text !== 'string' ||
      !text.trim() ||
      text !== statusOverview(status.section, status.status as StatusOverview['status'], input.language)
    )
      throw new Error('generation_invalid_completion_plan')
  }
  if (base.citation_map.some(entry => !isObject(entry) || typeof entry.pointer !== 'string' || !GENERATION_SECTIONS.some(section => entry.pointer.startsWith(`/${section}/`))))
    throw new Error('generation_invalid_completion_plan')
  for (const section of GENERATION_SECTIONS) {
    const data = base.data[section]
    if (!exactObject(data, ['Overview', 'items']) || !Array.isArray(data.items) || (data.items.length === 0) !== statusPointers.has(`/${section}/Overview`))
      throw new Error('generation_invalid_completion_plan')
    for (const item of data.items) {
      if (section === 'positions') {
        if (
          !exactObject(item, ['name', 'Sources', 'Core_concern', 'opinions']) ||
          !Array.isArray(item.opinions) ||
          item.opinions.length === 0 ||
          item.opinions.some(opinion => !exactObject(opinion, ['Title', 'description']))
        )
          throw new Error('generation_invalid_completion_plan')
      } else if (!exactObject(item, ['Title', 'description'])) throw new Error('generation_invalid_completion_plan')
    }
    const sectionMap = base.citation_map.filter(entry => entry.pointer.startsWith(`/${section}/`))
    validateSectionCitations({ section, data, citation_map: sectionMap }, context, statusPointers)
    const itemIds = citedIds(sectionMap.filter(entry => entry.pointer.startsWith(`/${section}/items/`)))
    if (sectionMap.filter(entry => entry.pointer === `/${section}/Overview`).some(entry => entry.evidence_ids.some(id => !itemIds.has(id)))) throw new Error('generation_invalid_completion_plan')
  }
  for (const [index, item] of base.data.positions.items.entries()) {
    const ids = positionEvidenceIds(base, index)
    if (ids.length === 0) throw new Error('generation_invalid_completion_plan')
    const group = new Set(ids)
    assertNoDirectDisagreement(group, context)
    const prefix = `/positions/items/${index}/`
    if (base.citation_map.filter(entry => entry.pointer.startsWith(prefix)).some(entry => entry.evidence_ids.some(id => !group.has(id)))) throw new Error('generation_invalid_completion_plan')
    const materialIds = [...new Set(ids.map(id => context.evidence.get(id)!.material_id))].sort((a, b) => a - b)
    if (stableJson(item.Sources) !== stableJson(materialIds.map(id => sourceFor(context.sources.get(id)!)))) throw new Error('generation_invalid_completion_plan')
  }
}

function planBaseHash(plan: Omit<DraftCompletionPlan, 'base_hash'>): string {
  return syncHash(stableJson({ context_hash: plan.context_hash, base: plan.base, targets: plan.targets, consensus_items: plan.consensus_items, status_overviews: plan.status_overviews }))
}

export function validateCompletionPlan(plan: DraftCompletionPlan, input: GenerationInput): GenerationContext {
  const context = generationContext(input)
  if (
    !exactObject(plan, ['base', 'targets', 'consensus_items', 'status_overviews', 'context_hash', 'base_hash']) ||
    !Array.isArray(plan.targets) ||
    !Array.isArray(plan.consensus_items) ||
    !Array.isArray(plan.status_overviews) ||
    typeof plan.context_hash !== 'string' ||
    typeof plan.base_hash !== 'string'
  )
    throw new Error('generation_invalid_completion_plan')
  if (plan.context_hash !== syncHash(contextFingerprint(input))) throw new Error('generation_context_mismatch')
  if (plan.base_hash !== planBaseHash(plan)) throw new Error('generation_completion_base_mismatch')
  validateCompletionBase(plan.base, plan.status_overviews, input, context)
  if (plan.consensus_items.length !== plan.base.data.consensus.items.length) throw new Error('generation_invalid_completion_plan')
  for (const [index, item] of plan.consensus_items.entries()) {
    if (
      !exactObject(item, ['pointer', 'kind', 'evidence_ids']) ||
      item.pointer !== `/consensus/items/${index}` ||
      !['shared_fact', 'shared_challenge', 'shared_position'].includes(item.kind as string) ||
      !Array.isArray(item.evidence_ids)
    )
      throw new Error('generation_invalid_completion_plan')
    const ids = [...citedIds(plan.base.citation_map.filter(entry => entry.pointer.startsWith(`${item.pointer}/`)))].sort(compareStrings)
    if (stableJson([...item.evidence_ids].sort(compareStrings)) !== stableJson(ids)) throw new Error('generation_invalid_completion_plan')
  }
  const targets = completionTargets(plan.base)
  if (targets.some(target => target.evidence_ids.length === 0) || stableJson(plan.targets) !== stableJson(targets)) throw new Error('generation_invalid_completion_plan')
  return context
}

export async function prepareDraftCompletion(draft: GeneratedDraft, sections: GeneratedSection[], states: SectionStates, input: GenerationInput): Promise<DraftCompletionPlan> {
  const assembled = await assembleGeneratedDraft(sections, input)
  if (!exactObject(states, GENERATION_SECTIONS) || stableJson(draft) !== stableJson(assembled)) throw new Error('generation_invalid_completion_plan')
  const base = structuredClone(draft)
  const status_overviews: StatusOverview[] = []
  for (const section of GENERATION_SECTIONS) {
    const state = states[section]
    const primary = sections.find(result => result.section === section)
    if (state === 'completed') {
      if (!primary || primary.data.items.length === 0) throw new Error('generation_invalid_completion_plan')
    } else if (state === 'no_findings' || state === 'failed' || state === 'not_started') {
      if (
        (state === 'no_findings' && (!primary || primary.data.items.length !== 0)) ||
        (state !== 'no_findings' && primary) ||
        base.data[section].items.length !== 0 ||
        base.data[section].Overview !== null
      )
        throw new Error('generation_invalid_completion_plan')
      base.data[section].Overview = statusOverview(section, state, input.language)
      status_overviews.push({ section, pointer: `/${section}/Overview`, kind: 'status', status: state, origin: 'program' })
    } else {
      throw new Error('generation_invalid_completion_plan')
    }
  }
  const positions = sections.find(result => result.section === 'positions')
  if (positions?.section === 'positions') {
    if (!Array.isArray(positions.diagnostics.groups) || positions.diagnostics.groups.length !== positions.data.items.length) throw new Error('generation_invalid_completion_plan')
    for (const [index, group] of positions.diagnostics.groups.entries()) {
      if (!group || !Array.isArray(group.evidence_ids) || stableJson([...group.evidence_ids].sort(compareStrings)) !== stableJson(positionEvidenceIds(base, index)))
        throw new Error('generation_invalid_completion_plan')
    }
  }
  const consensus_items: DraftCompletionPlan['consensus_items'] = []
  const consensus = sections.find(result => result.section === 'consensus')
  if (consensus?.section === 'consensus') {
    if (!Array.isArray(consensus.diagnostics.adopted)) throw new Error('generation_invalid_completion_plan')
    for (const [index, item] of consensus.diagnostics.adopted.entries()) {
      if (!item || !Array.isArray(item.evidence_ids)) throw new Error('generation_invalid_completion_plan')
      consensus_items.push({ pointer: `/consensus/items/${index}`, kind: item.kind, evidence_ids: [...item.evidence_ids] })
    }
  }
  const withoutHash = { base, targets: completionTargets(base), consensus_items, status_overviews, context_hash: contextHash(input) }
  const plan = { ...withoutHash, base_hash: planBaseHash(withoutHash) }
  validateCompletionPlan(plan, input)
  return plan
}
