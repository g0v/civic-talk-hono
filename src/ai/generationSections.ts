// 驗證各分項的模型回應、產生診斷，並組裝可供補完的草稿。
import { pairKey } from './comparison'
import { citedIds, citedText, generatedOpinion, overview, sourceFor, stringReason, validateSectionCitations } from './generationCitations'
import { assertNoDirectDisagreement, checkedIds, compareStrings, consensusCandidates, exactObject, generationContext, validSection, type GenerationContext } from './generationContext'
import { createEvidenceIdAliases, decodeEvidenceReferences } from './generationEvidenceIds'
import { contextHash } from './generationRequest'
import { GENERATION_SECTIONS, type CitationMapEntry, type CitedSentence, type ComparisonDiagnostics, type DraftGenerationData, type DraftPosition, type EvidenceCoverage, type GeneratedDraft, type GeneratedSection, type GenerationInput, type GenerationSection, type GenerationSectionDiagnostics, type SideRelation } from './generationTypes'
import { parseNativeJson } from './nativeCompletion'

function comparisonDiagnostics(context: GenerationContext): ComparisonDiagnostics {
  return {
    direct_relations: context.comparison.direct_comparisons.map(({ pair_key, evidence_ids, relation }) => ({ pair_key, evidence_ids: [...evidence_ids] as [string, string], relation })),
    candidate_paths: context.comparison.candidate_paths.map(({ pair_key, evidence_ids, path, status, exclusion_reason }) => ({
      pair_key,
      evidence_ids: [...evidence_ids] as [string, string],
      path: [...path],
      status,
      exclusion_reason,
    })),
    incomplete_pairs: context.comparison.incomplete_pairs.map(({ pair_key, evidence_ids, status, failure }) => ({
      pair_key,
      evidence_ids: [...evidence_ids] as [string, string],
      status,
      error_code: failure?.error_code ?? null,
    })),
  }
}

// 沒被此專項採用只代表模型未選取，不推定證據無關或沒有價值。
function evidenceCoverage(context: GenerationContext, groups: Array<{ evidence_ids: string[] }>): EvidenceCoverage[] {
  return [...context.evidence.keys()].map((evidence_id): EvidenceCoverage => {
    const item_indices = groups.flatMap((group, index) => (group.evidence_ids.includes(evidence_id) ? [index] : []))
    return { evidence_id, item_indices, status: item_indices.length ? 'selected' : 'not_selected', reason: item_indices.length ? null : 'not_selected_by_model' }
  })
}

