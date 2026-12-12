// 核對來源快照、引文座標與比較關係，建立生成所需的查找索引。
import { createEvidencePairs, pairKey, type ComparisonAnalysis, type DirectComparison } from './comparison'
import { sliceEvidenceSpan, type Evidence } from './evidence'
import { validateEvidenceContext } from './evidenceContext'
import { GENERATION_SECTIONS, type GenerationInput, type GenerationSection } from './generationTypes'
import { utf8Bytes } from './models'
import type { MaterialPayload } from './store'

export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
export function exactObject(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return isObject(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
}
export function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}
export function validSection(section: unknown): section is GenerationSection {
  return typeof section === 'string' && (GENERATION_SECTIONS as readonly string[]).includes(section)
}

export function utf16Offset(content: string, offset: number, unit: Evidence['raw_span']['unit']): number | null {
  if (!Number.isSafeInteger(offset) || offset < 0) return null
  if (unit === 'utf16') {
    if (offset > content.length) return null
    // 避免把 surrogate pair 從中間切開。
    if (offset > 0 && offset < content.length && /[\uD800-\uDBFF]/.test(content[offset - 1]) && /[\uDC00-\uDFFF]/.test(content[offset])) return null
    return offset
  }
  if (unit !== 'unicode' && unit !== 'utf8') return null
  let position = 0
  let count = 0
  for (const character of content) {
    if (count === offset) return position
    count += unit === 'unicode' ? 1 : utf8Bytes(character)
    position += character.length
    if (count > offset) return null
  }
  return count === offset ? position : null
}

export interface GenerationContext {
  evidence: Map<string, Evidence>
  sources: Map<number, MaterialPayload>
  consensus: Map<string, Set<string>>
  direct: Map<string, DirectComparison>
  incomplete: Map<string, ComparisonAnalysis['incomplete_pairs'][number]>
  comparison: ComparisonAnalysis
}

export function checkedIds(value: unknown, context: Pick<GenerationContext, 'evidence'>): Set<string> {
  if (!Array.isArray(value) || value.length === 0) throw new Error('generation_invalid_schema')
  const ids = new Set<string>()
  for (const id of value) {
    if (typeof id !== 'string' || !id || ids.has(id) || !context.evidence.has(id)) throw new Error('generation_unknown_evidence')
    ids.add(id)
  }
  return ids
}

