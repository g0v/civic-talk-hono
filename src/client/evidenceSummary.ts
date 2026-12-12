// 處理私有摘要的請求、狀態輪詢及儲存判定。
import { reactive } from 'vue'
import type { SummaryLanguage } from '../ai/store'
import type { ExtractionDebug } from '../ai/extractionDebug'

export type SummaryPhase = 'idle' | 'loading' | 'ready' | 'submitting' | 'progress' | 'saved' | 'saved_no_findings' | 'partial_saved' | 'superseded' | 'unsaved' | 'partial' | 'failed' | 'withdrawn' | 'erased' | 'unknown' | 'error'
export type SummaryUsage = { attempts: number; reservedMicroUsd: number; actualMicroUsd: number; uncertain: number }
export type SummaryState = {
  language: SummaryLanguage | null
  phase: SummaryPhase
  version: number | null
  hasSummary: boolean
  jobId: string | null
  status: string | null
  usage: SummaryUsage | null
  error: string | null
  canResume: boolean
}

type SummaryContext = {
  version: number
  has_summary: boolean
  job: { job_id: string; status: string } | null
  summary: { job_id: string; data: unknown; verification: 'ai_unverified'; status?: 'ai_draft' | 'partial_draft'; review_required?: true } | null
}

type Dependencies = {
  fetch?: typeof fetch
  onOutcome?: (phase: SummaryPhase, error: string | null) => void
  onSessionExpired?: () => void
  onBanned?: () => void
  onResult?: (data: unknown) => void
  onExtraction?: (data: ExtractionDebug) => void
  pollInterval?: number
}

const activeStatuses: Record<string, true> = { queued: true, extracting: true, comparing: true, generating: true }
const terminalStatuses: Record<string, true> = { ai_draft: true, partial_draft: true, failed: true, withdrawn: true, erased: true }
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

function contextFrom(value: unknown): SummaryContext | null {
  if (!isObject(value) || !Number.isSafeInteger(value.version) || (value.version as number) < 0 || typeof value.has_summary !== 'boolean') return null
  const job = value.job
  if (job !== null && (!isObject(job) || typeof job.job_id !== 'string' || !job.job_id || typeof job.status !== 'string')) return null
  const summary = value.summary
  if (summary !== null && (!isObject(summary) || typeof summary.job_id !== 'string' || !summary.job_id || summary.verification !== 'ai_unverified' || !Object.hasOwn(summary, 'data'))) return null
  if (isObject(summary) && ((summary.status !== undefined && summary.status !== 'ai_draft' && summary.status !== 'partial_draft') || (summary.review_required !== undefined && summary.review_required !== true))) return null
  return value as SummaryContext
}

function extractionFrom(value: unknown, jobId: string): ExtractionDebug | null {
  if (
    !isObject(value) || value.version !== 'extraction-observation-v1' || value.job_id !== jobId || !['A:baseline-observation', 'B:claim-context'].includes(String(value.checkpoint)) ||
    !isObject(value.source_code) || !isObject(value.settings) || !isObject(value.claim) || !isObject(value.context) ||
    !Array.isArray(value.materials) || !Array.isArray(value.entries) ||
    value.entries.some(entry => !isObject(entry) || typeof entry.key !== 'string' || !entry.key || !['raw', 'legacy', 'claim', 'context', 'diagnostic'].includes(String(entry.kind)) ||
      !Number.isSafeInteger(entry.material_id) || !isObject(entry.data) || !isObject(entry.artifact))
  ) return null
  return value as unknown as ExtractionDebug
}

function usageFrom(value: unknown): SummaryUsage | null {
  if (!isObject(value)) return null
  const fields = ['attempts', 'reservedMicroUsd', 'actualMicroUsd', 'uncertain'] as const
  if (fields.some(field => typeof value[field] !== 'number' || !Number.isSafeInteger(value[field]) || (value[field] as number) < 0)) return null
  return value as SummaryUsage
}

