// 定義證據生成的輸入、草稿、診斷與模型請求契約。
import type { ComparisonAnalysis, Relation } from './comparison'
import type { Evidence } from './evidence'
import type { EvidenceIdAliases } from './generationEvidenceIds'
import type { ModelRequest } from './models'
import type { MaterialPayload } from './store'

export type GenerationLanguage = 'zh-TW' | 'en' | 'ja' | 'de' | 'fr'
export const GENERATION_SECTIONS = ['consensus', 'disputes', 'positions'] as const
export type GenerationSection = (typeof GENERATION_SECTIONS)[number]

export interface GenerationInput {
  evidence: Evidence[]
  comparison: ComparisonAnalysis
  language: GenerationLanguage
  sources: MaterialPayload[]
}

export interface Source {
  Title: string
  href: string
  material_id: number
}

export interface Opinion {
  Title: string
  description: string
}

export interface Position {
  name: string
  Sources: Source[]
  Core_concern: string
  opinions: Opinion[]
}

export interface DraftPosition extends Omit<Position, 'name' | 'Core_concern'> {
  name: string | null
  Core_concern: string | null
}

export interface DraftGenerationData {
  consensus: { Overview: string | null; items: Opinion[] }
  disputes: { Overview: string | null; items: Opinion[] }
  positions: { Overview: string | null; items: DraftPosition[] }
}

export interface GenerationData {
  introduction?: string
  manual_review_guide?: string
  consensus: { Overview: string; items: Opinion[] }
  disputes: { Overview: string; items: Opinion[] }
  positions: { Overview: string; items: Position[] }
}

export interface ExpandedCitation {
  evidence_id: string
  material_id: number
  quote: string
  raw_quote: string
  raw_span: Evidence['raw_span']
  expanded_span: Evidence['expanded_span']
  context?: Evidence['context']
  source: Source
}

export interface CitationMapEntry {
  pointer: string
  start: number
  end: number
  unit: 'utf16'
  evidence_ids: string[]
  sources: ExpandedCitation[]
}

export interface GeneratedDraft {
  data: DraftGenerationData
  citation_map: CitationMapEntry[]
  evidence: Evidence[]
}

export interface CompletedDraft {
  data: GenerationData
  citation_map: CitationMapEntry[]
  evidence: Evidence[]
}

export type GenerationSectionState = 'completed' | 'no_findings' | 'failed' | 'not_started'
export type SectionStates = Record<GenerationSection, GenerationSectionState>
export interface CompletionTarget {
  pointer: string
  evidence_ids: string[]
}
export interface StatusOverview {
  section: GenerationSection
  pointer: string
  kind: 'status'
  status: Exclude<GenerationSectionState, 'completed'>
  origin: 'program'
}
export interface DraftCompletionPlan {
  base: GeneratedDraft
  targets: CompletionTarget[]
  consensus_items: Array<{ pointer: string; kind: Extract<GenerationSectionDiagnostics, { section: 'consensus' }>['adopted'][number]['kind']; evidence_ids: string[] }>
  status_overviews: StatusOverview[]
  context_hash: string
  base_hash: string
}

export interface CitedSentence {
  text: string
  evidence_ids: string[]
}

type RelationDiagnostic = { pair_key: string; evidence_ids: [string, string]; relation: Relation }
export type ComparisonDiagnostics = {
  direct_relations: RelationDiagnostic[]
  candidate_paths: Array<{ pair_key: string; evidence_ids: [string, string]; path: string[]; status: string; exclusion_reason: string }>
  incomplete_pairs: Array<{ pair_key: string; evidence_ids: [string, string]; status: string; error_code: string | null }>
}
export type SideRelation = { evidence_ids: [string, string]; pair_key: string | null; relation: Relation | null; status: 'direct' | 'missing' | 'failed' | 'same_material' }
export type EvidenceCoverage = { evidence_id: string; item_indices: number[]; status: 'selected' | 'not_selected'; reason: 'not_selected_by_model' | null }
export type GenerationSectionDiagnostics =
  | {
      section: 'consensus'
      candidate_map: Array<{ candidate_id: string; canonical_id: string }>
      adopted: Array<{ candidate_id: string; evidence_ids: string[]; kind: 'shared_fact' | 'shared_challenge' | 'shared_position'; classification_source: 'generation_proposal' }>
      rejected_candidates: Array<{ candidate_id: string; reason: string }>
      coverage: EvidenceCoverage[]
      comparison: ComparisonDiagnostics
    }
  | {
      section: 'disputes'
      items: Array<{
        kind: 'contradiction' | 'opposition' | 'tension'
        classification_source: 'generation_proposal'
        origin: 'direct_clef' | 'generation_proposal'
        formal_relation: 'disagree' | null
        question: CitedSentence[]
        sides: Array<{ evidence_ids: string[]; claim: CitedSentence[] }>
        comparison_conditions: CitedSentence[]
        relations: SideRelation[]
      }>
      coverage: EvidenceCoverage[]
      comparison: ComparisonDiagnostics
    }
  | {
      section: 'positions'
      groups: Array<{ group_id: string; evidence_ids: string[] }>
      coverage: Array<{ evidence_id: string; group_ids: string[]; status: 'grouped' | 'overlapping' | 'excluded'; reason: string | null }>
      comparison: ComparisonDiagnostics
    }

export type GeneratedSection = {
  [S in GenerationSection]: {
    section: S
    data: DraftGenerationData[S]
    citation_map: CitationMapEntry[]
    context_hash: string
    diagnostics: Extract<GenerationSectionDiagnostics, { section: S }>
  }
}[GenerationSection]

// 僅供工作流記錄可公開的機器代碼，不保存 provider 原始錯誤文字。
export const GENERATION_VALIDATION_CODES: readonly string[] = [
  'generation_invalid_input',
  'generation_invalid_language',
  'generation_invalid_section',
  'generation_invalid_source',
  'generation_invalid_evidence',
  'generation_missing_source',
  'generation_evidence_mismatch',
  'generation_invalid_comparison',
  'generation_invalid_candidates',
  'generation_invalid_candidate',
  'generation_unknown_evidence',
  'generation_cross_candidate_citation',
  'generation_invalid_schema',
  'generation_insufficient_group_citations',
  'generation_incomplete_coverage',
  'generation_contradictory_group',
  'generation_invalid_dispute_relation',
  'generation_duplicate_question',
  'generation_invalid_completion',
  'generation_incomplete_completion',
  'generation_refusal_or_invalid_message',
  'generation_invalid_json',
  'generation_duplicate_section',
  'generation_context_mismatch',
  'generation_invalid_section_artifact',
  'generation_invalid_completion_plan',
  'generation_completion_base_mismatch',
  'generation_invalid_completion_patch',
  'generation_completion_not_needed',
  'generation_incomplete_draft',
]

export interface GenerationModelInput {
  messages: ({ role: 'system'; content: string } | { role: 'user'; content: string })[]
  max_completion_tokens: 8192
  temperature: 0 | 0.2
  chat_template_kwargs: { enable_thinking: false }
  stream: false
  response_format: { type: 'json_schema'; json_schema: { name: string; strict: true; schema: Record<string, unknown> } }
}
export type GenerationRequest = ModelRequest<GenerationModelInput> & {
  request_bytes: number
  evidence_id_map?: EvidenceIdAliases['entries']
}
