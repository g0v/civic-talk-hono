// 共用證據流程的認證替身、記憶體 SQLite 與每案初始化／清理。
/// <reference lib="es2024.promise" />
import { Hono } from 'hono'
import type { WorkflowStep } from 'cloudflare:workers'
import { afterEach, beforeEach, expect, vi } from 'vite-plus/test'
import { apiCsrf } from '../api/csrf'
import type { EvidenceBindings } from '../ai/env'
import { registerEvidenceRoutes } from '../ai/routes'
import type { CompletedDraft } from '../ai/generation'
import { createLocalDatabase, SQLiteD1 } from './evidencePipelineDatabaseFixture'
import { generationPayload, modelResponse } from './evidencePipelineModelFixture'

export type DraftResponse = CompletedDraft & { diagnostics: { generation: { completion: unknown } } }

const authState = vi.hoisted(() => ({ current: null as null | { user: { id: string; name: string; email: string; image: null }; role: 'user' | 'admin'; banned: boolean; nameChangeCooldownDays: null } }))
vi.mock('../auth/authorization', () => ({
  tryGetAuthContext: async () => authState.current,
  hasDuplicateDisplayName: async () => false,
  isAdminRole: (role: string) => role === 'admin' || role === 'super-admin',
}))

export const auth = authState

export const user = (id: string, role: 'user' | 'admin' = 'user', banned = false) => ({ user: { id, name: id, email: `${id}@example.test`, image: null }, role, banned, nameChangeCooldownDays: null })

