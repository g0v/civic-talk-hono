// 組裝補完模型請求，並只將通過引用驗證的回應套入白名單欄位。
import { CLAIM_CONTEXT_RULE } from './evidenceContext'
import { citedText } from './generationCitations'
import { completionTargets, validateCompletionBase, validateCompletionPlan } from './generationCompletionPlan'
import { compareStrings, exactObject, type GenerationContext } from './generationContext'
import { createEvidenceIdAliases, decodeEvidenceReferences, encodeEvidenceReferences, evidenceIdSchema } from './generationEvidenceIds'
import { GENERATION_COMPLETION_OUTPUT_SCHEMA, GENERATION_COMPLETION_SYSTEM_PROMPT, GENERATION_MAX_REQUEST_BYTES, GENERATION_PARAMETERS } from './generationProtocol'
import type { CitationMapEntry, CompletedDraft, DraftCompletionPlan, GeneratedDraft, GenerationData, GenerationInput, GenerationModelInput, GenerationRequest, GenerationSection, StatusOverview } from './generationTypes'
import { ModelContextLimitError, MODEL_SELECTORS, utf8Bytes } from './models'
import { parseNativeJson } from './nativeCompletion'

export function buildCompletionRequest(plan: DraftCompletionPlan, input: GenerationInput): GenerationRequest {
  const context = validateCompletionPlan(plan, input)
  const aliases = createEvidenceIdAliases(input.evidence.map(item => item.id))
  if (plan.targets.length === 0) throw new Error('generation_completion_not_needed')
  const allowedIds = new Set(plan.targets.flatMap(target => target.evidence_ids))
  // 來源標題及網址不提供給模型；已驗證引文與既有生成敘述足以補欄位。
  const existing_data = {
    consensus: plan.base.data.consensus,
    disputes: plan.base.data.disputes,
    positions: {
      Overview: plan.base.data.positions.Overview,
      items: plan.base.data.positions.items.map(({ name, Core_concern, opinions }) => ({ name, Core_concern, opinions })),
    },
  }
  const payload = {
    operation: 'fill_missing_fields',
    base_hash: plan.base_hash,
    language: input.language,
    existing_data,
    targets: plan.targets,
    ...(plan.targets.some(target => target.pointer === '/consensus/Overview') ? { consensus_items: plan.consensus_items } : {}),
    evidence: [...context.evidence.values()]
      .filter(item => allowedIds.has(item.id))
      .sort((a, b) => compareStrings(a.id, b.id))
      .map(({ id, quote, raw_quote, context }) => ({ id, quote, raw_quote, ...(context ? { context: context.text } : {}) })),
  }
  const requestInput: GenerationModelInput = {
    messages: [
      { role: 'system', content: GENERATION_COMPLETION_SYSTEM_PROMPT + '\n' + CLAIM_CONTEXT_RULE },
      { role: 'user', content: JSON.stringify(encodeEvidenceReferences(payload, aliases)) },
    ],
    ...GENERATION_PARAMETERS,
    response_format: { type: 'json_schema', json_schema: { name: 'evidence_completion', strict: true, schema: evidenceIdSchema(GENERATION_COMPLETION_OUTPUT_SCHEMA, aliases) } },
  }
  const request_bytes = utf8Bytes(JSON.stringify(requestInput))
  if (request_bytes > GENERATION_MAX_REQUEST_BYTES) throw new ModelContextLimitError('generation_context_limit', request_bytes, GENERATION_MAX_REQUEST_BYTES)
  return { selector: MODEL_SELECTORS.generation, input: requestInput, request_bytes, evidence_id_map: aliases.entries }
}

function completedDraft(base: GeneratedDraft, statuses: StatusOverview[], input: GenerationInput, context: GenerationContext): CompletedDraft {
  validateCompletionBase(base, statuses, input, context)
  if (completionTargets(base).length !== 0) throw new Error('generation_incomplete_draft')
  // validateCompletionBase 已檢查所有非 null 敘述均非空且全段有引用；狀態文字例外。
  return { data: base.data as GenerationData, citation_map: base.citation_map, evidence: base.evidence }
}

export async function finalizeDraftCompletion(plan: DraftCompletionPlan, input: GenerationInput): Promise<CompletedDraft> {
  const context = validateCompletionPlan(plan, input)
  if (plan.targets.length) throw new Error('generation_incomplete_draft')
  return completedDraft(structuredClone(plan.base), plan.status_overviews, input, context)
}

export async function parseCompletionResponse(value: unknown, plan: DraftCompletionPlan, input: GenerationInput): Promise<CompletedDraft> {
  const context = validateCompletionPlan(plan, input)
  if (plan.targets.length === 0) throw new Error('generation_completion_not_needed')
  const parsed = decodeEvidenceReferences(parseNativeJson(value), createEvidenceIdAliases(input.evidence.map(item => item.id)))
  if (!exactObject(parsed, ['base_hash', 'fills']) || typeof parsed.base_hash !== 'string' || !Array.isArray(parsed.fills)) throw new Error('generation_invalid_completion_patch')
  if (parsed.base_hash !== plan.base_hash) throw new Error('generation_completion_base_mismatch')
  const targets = new Map(plan.targets.map(target => [target.pointer, target]))
  const fills = new Map<string, { text: string; citations: CitationMapEntry[] }>()
  for (const fill of parsed.fills) {
    if (!exactObject(fill, ['pointer', 'sentences']) || typeof fill.pointer !== 'string' || !targets.has(fill.pointer) || fills.has(fill.pointer))
      throw new Error('generation_invalid_completion_patch')
    const citations: CitationMapEntry[] = []
    const text = citedText(fill.sentences, fill.pointer, new Set(targets.get(fill.pointer)!.evidence_ids), context, citations)
    fills.set(fill.pointer, { text, citations })
  }
  if (fills.size !== targets.size) throw new Error('generation_invalid_completion_patch')
  // 所有 patch 驗證完才複製及套用；不使用任意 JSON pointer setter。
  const base = structuredClone(plan.base)
  for (const target of plan.targets) {
    const fill = fills.get(target.pointer)!
    const overviewMatch = /^\/(consensus|disputes|positions)\/Overview$/.exec(target.pointer)
    const labelMatch = /^\/positions\/items\/(0|[1-9][0-9]*)\/(name|Core_concern)$/.exec(target.pointer)
    if (overviewMatch) {
      const section = overviewMatch[1] as GenerationSection
      if (base.data[section].Overview !== null) throw new Error('generation_invalid_completion_patch')
      base.data[section].Overview = fill.text
    } else if (labelMatch) {
      const index = Number(labelMatch[1])
      const field = labelMatch[2]
      const item = base.data.positions.items[index]
      if (!Number.isSafeInteger(index) || !item || (field !== 'name' && field !== 'Core_concern') || item[field] !== null) throw new Error('generation_invalid_completion_patch')
      item[field] = fill.text
    } else {
      throw new Error('generation_invalid_completion_patch')
    }
    base.citation_map.push(...fill.citations)
  }
  return completedDraft(base, plan.status_overviews, input, context)
}
