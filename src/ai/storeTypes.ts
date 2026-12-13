// 定義證據儲存層的來源、工作、工件、修訂與帳務契約。
import type { IssueSource, MaterialSource, SourceRecord } from './source'

export type IssuePayload = IssueSource
export type MaterialPayload = MaterialSource
export type SourceInput = SourceRecord
export type SourceKind = 'issue' | 'material'
export type SourceGeneration = { kind: SourceKind; id: number; generation: number }
export type ExecutionStatus = 'queued' | 'extracting' | 'comparing' | 'generating' | 'ai_draft' | 'partial_draft' | 'failed' | 'withdrawn' | 'erased'
export type ArtifactKind = 'raw' | 'extraction' | 'comparison' | 'generation' | 'diagnostics'
export type ErrorCode =
  | 'source_unavailable'
  | 'source_withdrawn'
  | 'source_stale'
  | 'source_erased'
  | 'account_suspended'
  | 'budget_exhausted'
  | 'provider_error'
  | 'provider_uncertain'
  | 'invalid_extraction'
  | 'too_many_evidence'
  | 'comparison_incomplete'
  | 'invalid_generation'
  | 'workflow_limit'
  | 'configuration_changed'
  | 'internal_error'

export interface InputManifest {
  namespace: string
  issue: { id: number; hash: string }
  materials: Array<{ id: number; hash: string; content_hash: string }>
  language: string
  settings: unknown
}
export interface ClaimInput {
  ownerId: string
  issueId: number
  inputKey: string
  manifest: InputManifest
  sources: SourceInput[]
  initialEstimateMicroUsd: number
  consentVersion: string
  consentAt: string
  summaryExpectedVersion?: number
  now?: string
}
export type ClaimResult =
  | { outcome: 'created' | 'joined' | 'cached'; jobId: string; executionId: string; status: ExecutionStatus }
  | { outcome: 'quota' | 'budget'; resetAt: string }
  | { outcome: 'cooldown'; retryAt: string }
  | { outcome: 'erased' | 'withdrawn' | 'conflict' | 'summary_conflict' | 'discussion_ended' }
export interface Snapshot {
  executionId: string
  manifest: InputManifest
  sources: Array<SourceInput & { generation: number }>
  generations: SourceGeneration[]
}
export interface JobInfo {
  id: string
  executionId: string
  inputKey: string
  issueId: number
  language: string
  status: ExecutionStatus
  errorCode: ErrorCode | null
  artifactId: string | null
  createdAt: string
  updatedAt: string
  sourceCheckedAt: string | null
  usage: { attempts: number; reservedMicroUsd: number; actualMicroUsd: number; uncertain: number }
}
export type SummaryLanguage = 'zh-TW' | 'en' | 'ja' | 'de' | 'fr'
export interface SummaryState {
  version: number
  latest: { jobId: string; ownerId: string; executionId: string; status: ExecutionStatus } | null
  saved: { jobId: string; ownerId: string; executionId: string; artifactId: string; status: 'ai_draft' | 'partial_draft'; data: unknown; citationMap: unknown; updatedAt: string } | null
}
export interface Artifact {
  id: string
  executionId: string
  attemptId: string | null
  kind: ArtifactKind
  payload: unknown
  payloadHash: string
  createdAt: string
}
export interface ArtifactSummary {
  id: string
  kind: ArtifactKind
  sha256: string
  created_at: string
  model: {
    selector: string | null
    provider_model: string | null
    provider_revision: string | null
    request_id: string | null
    system_fingerprint: string | null
    request_sha256: string | null
    pricing_version: string | null
    usage_status: string
  } | null
  attempt: { id: string; state: string; estimated_micro_usd: number; actual_micro_usd: number | null } | null
}
export interface Revision {
  id: string
  parentId: string
  editorId: string
  payload: unknown
  payloadHash: string
  diff: FieldChange[]
  createdAt: string
  verification: 'human_unverified'
}
export interface FieldChange {
  path: string
  before?: unknown
  after?: unknown
}
export type AttemptResult =
  | { outcome: 'started'; attemptId: string }
  | { outcome: 'existing'; attemptId: string; state: 'started' | 'unknown' | 'settled'; artifactId: string | null }
  | { outcome: 'budget'; resetAt: string }
  | { outcome: 'fenced' }
export type SaveResult = { outcome: 'saved'; artifactId: string } | { outcome: 'fenced' | 'conflict' }
export type RevisionResult = { outcome: 'created'; revisionId: string } | { outcome: 'conflict' | 'unavailable' }