export function useEvidencePipelineFixture() {
  let local: SQLiteD1
  let source: SQLiteD1
  let app!: Hono<{ Bindings: EvidenceBindings }>
  let env!: EvidenceBindings
  let recordedRequests: unknown[]
  let stepOutputs: unknown[]
  let instances: Map<string, 'running' | 'waiting' | 'errored' | 'complete' | 'terminated' | 'unknown'>
  let restarts: number
  let workflowCreates: number
  let workflowProbeFailure: 'get' | 'status' | null
  let aiRun: (model: string, input: unknown) => Promise<unknown>

  const requestHeaders = { 'Content-Type': 'application/json', Origin: 'http://localhost' }
  function send(method: string, path: string, body?: unknown) {
    return app.request(`http://localhost${path}`, { method, headers: requestHeaders, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, env)
  }
  function testStep() {
    return {
      async do(_name: string, _config: unknown, callback: () => Promise<unknown>) {
        const result = await callback()
        stepOutputs.push(result)
        return result
      },
    } as unknown as WorkflowStep
  }

  type RetryStepConfig = { retries: { limit: number; delay?: string; backoff?: string }; timeout?: string }
  function retryingStep(invoke?: (name: string, attempt: number, callback: () => Promise<unknown>) => Promise<unknown>) {
    const attempts = new Map<string, number>()
    const configs = new Map<string, RetryStepConfig>()
    const failures = new Map<string, unknown[]>()
    const step = {
      async do(name: string, config: RetryStepConfig, callback: () => Promise<unknown>) {
        configs.set(name, config)
        let number = 0
        while (true) {
          number++
          attempts.set(name, number)
          try {
            const result = invoke ? await invoke(name, number, callback) : await callback()
            stepOutputs.push(result)
            return result
          } catch (error) {
            const previous = failures.get(name)
            if (previous) previous.push(error)
            else failures.set(name, [error])
            if (number > config.retries.limit) throw error
          }
        }
      },
    } as unknown as WorkflowStep
    return { step, attempts, configs, failures }
  }

  function model(modelName: string, input: unknown) {
    recordedRequests.push(input)
    return modelResponse(modelName, input)
  }

  function addThirdMaterial() {
    source.sqlite.exec("INSERT INTO ct_materials VALUES (6, 7, '丙', 'https://example.test/third', '亦關注能源政策。', 0, 'private-author', 'private@example.test')")
  }

  type SummaryResponse = {
    version: number
    has_summary: boolean
    job: { job_id: string; status: string } | null
    summary: { job_id: string; status: 'ai_draft' | 'partial_draft'; review_required: true; data: unknown; citation_map: unknown; verification: string; updated_at: string } | null
  }

  async function summaryState(language = 'zh-TW'): Promise<SummaryResponse> {
    const response = await send('GET', `/api/issues/7/evidence-summary?language=${language}`)
    expect(response.status).toBe(200)
    return await response.json() as SummaryResponse
  }

  function requestSummary(expectedVersion: number, language = 'zh-TW') {
    return send('POST', '/api/issues/7/evidence-summary', { consent: true, language, expected_version: expectedVersion })
  }

  async function createSummary(expectedVersion: number, language = 'zh-TW') {
    const response = await requestSummary(expectedVersion, language)
    expect([200, 202]).toContain(response.status)
    return await response.json() as { job_id: string; status: string; cache: string; version: number; input_coverage: unknown }
  }

  function clearIssueCooldown() {
    local.sqlite.prepare('UPDATE ct_ai_issue_cooldowns SET claimed_at = ? WHERE issue_id = 7').run('2000-01-01T00:00:00.000Z')
  }

  async function partialSummaryModel(modelName: string, input: unknown): Promise<unknown> {
    if (generationPayload(modelName, input)?.operation === 'create_introduction') throw new Error('synthetic introduction failure')
    return model(modelName, input)
  }

  beforeEach(() => {
    auth.current = null
    recordedRequests = []
    stepOutputs = []
    instances = new Map()
    restarts = 0
    workflowCreates = 0
    workflowProbeFailure = null
    aiRun = model
    local = createLocalDatabase()
    source = new SQLiteD1(`
    CREATE TABLE ct_issues (id INTEGER PRIMARY KEY, title TEXT, description TEXT, abuse_flagged INTEGER, author_id TEXT, author_email TEXT);
    CREATE TABLE ct_materials (id INTEGER PRIMARY KEY, issue_id INTEGER, source_name TEXT, source_url TEXT, content TEXT, abuse_flagged INTEGER, author_id TEXT, author_email TEXT);
    INSERT INTO ct_issues VALUES (7, '能源議題', '討論能源。', 0, 'private-author', 'private@example.test');
    INSERT INTO ct_materials VALUES (2, 7, '甲', 'https://example.test/', '支持再生能源。', 0, 'private-author', 'private@example.test');
    INSERT INTO ct_materials VALUES (4, 7, '乙', NULL, '再生能源有助轉型。', 0, 'private-author', 'private@example.test');
  `)
    const dbAuth = {
      prepare() {
        return {
          bind(id: string) {
            return {
              async first() {
                return { id }
              },
            }
          },
        }
      },
    } as unknown as D1Database
    const workflow = {
      async get(id: string) {
        if (workflowProbeFailure === 'get') throw new Error('workflow_get_unavailable')
        return {
          async status() {
            if (workflowProbeFailure === 'status') throw new Error('workflow_status_unavailable')
            const status = instances.get(id)
            if (!status) throw new Error('not found')
            return { status }
          },
          async restart() {
            restarts++
          },
        }
      },
      async create({ id }: { id: string }) {
        workflowCreates++
        instances.set(id, 'running')
        return { id }
      },
    }
    env = {
      DB: local.asD1(),
      SOURCE_DB: source.asD1(),
      DB_AUTH: dbAuth,
      AI: { run: (modelName: string, input: unknown) => aiRun(modelName, input) },
      EVIDENCE_WORKFLOW: workflow,
    } as unknown as EvidenceBindings
    app = new Hono<{ Bindings: EvidenceBindings }>()
    app.use('/api/*', apiCsrf)
    registerEvidenceRoutes(app)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    local.sqlite.close()
    source.sqlite.close()
  })

  return {
    get local() { return local },
    set local(value: SQLiteD1) { local = value },
    get source() { return source },
    get app() { return app },
    set app(value: typeof app) { app = value },
    get env() { return env },
    get recordedRequests() { return recordedRequests },
    get stepOutputs() { return stepOutputs },
    get instances() { return instances },
    get restarts() { return restarts },
    get workflowCreates() { return workflowCreates },
    get workflowProbeFailure() { return workflowProbeFailure },
    set workflowProbeFailure(value: typeof workflowProbeFailure) { workflowProbeFailure = value },
    get aiRun() { return aiRun },
    set aiRun(value: typeof aiRun) { aiRun = value },
    send,
    testStep,
    retryingStep,
    model,
    addThirdMaterial,
    summaryState,
    requestSummary,
    createSummary,
    clearIssueCooldown,
    partialSummaryModel,
  }
}