/** 各議題元件獨立持有；不以網址或 localStorage 接受任意工作 ID。 */
export function createEvidenceSummary(issueId: number, dependencies: Dependencies = {}) {
  const state = reactive<SummaryState>({ language: null, phase: 'idle', version: null, hasSummary: false, jobId: null, status: null, usage: null, error: null, canResume: false })
  const request = dependencies.fetch ?? ((input, init) => fetch(input, init))
  const announced = new Set<string>()
  const announcedExtractions = new Set<string>()
  let generation = 0
  let abort: AbortController | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let jobVersion: number | null = null

  function begin(): number {
    generation++
    clearTimeout(timer ?? undefined)
    timer = null
    abort?.abort()
    abort = new AbortController()
    return generation
  }

  function current(token: number): boolean {
    return token === generation && state.language !== null
  }

  function outcome(phase: SummaryPhase, error: string | null = null, canResume = false) {
    state.phase = phase
    state.error = error
    state.canResume = canResume
    dependencies.onOutcome?.(phase, error)
  }

  async function json(path: string, token: number, init: RequestInit = {}, posting = false): Promise<unknown | null> {
    const controller = abort
    if (!controller || !current(token)) return null
    const deadline = setTimeout(() => controller.abort(), 30_000)
    try {
      const response = await request(path, { ...init, signal: controller.signal })
      const body: unknown = await response.json().catch(() => null)
      if (!current(token)) return null
      if (!response.ok) {
        if (response.status === 401) {
          outcome('error', 'session_expired')
          dependencies.onSessionExpired?.()
        } else if (response.status === 403) {
          outcome('error', 'banned')
          dependencies.onBanned?.()
        } else {
          const code = isObject(body) && typeof body.error === 'string' ? body.error : 'service_unavailable'
          outcome('error', posting && response.status >= 500 && code !== 'daily_budget_exhausted' ? 'post_unknown' : code, true)
        }
        return null
      }
      if (!isObject(body)) {
        outcome('error', posting ? 'post_unknown' : 'invalid_response', true)
        return null
      }
      return body
    } catch {
      if (current(token)) outcome('error', posting ? 'post_unknown' : 'network_error', true)
      return null
    } finally {
      clearTimeout(deadline)
    }
  }

  async function fetchContext(token: number): Promise<SummaryContext | null> {
    const language = state.language
    if (!language) return null
    const body = await json(`/api/issues/${issueId}/evidence-summary?language=${encodeURIComponent(language)}`, token)
    if (!body || !current(token)) return null
    const context = contextFrom(body)
    if (!context) {
      outcome('error', 'invalid_response', true)
      return null
    }
    state.version = context.version
    state.hasSummary = context.has_summary
    return context
  }

  async function poll(token: number): Promise<void> {
    const jobId = state.jobId
    const language = state.language
    if (!jobId || !language || !current(token)) return
    const includeExtraction = import.meta.env.DEV && dependencies.onExtraction ? '?include_extraction=1' : ''
    const body = await json(`/api/evidence-jobs/${encodeURIComponent(jobId)}${includeExtraction}`, token)
    if (!body || !current(token)) return
    if (!isObject(body) || body.job_id !== jobId || typeof body.status !== 'string') {
      outcome('error', 'invalid_response', true)
      return
    }
    state.status = body.status
    state.usage = usageFrom(body.usage)
    if (import.meta.env.DEV && dependencies.onExtraction && (Object.hasOwn(activeStatuses, body.status) || ['ai_draft', 'partial_draft', 'failed'].includes(body.status))) {
      const debug = extractionFrom(body.extraction_debug, jobId)
      if (debug) {
        const entries = debug.entries.filter(entry => {
          const key = `${jobId}:${entry.key}`
          if (announcedExtractions.has(key)) return false
          announcedExtractions.add(key)
          return true
        })
        if (entries.length) dependencies.onExtraction({ ...debug, entries })
      }
    }
    if (Object.hasOwn(activeStatuses, body.status)) {
      state.phase = 'progress'
      state.error = null
      state.canResume = false
      timer = setTimeout(() => {
        timer = null
        void poll(token)
      }, dependencies.pollInterval ?? 3000)
      return
    }
    if (body.status === 'ai_draft') {
      // 僅在本議題、所選語言的持久結果確實指向此工作時才宣告成功。
      // 保存成功本身也會遞增版本；同一最新工作已存妥時，不能僅因版本增加就判為被取代。
      const context = await fetchContext(token)
      if (!context || !current(token)) return
      if (context.job?.job_id !== jobId) {
        outcome('superseded')
      } else if (context.summary?.job_id === jobId) {
        const progress = body.generation_progress
        const noFindings = isObject(progress) && isObject(progress.sections) &&
          Object.values(progress.sections).some(section => isObject(section) && section.status === 'no_findings')
        outcome(noFindings ? 'saved_no_findings' : 'saved')
        const key = `${language}:${jobId}:${context.version}`
        if (!announced.has(key)) {
          announced.add(key)
          dependencies.onResult?.(context.summary.data)
        }
      } else if (context.version !== jobVersion) {
        outcome('superseded')
      } else {
        outcome('unsaved', null, true)
      }
      return
    }
    if (body.status === 'partial_draft') {
      const context = await fetchContext(token)
      if (!context || !current(token)) return
      if (context.job?.job_id !== jobId) {
        outcome('superseded')
        return
      }
      state.status = context.job.status
      if (state.status === 'withdrawn' || state.status === 'erased') {
        outcome(state.status)
        return
      }
      if (state.status !== 'partial_draft') {
        outcome('unknown', null, true)
        return
      }
      if (context.version !== jobVersion && context.summary?.job_id !== jobId) {
        outcome('superseded')
        return
      }
      const saved = context.summary?.job_id === jobId && context.summary.status === 'partial_draft' && context.summary.review_required === true
      if (context.summary?.job_id === jobId && !saved) {
        outcome('unsaved', null, true)
        return
      }
      outcome(saved ? 'partial_saved' : 'partial')
      const data = saved ? context.summary?.data : body.data
      const key = `${language}:${jobId}:${context.version}`
      if (isObject(data) && !announced.has(key)) {
        announced.add(key)
        dependencies.onResult?.(data)
      }
    } else if (body.status === 'failed') outcome('failed')
    else if (body.status === 'withdrawn') outcome('withdrawn')
    else if (body.status === 'erased') outcome('erased')
    else outcome('unknown', null, true)
  }

  async function restore(token: number): Promise<void> {
    const context = await fetchContext(token)
    if (!context || !current(token)) return
    if (!context.job) {
      state.phase = 'ready'
      state.jobId = null
      state.status = null
      state.usage = null
      return
    }
    state.jobId = context.job.job_id
    state.status = context.job.status
    jobVersion = context.version
    state.phase = 'progress'
    await poll(token)
  }

  async function setScope(language: SummaryLanguage | null): Promise<void> {
    const token = begin()
    state.language = language
    state.phase = language ? 'loading' : 'idle'
    state.version = null
    state.hasSummary = false
    state.jobId = null
    state.status = null
    state.usage = null
    state.error = null
    state.canResume = false
    jobVersion = null
    if (language) await restore(token)
  }

  /** 開啟告知前重讀版本，避免在舊的替換確認上送出。 */
  async function prepare(): Promise<boolean> {
    if (!state.language || ['loading', 'submitting', 'progress', 'error', 'unknown', 'unsaved'].includes(state.phase)) return false
    const previousPhase = state.phase
    const previousVersion = state.version
    const previousJob = state.jobId
    const token = begin()
    state.phase = 'loading'
    const context = await fetchContext(token)
    if (!context || !current(token)) return false
    if (context.job && !Object.hasOwn(terminalStatuses, context.job.status)) {
      state.jobId = context.job.job_id
      state.status = context.job.status
      jobVersion = context.version
      state.phase = 'progress'
      await poll(token)
      return false
    }
    if (previousJob && context.job?.job_id === previousJob && context.version === previousVersion) {
      state.phase = previousPhase
    } else {
      state.phase = 'ready'
      state.jobId = null
      state.status = null
      state.usage = null
    }
    return true
  }

  /** 每次 POST 都只能由明確同意觸發；不在任何錯誤路徑重送。 */
  async function start(): Promise<void> {
    const language = state.language
    const version = state.version
    if (!language || version === null || ['idle', 'loading', 'submitting', 'progress', 'error', 'unknown', 'unsaved'].includes(state.phase)) return
    const token = begin()
    state.phase = 'submitting'
    state.jobId = null
    state.status = null
    state.usage = null
    state.error = null
    state.canResume = false
    const body = await json(`/api/issues/${issueId}/evidence-summary`, token, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ consent: true, language, expected_version: version }),
    }, true)
    if (!body || !current(token)) return
    if (!isObject(body) || typeof body.job_id !== 'string' || !body.job_id || typeof body.status !== 'string' || !Number.isSafeInteger(body.version) || (body.version as number) < 0) {
      outcome('error', 'post_unknown', true)
      return
    }
    state.version = body.version as number
    jobVersion = state.version
    state.jobId = body.job_id
    state.status = body.status
    state.phase = 'progress'
    announced.delete(`${language}:${body.job_id}:${state.version}`)
    await poll(token)
  }

  async function resume(): Promise<void> {
    if (!state.language || !state.canResume) return
    const token = begin()
    state.error = null
    state.canResume = false
    if (state.jobId) {
      state.phase = 'progress'
      await poll(token)
    } else {
      state.phase = 'loading'
      await restore(token)
    }
  }

  function dispose(): void {
    begin()
    state.language = null
  }

  return { state, setScope, prepare, start, resume, dispose }
}
