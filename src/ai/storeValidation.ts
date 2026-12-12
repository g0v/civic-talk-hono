// 驗證證據儲存輸入，統一處理雜湊、序列化、修訂差異及錯誤。
import type { ClaimInput, ErrorCode, FieldChange, IssuePayload, MaterialPayload, SourceGeneration, SourceInput } from './storeTypes'

export const HASH = /^[a-f0-9]{64}$/
export const STEP_KEY = /^[a-z0-9][a-z0-9:._-]{0,119}$/
export const ERROR_CODES: readonly ErrorCode[] = [
  'source_unavailable',
  'source_withdrawn',
  'source_stale',
  'source_erased',
  'account_suspended',
  'budget_exhausted',
  'provider_error',
  'provider_uncertain',
  'invalid_extraction',
  'too_many_evidence',
  'comparison_incomplete',
  'invalid_generation',
  'workflow_limit',
  'configuration_changed',
  'internal_error',
]

export async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

export class EvidenceStoreError extends Error {
  readonly code: 'invalid_input' | 'storage_error'
  constructor(code: 'invalid_input' | 'storage_error') {
    super(code)
    this.code = code
  }
}
export async function safe<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation()
  } catch (error) {
    if (error instanceof EvidenceStoreError) throw error
    throw new EvidenceStoreError('storage_error')
  }
}
export function invalid(): never {
  throw new EvidenceStoreError('invalid_input')
}
export function time(value?: string): string {
  const date = value === undefined ? new Date() : new Date(value)
  if (!Number.isFinite(date.getTime())) return invalid()
  return date.toISOString()
}

export function json(value: unknown): string {
  try {
    const result = JSON.stringify(value)
    if (result === undefined) return invalid()
    return result
  } catch {
    return invalid()
  }
}
export function validGenerations(generations: SourceGeneration[]): string {
  if (!Array.isArray(generations) || !generations.length || generations.length > 65) return invalid()
  const seen = new Set<string>()
  for (const item of generations) {
    if (!item || !['issue', 'material'].includes(item.kind) || !Number.isSafeInteger(item.id) || item.id <= 0 || !Number.isSafeInteger(item.generation) || item.generation < 0) return invalid()
    const key = `${item.kind}:${item.id}`
    if (seen.has(key)) return invalid()
    seen.add(key)
  }
  return json(generations)
}
export function positiveMicro(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0
}

export async function validateClaim(input: ClaimInput): Promise<{ manifest: string; sources: string }> {
  if (!input.ownerId || !input.consentVersion || !Number.isSafeInteger(input.issueId) || input.issueId <= 0 || !HASH.test(input.inputKey) || !positiveMicro(input.initialEstimateMicroUsd))
    return invalid()
  if (input.summaryExpectedVersion !== undefined && (!Number.isSafeInteger(input.summaryExpectedVersion) || input.summaryExpectedVersion < 0 || !['zh-TW', 'en', 'ja', 'de', 'fr'].includes(input.manifest?.language ?? '')))
    return invalid()
  const manifest = input.manifest
  if (
    !manifest ||
    typeof manifest.namespace !== 'string' ||
    !manifest.namespace ||
    typeof manifest.language !== 'string' ||
    !manifest.language ||
    !manifest.issue ||
    manifest.issue.id !== input.issueId ||
    !Array.isArray(manifest.materials)
  )
    return invalid()
  const manifestJson = json(manifest)
  if ((await sha256(manifestJson)) !== input.inputKey) return invalid()
  if (!Array.isArray(input.sources) || input.sources.length < 2 || input.sources.length > 65 || manifest.materials.length !== input.sources.length - 1) return invalid()
  const normalized: SourceInput[] = []
  const seen = new Set<string>()
  for (const source of input.sources) {
    if (!source || !Number.isSafeInteger(source.id) || source.id <= 0 || !HASH.test(source.hash)) return invalid()
    const key = `${source.kind}:${source.id}`
    if (seen.has(key)) return invalid()
    seen.add(key)
    if (source.kind === 'issue') {
      const p = source.payload
      if (source.id !== input.issueId || p.id !== source.id || typeof p.title !== 'string' || (p.description !== null && typeof p.description !== 'string')) return invalid()
      const payload: IssuePayload = { id: p.id, title: p.title, description: p.description }
      if (manifest.issue.hash !== source.hash || (await sha256(json(payload))) !== source.hash) return invalid()
      normalized.push({ kind: 'issue', id: source.id, hash: source.hash, payload })
    } else if (source.kind === 'material') {
      const p = source.payload
      if (
        p.id !== source.id ||
        p.issue_id !== input.issueId ||
        typeof p.content !== 'string' ||
        (p.source_name !== null && typeof p.source_name !== 'string') ||
        (p.source_url !== null && typeof p.source_url !== 'string') ||
        !HASH.test(p.content_hash)
      )
        return invalid()
      const payload: MaterialPayload = { id: p.id, issue_id: p.issue_id, source_name: p.source_name, source_url: p.source_url, content: p.content, content_hash: p.content_hash }
      const entry = manifest.materials.find(item => item.id === source.id)
      if (!entry || entry.hash !== source.hash || entry.content_hash !== p.content_hash || (await sha256(p.content)) !== p.content_hash || (await sha256(json(payload))) !== source.hash)
        return invalid()
      normalized.push({ kind: 'material', id: source.id, hash: source.hash, payload })
    } else return invalid()
  }
  if (!seen.has(`issue:${input.issueId}`) || new Set(manifest.materials.map(item => item.id)).size !== manifest.materials.length) return invalid()
  time(input.consentAt)
  return { manifest: manifestJson, sources: json(normalized) }
}

// JSON Pointer 欄位差異由程式產生；陣列逐項比較，不沿用 AI 的引用驗證標籤。
export function fieldDiff(before: unknown, after: unknown, path = ''): FieldChange[] {
  if (json(before) === json(after)) return []
  const a = before !== null && typeof before === 'object'
  const b = after !== null && typeof after === 'object'
  if (a && b && Array.isArray(before) === Array.isArray(after)) {
    const left = before as Record<string, unknown>
    const right = after as Record<string, unknown>
    const keys = [...new Set([...Object.keys(left), ...Object.keys(right)])].sort()
    return keys.flatMap(key => {
      const pointer = `${path}/${key.replace(/~/g, '~0').replace(/\//g, '~1')}`
      if (!Object.hasOwn(left, key)) return [{ path: pointer, after: right[key] }]
      if (!Object.hasOwn(right, key)) return [{ path: pointer, before: left[key] }]
      return fieldDiff(left[key], right[key], pointer)
    })
  }
  return [{ path, before, after }]
}
