// 組裝分項模型請求，並以相同契約計算工作與分項指紋。
import { createHash } from 'node:crypto'
import { analyzeComparisons, COMPARISON_ALGORITHM_VERSION, createEvidencePairs, pairKey, type DirectComparison, type Relation } from './comparison'
import type { Evidence } from './evidence'
import { EVIDENCE_CANDIDATE_VERSION } from './evidenceCandidates'
import { CLAIM_CONTEXT_RULE } from './evidenceContext'
import { CLAIM_EXTRACTION_VERSION } from './extraction'
import { compareStrings, consensusCandidates, generationContext, stableJson, validSection, type ConsensusCandidate } from './generationContext'
import { createEvidenceIdAliases, encodeEvidenceReferences, evidenceIdSchema } from './generationEvidenceIds'
import { GENERATION_COMPLETION_OUTPUT_SCHEMA, GENERATION_COMPLETION_SYSTEM_PROMPT, GENERATION_MAX_REQUEST_BYTES, GENERATION_OUTPUT_SCHEMAS, GENERATION_PARAMETERS, GENERATION_SYSTEM_PROMPTS, GENERATION_TEMPERATURES } from './generationProtocol'
import { GENERATION_SECTIONS, type GenerationInput, type GenerationModelInput, type GenerationRequest, type GenerationSection } from './generationTypes'
import { buildIntroductionRequest, INTRODUCTION_MAX_REQUEST_BYTES, INTRODUCTION_OUTPUT_POLICY, INTRODUCTION_PARAMETERS, INTRODUCTION_PROMPT_VERSION, INTRODUCTION_SCHEMA_VERSION, INTRODUCTION_SYSTEM_PROMPT } from './introduction'
import { MANUAL_REVIEW_GUIDE_POLICY } from './manualReviewGuide'
import {
  buildClairicRequest,
  buildClefBatches,
  CLAIRIC_MAX_STATE_BYTES,
  CLEF_MAX_QUESTIONS,
  CLEF_MAX_REQUEST_BYTES,
  ModelContextLimitError,
  MODEL_SELECTORS,
  MODEL_VERSIONS,
  utf8Bytes,
} from './models'
import { statusOverview } from './overviewStatus'
import { sha256 } from './source'
import type { MaterialPayload } from './store'
import { WORKFLOW_CONTROL_POLICY } from './workflowPolicy'

function generationSchema(section: GenerationSection, candidates: ConsensusCandidate[]): Record<string, unknown> {
  if (section !== 'consensus') return GENERATION_OUTPUT_SCHEMAS[section]
  const ids = candidates.map(candidate => candidate.candidate_id)
  const base = GENERATION_OUTPUT_SCHEMAS.consensus
  const item = base.properties.items.items
  const rejected = base.properties.rejected_candidates.items
  const candidateId = { type: 'string', enum: ids }
  return {
    ...base,
    properties: {
      ...base.properties,
      items: ids.length ? { ...base.properties.items, items: { ...item, properties: { ...item.properties, candidate_id: candidateId } } } : { ...base.properties.items, maxItems: 0 },
      rejected_candidates: ids.length
        ? { ...base.properties.rejected_candidates, items: { ...rejected, properties: { ...rejected.properties, candidate_id: candidateId } } }
        : { ...base.properties.rejected_candidates, maxItems: 0 },
    },
  }
}