function consensusSection(
  value: unknown,
  context: GenerationContext,
  map: CitationMapEntry[]
): { data: DraftGenerationData['consensus']; diagnostics: Extract<GenerationSectionDiagnostics, { section: 'consensus' }> } {
  if (!exactObject(value, ['Overview', 'items', 'rejected_candidates']) || value.Overview !== null || !Array.isArray(value.items) || !Array.isArray(value.rejected_candidates))
    throw new Error('generation_invalid_schema')
  const adopted: Extract<GenerationSectionDiagnostics, { section: 'consensus' }>['adopted'] = []
  const candidate_map = consensusCandidates(context.comparison).map(({ candidate_id, canonical_id }) => ({ candidate_id, canonical_id }))
  const canonicalIds = new Map(candidate_map.map(({ candidate_id, canonical_id }) => [candidate_id, canonical_id]))
  const used = new Set<string>()
  const propositions = new Set<string>()
  const items = value.items.map((item, index) => {
    if (!exactObject(item, ['candidate_id', 'kind', 'Title', 'description']) || !['shared_fact', 'shared_challenge', 'shared_position'].includes(item.kind as string))
      throw new Error('generation_invalid_schema')
    if (typeof item.candidate_id !== 'string' || !canonicalIds.has(item.candidate_id)) throw new Error('generation_invalid_candidate')
    const canonicalId = canonicalIds.get(item.candidate_id)!
    const kind = item.kind as 'shared_fact' | 'shared_challenge' | 'shared_position'
    const candidate = context.consensus.get(canonicalId)!
    const start = map.length
    const opinion = generatedOpinion({ Title: item.Title, description: item.description }, `/consensus/items/${index}`, candidate, context, map)
    const itemMap = map.slice(start)
    const ids = citedIds(itemMap)
    const materialIds = new Set([...ids].map(id => context.evidence.get(id)!.material_id))
    if (materialIds.size < 2) throw new Error('generation_insufficient_group_citations')
    const propositionKey = JSON.stringify([item.candidate_id, [...ids].sort(compareStrings), opinion.Title, opinion.description])
    if (propositions.has(propositionKey)) throw new Error('generation_invalid_candidate')
    propositions.add(propositionKey)
    const descriptionMap = itemMap.filter(entry => entry.pointer.endsWith('/description'))
    const describedMaterials = new Set(descriptionMap.flatMap(entry => entry.sources.map(source => source.material_id)))
    if ([...materialIds].some(id => !describedMaterials.has(id))) throw new Error('generation_insufficient_group_citations')
    used.add(item.candidate_id)
    adopted.push({ candidate_id: canonicalId, evidence_ids: [...ids], kind, classification_source: 'generation_proposal' })
    return opinion
  })
  const rejected_candidates: Array<{ candidate_id: string; reason: string }> = []
  for (const rejected of value.rejected_candidates) {
    if (!exactObject(rejected, ['candidate_id', 'reason']) || typeof rejected.candidate_id !== 'string' || !canonicalIds.has(rejected.candidate_id) || used.has(rejected.candidate_id))
      throw new Error('generation_invalid_candidate')
    used.add(rejected.candidate_id)
    rejected_candidates.push({ candidate_id: canonicalIds.get(rejected.candidate_id)!, reason: stringReason(rejected.reason) })
  }
  if (used.size !== context.consensus.size) throw new Error('generation_incomplete_coverage')
  return {
    data: { Overview: null, items },
    diagnostics: { section: 'consensus', candidate_map, adopted, rejected_candidates, coverage: evidenceCoverage(context, adopted), comparison: comparisonDiagnostics(context) },
  }
}

function sideRelations(sides: Array<{ evidence_ids: string[] }>, context: GenerationContext): SideRelation[] {
  const result: SideRelation[] = []
  for (let i = 0; i < sides.length; i++)
    for (let j = i + 1; j < sides.length; j++) {
      for (const a of sides[i].evidence_ids)
        for (const b of sides[j].evidence_ids) {
          if (context.evidence.get(a)!.material_id === context.evidence.get(b)!.material_id) {
            result.push({ evidence_ids: [a, b], pair_key: null, relation: null, status: 'same_material' })
          } else {
            const key = pairKey(a, b)
            const direct = context.direct.get(key)
            result.push({ evidence_ids: [a, b], pair_key: key, relation: direct?.relation ?? null, status: direct ? 'direct' : (context.incomplete.get(key)?.status ?? 'missing') })
          }
        }
    }
  return result
}