// 送出、解析及組裝時均核對快照與直接關係，不以存在的 ID 取代出處驗證。
export function generationContext(input: GenerationInput): GenerationContext {
  if (!isObject(input) || !Array.isArray(input.evidence) || input.evidence.length === 0 || input.evidence.length > 64 || !Array.isArray(input.sources) || !isObject(input.comparison))
    throw new Error('generation_invalid_input')
  if (!['zh-TW', 'en', 'ja', 'de', 'fr'].includes(input.language)) throw new Error('generation_invalid_language')
  const sourceMap = new Map<number, MaterialPayload>()
  let issueId: number | null = null
  for (const source of input.sources) {
    if (
      !source ||
      !Number.isSafeInteger(source.id) ||
      source.id <= 0 ||
      !Number.isSafeInteger(source.issue_id) ||
      source.issue_id <= 0 ||
      typeof source.content !== 'string' ||
      (source.source_name !== null && typeof source.source_name !== 'string') ||
      (source.source_url !== null && typeof source.source_url !== 'string') ||
      sourceMap.has(source.id)
    )
      throw new Error('generation_invalid_source')
    if (issueId !== null && issueId !== source.issue_id) throw new Error('generation_invalid_source')
    issueId = source.issue_id
    sourceMap.set(source.id, source)
  }
  const evidenceMap = new Map<string, Evidence>()
  for (const item of input.evidence) {
    if (
      !item ||
      typeof item.id !== 'string' ||
      !item.id ||
      evidenceMap.has(item.id) ||
      !Number.isSafeInteger(item.material_id) ||
      typeof item.quote !== 'string' ||
      !item.quote ||
      typeof item.raw_quote !== 'string' ||
      !item.raw_quote ||
      !item.raw_span ||
      !item.expanded_span ||
      item.expanded_span.unit !== 'utf16'
    )
      throw new Error('generation_invalid_evidence')
    const source = sourceMap.get(item.material_id)
    if (!source) throw new Error('generation_missing_source')
    validateEvidenceContext(item, source.content)
    const start = utf16Offset(source.content, item.raw_span.start, item.raw_span.unit)
    const end = utf16Offset(source.content, item.raw_span.end, item.raw_span.unit)
    const expandedStart = utf16Offset(source.content, item.expanded_span.start, 'utf16')
    const expandedEnd = utf16Offset(source.content, item.expanded_span.end, 'utf16')
    if (
      start === null ||
      end === null ||
      expandedStart === null ||
      expandedEnd === null ||
      start >= end ||
      expandedStart > start ||
      expandedEnd < end ||
      sliceEvidenceSpan(source.content, item.raw_span) !== item.raw_quote ||
      sliceEvidenceSpan(source.content, item.expanded_span) !== item.quote
    )
      throw new Error('generation_evidence_mismatch')
    evidenceMap.set(item.id, item)
  }
  const comparison = input.comparison
  if (
    !Array.isArray(comparison.pairs) ||
    !Array.isArray(comparison.direct_comparisons) ||
    !Array.isArray(comparison.reverse_diagnostics) ||
    !Array.isArray(comparison.consensus_groups) ||
    !Array.isArray(comparison.disputes) ||
    !Array.isArray(comparison.candidate_paths) ||
    !Array.isArray(comparison.incomplete_pairs) ||
    !Array.isArray(comparison.unclassified_evidence_ids)
  )
    throw new Error('generation_invalid_comparison')
  const expectedPairs = new Map(createEvidencePairs(input.evidence).map(pair => [pair.key, pair]))
  const seenPairs = new Set<string>()
  for (const pair of comparison.pairs) {
    if (!pair || !expectedPairs.has(pair.key) || seenPairs.has(pair.key) || pairKey(pair.a, pair.b) !== pair.key) throw new Error('generation_invalid_comparison')
    seenPairs.add(pair.key)
  }
  if (seenPairs.size !== expectedPairs.size) throw new Error('generation_invalid_comparison')
  const direct = new Map<string, DirectComparison>()
  const relations: readonly string[] = ['agree', 'disagree', 'unrelated', 'uncertain']
  for (const judgment of comparison.direct_comparisons) {
    if (
      !judgment ||
      !expectedPairs.has(judgment.pair_key) ||
      direct.has(judgment.pair_key) ||
      !Array.isArray(judgment.evidence_ids) ||
      judgment.evidence_ids.length !== 2 ||
      pairKey(judgment.evidence_ids[0], judgment.evidence_ids[1]) !== judgment.pair_key ||
      !relations.includes(judgment.relation)
    )
      throw new Error('generation_invalid_comparison')
    direct.set(judgment.pair_key, judgment)
  }
  const incomplete = new Map<string, ComparisonAnalysis['incomplete_pairs'][number]>()
  for (const pair of comparison.incomplete_pairs) {
    if (
      !pair ||
      !expectedPairs.has(pair.pair_key) ||
      direct.has(pair.pair_key) ||
      incomplete.has(pair.pair_key) ||
      !Array.isArray(pair.evidence_ids) ||
      pair.evidence_ids.length !== 2 ||
      pairKey(pair.evidence_ids[0], pair.evidence_ids[1]) !== pair.pair_key ||
      !['missing', 'failed'].includes(pair.status)
    )
      throw new Error('generation_invalid_comparison')
    incomplete.set(pair.pair_key, pair)
  }
  if (direct.size + incomplete.size !== expectedPairs.size) throw new Error('generation_invalid_comparison')
  const context: GenerationContext = { evidence: evidenceMap, sources: sourceMap, consensus: new Map(), direct, incomplete, comparison }
  for (const group of comparison.consensus_groups) {
    if (!group || typeof group.id !== 'string' || !group.id || context.consensus.has(group.id)) throw new Error('generation_invalid_candidates')
    let ids: Set<string>
    try {
      ids = checkedIds(group.evidence_ids, context)
    } catch {
      throw new Error('generation_invalid_candidates')
    }
    const members = [...ids]
    if (new Set(members.map(id => evidenceMap.get(id)!.material_id)).size < 2) throw new Error('generation_invalid_candidates')
    for (let i = 0; i < members.length; i++)
      for (let j = i + 1; j < members.length; j++) {
        if (evidenceMap.get(members[i])!.material_id !== evidenceMap.get(members[j])!.material_id && direct.get(pairKey(members[i], members[j]))?.relation !== 'agree')
          throw new Error('generation_invalid_candidates')
      }
    context.consensus.set(group.id, ids)
  }
  const disputePairs = new Set<string>()
  const disputeIds = new Set<string>()
  for (const dispute of comparison.disputes) {
    if (
      !dispute ||
      typeof dispute.id !== 'string' ||
      !dispute.id ||
      disputeIds.has(dispute.id) ||
      disputePairs.has(dispute.pair_key) ||
      !Array.isArray(dispute.evidence_ids) ||
      dispute.evidence_ids.length !== 2 ||
      pairKey(dispute.evidence_ids[0], dispute.evidence_ids[1]) !== dispute.pair_key ||
      direct.get(dispute.pair_key)?.relation !== 'disagree'
    )
      throw new Error('generation_invalid_candidates')
    disputeIds.add(dispute.id)
    disputePairs.add(dispute.pair_key)
  }
  if ([...direct.values()].some(judgment => judgment.relation === 'disagree' && !disputePairs.has(judgment.pair_key))) throw new Error('generation_invalid_candidates')
  return context
}

export interface ConsensusCandidate {
  candidate_id: string
  canonical_id: string
  evidence_ids: string[]
}

// canonical ID 排序決定短 ID，成員排序避免輸入排列影響送往模型的映射。
export function consensusCandidates(comparison: ComparisonAnalysis): ConsensusCandidate[] {
  return [...comparison.consensus_groups]
    .sort((a, b) => compareStrings(a.id, b.id))
    .map(({ id, evidence_ids }, index) => ({
      candidate_id: `C${index + 1}`,
      canonical_id: id,
      evidence_ids: [...evidence_ids].sort(compareStrings),
    }))
}

export function assertNoDirectDisagreement(ids: Set<string>, context: GenerationContext): void {
  const members = [...ids]
  for (let i = 0; i < members.length; i++)
    for (let j = i + 1; j < members.length; j++) {
      if (context.direct.get(pairKey(members[i], members[j]))?.relation === 'disagree') throw new Error('generation_contradictory_group')
    }
}

// 物件鍵排序讓相同內容經由不同序列化路徑載回時仍有相同指紋；陣列順序保留。
export function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, current: unknown) => {
    if (!isObject(current)) return current
    return Object.fromEntries(
      Object.keys(current)
        .sort(compareStrings)
        .map(key => [key, current[key]])
    )
  })
}