function generationPayload(section: GenerationSection, input: GenerationInput, candidates: ConsensusCandidate[]) {
  const relation = ({ evidence_ids, relation }: DirectComparison) => ({ evidence_ids, relation })
  const comparison = input.comparison
  return {
    section,
    language: input.language,
    evidence: [...input.evidence].sort((a, b) => compareStrings(a.id, b.id)).map(({ id, material_id, quote, context }) => ({
      id, material_id, quote,
      ...(context ? { context: context.text } : {}),
      ...(section === 'positions' ? {
        incompatible_with: comparison.direct_comparisons
          .filter(pair => pair.relation === 'disagree' && pair.evidence_ids.includes(id))
          .map(pair => pair.evidence_ids[0] === id ? pair.evidence_ids[1] : pair.evidence_ids[0])
          .sort(compareStrings),
      } : {}),
    })),
    comparison: {
      direct_comparisons: comparison.direct_comparisons.map(relation),
      reverse_diagnostics: comparison.reverse_diagnostics.map(relation),
      incomplete_pairs: comparison.incomplete_pairs.map(({ evidence_ids, status }) => ({ evidence_ids, status })),
      ...(section === 'consensus' ? { consensus_groups: candidates.map(({ candidate_id, evidence_ids }) => ({ candidate_id, evidence_ids })) } : {}),
      ...(section === 'disputes' ? { disputes: comparison.disputes.map(({ evidence_ids }) => ({ evidence_ids })) } : {}),
    },
  }
}

export function buildGenerationRequest(section: GenerationSection, input: GenerationInput): GenerationRequest {
  if (!validSection(section)) throw new Error('generation_invalid_section')
  generationContext(input)
  const aliases = createEvidenceIdAliases(input.evidence.map(item => item.id))
  const candidates = section === 'consensus' ? consensusCandidates(input.comparison) : []
  const payload = generationPayload(section, input, candidates)
  const requestInput: GenerationModelInput = {
    messages: [
      { role: 'system', content: GENERATION_SYSTEM_PROMPTS[section] + '\n' + CLAIM_CONTEXT_RULE },
      { role: 'user', content: JSON.stringify(encodeEvidenceReferences(payload, aliases)) },
    ],
    ...GENERATION_PARAMETERS,
    temperature: GENERATION_TEMPERATURES[section],
    response_format: { type: 'json_schema', json_schema: { name: `evidence_${section}`, strict: true, schema: evidenceIdSchema(generationSchema(section, candidates), aliases) } },
  }
  const request_bytes = utf8Bytes(JSON.stringify(requestInput))
  if (request_bytes > GENERATION_MAX_REQUEST_BYTES) throw new ModelContextLimitError('generation_context_limit', request_bytes, GENERATION_MAX_REQUEST_BYTES)
  return { selector: MODEL_SELECTORS.generation, input: requestInput, request_bytes, evidence_id_map: aliases.entries }
}

export const GENERATION_VERSIONS = { prompt: MODEL_VERSIONS.generation_prompt, schema: MODEL_VERSIONS.generation_schema } as const
export const CITATION_ALGORITHM_VERSION = 'citation-map-v2-context'
export const GENERATION_ASSEMBLY_POLICY_VERSION = 'section-citation-membership-v7-deliverable-items'
const GENERATION_RESPONSE_POLICY_VERSION = 'gemma-chat-stop-json-v3'
export const GENERATION_COMPLETION_POLICY_VERSION = 'required-fields-exact-cited-patches-v4-local-evidence-ids'

const completionPolicy = () => ({
  version: GENERATION_COMPLETION_POLICY_VERSION,
  response_policy: GENERATION_RESPONSE_POLICY_VERSION,
  operation: 'fill_missing_fields',
  request_payload: 'base_hash,language,existing_data-without-sources,targets,verified-target-quotes; consensus-overview-only: adopted-item-pointer-kind-evidence-ids; no raw source records',
  evidence_ids: 'request-local-eN-from-sorted-canonical-ids-v1; strict-enum; canonical-map-in-plan-only',
  request_limit_bytes: GENERATION_MAX_REQUEST_BYTES,
  targets: 'null-content-overviews-and-required-position-names-and-cores; overview-from-adopted-item-citations; position-labels-from-frozen-group-opinion-citations; no-empty-section-targets',
  binding: 'sha256-context-and-full-base-targets-consensus-item-classifications-statuses; exact-one-patch-per-target; no-other-keys',
  finalization: 'no-other-value-source-order-or-prior-citation-changes; nonempty-required-fields; full-sentence-citation-coverage; program-status-no-citation',
  prompt: GENERATION_COMPLETION_SYSTEM_PROMPT,
  schema: GENERATION_COMPLETION_OUTPUT_SCHEMA,
  parameters: GENERATION_PARAMETERS,
  status_translations: Object.fromEntries(
    (['zh-TW', 'en', 'ja', 'de', 'fr'] as const).map(language => [
      language,
      Object.fromEntries(
        GENERATION_SECTIONS.map(section => [section, Object.fromEntries((['no_findings', 'failed', 'not_started'] as const).map(status => [status, statusOverview(section, status, language)]))])
      ),
    ])
  ),
})