function disputesSection(
  value: unknown,
  context: GenerationContext,
  map: CitationMapEntry[]
): { data: DraftGenerationData['disputes']; diagnostics: Extract<GenerationSectionDiagnostics, { section: 'disputes' }> } {
  if (!exactObject(value, ['Overview', 'items']) || !Array.isArray(value.items)) throw new Error('generation_invalid_schema')
  const diagnostics: Extract<GenerationSectionDiagnostics, { section: 'disputes' }> = { section: 'disputes', items: [], coverage: [], comparison: comparisonDiagnostics(context) }
  const questions = new Set<string>()
  const items = value.items.map((item, index) => {
    if (
      !exactObject(item, ['kind', 'sides', 'question', 'comparison_conditions', 'Title', 'description']) ||
      !['contradiction', 'opposition', 'tension'].includes(item.kind as string) ||
      !Array.isArray(item.sides) ||
      item.sides.length < 2
    )
      throw new Error('generation_invalid_schema')
    const kind = item.kind as 'contradiction' | 'opposition' | 'tension'
    const allIds = new Set<string>()
    const sides = item.sides.map((side, sideIndex) => {
      if (!exactObject(side, ['evidence_ids', 'claim'])) throw new Error('generation_invalid_schema')
      const ids = checkedIds(side.evidence_ids, context)
      if ([...ids].some(id => allIds.has(id))) throw new Error('generation_invalid_dispute_relation')
      for (const id of ids) allIds.add(id)
      assertNoDirectDisagreement(ids, context)
      const sideMap: CitationMapEntry[] = []
      citedText(side.claim, `/diagnostics/disputes/items/${index}/sides/${sideIndex}/claim`, ids, context, sideMap)
      const cited = citedIds(sideMap)
      if ([...ids].some(id => !cited.has(id))) throw new Error('generation_insufficient_group_citations')
      return { evidence_ids: [...ids], claim: side.claim as CitedSentence[] }
    })
    const relations = sideRelations(sides, context)
    if (kind !== 'tension' && relations.some(relation => relation.relation === 'agree')) throw new Error('generation_invalid_dispute_relation')
    const origin = kind !== 'tension' && relations.length > 0 && relations.every(relation => relation.relation === 'disagree') ? 'direct_clef' : 'generation_proposal'
    const questionMap: CitationMapEntry[] = []
    const question = citedText(item.question, `/diagnostics/disputes/items/${index}/question`, allIds, context, questionMap)
    const questionKey = question.trim().replace(/\s+/gu, ' ').toLowerCase()
    if (questions.has(questionKey)) throw new Error('generation_duplicate_question')
    questions.add(questionKey)
    const conditionsMap: CitationMapEntry[] = []
    citedText(item.comparison_conditions, `/diagnostics/disputes/items/${index}/comparison_conditions`, allIds, context, conditionsMap)
    const start = map.length
    const opinion = generatedOpinion({ Title: item.Title, description: item.description }, `/disputes/items/${index}`, allIds, context, map)
    const descriptionIds = citedIds(map.slice(start).filter(entry => entry.pointer.endsWith('/description')))
    if (sides.some(side => !side.evidence_ids.some(id => descriptionIds.has(id)))) throw new Error('generation_insufficient_group_citations')
    // Clef 只有四類關係；矛盾／對立／張力的細分類始終是生成模型的待審提案。
    diagnostics.items.push({
      kind,
      classification_source: 'generation_proposal',
      origin,
      formal_relation: origin === 'direct_clef' ? 'disagree' : null,
      question: item.question as CitedSentence[],
      sides,
      comparison_conditions: item.comparison_conditions as CitedSentence[],
      relations,
    })
    return opinion
  })
  diagnostics.coverage = evidenceCoverage(
    context,
    diagnostics.items.map(item => ({ evidence_ids: item.sides.flatMap(side => side.evidence_ids) }))
  )
  const Overview = overview(value.Overview, 'disputes', map, context, map)
  return { data: { Overview, items }, diagnostics }
}