export function contextFingerprint(input: GenerationInput): string {
  const candidates = consensusCandidates(input.comparison)
  return stableJson({
    input,
    generation_payloads: Object.fromEntries(GENERATION_SECTIONS.map(section => [section, generationPayload(section, input, candidates)])),
    versions: { ...MODEL_VERSIONS, evidence: CLAIM_EXTRACTION_VERSION, comparison: COMPARISON_ALGORITHM_VERSION, citation: CITATION_ALGORITHM_VERSION, assembly: GENERATION_ASSEMBLY_POLICY_VERSION },
    selector: MODEL_SELECTORS.generation,
    parameters: GENERATION_PARAMETERS,
    section_temperatures: GENERATION_TEMPERATURES,
    prompts: GENERATION_SYSTEM_PROMPTS,
    candidate_map: candidates.map(({ candidate_id, canonical_id }) => ({ candidate_id, canonical_id })),
    schemas: Object.fromEntries(GENERATION_SECTIONS.map(section => [section, generationSchema(section, candidates)])),
    completion: completionPolicy(),
    max_request_bytes: GENERATION_MAX_REQUEST_BYTES,
  })
}
export function contextHash(input: GenerationInput): string {
  return syncHash(contextFingerprint(input))
}
export function syncHash(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

/** 固定哨兵請求不含使用者資料；所有專項、語言、schema 與組裝政策均納入快取指紋。 */
export async function pipelineSettings() {
  const sources: MaterialPayload[] = [
    { id: 1, issue_id: 1, source_name: null, source_url: null, content: 'A', content_hash: 'fixture' },
    { id: 2, issue_id: 1, source_name: null, source_url: null, content: 'B', content_hash: 'fixture' },
  ]
  const evidence: Evidence[] = sources.map(source => ({
    id: `e${source.id}`,
    material_id: source.id,
    quote: source.content,
    raw_quote: source.content,
    raw_span: { start: 0, end: 1, unit: 'utf16' },
    expanded_span: { start: 0, end: 1, unit: 'utf16' },
    context: { id: `context:${source.id}:fixture:0:1`, text: source.content, span: { start: 0, end: 1, unit: 'utf16' } },
  }))
  const generationSources: MaterialPayload[] = [
    ...sources,
    { id: 3, issue_id: 1, source_name: null, source_url: null, content: 'C', content_hash: 'fixture' },
    { id: 4, issue_id: 1, source_name: null, source_url: null, content: 'D', content_hash: 'fixture' },
  ]
  const generationEvidence: Evidence[] = generationSources.map(source => ({
    id: `e${source.id}`,
    material_id: source.id,
    quote: source.content,
    raw_quote: source.content,
    raw_span: { start: 0, end: 1, unit: 'utf16' },
    expanded_span: { start: 0, end: 1, unit: 'utf16' },
    context: { id: `context:${source.id}:fixture:0:1`, text: source.content, span: { start: 0, end: 1, unit: 'utf16' } },
  }))
  const judgment = (a: string, b: string, relation: Relation): DirectComparison => ({
    pair_key: pairKey(a, b),
    evidence_ids: [a, b],
    relation,
    question_version: 'fixture',
    probabilities: { agree: Number(relation === 'agree'), disagree: Number(relation === 'disagree'), unrelated: Number(relation === 'unrelated'), uncertain: Number(relation === 'uncertain') },
    provider_diagnostics: null,
  })
  const comparison = analyzeComparisons(
    generationEvidence,
    [judgment('e1', 'e2', 'agree'), judgment('e1', 'e3', 'disagree'), judgment('e1', 'e4', 'unrelated'), judgment('e2', 'e3', 'uncertain')],
    [{ pair_key: pairKey('e2', 'e4'), error_code: 'fixture_failure' }],
    [judgment('e2', 'e1', 'disagree')]
  )
  const clairic = buildClairicRequest('A')
  const clef = buildClefBatches(evidence, createEvidencePairs(evidence))[0]
  const generation = Object.fromEntries(
    GENERATION_SECTIONS.map(section => [
      section,
      Object.fromEntries(
        (['zh-TW', 'en', 'ja', 'de', 'fr'] as const).map(language => [language, buildGenerationRequest(section, { evidence: generationEvidence, comparison, language, sources: generationSources })])
      ),
    ])
  )
  const config = {
    summary_persistence: 'partial-aware-v1',
    versions: {
      ...MODEL_VERSIONS,
      evidence_algorithm: CLAIM_EXTRACTION_VERSION,
      claim_context: EVIDENCE_CANDIDATE_VERSION,
      comparison_algorithm: COMPARISON_ALGORITHM_VERSION,
      citation_algorithm: CITATION_ALGORITHM_VERSION,
      generation_assembly_policy: GENERATION_ASSEMBLY_POLICY_VERSION,
      generation_completion_policy: GENERATION_COMPLETION_POLICY_VERSION,
    },
    limits: { clairic_state_bytes: CLAIRIC_MAX_STATE_BYTES, clef_questions: CLEF_MAX_QUESTIONS, clef_request_bytes: CLEF_MAX_REQUEST_BYTES, generation_request_bytes: GENERATION_MAX_REQUEST_BYTES },
    fixture_requests: { clairic, clef, generation },
    generation_schemas: GENERATION_OUTPUT_SCHEMAS,
    completion: completionPolicy(),
    introduction: {
      prompt_version: INTRODUCTION_PROMPT_VERSION,
      schema_version: INTRODUCTION_SCHEMA_VERSION,
      prompt: INTRODUCTION_SYSTEM_PROMPT,
      output_policy: INTRODUCTION_OUTPUT_POLICY,
      request_limit_bytes: INTRODUCTION_MAX_REQUEST_BYTES,
      failure_policy: 'validated-completion-base-partial-v1; source-account-config-fences-first; no-summary-replacement',
      parameters: INTRODUCTION_PARAMETERS,
      request: buildIntroductionRequest({
        issue: { title: 'Fixture issue', description: 'Fixture background.' },
        data: { consensus: { Overview: 'A', items: [] }, disputes: { Overview: 'B', items: [] }, positions: { Overview: 'C', items: [] } },
        language: 'zh-TW',
        section_status: { consensus: 'no_findings', disputes: 'no_findings', positions: 'no_findings' },
      }),
      source: 'issue-title-description-and-final-structured-data; ai-unverified-editorial-markdown; original-section-citations-unchanged',
    },
    workflow_control: WORKFLOW_CONTROL_POLICY,
    manual_review_guide: MANUAL_REVIEW_GUIDE_POLICY,
  }
  const hashes = {
    clairic_prompt: await sha256(clairic.input.fields.claims.instructions),
    clef_prompt: await sha256(JSON.stringify(clef.input.questions.q0)),
    generation_prompt: await sha256(stableJson({ prompts: GENERATION_SYSTEM_PROMPTS, claim_context: CLAIM_CONTEXT_RULE })),
    generation_schema: await sha256(stableJson(GENERATION_OUTPUT_SCHEMAS)),
    generation_completion_prompt: await sha256(GENERATION_COMPLETION_SYSTEM_PROMPT + '\n' + CLAIM_CONTEXT_RULE),
    generation_completion_schema: await sha256(stableJson(GENERATION_COMPLETION_OUTPUT_SCHEMA)),
    parameters: await sha256(stableJson({ ...config.fixture_requests, introduction: config.introduction.request.input })),
    config: await sha256(stableJson(config)),
  }
  return { config, hashes }
}