function positionsSection(
  value: unknown,
  context: GenerationContext,
  map: CitationMapEntry[]
): { data: DraftGenerationData['positions']; diagnostics: Extract<GenerationSectionDiagnostics, { section: 'positions' }> } {
  if (!exactObject(value, ['Overview', 'items', 'exclusions']) || !Array.isArray(value.items) || !Array.isArray(value.exclusions)) throw new Error('generation_invalid_schema')
  const groups: Array<{ group_id: string; evidence_ids: string[] }> = []
  const groupIds = new Set<string>()
  const memberships = new Map<string, string[]>()
  const available = new Set(context.evidence.keys())
  const items: DraftPosition[] = value.items.map((item, index) => {
    if (
      !exactObject(item, ['group_id', 'opinions']) ||
      typeof item.group_id !== 'string' ||
      !item.group_id.trim() ||
      groupIds.has(item.group_id) ||
      !Array.isArray(item.opinions) ||
      item.opinions.length === 0
    )
      throw new Error('generation_invalid_schema')
    const groupId = item.group_id
    groupIds.add(groupId)
    const path = `/positions/items/${index}`
    const opinionMap: CitationMapEntry[] = []
    const opinions = item.opinions.map((opinion, opinionIndex) => generatedOpinion(opinion, `${path}/opinions/${opinionIndex}`, available, context, opinionMap))
    const ids = citedIds(opinionMap)
    assertNoDirectDisagreement(ids, context)
    map.push(...opinionMap)
    for (const id of ids) memberships.set(id, [...(memberships.get(id) ?? []), groupId])
    groups.push({ group_id: groupId, evidence_ids: [...ids] })
    const materialIds = new Set([...ids].map(id => context.evidence.get(id)!.material_id))
    const Sources = [...materialIds].sort((a, b) => a - b).map(id => sourceFor(context.sources.get(id)!))
    // 群級敘述只在成員及來源確定後，由下一次白名單模型呼叫產生。
    return { name: null, Sources, Core_concern: null, opinions }
  })
  const exclusions = new Map<string, string>()
  for (const exclusion of value.exclusions) {
    if (
      !exactObject(exclusion, ['evidence_id', 'reason']) ||
      typeof exclusion.evidence_id !== 'string' ||
      !context.evidence.has(exclusion.evidence_id) ||
      exclusions.has(exclusion.evidence_id) ||
      memberships.has(exclusion.evidence_id)
    )
      throw new Error('generation_incomplete_coverage')
    exclusions.set(exclusion.evidence_id, stringReason(exclusion.reason))
  }
  const coverage: Extract<GenerationSectionDiagnostics, { section: 'positions' }>['coverage'] = []
  for (const id of context.evidence.keys()) {
    const memberOf = memberships.get(id) ?? []
    const reason = exclusions.get(id) ?? null
    if (!memberOf.length && reason === null) throw new Error('generation_incomplete_coverage')
    coverage.push({ evidence_id: id, group_ids: memberOf, status: memberOf.length > 1 ? 'overlapping' : memberOf.length ? 'grouped' : 'excluded', reason })
  }
  const Overview = overview(value.Overview, 'positions', map, context, map)
  return { data: { Overview, items }, diagnostics: { section: 'positions', groups, coverage, comparison: comparisonDiagnostics(context) } }
}

export async function parseGenerationResponse(section: GenerationSection, value: unknown, input: GenerationInput): Promise<GeneratedSection> {
  if (!validSection(section)) throw new Error('generation_invalid_section')
  const context = generationContext(input)
  const parsed = decodeEvidenceReferences(parseNativeJson(value), createEvidenceIdAliases(input.evidence.map(item => item.id)))
  const citation_map: CitationMapEntry[] = []
  const context_hash = contextHash(input)
  if (section === 'consensus') return { section, ...consensusSection(parsed, context, citation_map), citation_map, context_hash }
  if (section === 'disputes') return { section, ...disputesSection(parsed, context, citation_map), citation_map, context_hash }
  return { section, ...positionsSection(parsed, context, citation_map), citation_map, context_hash }
}

export async function assembleGeneratedDraft(sections: GeneratedSection[], input: GenerationInput): Promise<GeneratedDraft> {
  const context = generationContext(input)
  if (!Array.isArray(sections)) throw new Error('generation_invalid_section_artifact')
  const expectedHash = contextHash(input)
  const data: DraftGenerationData = { consensus: { Overview: null, items: [] }, disputes: { Overview: null, items: [] }, positions: { Overview: null, items: [] } }
  const seen = new Set<GenerationSection>()
  const bySection = new Map<GenerationSection, GeneratedSection>()
  for (const result of sections) {
    if (!result || !validSection(result.section) || !result.diagnostics || result.diagnostics.section !== result.section) throw new Error('generation_invalid_section_artifact')
    if (seen.has(result.section)) throw new Error('generation_duplicate_section')
    if (result.context_hash !== expectedHash) throw new Error('generation_context_mismatch')
    validateSectionCitations(result, context)
    seen.add(result.section)
    bySection.set(result.section, result)
    if (result.section === 'consensus') data.consensus = result.data
    else if (result.section === 'disputes') data.disputes = result.data
    else data.positions = result.data
  }
  const citation_map = GENERATION_SECTIONS.flatMap(section => bySection.get(section)?.citation_map ?? [])
  return { data, citation_map, evidence: [...context.evidence.values()] }
}
