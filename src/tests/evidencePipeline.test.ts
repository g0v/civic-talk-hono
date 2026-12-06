/// <reference lib="es2024.promise" />
import { readFileSync } from 'node:fs'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { Hono } from 'hono'
import type { WorkflowStep } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { apiCsrf } from '../api/csrf'
import type { EvidenceBindings } from '../ai/env'
import { registerEvidenceRoutes } from '../ai/routes'
import { runEvidenceWorkflow } from '../ai/runner'
import { statusOverview } from '../ai/overviewStatus'
import { EvidenceStore, EvidenceStoreError, type ArtifactSummary } from '../ai/store'
import { sha256, SOURCE_NAMESPACE } from '../ai/source'
import type { ExtractionDebug } from '../ai/extractionDebug'
import type { CompletedDraft } from '../ai/generation'

type DraftResponse = CompletedDraft & { diagnostics: { generation: { completion: unknown } } }

const auth = vi.hoisted(() => ({ current: null as null | { user: { id: string; name: string; email: string; image: null }; role: 'user' | 'admin'; banned: boolean; nameChangeCooldownDays: null } }))
vi.mock('../auth/authorization', () => ({
  tryGetAuthContext: async () => auth.current,
  hasDuplicateDisplayName: async () => false,
  isAdminRole: (role: string) => role === 'admin' || role === 'super-admin',
}))

class SQLiteD1 {
  readonly sqlite = new DatabaseSync(':memory:')
  constructor(sql: string) {
    this.sqlite.exec('PRAGMA foreign_keys = ON')
    this.sqlite.exec(sql)
  }
  prepare(sql: string) {
    const sqlite = this.sqlite
    class Statement {
      constructor(readonly values: SQLInputValue[] = []) {}
      bind(...values: SQLInputValue[]) {
        return new Statement(values)
      }
      execute() {
        const result = sqlite.prepare(sql).run(...this.values)
        return { success: true, results: [], meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) } }
      }
      async run() {
        return this.execute()
      }
      async first<T>() {
        return (sqlite.prepare(sql).get(...this.values) ?? null) as T | null
      }
      async all<T>() {
        return { success: true, results: sqlite.prepare(sql).all(...this.values) as T[] }
      }
    }
    return new Statement()
  }
  async batch(statements: Array<{ execute(): unknown }>) {
    this.sqlite.exec('BEGIN IMMEDIATE')
    try {
      const results = statements.map(statement => statement.execute())
      this.sqlite.exec('COMMIT')
      return results
    } catch (error) {
      this.sqlite.exec('ROLLBACK')
      throw error
    }
  }
  asD1(): D1Database {
    return this as unknown as D1Database
  }
}

const user = (id: string, role: 'user' | 'admin' = 'user', banned = false) => ({ user: { id, name: id, email: `${id}@example.test`, image: null }, role, banned, nameChangeCooldownDays: null })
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
const GENERATION_MODEL = '@cf/google/gemma-4-26b-a4b-it'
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
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object') throw new Error('invalid test input')
  return value as Record<string, unknown>
}

function generationResponse(data: unknown) {
  return {
    object: 'chat.completion',
    model: 'gemma-4-26b-a4b-it',
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(data), refusal: null } }],
    usage: { prompt_tokens: 200, completion_tokens: 80 },
  }
}

async function model(modelName: string, input: unknown): Promise<unknown> {
  recordedRequests.push(input)
  const request = object(input)
  if (modelName === '@cf/cloudflare/clairic') {
    const content = String(request.state)
    return {
      model: 'clairic',
      truncated: false,
      state_text: content,
      answers: { claims: { type: 'list', value: [content], spans: [[0, content.length]] } },
      usage: { input_tokens: 100, output_tokens: 0 },
    }
  }
  if (modelName === '@cf/cloudflare/clef') {
    const questions = object(request.questions)
    return {
      model: 'clef',
      answers: Object.fromEntries(
        Object.keys(questions).map(id => [id, { type: 'choice', choice: 'agree', probabilities: { agree: 0.91, disagree: 0.03, unrelated: 0.03, uncertain: 0.03 }, confidence: 0.91 }])
      ),
      usage: { input_tokens: 120, output_tokens: 0 },
    }
  }
  if (modelName === GENERATION_MODEL) {
    // 合成 provider 只接受本輪使用的原生結構化輸入，不模擬語義品質保證。
    const allowed = ['messages', 'max_completion_tokens', 'temperature', 'chat_template_kwargs', 'stream', 'response_format']
    const messages = request.messages
    const format = object(request.response_format)
    if (
      Object.keys(request).some(key => !allowed.includes(key)) ||
      !Array.isArray(messages) ||
      messages.length !== 2 ||
      object(messages[0]).role !== 'system' ||
      typeof object(messages[0]).content !== 'string' ||
      object(messages[1]).role !== 'user' ||
      typeof object(messages[1]).content !== 'string' ||
      !Number.isSafeInteger(request.max_completion_tokens) ||
      Number(request.max_completion_tokens) <= 0 ||
      object(request.chat_template_kwargs).enable_thinking !== false ||
      request.stream !== false
    ) {
      throw new Error('unsupported native generation request')
    }
    const generatedInput = JSON.parse(String(object(messages[1]).content)) as
      | { operation: 'fill_missing_fields'; base_hash: string; targets: Array<{ pointer: string; evidence_ids: string[] }>; section?: never }
      | { operation: 'create_introduction'; issue: { title: string; description: string }; data: unknown; section?: never }
      | { section: 'consensus'; evidence: Array<{ id: string }>; comparison: { consensus_groups: Array<{ candidate_id: string; evidence_ids: string[] }> }; operation?: never }
      | { section: 'disputes' | 'positions'; evidence: Array<{ id: string }>; operation?: never }
    if (generatedInput.operation === 'create_introduction') {
      if (format.type !== 'text' || Object.keys(format).length !== 1) throw new Error('unsupported narrative format')
      const response = generationResponse({})
      responseMessage(response).content = '# 議題說明\n\n這是根據議題簡介與已完成分項整理的未驗證說明。'
      return response
    }
    const schema = object(format.json_schema)
    if (format.type !== 'json_schema' || schema.strict !== true || typeof schema.name !== 'string' || object(schema.schema).type !== 'object') throw new Error('unsupported structured generation format')
    const expectedName = generatedInput.operation === 'fill_missing_fields' ? 'evidence_completion' : `evidence_${generatedInput.section}`
    if (schema.name !== expectedName) throw new Error('unsupported native generation schema')
    if (generatedInput.operation === 'fill_missing_fields') {
      const data = {
        base_hash: generatedInput.base_hash,
        fills: generatedInput.targets.map(target => ({ pointer: target.pointer, sentences: [{ text: '補完欄位。', evidence_ids: target.evidence_ids }] })),
      }
      return generationResponse(data)
    }
    const cite = (text: string, ids: string[]) => [{ text, evidence_ids: ids }]
    const groups = generatedInput.section === 'consensus' ? generatedInput.comparison.consensus_groups : []
    const group = groups[0]
    const ids = generatedInput.evidence.map(item => item.id)
    const data =
      generatedInput.section === 'consensus'
        ? {
            Overview: null,
            items: group
              ? [
                  {
                    candidate_id: group.candidate_id,
                    kind: 'shared_position',
                    Title: cite('相容主張。', group.evidence_ids),
                    description: cite('材料呈現的主張。', group.evidence_ids),
                  },
                ]
              : [],
            rejected_candidates: groups.slice(1).map(candidate => ({ candidate_id: candidate.candidate_id, reason: 'not_selected' })),
          }
        : generatedInput.section === 'disputes'
          ? {
              Overview: null,
              items: [
                {
                  kind: 'tension',
                  question: cite('如何衡量能源轉型的取捨？', ids),
                  sides: ids.map(id => ({ evidence_ids: [id], claim: cite('一方的主張。', [id]) })),
                  comparison_conditions: cite('比較條件。', ids),
                  Title: cite('待審爭點。', ids),
                  description: cite('兩方素材的敘述。', ids),
                },
              ],
            }
          : {
              Overview: cite('能源觀點的摘要。', ids),
              items: [
                {
                  group_id: 'energy',
                  opinions: [{ Title: cite('能源轉型。', ids), description: cite('素材呈現能源主張。', ids) }],
                },
              ],
              exclusions: [],
            }
    return generationResponse(data)
  }
  throw new Error('unexpected model')
}

function generationPayload(modelName: string, input: unknown): Record<string, unknown> | null {
  if (modelName !== GENERATION_MODEL) return null
  return object(JSON.parse(String(object((object(input).messages as unknown[])[1]).content)))
}

function responseMessage(response: unknown): Record<string, unknown> {
  return object(object((object(response).choices as unknown[])[0]).message)
}

function addThirdMaterial() {
  source.sqlite.exec("INSERT INTO ct_materials VALUES (6, 7, '丙', 'https://example.test/third', '亦關注能源政策。', 0, 'private-author', 'private@example.test')")
}

function createLocalDatabase(includePartialSummaries = true) {
  const migration17 = readFileSync(new URL('../../migrations/0017_evidence_pipeline.sql', import.meta.url), 'utf8')
  const migration18 = readFileSync(new URL('../../migrations/0018_evidence_summaries.sql', import.meta.url), 'utf8')
  const migration22 = readFileSync(new URL('../../migrations/0022_partial_evidence_summaries.sql', import.meta.url), 'utf8')
  const migration23 = readFileSync(new URL('../../migrations/0023_evidence_summaries_german.sql', import.meta.url), 'utf8')
  const migration26 = readFileSync(new URL('../../migrations/0026_evidence_summaries_french.sql', import.meta.url), 'utf8')
  return new SQLiteD1(`CREATE TABLE ct_issues (id INTEGER PRIMARY KEY, discussion_end_date TEXT);
    INSERT INTO ct_issues (id) VALUES (7), (8);
    ${migration17}
    ${migration18}
    ${includePartialSummaries ? migration22 + migration23 + migration26 : ''}`)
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

describe('evidence API 與實際 SQLite 工作流', () => {
  it('blocks expired evidence admissions and queued recovery without closing reads; extension and removal restore eligibility', async () => {
    auth.current = user('owner')
    let dbToday = '2026-12-03'
    local.sqlite.function('date', (_clock, _modifier) => dbToday)
    local.sqlite.prepare('UPDATE ct_issues SET discussion_end_date = ? WHERE id = 7').run(dbToday)
    const summaryPath = '/api/issues/7/evidence-summary'
    const jobsPath = '/api/issues/7/evidence-jobs'
    const summary = { consent: true, language: 'zh-TW', expected_version: 0 }
    const sourceQuery = vi.spyOn(source, 'prepare')
    dbToday = '2026-12-04'
    for (const [path, body] of [[summaryPath, summary], [jobsPath, { consent: true }]] as const) {
      const denied = await send('POST', path, body)
      expect(denied.status).toBe(409)
      await expect(denied.json()).resolves.toEqual({ error: 'discussion_ended' })
    }
    expect(sourceQuery).not.toHaveBeenCalled()
    expect(workflowCreates).toBe(0)
    for (const table of ['ct_ai_jobs', 'ct_ai_executions', 'ct_ai_usage', 'ct_ai_issue_cooldowns', 'ct_ai_source_fences', 'ct_ai_summary_slots']) {
      expect(local.sqlite.prepare(`SELECT 1 FROM ${table}`).all()).toEqual([])
    }

    local.sqlite.prepare('UPDATE ct_issues SET discussion_end_date = ? WHERE id = 7').run(dbToday)
    const accepted = await send('POST', summaryPath, summary)
    expect(accepted.status).toBe(202)
    const job = object(await accepted.json())
    expect(workflowCreates).toBe(1)
    // 模擬 admitted/queued 尚未有可用 instance；截止後不可重新啟動。
    instances.clear()
    dbToday = '2026-12-05'
    auth.current = user('admin', 'admin')
    expect((await send('POST', '/api/evidence-maintenance/reconcile', {})).status).toBe(200)
    expect(workflowCreates).toBe(1)
    auth.current = user('owner')
    const status = await send('GET', `${summaryPath}?language=zh-TW`)
    expect(status.status).toBe(200)
    await expect(status.json()).resolves.toMatchObject({ version: 1, job: { job_id: job.job_id, status: 'queued' } })
    expect(workflowCreates).toBe(1)
    expect((await send('POST', jobsPath, { consent: true })).status).toBe(409)

    local.sqlite.exec('UPDATE ct_issues SET discussion_end_date = NULL WHERE id = 7')
    const reopened = await send('POST', jobsPath, { consent: true })
    expect(reopened.status).toBe(202)
    await expect(reopened.json()).resolves.toMatchObject({ cache: 'joined', job_id: job.job_id })
    expect(workflowCreates).toBe(2)
    expect(recordedRequests).toEqual([])
  })

  it('rechecks evidence admission against the D1 clock after source reads cross midnight', async () => {
    auth.current = user('owner')
    let dbToday = '2026-12-03'
    local.sqlite.function('date', (_clock, _modifier) => dbToday)
    local.sqlite.prepare('UPDATE ct_issues SET discussion_end_date = ? WHERE id = 7').run(dbToday)
    const prepare = source.prepare.bind(source)
    vi.spyOn(source, 'prepare').mockImplementation(sql => {
      dbToday = '2026-12-04'
      return prepare(sql)
    })
    const response = await send('POST', '/api/issues/7/evidence-summary', { consent: true, language: 'zh-TW', expected_version: 0 })
    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toEqual({ error: 'discussion_ended' })
    for (const table of ['ct_ai_jobs', 'ct_ai_executions', 'ct_ai_usage', 'ct_ai_issue_cooldowns', 'ct_ai_source_fences', 'ct_ai_summary_slots']) {
      expect(local.sqlite.prepare(`SELECT 1 FROM ${table}`).all()).toEqual([])
    }
    expect(workflowCreates).toBe(0)
    expect(recordedRequests).toEqual([])
  })

  it('正式工作將三個raw錨點轉成兩方完整主張，保留全部raw對應', async () => {
    const title = '自學團體籲補助國中小自學生 全教總：對「偽自學」產生巨大誘因'
    source.sqlite.prepare('UPDATE ct_materials SET content = ? WHERE id = 2').run(title)
    auth.current = user('owner')
    aiRun = async (name, input) => {
      const response = await model(name, input)
      if (name !== '@cf/cloudflare/clairic' || object(input).state !== title) return response
      // 合成協議fixture，重現發言者標籤與警告分選的實測形狀；沒有真模型呼叫。
      return { ...object(response), answers: { claims: { type: 'list', value: [title.slice(0, 13), title.slice(14, 18), title.slice(18)], spans: [[0, 13], [14, 18], [18, 30]] } } }
    }
    const created = object(await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json())
    if (typeof created.job_id !== 'string') throw new TypeError('job id missing')

    await runEvidenceWorkflow(env, created.job_id, testStep())

    const result = object(await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json())
    if (!Array.isArray(result.evidence)) throw new TypeError('evidence missing')
    expect(result.evidence.map(object).filter(item => item.material_id === 2).map(item => item.quote)).toEqual([
      title.slice(0, 13), title.slice(14),
    ])
    if (!Array.isArray(result.candidate_snapshots)) throw new TypeError('claim/context snapshots missing')
    const snapshot = result.candidate_snapshots.map(object).find(item => item.material_id === 2)
    if (!snapshot || !Array.isArray(snapshot.raw)) throw new TypeError('raw mapping missing')
    expect(snapshot.raw.map(object).map(item => item.index)).toEqual([0, 1, 2])
    expect(snapshot.raw.map(object).map(item => item.text)).toEqual([title.slice(0, 13), title.slice(14, 18), title.slice(18)])
  })

  it.each(['selected', 'deleted', 'hidden-1', 'hidden-2', 'hidden-3'])('不足兩份素材時拒絕建立，不占額度、冷卻或啟動工作流（%s）', async scenario => {
    auth.current = user('owner')
    if (scenario === 'deleted') source.sqlite.prepare('DELETE FROM ct_materials WHERE id = 4').run()
    if (scenario.startsWith('hidden-')) source.sqlite.prepare('UPDATE ct_materials SET abuse_flagged = ? WHERE id = 4').run(Number(scenario.at(-1)))
    const body = scenario === 'selected' ? { consent: true, material_ids: [2] } : { consent: true }
    const response = await send('POST', '/api/issues/7/evidence-jobs', body)
    expect(response.status).toBe(422)
    expect(await response.json()).toEqual({
      error: 'insufficient_materials',
      minimum: 2,
      count: 1,
      exclusions: scenario.startsWith('hidden-') ? [{ id: 4, reason: 'hidden' }] : [],
    })
    for (const table of ['ct_ai_jobs', 'ct_ai_executions', 'ct_ai_usage', 'ct_ai_issue_cooldowns']) {
      expect(local.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()).toMatchObject({ n: 0 })
    }
    expect(workflowCreates).toBe(0)
    expect(recordedRequests).toEqual([])
  })

  it.each([undefined, [4, 2]])('剛好兩份合格素材允許開始彙整（選材 %j）', async materialIds => {
    auth.current = user('owner')
    const response = await send('POST', '/api/issues/7/evidence-jobs', { consent: true, ...(materialIds ? { material_ids: materialIds } : {}) })
    expect(response.status).toBe(202)
    expect(await response.json()).toMatchObject({
      status: 'queued',
      cache: 'miss',
      input_coverage: { selection: materialIds ? 'selected' : 'all_eligible', material_ids: [2, 4], exclusions: [] },
    })
    expect(workflowCreates).toBe(1)
    expect(local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_jobs').get()).toMatchObject({ n: 1 })
  })

  it('工作保存目前告知與伺服器同意時間，重用時不改寫既有同意', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-07T00:00:00.000Z'))
    try {
      auth.current = user('owner')
      const response = await send('POST', '/api/issues/7/evidence-jobs', { consent: true })
      expect(response.status).toBe(202)
      const created = (await response.json()) as { job_id: string }
      const consentQuery = local.sqlite.prepare('SELECT consent_version, consent_at FROM ct_ai_jobs WHERE id = ?')
      const recorded = {
        consent_version: 'evidence-processing-2026-11-07-v5',
        consent_at: '2026-11-07T00:00:00.000Z',
      }
      expect(consentQuery.get(created.job_id)).toMatchObject(recorded)

      vi.setSystemTime(new Date('2026-11-07T00:01:00.000Z'))
      const reused = await send('POST', '/api/issues/7/evidence-jobs', { consent: true })
      expect(reused.status).toBe(202)
      expect(await reused.json()).toMatchObject({ job_id: created.job_id, cache: 'joined' })
      expect(consentQuery.get(created.job_id)).toMatchObject(recorded)
      expect(local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_jobs').get()).toMatchObject({ n: 1 })
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([
    { label: '未傳入同意', body: {} },
    { label: '明確拒絕', body: { consent: false } },
    { label: '以字串冒充同意', body: { consent: 'true' } },
  ])('$label 不建立工作或費用預留', async ({ body }) => {
    auth.current = user('owner')
    const response = await send('POST', '/api/issues/7/evidence-jobs', body)
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'invalid_request' })
    expect(
      local.sqlite
        .prepare(`SELECT
      (SELECT COUNT(*) FROM ct_ai_jobs) AS jobs,
      (SELECT COUNT(*) FROM ct_ai_executions) AS executions,
      (SELECT COUNT(*) FROM ct_ai_usage) AS reservations`)
        .get()
    ).toMatchObject({ jobs: 0, executions: 0, reservations: 0 })
  })

  it('dev opt-in 可讀失敗工作的 raw 與 claim/context，但不洩漏未選前後文、作者或其他模型回應', async () => {
    source.sqlite.prepare('UPDATE ct_materials SET content = ? WHERE id = 2').run('未選取的私人前文。支持再生能源。未選取的私人後文。')
    aiRun = async (modelName, input) => {
      if (modelName === GENERATION_MODEL) throw new Error('private-generation-error')
      const result = object(await model(modelName, input))
      if (modelName === '@cf/cloudflare/clairic') {
        result.private_extra = 'private-provider-extra'
        const answer = object(object(result.answers).claims)
        answer.private_extra = 'private-claim-extra'
        const state = String(object(input).state)
        if (state.startsWith('未選取')) {
          const value = '支持再生能源'
          answer.value = [value, value]
          answer.spans = [[state.indexOf(value), state.indexOf(value) + value.length]]
        }
      }
      return result
    }
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'failed' })
    const callsBefore = recordedRequests.length
    const response = await send('GET', `/api/evidence-jobs/${created.job_id}?include_extraction=1`)
    expect(response.status).toBe(200)
    const body = (await response.json()) as { status: string; data?: unknown; extraction_debug: ExtractionDebug }
    expect(body.status).toBe('failed')
    expect(body.data).toBeUndefined()
    const debug = body.extraction_debug
    expect(debug.materials).toEqual([{ material_id: 2, raw: 'available', legacy: 'unavailable' }, { material_id: 4, raw: 'available', legacy: 'unavailable' }])
    const raw = debug.entries.find(entry => entry.kind === 'raw' && entry.material_id === 2)
    const claim = debug.entries.find(entry => entry.kind === 'claim' && entry.material_id === 2)
    const context = debug.entries.find(entry => entry.kind === 'context' && entry.material_id === 2)
    if (!raw || !claim || !context) throw new TypeError('extraction layers missing')
    expect(object(raw.data.claims)).toMatchObject({ value: ['支持再生能源', '支持再生能源'], spans: [[9, 15]] })
    expect(claim.data.claims).toEqual([expect.objectContaining({ text: '支持再生能源。' })])
    expect(claim.data.raw).toEqual([expect.objectContaining({ text: '支持再生能源' })])
    expect(claim.data.anchor_index_kind).toBe('span')
    expect(context.data.contexts).toEqual([expect.objectContaining({ text: '支持再生能源。' })])
    expect(debug.claim.status).toBe('available')
    expect(debug.context.status).toBe('available')
    for (const privateText of ['未選取的私人前文', '未選取的私人後文', 'private-provider-extra', 'private-claim-extra', 'private-generation-error', 'private-author', 'private@example.test', 'state_text', 'state_mapping', 'messages'])
      expect(JSON.stringify(debug)).not.toContain(privateText)
    expect(recordedRequests.length).toBe(callsBefore)
  })

  it('相同正文的兩份素材仍以付費 step key 正確歸屬，且診斷只限 owner／admin', async () => {
    source.sqlite.prepare('UPDATE ct_materials SET content = ? WHERE id = 4').run('支持再生能源。')
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    await runEvidenceWorkflow(env, created.job_id, testStep())
    const path = `/api/evidence-jobs/${created.job_id}?include_extraction=1`
    const body = (await (await send('GET', path)).json()) as { extraction_debug: ExtractionDebug }
    expect(body.extraction_debug.entries.filter(entry => entry.kind === 'raw').map(entry => entry.material_id)).toEqual([2, 4])
    for (const entry of body.extraction_debug.entries.filter(entry => entry.kind === 'raw')) {
      const attempt = local.sqlite.prepare('SELECT u.step_key FROM ct_ai_artifacts a JOIN ct_ai_usage u ON u.id = a.attempt_id WHERE a.id = ?').get(entry.artifact.id)
      expect(attempt).toEqual({ step_key: `extract:${entry.material_id}` })
    }
    auth.current = null
    expect((await send('GET', path)).status).toBe(401)
    auth.current = user('owner', 'user', true)
    expect((await send('GET', path)).status).toBe(403)
    auth.current = user('other')
    expect((await send('GET', path)).status).toBe(404)
    auth.current = user('admin', 'admin')
    const admin = (await (await send('GET', path)).json()) as { extraction_debug: ExtractionDebug }
    expect(admin.extraction_debug.entries).toEqual(body.extraction_debug.entries)
  })

  it.each(['empty', 'invalid'])('提取 %s 而無正常 extraction 工件時仍保留 raw 與拒收診斷，不偽造 claim', async scenario => {
    aiRun = async (modelName, input) => {
      const result = object(await model(modelName, input))
      if (modelName === '@cf/cloudflare/clairic') {
        const answer = object(object(result.answers).claims)
        answer.value = scenario === 'empty' ? null : ['不是來源原文']
        delete answer.spans
      }
      return result
    }
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'failed' })
    const body = (await (await send('GET', `/api/evidence-jobs/${created.job_id}?include_extraction=1`)).json()) as { extraction_debug: ExtractionDebug }
    const debug = body.extraction_debug
    expect(debug.entries.filter(entry => entry.kind === 'raw').map(entry => object(entry.data.claims).value)).toEqual(scenario === 'empty' ? [null, null] : [['不是來源原文'], ['不是來源原文']])
    expect(debug.entries.some(entry => entry.kind === 'legacy')).toBe(false)
    expect(debug.entries.filter(entry => entry.kind === 'diagnostic').map(entry => object(entry.data.coverage))).toEqual([
      expect.objectContaining({ status: scenario === 'empty' ? 'complete' : 'failed', rejected: scenario === 'empty' ? [] : [{ index: 0, reason: 'not_found' }] }),
      expect.objectContaining({ status: scenario === 'empty' ? 'complete' : 'failed', rejected: scenario === 'empty' ? [] : [{ index: 0, reason: 'not_found' }] }),
    ])
    expect(debug.claim.status).toBe('unavailable')
    expect(debug.context.status).toBe('unavailable')
  })

  it('provider 未回應時顯示安全提取診斷，不偽造 raw 或輸出私人例外', async () => {
    aiRun = async () => { throw new Error('private-extraction-failure') }
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    await runEvidenceWorkflow(env, created.job_id, testStep())
    const body = (await (await send('GET', `/api/evidence-jobs/${created.job_id}?include_extraction=1`)).json()) as { extraction_debug: ExtractionDebug }
    expect(body.extraction_debug.materials).toEqual([{ material_id: 2, raw: 'unavailable', legacy: 'unavailable' }, { material_id: 4, raw: 'unavailable', legacy: 'unavailable' }])
    expect(body.extraction_debug.entries.every(entry => entry.kind === 'diagnostic')).toBe(true)
    for (const material of body.extraction_debug.materials) {
      expect(body.extraction_debug.entries).toContainEqual(expect.objectContaining({
        kind: 'diagnostic', material_id: material.material_id, data: expect.objectContaining({ stage: 'provider', code: 'provider_error' }),
      }))
    }
    expect(JSON.stringify(body.extraction_debug)).not.toContain('private-extraction-failure')
  })

  it('未 opt-in 或 production 不讀取提取 raw，亦不新增診斷回應', async () => {
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    await runEvidenceWorkflow(env, created.job_id, testStep())
    const read = vi.spyOn(EvidenceStore.prototype, 'listExtractionRawArtifacts')
    try {
      for (const { dev, query } of [{ dev: true, query: '' }, { dev: true, query: '?include_extraction=0' }, { dev: false, query: '?include_extraction=1' }]) {
        vi.stubEnv('DEV', dev)
        const response = await send('GET', `/api/evidence-jobs/${created.job_id}${query}`)
        expect(response.status).toBe(200)
        expect(await response.json()).not.toHaveProperty('extraction_debug')
      }
      expect(read).not.toHaveBeenCalled()
    } finally {
      read.mockRestore()
    }
  })

  it('來源查核失聯、隱藏及變更時不得交付任何舊快照', async () => {
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'ai_draft' })
    const liveSource = env.SOURCE_DB
    env.SOURCE_DB = {
      prepare() {
        throw new Error('offline')
      },
    } as unknown as D1Database
    const unavailable = await send('GET', `/api/evidence-jobs/${created.job_id}?include_extraction=1`)
    expect(unavailable.status).toBe(503)
    expect(await unavailable.text()).not.toContain('支持再生能源')
    env.SOURCE_DB = liveSource
    source.sqlite.prepare('UPDATE ct_materials SET abuse_flagged = 3 WHERE id = 2').run()
    const hidden = await send('GET', `/api/evidence-jobs/${created.job_id}?include_extraction=1`)
    const payload = (await hidden.json()) as { status: string; error_code: string }
    expect(payload).toMatchObject({ status: 'withdrawn', error_code: 'source_withdrawn' })
    expect(JSON.stringify(payload)).not.toContain('支持再生能源')
    source.sqlite.prepare('UPDATE ct_materials SET abuse_flagged = 0, content = ? WHERE id = 2').run('來源內容已變更。')
    auth.current = user('admin', 'admin')
    expect((await send('POST', '/api/evidence-maintenance/reconcile', {})).status).toBe(200)
    auth.current = user('owner')
    const stale = (await (await send('GET', `/api/evidence-jobs/${created.job_id}?include_extraction=1`)).json()) as { status: string; error_code: string }
    expect(stale).toMatchObject({ status: 'withdrawn', error_code: 'source_stale' })
    expect(JSON.stringify(stale)).not.toContain('支持再生能源')
    source.sqlite.prepare('DELETE FROM ct_materials WHERE id = 2').run()
    const erased = (await (await send('GET', `/api/evidence-jobs/${created.job_id}?include_extraction=1`)).json()) as { status: string }
    expect(erased.status).toBe('erased')
    expect(local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_artifacts WHERE payload IS NOT NULL').get()).toMatchObject({ n: 0 })
  })

  it.each([
    { disposition: 'erased', resource: 'job' },
    { disposition: 'withdrawn', resource: 'job' },
    { disposition: 'erased', resource: 'revisions' },
    { disposition: 'withdrawn', resource: 'revisions' },
  ] as const)('$resource 最後一次快照讀取後觀察到 $disposition 時不交付舊正文', async ({ disposition, resource }) => {
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'ai_draft' })
    const store = new EvidenceStore(local.asD1())
    const job = await store.getJob(created.job_id, 'owner')
    const original = await store.getSnapshot(job!.executionId)
    const material = original!.sources.find(item => item.kind === 'material')
    if (!material || material.kind !== 'material') throw new Error('missing material')
    if (resource === 'revisions') {
      const base = (await store.getArtifact(job!.executionId, job!.artifactId!))!.payload as CompletedDraft
      const data = structuredClone(base.data)
      data.consensus.Overview = '不可交付的人工修訂。'
      expect((await send('POST', `/api/evidence-jobs/${created.job_id}/revisions`, { parent_revision_id: 'ai', data })).status).toBe(201)
    }

    let release!: () => void
    let reached!: () => void
    const waiting = new Promise<void>(resolve => {
      release = resolve
    })
    const paused = new Promise<void>(resolve => {
      reached = resolve
    })
    const realGetSnapshot = Reflect.get(EvidenceStore.prototype, 'getSnapshot') as EvidenceStore['getSnapshot']
    let reads = 0
    let capturedSnapshot = false
    const barrier = vi.spyOn(EvidenceStore.prototype, 'getSnapshot').mockImplementation(async function (this: EvidenceStore, executionId: string) {
      const snapshot = await realGetSnapshot.call(this, executionId)
      if (++reads === 2) {
        capturedSnapshot = snapshot !== null && snapshot.sources.some(item => item.kind === 'material' && item.payload.content === material.payload.content)
        reached()
        await waiting
      }
      return snapshot
    })
    const path = `/api/evidence-jobs/${created.job_id}${resource === 'revisions' ? '/revisions' : '?include_extraction=1'}`
    const pending = Promise.resolve(send('GET', path))
    try {
      await paused
      expect(capturedSnapshot).toBe(true)
      if (disposition === 'erased') {
        await store.eraseSource({ namespace: 'vtaiwan-civic-talks', kind: 'material', id: material.id, reason: 'request' })
      } else {
        await store.reconcileSource({ namespace: 'vtaiwan-civic-talks', kind: 'material', id: material.id, status: 'withdrawn', currentHash: null })
      }
      const latest = await store.getJob(created.job_id, 'owner')
      expect(latest?.status).toBe(disposition)
      release()
      const response = await pending
      expect(response.status).toBe(resource === 'job' ? 200 : 422)
      const bodyText = await response.text()
      const body = JSON.parse(bodyText) as Record<string, unknown>
      if (resource === 'job') {
        expect(body).toMatchObject({ status: disposition, error_code: latest!.errorCode, updated_at: latest!.updatedAt, usage: latest!.usage })
      } else {
        expect(body).toEqual({ error: 'draft_unavailable' })
      }
      for (const field of ['data', 'sources', 'evidence', 'citation_map', 'provenance', 'generation_artifact', 'input_manifest', 'diagnostics', 'extraction_debug', 'ai_base', 'revisions'])
        expect(body).not.toHaveProperty(field)
      expect(bodyText).not.toContain(material.payload.content)
      if (disposition === 'erased') {
        expect(local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_sources WHERE payload IS NOT NULL').get()).toMatchObject({ n: 0 })
        expect(local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_artifacts WHERE payload IS NOT NULL').get()).toMatchObject({ n: 0 })
      }
    } finally {
      release()
      await pending.catch(() => undefined)
      barrier.mockRestore()
    }
  })

  it('啟動對帳失敗可重試，完成後輪詢只查本工作；管理員可再次全域對帳', async () => {
    source.sqlite.exec(`
      INSERT INTO ct_issues VALUES (8, '另一議題', '另一說明。', 0, 'private-author', 'private@example.test');
      INSERT INTO ct_materials VALUES (6, 8, '另一來源', NULL, '另一議題的材料。', 0, 'private-author', 'private@example.test');
      INSERT INTO ct_materials VALUES (7, 8, '另一來源乙', NULL, '另一議題的補充材料。', 0, 'private-author', 'private@example.test');
    `)
    auth.current = user('owner')
    const first = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(env, first.job_id, testStep())).toEqual({ status: 'ai_draft' })
    const second = (await (await send('POST', '/api/issues/8/evidence-jobs', { consent: true })).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(env, second.job_id, testStep())).toEqual({ status: 'ai_draft' })
    const liveSource = env.SOURCE_DB
    env.SOURCE_DB = {
      prepare(sql: string) {
        const statement = source.prepare(sql)
        return {
          bind(...values: SQLInputValue[]) {
            if (values[0] === 8 || values[0] === 6) throw new Error('unrelated_source_offline')
            return statement.bind(...values)
          },
        }
      },
    } as unknown as D1Database
    expect((await send('GET', `/api/evidence-jobs/${first.job_id}`)).status).toBe(200)
    // 重建入口相當於冷啟；全量啟動對帳失敗不能交付，恢復後可重試。
    app = new Hono<{ Bindings: EvidenceBindings }>()
    app.use('/api/*', apiCsrf)
    registerEvidenceRoutes(app)
    expect((await send('GET', `/api/evidence-jobs/${first.job_id}`)).status).toBe(503)
    env.SOURCE_DB = liveSource
    expect((await send('GET', `/api/evidence-jobs/${first.job_id}`)).status).toBe(200)
    source.sqlite.prepare('UPDATE ct_materials SET abuse_flagged = 3 WHERE id = 6').run()
    expect((await send('POST', '/api/evidence-maintenance/reconcile', {})).status).toBe(403)
    auth.current = user('admin', 'admin')
    expect((await send('POST', '/api/evidence-maintenance/reconcile', {})).status).toBe(200)
    expect(await new EvidenceStore(local.asD1()).getJob(second.job_id, 'owner')).toMatchObject({ status: 'withdrawn' })
  })

  it('一般輪詢不重啟進行中工作，也不因 instance 暫時不存在而建立新工作', async () => {
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    const store = new EvidenceStore(local.asD1())
    const job = await store.getJob(created.job_id, 'owner')
    expect(workflowCreates).toBe(1)
    for (const status of ['running', 'waiting'] as const) {
      instances.set(job!.executionId, status)
      expect(await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json()).toMatchObject({ status: 'queued' })
    }
    instances.delete(job!.executionId)
    expect(await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json()).toMatchObject({ status: 'queued' })
    expect(restarts).toBe(0)
    expect(workflowCreates).toBe(1)
    expect(recordedRequests).toHaveLength(0)
  })

  it.each([
    { observation: 'missing', retryOwner: 'owner' },
    { observation: 'unknown', retryOwner: 'owner' },
    { observation: 'missing', retryOwner: 'other' },
  ] as const)('首次 Workflow create 失敗後，$retryOwner 重送 admission 可恢復 $observation instance 且不重複預留', async ({ observation, retryOwner }) => {
    const originalCreate = env.EVIDENCE_WORKFLOW.create.bind(env.EVIDENCE_WORKFLOW)
    let creates = 0
    let scheduledJobId: string | undefined
    env.EVIDENCE_WORKFLOW.create = (async options => {
      if (++creates === 1) throw new Error('workflow_create_unavailable')
      scheduledJobId = options?.params?.jobId
      return originalCreate(options)
    }) as typeof env.EVIDENCE_WORKFLOW.create
    auth.current = user('owner')
    const failed = await send('POST', '/api/issues/7/evidence-jobs', { consent: true })
    expect(failed.status).toBe(503)
    expect(await failed.json()).toEqual({ error: 'service_unavailable' })
    const admitted = local.sqlite.prepare('SELECT id, execution_id FROM ct_ai_jobs').get() as { id: string; execution_id: string }
    const store = new EvidenceStore(local.asD1())
    const before = await store.getJob(admitted.id, 'owner')
    expect(before).toMatchObject({ status: 'queued', usage: { attempts: 0, uncertain: 0 } })
    if (observation === 'unknown') instances.set(admitted.execution_id, 'unknown')
    auth.current = user(retryOwner)
    const retried = await send('POST', '/api/issues/7/evidence-jobs', { consent: true })
    expect(retried.status).toBe(202)
    const result = (await retried.json()) as { job_id: string }
    expect(result).toMatchObject({ status: 'queued', cache: 'joined' })
    expect(result.job_id === admitted.id).toBe(retryOwner === 'owner')
    expect((await store.getJob(result.job_id, retryOwner))!.executionId).toBe(admitted.execution_id)
    expect(scheduledJobId).toBe(admitted.id)
    expect(creates).toBe(2)
    expect(instances.get(admitted.execution_id)).toBe('running')
    expect((await store.getJob(admitted.id, 'owner'))!.usage).toEqual(before!.usage)
    expect(local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_jobs').get()).toMatchObject({ n: retryOwner === 'owner' ? 1 : 2 })
    for (const table of ['ct_ai_executions', 'ct_ai_usage']) {
      expect(local.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()).toMatchObject({ n: 1 })
    }
    expect(recordedRequests).toHaveLength(0)
  })

  it('Workflow create 失敗且查詢仍 unknown 時回 503，保留原 admission 待明確重送恢復', async () => {
    const originalGet = env.EVIDENCE_WORKFLOW.get.bind(env.EVIDENCE_WORKFLOW)
    const originalCreate = env.EVIDENCE_WORKFLOW.create.bind(env.EVIDENCE_WORKFLOW)
    let creates = 0
    env.EVIDENCE_WORKFLOW.get = (async () => ({
      async status() {
        return { status: 'unknown' }
      },
    })) as unknown as typeof env.EVIDENCE_WORKFLOW.get
    env.EVIDENCE_WORKFLOW.create = (async options => {
      if (++creates < 3) throw new Error('workflow_create_unavailable')
      return originalCreate(options)
    }) as typeof env.EVIDENCE_WORKFLOW.create
    auth.current = user('owner')
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await send('POST', '/api/issues/7/evidence-jobs', { consent: true })
      expect(response.status).toBe(503)
      expect(await response.json()).toEqual({ error: 'service_unavailable' })
    }
    const admitted = local.sqlite.prepare('SELECT id FROM ct_ai_jobs').get() as { id: string }
    const store = new EvidenceStore(local.asD1())
    const before = await store.getJob(admitted.id, 'owner')
    expect(before).toMatchObject({ status: 'queued', usage: { attempts: 0, uncertain: 0 } })
    env.EVIDENCE_WORKFLOW.get = originalGet
    const recovered = await send('POST', '/api/issues/7/evidence-jobs', { consent: true })
    expect(recovered.status).toBe(202)
    expect(await recovered.json()).toMatchObject({ job_id: admitted.id, status: 'queued', cache: 'joined' })
    expect(creates).toBe(3)
    expect((await store.getJob(admitted.id, 'owner'))!.usage).toEqual(before!.usage)
    for (const table of ['ct_ai_jobs', 'ct_ai_executions', 'ct_ai_usage']) {
      expect(local.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()).toMatchObject({ n: 1 })
    }
    expect(recordedRequests).toHaveLength(0)
  })

  it.each(['errored', 'complete', 'terminated'] as const)('清理 step 失敗後 native 為 %s，授權輪詢收斂工作而不重打', async state => {
    let validated = false
    const brokenCleanup = retryingStep(async (name, _attempt, callback) => {
      if (name === 'finish-generation-disputes' || name === 'fail-workflow') throw new Error('private_step_failure')
      const result = await callback()
      if (name === 'validate-generation-disputes') validated = true
      return result
    })
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    await expect(runEvidenceWorkflow(env, created.job_id, brokenCleanup.step)).rejects.toThrow('evidence_workflow_cleanup_failed')
    expect(validated).toBe(true)
    for (const name of ['finish-generation-disputes', 'fail-workflow']) {
      expect(brokenCleanup.attempts.get(name)).toBe(4)
      expect(brokenCleanup.configs.get(name)).toMatchObject({ retries: { limit: 3, delay: '1 second', backoff: 'exponential' }, timeout: '30 seconds' })
    }
    const store = new EvidenceStore(local.asD1())
    const before = await store.getJob(created.job_id, 'owner')
    expect(before).toMatchObject({ status: 'generating', usage: { attempts: 5, uncertain: 0 } })
    const savedRaw = await store.listArtifacts(before!.executionId, 'raw')
    const savedSections = (await store.listArtifacts(before!.executionId, 'generation')).filter(item => object(item.payload).stage === 'generation_section')
    expect(savedRaw).toHaveLength(5)
    expect(savedSections).toHaveLength(2)
    instances.set(before!.executionId, state)

    auth.current = user('other')
    expect((await send('GET', `/api/evidence-jobs/${created.job_id}`)).status).toBe(404)
    expect((await store.getJob(created.job_id, 'owner'))?.status).toBe('generating')
    auth.current = user('owner')
    const response = await send('GET', `/api/evidence-jobs/${created.job_id}`)
    expect(response.status).toBe(200)
    const body = object(await response.json())
    expect(body).toMatchObject({ status: 'failed', error_code: 'provider_uncertain', usage: before!.usage })
    expect(body.data).toBeUndefined()
    expect(JSON.stringify(body)).not.toContain('private_step_failure')
    expect(await store.listArtifacts(before!.executionId, 'raw')).toEqual(savedRaw)
    expect((await store.listArtifacts(before!.executionId, 'generation')).filter(item => object(item.payload).stage === 'generation_section')).toEqual(savedSections)
    expect(local.sqlite.prepare("SELECT step_key, state FROM ct_ai_usage WHERE step_key LIKE 'generate:%' ORDER BY step_key").all()).toEqual([
      { step_key: 'generate:consensus', state: 'settled' },
      { step_key: 'generate:disputes', state: 'settled' },
    ])
    expect(recordedRequests).toHaveLength(5)
    expect(workflowCreates).toBe(1)
    expect(restarts).toBe(0)
    expect(await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json()).toMatchObject({ status: 'failed', usage: before!.usage })
  })

  it('失敗清理遇暫時儲存故障會重試，再將工作收斂為失敗而不重打模型', async () => {
    const originalMark = Reflect.get(EvidenceStore.prototype, 'markAttemptsUnknown') as EvidenceStore['markAttemptsUnknown']
    let markCalls = 0
    const mark = vi.spyOn(EvidenceStore.prototype, 'markAttemptsUnknown').mockImplementation(function (this: EvidenceStore, executionId, now) {
      markCalls++
      if (markCalls === 1) throw new EvidenceStoreError('storage_error')
      return originalMark.call(this, executionId, now)
    })
    const workflow = retryingStep(async (name, _attempt, callback) => {
      if (name === 'finish-generation-disputes') throw new Error('simulated_step_timeout')
      return callback()
    })
    try {
      auth.current = user('owner')
      const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
      expect(await runEvidenceWorkflow(env, created.job_id, workflow.step)).toEqual({ status: 'failed' })
      expect(workflow.attempts.get('finish-generation-disputes')).toBe(4)
      expect(workflow.attempts.get('fail-workflow')).toBe(2)
      expect(markCalls).toBe(2)
      const response = await send('GET', `/api/evidence-jobs/${created.job_id}`)
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ status: 'failed', error_code: 'internal_error', usage: { attempts: 5, uncertain: 0, reservedMicroUsd: 0 } })
      expect(local.sqlite.prepare("SELECT step_key, state FROM ct_ai_usage WHERE step_key LIKE 'generate:%' ORDER BY step_key").all()).toEqual([
        { step_key: 'generate:consensus', state: 'settled' },
        { step_key: 'generate:disputes', state: 'settled' },
      ])
      expect(recordedRequests).toHaveLength(5)
    } finally {
      mark.mockRestore()
    }
  })

  it.each(['poll', 'startup', 'maintenance'] as const)('%s：native 查詢失聯或 unknown 不誤判在途工作，明確終態才保留未知預留', async scenario => {
    const { promise: waiting, resolve: release } = Promise.withResolvers<void>()
    const { promise: called, resolve: started } = Promise.withResolvers<void>()
    let disputeCalls = 0
    aiRun = async (modelName, input) => {
      if (generationPayload(modelName, input)?.section === 'disputes') {
        disputeCalls++
        started()
        await waiting
      }
      return model(modelName, input)
    }
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    const running = runEvidenceWorkflow(env, created.job_id, testStep())
    await called
    const store = new EvidenceStore(local.asD1())
    const before = await store.getJob(created.job_id, 'owner')
    try {
      const attempt = local.sqlite.prepare("SELECT state, estimate_micro_usd, actual_micro_usd FROM ct_ai_usage WHERE step_key = 'generate:disputes'").get() as {
        state: string
        estimate_micro_usd: number
        actual_micro_usd: number | null
      }
      expect(attempt).toMatchObject({ state: 'started', actual_micro_usd: null })
      for (const probe of ['running', 'waiting', 'get', 'status', 'unknown'] as const) {
        workflowProbeFailure = probe === 'get' || probe === 'status' ? probe : null
        instances.set(before!.executionId, probe === 'unknown' ? 'unknown' : probe === 'waiting' ? 'waiting' : 'running')
        if (scenario === 'startup') {
          app = new Hono<{ Bindings: EvidenceBindings }>()
          app.use('/api/*', apiCsrf)
          registerEvidenceRoutes(app)
        } else if (scenario === 'maintenance') {
          auth.current = user('owner', 'admin')
          expect((await send('POST', '/api/evidence-maintenance/reconcile', {})).status).toBe(200)
        }
        const observed = await send('GET', `/api/evidence-jobs/${created.job_id}`)
        expect(observed.status).toBe(200)
        expect(await observed.json()).toMatchObject({ status: 'generating', error_code: null, usage: before!.usage })
        expect(await store.getJob(created.job_id, 'owner')).toMatchObject({
          status: 'generating',
          errorCode: null,
          updatedAt: before!.updatedAt,
          usage: before!.usage,
        })
        expect(local.sqlite.prepare("SELECT state, estimate_micro_usd, actual_micro_usd FROM ct_ai_usage WHERE step_key = 'generate:disputes'").get()).toMatchObject(attempt)
      }
      workflowProbeFailure = null
      instances.set(before!.executionId, 'terminated')
      const response = await send('GET', `/api/evidence-jobs/${created.job_id}`)
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({
        status: 'failed',
        error_code: 'provider_uncertain',
        usage: { attempts: 5, actualMicroUsd: before!.usage.actualMicroUsd, reservedMicroUsd: attempt.estimate_micro_usd, uncertain: 1 },
      })
      expect(local.sqlite.prepare("SELECT state, actual_micro_usd FROM ct_ai_usage WHERE step_key = 'generate:disputes'").get()).toMatchObject({ state: 'unknown', actual_micro_usd: null })
      expect(disputeCalls).toBe(1)
      expect(recordedRequests).toHaveLength(4)
      expect(workflowCreates).toBe(1)
      expect(restarts).toBe(0)
    } finally {
      release()
      await running
    }
    const after = await store.getJob(created.job_id, 'owner')
    expect(after).toMatchObject({ status: 'failed', errorCode: 'provider_uncertain', usage: { attempts: 5, reservedMicroUsd: 0, uncertain: 0 } })
    expect(after!.usage.actualMicroUsd).toBeGreaterThan(before!.usage.actualMicroUsd)
    expect(await store.listArtifacts(before!.executionId, 'raw')).toHaveLength(4)
    expect(disputeCalls).toBe(1)
    expect(recordedRequests).toHaveLength(5)
    expect(local.sqlite.prepare("SELECT COUNT(*) AS n FROM ct_ai_usage WHERE step_key = 'generate:positions'").get()).toMatchObject({ n: 0 })
  })

  it('設定指紋改變後舊工作不混入新 prompt，未付費預留得釋放', async () => {
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    const store = new EvidenceStore(local.asD1())
    const job = await store.getJob(created.job_id, 'owner')
    const snapshot = await store.getSnapshot(job!.executionId)
    const manifest = structuredClone(snapshot!.manifest)
    const settings = manifest.settings as { hashes: { config: string } }
    settings.hashes.config = '0'.repeat(64)
    local.sqlite.prepare('UPDATE ct_ai_executions SET manifest = ? WHERE id = ?').run(JSON.stringify(manifest), job!.executionId)
    expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'failed' })
    expect(await store.getJob(created.job_id, 'owner')).toMatchObject({ status: 'failed', errorCode: 'configuration_changed' })
    expect(recordedRequests).toHaveLength(0)
    expect((await store.budget()).committedMicroUsd).toBe(0)
  })

  it('明選素材不因未選素材隱藏或刪除而多次付費，仍顯示目前排除狀態', async () => {
    addThirdMaterial()
    auth.current = user('owner')
    const body = { consent: true, material_ids: [2, 6] }
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', body)).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'ai_draft' })
    expect(recordedRequests).toHaveLength(8)
    source.sqlite.prepare('UPDATE ct_materials SET abuse_flagged = 3 WHERE id = 4').run()
    const hidden = await send('POST', '/api/issues/7/evidence-jobs', body)
    expect(hidden.status).toBe(200)
    expect(await hidden.json()).toMatchObject({ job_id: created.job_id, cache: 'hit', input_coverage: { selection: 'selected', material_ids: [2, 6], exclusions: [] } })
    const detail = await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json()
    expect(detail).toMatchObject({ current_issue_exclusions: [{ id: 4, reason: 'hidden' }], initial_input_diagnostics: [{ stage: 'input', initial_issue_exclusions: [] }] })
    source.sqlite.prepare('DELETE FROM ct_materials WHERE id = 4').run()
    const deleted = await send('POST', '/api/issues/7/evidence-jobs', body)
    expect(deleted.status).toBe(200)
    expect(await deleted.json()).toMatchObject({ job_id: created.job_id, cache: 'hit' })
    expect(recordedRequests).toHaveLength(8)
    expect(local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_executions').get()).toMatchObject({ n: 1 })
    expect(local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_usage').get()).toMatchObject({ n: 8 })
  })

  it('全量合格素材集合變更必須使用新快取鍵；未選隱藏素材後續刪除不影響新工作', async () => {
    addThirdMaterial()
    auth.current = user('owner')
    const body = { consent: true }
    const first = (await (await send('POST', '/api/issues/7/evidence-jobs', body)).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(env, first.job_id, testStep())).toEqual({ status: 'ai_draft' })
    source.sqlite.prepare('UPDATE ct_materials SET abuse_flagged = 3 WHERE id = 4').run()
    expect((await send('POST', '/api/issues/7/evidence-jobs', body)).status).toBe(429)
    // 模擬冷卻期限已過，不修改來源庫或已保存的工作。
    local.sqlite.prepare('UPDATE ct_ai_issue_cooldowns SET claimed_at = ? WHERE issue_id = ?').run('2000-01-01T00:00:00.000Z', 7)
    const next = await send('POST', '/api/issues/7/evidence-jobs', body)
    expect(next.status).toBe(202)
    const nextBody = (await next.json()) as { job_id: string; input_coverage: unknown }
    expect(nextBody.job_id).not.toBe(first.job_id)
    expect(nextBody.input_coverage).toMatchObject({ selection: 'all_eligible', material_ids: [2, 6], exclusions: [{ id: 4, reason: 'hidden' }] })
    source.sqlite.prepare('DELETE FROM ct_materials WHERE id = 4').run()
    const joined = await send('POST', '/api/issues/7/evidence-jobs', body)
    expect(joined.status).toBe(202)
    expect(await joined.json()).toMatchObject({ job_id: nextBody.job_id, cache: 'joined', input_coverage: { exclusions: [] } })
    expect(local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_executions').get()).toMatchObject({ n: 2 })
  })

  it('忽略原生推理並採用最終結構化結果；擁有者及管理員取得正確工件雜湊與白名單 provenance', async () => {
    aiRun = async (modelName, input) => {
      const response = await model(modelName, input)
      if (generationPayload(modelName, input)?.section === 'consensus') {
        responseMessage(response).reasoning = 'private-reasoning-not-final-json'
      }
      return response
    }
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'ai_draft' })
    const response = await send('GET', `/api/evidence-jobs/${created.job_id}`)
    expect(response.status).toBe(200)
    const audit = (await response.json()) as {
      input_key: string
      input_manifest: unknown
      generation_artifact: { id: string; sha256: string }
      provenance: { artifacts: ArtifactSummary[] }
      diagnostics: { generation: { sections: { consensus: { details: { candidate_map: Array<{ candidate_id: string; canonical_id: string }>; adopted: Array<{ candidate_id: string }> } } } } }
    }
    expect(audit).toMatchObject({
      data: { consensus: { items: [{ Title: '相容主張。', description: '材料呈現的主張。' }] } },
      diagnostics: { generation: { sections: { consensus: { status: 'completed' } } } },
    })
    expect(JSON.stringify(audit)).not.toContain('private-reasoning-not-final-json')
    expect(audit.input_key).toBe(await sha256(JSON.stringify(audit.input_manifest)))
    const generation = local.sqlite.prepare('SELECT payload_hash, payload FROM ct_ai_artifacts WHERE id = ? AND kind = ?').get(audit.generation_artifact.id, 'generation') as {
      payload_hash: string
      payload: string
    }
    expect(audit.generation_artifact.sha256).toBe(generation.payload_hash)
    expect(audit.generation_artifact.sha256).toBe(await sha256(generation.payload))
    const raw = audit.provenance.artifacts.filter(item => item.kind === 'raw')
    expect(raw).toHaveLength(8)
    expect(new Set(raw.map(item => item.model?.selector))).toEqual(new Set(['@cf/cloudflare/clairic', '@cf/cloudflare/clef', GENERATION_MODEL]))
    for (const summary of raw) {
      expect(Object.keys(summary).sort()).toEqual(['attempt', 'created_at', 'id', 'kind', 'model', 'sha256'])
      expect(Object.keys(summary.model!).sort()).toEqual(['pricing_version', 'provider_model', 'provider_revision', 'request_id', 'request_sha256', 'selector', 'system_fingerprint', 'usage_status'])
      expect(Object.keys(summary.attempt!).sort()).toEqual(['actual_micro_usd', 'estimated_micro_usd', 'id', 'state'])
      expect(summary.model).toMatchObject({ provider_revision: null, request_id: null, system_fingerprint: null, usage_status: 'reported' })
      const stored = local.sqlite.prepare('SELECT payload_hash, payload FROM ct_ai_artifacts WHERE id = ?').get(summary.id) as { payload_hash: string; payload: string }
      const payload = JSON.parse(stored.payload) as { request: unknown }
      expect(summary.sha256).toBe(stored.payload_hash)
      expect(summary.sha256).toBe(await sha256(stored.payload))
      expect(summary.model?.request_sha256).toBe(await sha256(JSON.stringify(payload.request)))
      expect(summary.attempt).toMatchObject({ state: 'settled' })
    }
    // 模型只見短 ID，擁有者的診斷仍能追溯到原始比較候選；不可改寫 raw 回應。
    const comparisons = local.sqlite.prepare("SELECT payload FROM ct_ai_artifacts WHERE kind = 'comparison'").all() as Array<{ payload: string }>
    const analysis = comparisons.map(row => object(JSON.parse(row.payload))).find(payload => payload.analysis !== undefined)!
    const canonical = object((object(analysis.analysis).consensus_groups as unknown[])[0]).id
    const consensusDetails = audit.diagnostics.generation.sections.consensus.details
    expect(consensusDetails.candidate_map).toEqual([{ candidate_id: 'C1', canonical_id: canonical }])
    expect(consensusDetails.adopted[0].candidate_id).toBe(canonical)
    const consensusRaw = local.sqlite.prepare("SELECT a.payload FROM ct_ai_artifacts a JOIN ct_ai_usage u ON u.id = a.attempt_id WHERE a.kind = 'raw' AND u.step_key = 'generate:consensus'").get() as {
      payload: string
    }
    const native = object(JSON.parse(consensusRaw.payload))
    expect(responseMessage(native.response).reasoning).toBe('private-reasoning-not-final-json')
    expect(local.sqlite.prepare("SELECT state, actual_micro_usd FROM ct_ai_usage WHERE step_key = 'generate:consensus'").get()).toMatchObject({ state: 'settled', actual_micro_usd: 44 })
    const adoptedRaw = object(JSON.parse(String(responseMessage(native.response).content)))
    expect(object((adoptedRaw.items as unknown[])[0]).candidate_id).toBe('C1')
    const summaryJson = JSON.stringify(audit.provenance.artifacts)
    expect(summaryJson).not.toContain('"request":')
    expect(summaryJson).not.toContain('"response":')
    expect(summaryJson).not.toContain('private-author')
    expect(summaryJson).not.toContain('private@example.test')
    expect(summaryJson).not.toContain('owner_id')
    expect(summaryJson).not.toContain('actor_id')
    expect(summaryJson).not.toContain('editor_id')
    expect(summaryJson).not.toContain('支持再生能源')
    auth.current = user('other')
    expect((await send('GET', `/api/evidence-jobs/${created.job_id}`)).status).toBe(404)
    auth.current = user('admin', 'admin')
    const admin = await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json()
    expect(admin).toMatchObject({ input_key: audit.input_key, generation_artifact: audit.generation_artifact, provenance: { artifacts: audit.provenance.artifacts } })
  })

  it('工作流依意見標題及敘述引用推導群組來源、重疊與排除', async () => {
    addThirdMaterial()
    let firstEvidenceId = ''
    aiRun = async (modelName, input) => {
      const response = await model(modelName, input)
      const request = generationPayload(modelName, input)
      if (request?.section === 'consensus' || request?.section === 'disputes') {
        const evidence = request.evidence
        if (!Array.isArray(evidence)) throw new TypeError('consensus evidence missing')
        const adopted = evidence.map(object).filter(item => item.material_id !== 6).map(item => item.id)
        const message = responseMessage(response)
        const data = object(JSON.parse(String(message.content)))
        if (!Array.isArray(data.items)) throw new TypeError('consensus items missing')
        const item = object(data.items[0])
        const fields = request.section === 'disputes' ? ['Title', 'description', 'question', 'comparison_conditions'] : ['Title', 'description']
        for (const field of fields) {
          const sentences = item[field]
          if (!Array.isArray(sentences)) throw new TypeError('consensus sentences missing')
          for (const sentence of sentences) object(sentence).evidence_ids = adopted
        }
        if (Array.isArray(item.sides)) {
          item.sides = item.sides.filter(side => {
            const ids = object(side).evidence_ids
            return Array.isArray(ids) && ids.every(id => adopted.includes(id))
          })
        }
        message.content = JSON.stringify(data)
      }
      if (request?.operation === 'fill_missing_fields') {
        const labels = new Map([
          ['/consensus/Overview', '採用兩份素材的共識摘要。'],
          ['/disputes/Overview', '爭點摘要。'],
          ['/positions/items/0/name', '共同群組。'],
          ['/positions/items/0/Core_concern', '群組關注。'],
          ['/positions/items/1/name', '另一群組。'],
          ['/positions/items/1/Core_concern', '另一關注。'],
        ])
        const patch = object(JSON.parse(String(responseMessage(response).content)))
        if (!Array.isArray(patch.fills)) throw new TypeError('completion fills missing')
        for (const value of patch.fills) {
          const fill = object(value)
          if (typeof fill.pointer !== 'string' || !Array.isArray(fill.sentences)) throw new TypeError('completion fill invalid')
          const text = labels.get(fill.pointer)
          if (!text) throw new Error('unexpected completion target')
          const sentence = object(fill.sentences[0])
          sentence.text = text
          if (fill.pointer.startsWith('/positions/items/0/')) sentence.evidence_ids = [firstEvidenceId]
        }
        responseMessage(response).content = JSON.stringify(patch)
        return response
      }
      if (request?.section !== 'positions') return response
      const evidence = request.evidence as Array<{ id: string; material_id: number }>
      const first = evidence.find(item => item.material_id === 2)!.id
      firstEvidenceId = first
      const second = evidence.find(item => item.material_id === 4)!.id
      const excluded = evidence.find(item => item.material_id === 6)!.id
      const cite = (text: string, id: string) => [{ text, evidence_ids: [id] }]
      responseMessage(response).content = JSON.stringify({
        Overview: cite('立場摘要。', first),
        items: [
          {
            group_id: 'shared',
            opinions: [{ Title: cite('第一則標題。', first), description: cite('第二份素材的敘述。', second) }],
          },
          {
            group_id: 'second',
            opinions: [{ Title: cite('第二則標題。', second), description: cite('第二則敘述。', second) }],
          },
        ],
        exclusions: [{ evidence_id: excluded, reason: '無法歸入這些群組' }],
      })
      return response
    }
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'ai_draft' })
    const response = await send('GET', `/api/evidence-jobs/${created.job_id}`)
    expect(response.status).toBe(200)
    const detail = (await response.json()) as DraftResponse & {
      status: string
      diagnostics: {
        partial: boolean
        generation: {
          sections: {
            positions: {
              details: {
                groups: Array<{ group_id: string; evidence_ids: string[] }>
                coverage: Array<{ evidence_id: string; group_ids: string[]; status: string; reason: string | null }>
              }
            }
          }
        }
      }
    }
    const byMaterial = new Map(detail.evidence.map(item => [item.material_id, item.id]))
    const first = byMaterial.get(2)!
    const second = byMaterial.get(4)!
    const excluded = byMaterial.get(6)!
    const firstSource = { Title: '甲', href: 'https://example.test/', material_id: 2 }
    const secondSource = { Title: '乙', href: '/issues/7/source/4', material_id: 4 }
    expect(detail).toMatchObject({ status: 'ai_draft', diagnostics: { partial: false, generation: { sections: { positions: { status: 'completed' } } } } })
    expect(detail.data.consensus).toEqual({
      Overview: '採用兩份素材的共識摘要。',
      items: [{ Title: '相容主張。', description: '材料呈現的主張。' }],
    })
    expect(detail.citation_map.filter(entry => entry.pointer.startsWith('/consensus/')).map(entry => [entry.pointer, entry.evidence_ids])).toEqual([
      ['/consensus/items/0/Title', [first, second].sort()],
      ['/consensus/items/0/description', [first, second].sort()],
      ['/consensus/Overview', [first, second].sort()],
    ])
    expect(detail.data.positions).toEqual({
      Overview: '立場摘要。',
      items: [
        { name: '共同群組。', Sources: [firstSource, secondSource], Core_concern: '群組關注。', opinions: [{ Title: '第一則標題。', description: '第二份素材的敘述。' }] },
        { name: '另一群組。', Sources: [secondSource], Core_concern: '另一關注。', opinions: [{ Title: '第二則標題。', description: '第二則敘述。' }] },
      ],
    })
    const details = detail.diagnostics.generation.sections.positions.details
    expect(details.groups.map(group => [group.group_id, new Set(group.evidence_ids)])).toEqual([
      ['shared', new Set([first, second])],
      ['second', new Set([second])],
    ])
    expect(details.coverage).toHaveLength(3)
    expect(details.coverage).toEqual(
      expect.arrayContaining([
        { evidence_id: first, group_ids: ['shared'], status: 'grouped', reason: null },
        { evidence_id: second, group_ids: ['shared', 'second'], status: 'overlapping', reason: null },
        { evidence_id: excluded, group_ids: [], status: 'excluded', reason: '無法歸入這些群組' },
      ])
    )
    expect(detail.citation_map.filter(entry => entry.pointer.startsWith('/positions/items/0/')).map(entry => [entry.pointer, entry.evidence_ids])).toEqual([
      ['/positions/items/0/opinions/0/Title', [first]],
      ['/positions/items/0/opinions/0/description', [second]],
      ['/positions/items/0/name', [first]],
      ['/positions/items/0/Core_concern', [first]],
    ])
    expect(detail.citation_map.find(entry => entry.pointer === '/positions/items/0/opinions/0/description')).toMatchObject({
      evidence_ids: [second],
      sources: [{ evidence_id: second, material_id: 4, source: secondSource }],
    })
    const revisions = await send('GET', `/api/evidence-jobs/${created.job_id}/revisions`)
    expect(revisions.status).toBe(200)
    const revisionBody = (await revisions.json()) as { ai_base: { data: CompletedDraft['data']; citation_map: CompletedDraft['citation_map'] } }
    expect(revisionBody.ai_base.data.positions).toEqual(detail.data.positions)
    expect(revisionBody.ai_base.citation_map).toEqual(detail.citation_map)
    const store = new EvidenceStore(local.asD1())
    const job = await store.getJob(created.job_id, 'owner')
    if (!job) throw new TypeError('job missing')
    const artifacts = await store.listArtifacts(job.executionId, 'generation')
    const planArtifact = artifacts.find(item => object(item.payload).stage === 'completion_plan')
    if (!planArtifact) throw new TypeError('completion plan missing')
    const plan = object(object(planArtifact.payload).plan)
    expect(object(plan.base).data).toMatchObject({
      consensus: { Overview: null, items: [{ Title: '相容主張。', description: '材料呈現的主張。' }] },
      positions: { items: [
        { name: null, Core_concern: null, Sources: [firstSource, secondSource] },
        { name: null, Core_concern: null, Sources: [secondSource] },
      ] },
    })
    const canonicalTargets = [
      { pointer: '/consensus/Overview', evidence_ids: [first, second].sort() },
      { pointer: '/disputes/Overview', evidence_ids: [first, second].sort() },
      { pointer: '/positions/items/0/name', evidence_ids: [first, second].sort() },
      { pointer: '/positions/items/0/Core_concern', evidence_ids: [first, second].sort() },
      { pointer: '/positions/items/1/name', evidence_ids: [second] },
      { pointer: '/positions/items/1/Core_concern', evidence_ids: [second] },
    ]
    expect(plan.targets).toEqual(canonicalTargets)
    const modelIds = new Map([[first, 'e1'], [second, 'e2'], [excluded, 'e3']])
    const primaryPlan = artifacts.find(item => object(item.payload).stage === 'generation_plan')
    if (!primaryPlan) throw new TypeError('generation plan missing')
    const primaryRequest = object(object(object(primaryPlan.payload).requests).positions)
    expect(primaryRequest.evidence_id_map).toEqual([
      { model_id: 'e1', evidence_id: first }, { model_id: 'e2', evidence_id: second }, { model_id: 'e3', evidence_id: excluded },
    ])
    const completionRaw = object(local.sqlite.prepare("SELECT a.payload FROM ct_ai_artifacts a JOIN ct_ai_usage u ON u.id = a.attempt_id WHERE a.kind = 'raw' AND u.step_key = 'complete:draft'").get())
    if (typeof completionRaw.payload !== 'string') throw new TypeError('completion raw missing')
    const completionRequest = generationPayload(GENERATION_MODEL, object(JSON.parse(completionRaw.payload)).request)
    if (!completionRequest || !Array.isArray(completionRequest.evidence)) throw new TypeError('completion request missing')
    expect(completionRequest.evidence.map(object).map(item => item.id)).toEqual(['e1', 'e2'])
    expect(completionRequest.targets).toEqual(canonicalTargets.map(target => ({ ...target, evidence_ids: target.evidence_ids.map(id => modelIds.get(id)) })))
    const consensusRaw = object(local.sqlite.prepare("SELECT a.payload FROM ct_ai_artifacts a JOIN ct_ai_usage u ON u.id = a.attempt_id WHERE a.kind = 'raw' AND u.step_key = 'generate:consensus'").get())
    if (typeof consensusRaw.payload !== 'string') throw new TypeError('consensus raw missing')
    const primary = object(JSON.parse(consensusRaw.payload))
    expect(JSON.parse(String(responseMessage(primary.response).content))).toMatchObject({
      Overview: null,
      items: [{ description: [{ evidence_ids: ['e1', 'e2'] }] }],
    })
    for (const evidence of completionRequest.evidence.map(object)) {
      expect(Object.keys(evidence).sort()).toEqual(['context', 'id', 'quote', 'raw_quote'])
    }
    const completionJson = JSON.stringify(completionRequest)
    expect(completionJson).not.toContain('https://example.test/')
    expect(completionJson).not.toContain('"Sources"')
    expect(completionJson).not.toContain('"甲"')
    expect(completionJson).not.toContain('"乙"')
    expect(completionJson).not.toContain('亦關注能源政策')
    expect(local.sqlite.prepare("SELECT state, actual_micro_usd FROM ct_ai_usage WHERE step_key = 'complete:draft'").all()).toEqual([{ state: 'settled', actual_micro_usd: 44 }])
    expect(recordedRequests).toHaveLength(9)
  })

  it.each([
    ['第一階段注入群組名稱', 'name', 'generation_invalid_schema'],
    ['第一階段注入核心關注', 'Core_concern', 'generation_invalid_schema'],
    ['第一階段注入 null 群組名稱', 'name_null', 'generation_invalid_schema'],
    ['第一階段注入 null 核心關注', 'Core_concern_null', 'generation_invalid_schema'],
    ['第一階段注入來源', 'Sources', 'generation_invalid_schema'],
    ['證據沒有出現在意見或排除清單', 'missing_coverage', 'generation_incomplete_coverage'],
    ['同組意見引用直接反對的證據', 'direct_disagree', 'generation_contradictory_group'],
  ] as const)('%s 時只拒收立場，保留其他分項且不重試', async (_label, violation, validationCode) => {
    addThirdMaterial()
    let contraryIds: string[] = []
    aiRun = async (modelName, input) => {
      const response = await model(modelName, input)
      if (modelName === '@cf/cloudflare/clef' && violation === 'direct_disagree') {
        const answers = object(object(response).answers)
        answers[Object.keys(answers)[0]] = {
          type: 'choice',
          choice: 'disagree',
          probabilities: { agree: 0.03, disagree: 0.91, unrelated: 0.03, uncertain: 0.03 },
          confidence: 0.91,
        }
        return response
      }
      const request = generationPayload(modelName, input)
      if (request?.section !== 'disputes' && request?.section !== 'positions') return response
      const evidence = request.evidence as Array<{ id: string; material_id: number }>
      const first = evidence.find(item => item.material_id === 2)!.id
      const second = evidence.find(item => item.material_id === 4)!.id
      const third = evidence.find(item => item.material_id === 6)!.id
      const cite = (text: string, ids: string[]) => [{ text, evidence_ids: ids }]
      if (request.section === 'disputes') {
        const ids = [first, second]
        responseMessage(response).content = JSON.stringify({
          Overview: cite('爭點摘要。', ids),
          items: [
            {
              kind: 'tension',
              sides: ids.map(id => ({ evidence_ids: [id], claim: cite('一方主張。', [id]) })),
              question: cite('如何衡量能源轉型的取捨？', ids),
              comparison_conditions: cite('比較條件。', ids),
              Title: cite('待審爭點。', ids),
              description: cite('兩方素材的敘述。', ids),
            },
          ],
        })
        return response
      }
      let items = [
        {
          group_id: 'first',
          opinions: [{ Title: cite('第一主張。', [first]), description: cite('第一敘述。', [first]) }],
        },
        {
          group_id: 'second',
          opinions: [{ Title: cite('第二主張。', [second]), description: cite('第二敘述。', [second]) }],
        },
      ]
      let exclusions = [{ evidence_id: third, reason: '無法歸入這些群組' }]
      if (violation === 'name') object(items[0]).name = cite('跨群組名稱。', [second])
      if (violation === 'Core_concern') object(items[0]).Core_concern = cite('排除證據的關注。', [third])
      if (violation === 'name_null') object(items[0]).name = null
      if (violation === 'Core_concern_null') object(items[0]).Core_concern = null
      if (violation === 'Sources') object(items[0]).Sources = [{ Title: '偽造來源', href: 'https://evil.test/' }]
      if (violation === 'missing_coverage') exclusions = []
      if (violation === 'direct_disagree') {
        const direct = (object(request.comparison).direct_comparisons as Array<{ evidence_ids: string[]; relation: string }>).find(item => item.relation === 'disagree')!
        contraryIds = direct.evidence_ids
        const [left, right] = contraryIds
        items = [
          {
            group_id: 'conflicted',
            opinions: [{ Title: cite('一方標題。', [left]), description: cite('另一方敘述。', [right]) }],
          },
        ]
        exclusions = [{ evidence_id: evidence.find(item => !contraryIds.includes(item.id))!.id, reason: '無法歸入這些群組' }]
      }
      responseMessage(response).content = JSON.stringify({
        Overview: cite('立場摘要。', items[0].opinions[0].Title[0].evidence_ids),
        items,
        exclusions,
      })
      return response
    }
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'partial_draft' })
    const response = await send('GET', `/api/evidence-jobs/${created.job_id}`)
    expect(response.status).toBe(200)
    const detail = (await response.json()) as DraftResponse & {
      diagnostics: { comparisons: { direct_comparisons: Array<{ evidence_ids: string[]; relation: string }> } }
    }
    expect(detail).toMatchObject({
      status: 'partial_draft',
      error_code: null,
      usage: { attempts: 9, uncertain: 0, reservedMicroUsd: 0 },
      data: {
        consensus: { Overview: '補完欄位。', items: [{ Title: '相容主張。', description: '材料呈現的主張。' }] },
        disputes: { Overview: '爭點摘要。', items: [{ Title: '待審爭點。', description: '兩方素材的敘述。' }] },
        positions: { Overview: statusOverview('positions', 'failed', 'zh-TW'), items: [] },
      },
      diagnostics: {
        partial: true,
        generation: {
          sections: {
            consensus: { status: 'completed' },
            disputes: { status: 'completed' },
            positions: { status: 'failed', reason: 'invalid_generation', validation_code: validationCode, artifact_id: null },
          },
          completion: { status: 'completed', targets: ['/consensus/Overview'] },
        },
      },
    })
    expect(detail.citation_map.some(entry => entry.pointer.startsWith('/consensus/items/'))).toBe(true)
    expect(detail.citation_map.some(entry => entry.pointer.startsWith('/disputes/items/'))).toBe(true)
    expect(detail.citation_map.some(entry => entry.pointer.startsWith('/positions/'))).toBe(false)
    if (violation === 'direct_disagree') {
      expect(contraryIds).toHaveLength(2)
      const canonicalIds = detail.evidence.map(item => item.id).sort()
      expect(detail.diagnostics.comparisons.direct_comparisons).toContainEqual(expect.objectContaining({
        evidence_ids: contraryIds.map(id => canonicalIds[Number(id.slice(1)) - 1]), relation: 'disagree',
      }))
    }
    expect(local.sqlite.prepare("SELECT step_key, state FROM ct_ai_usage WHERE step_key LIKE 'generate:%' ORDER BY step_key").all()).toEqual([
      { step_key: 'generate:consensus', state: 'settled' },
      { step_key: 'generate:disputes', state: 'settled' },
      { step_key: 'generate:positions', state: 'settled' },
    ])
    expect(local.sqlite.prepare("SELECT state, actual_micro_usd FROM ct_ai_usage WHERE step_key = 'complete:draft'").all()).toEqual([{ state: 'settled', actual_micro_usd: 44 }])
    expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'partial_draft' })
    expect(await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()).toMatchObject({ job_id: created.job_id, cache: 'hit', status: 'partial_draft' })
    expect(recordedRequests).toHaveLength(9)
  })

  it.each([
    ['共識候選無效', 'invalid_candidate', 'generation_invalid_candidate'],
    ['原生回應未完成', 'incomplete', 'generation_incomplete_completion'],
  ] as const)('%s 時只拒收該段，保留其他有效分項及已回報費用', async (_label, failure, validationCode) => {
    aiRun = async (modelName, input) => {
      const response = await model(modelName, input)
      if (generationPayload(modelName, input)?.section === 'disputes') {
        responseMessage(response).content = JSON.stringify({ Overview: null, items: [] })
      }
      if (generationPayload(modelName, input)?.section !== 'consensus') return response
      if (failure === 'incomplete') {
        object((object(response).choices as unknown[])[0]).finish_reason = 'length'
      } else {
        const message = responseMessage(response)
        const content = JSON.parse(String(message.content))
        content.items[0].candidate_id = 'unknown-candidate'
        message.content = JSON.stringify(content)
      }
      return response
    }
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'partial_draft' })
    const body = object(await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json())
    expect(body).toMatchObject({
      status: 'partial_draft',
      error_code: null,
      usage: { attempts: 8, uncertain: 0, reservedMicroUsd: 0 },
      data: { consensus: { Overview: statusOverview('consensus', 'failed', 'zh-TW'), items: [] } },
      diagnostics: {
        generation: {
          sections: {
            consensus: { status: 'failed', reason: 'invalid_generation', validation_code: validationCode },
            disputes: { status: 'no_findings' },
            positions: { status: 'completed' },
          },
        },
      },
    })
    if (failure === 'incomplete') {
      const saved = local.sqlite.prepare("SELECT a.payload FROM ct_ai_artifacts a JOIN ct_ai_usage u ON u.id = a.attempt_id WHERE a.kind = 'raw' AND u.step_key = 'generate:consensus'").get() as {
        payload: string
      }
      const raw = object(object(JSON.parse(saved.payload)).response)
      expect(raw).toMatchObject({ choices: [{ index: 0, finish_reason: 'length' }], usage: { prompt_tokens: 200, completion_tokens: 80 } })
      expect(JSON.parse(String(responseMessage(raw).content))).toMatchObject({ items: [{ candidate_id: 'C1' }] })
    }
    const attempts = local.sqlite.prepare("SELECT step_key, state, actual_micro_usd FROM ct_ai_usage WHERE step_key LIKE 'generate:%' ORDER BY step_key").all()
    expect(attempts).toEqual([
      { step_key: 'generate:consensus', state: 'settled', actual_micro_usd: 44 },
      { step_key: 'generate:disputes', state: 'settled', actual_micro_usd: 44 },
      { step_key: 'generate:positions', state: 'settled', actual_micro_usd: 44 },
    ])
    const total = local.sqlite.prepare('SELECT SUM(actual_micro_usd) AS total FROM ct_ai_usage').get() as { total: number }
    expect(object(body.usage).actualMicroUsd).toBe(total.total)
    const citations = body.citation_map as Array<{ pointer: string }>
    expect(citations.some(entry => entry.pointer.startsWith('/consensus/'))).toBe(false)
    expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'partial_draft' })
    expect(recordedRequests).toHaveLength(8)
    expect(local.sqlite.prepare("SELECT step_key, state, actual_micro_usd FROM ct_ai_usage WHERE step_key LIKE 'generate:%' ORDER BY step_key").all()).toEqual(attempts)
  })

  it('生成費用預留包含原生請求宣告的最大輸出 token，不只計入輸入', async () => {
    const generationInputs: Record<string, unknown>[] = []
    aiRun = async (modelName, input) => {
      if (modelName === GENERATION_MODEL) generationInputs.push(object(input))
      return model(modelName, input)
    }
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'ai_draft' })
    expect(generationInputs).toHaveLength(5)
    for (const request of generationInputs) {
      if (typeof request.max_completion_tokens !== 'number') throw new Error('missing native output limit')
      expect(request.max_completion_tokens).toBe(8192)
      const inputBound = new TextEncoder().encode(JSON.stringify(request)).byteLength * 4 + 4096
      const expectedMicroUsd = Math.ceil((inputBound * 10 + request.max_completion_tokens * 30) / 100)
      const payload = generationPayload(GENERATION_MODEL, request)!
      const stepKey = payload.operation === 'fill_missing_fields' ? 'complete:draft' : payload.operation === 'create_introduction' ? 'introduction:draft' : `generate:${payload.section}`
      const attempt = local.sqlite.prepare('SELECT estimate_micro_usd, state FROM ct_ai_usage WHERE step_key = ?').get(stepKey)
      expect(attempt).toMatchObject({ estimate_micro_usd: expectedMicroUsd, state: 'settled' })
    }
  })

  it.each([
    {
      label: 'SDK JSON Mode 失敗',
      error: Object.assign(new Error("5007: JSON Mode couldn't be met; private-provider-detail"), { name: 'InferenceUpstreamError', status: 400, request: 'private-provider-detail' }),
      expected: { error_name: 'InferenceUpstreamError', provider_code: 5007, http_status: 400, category: 'json_mode_unmet' },
    },
    {
      label: '未知例外與非數字狀態',
      error: { name: 'private-provider-detail', message: 'private-provider-detail', status: '403', code: 'private-provider-detail', stack: 'private-provider-detail' },
      expected: { error_name: null, provider_code: null, http_status: null, category: 'unknown' },
    },
    {
      label: '逾時例外',
      error: new DOMException('private-provider-detail', 'TimeoutError'),
      expected: { error_name: 'TimeoutError', provider_code: null, http_status: null, category: 'timeout' },
    },
  ])('$label 只留下安全診斷，不重試或釋放未知費用', async ({ error, expected }) => {
    let generationCalls = 0
    aiRun = async (modelName, input) => {
      if (modelName !== GENERATION_MODEL) return model(modelName, input)
      generationCalls++
      throw error
    }
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'failed' })
    const response = await send('GET', `/api/evidence-jobs/${created.job_id}`)
    expect(response.status).toBe(200)
    const body = (await response.json()) as { status: string; error_code: string; diagnostics: unknown[]; usage: { attempts: number; uncertain: number; reservedMicroUsd: number } }
    expect(body).toMatchObject({ status: 'failed', error_code: 'provider_error', usage: { attempts: 6, uncertain: 3 } })
    for (const section of ['consensus', 'disputes', 'positions']) {
      expect(body.diagnostics).toContainEqual({
        stage: 'provider',
        code: 'provider_error',
        step_key: `generate:${section}`,
        model_selector: GENERATION_MODEL,
        ...expected,
      })
    }
    expect(JSON.stringify(body)).not.toContain('private-provider-detail')
    const stored = local.sqlite.prepare("SELECT payload FROM ct_ai_artifacts WHERE kind = 'diagnostics'").all()
    expect(JSON.stringify(stored)).not.toContain('private-provider-detail')
    const attempts = local.sqlite.prepare("SELECT state, actual_micro_usd, estimate_micro_usd FROM ct_ai_usage WHERE step_key LIKE 'generate:%'").all() as Array<{
      state: string
      actual_micro_usd: number | null
      estimate_micro_usd: number
    }>
    expect(attempts).toHaveLength(3)
    for (const attempt of attempts) expect(attempt).toMatchObject({ state: 'unknown', actual_micro_usd: null })
    expect(body.usage.reservedMicroUsd).toBe(attempts.reduce((sum, attempt) => sum + attempt.estimate_micro_usd, 0))
    expect(generationCalls).toBe(3)
    auth.current = user('other')
    expect((await send('GET', `/api/evidence-jobs/${created.job_id}`)).status).toBe(404)
  })

  it('診斷儲存失敗仍保留 provider_error 與未知費用，不輸出例外內容', async () => {
    const originalSave = Reflect.get(EvidenceStore.prototype, 'saveArtifact') as EvidenceStore['saveArtifact']
    const save = vi.spyOn(EvidenceStore.prototype, 'saveArtifact').mockImplementation(function (this: EvidenceStore, input) {
      if (input.kind === 'diagnostics' && object(input.payload).stage === 'provider') throw new Error('private-storage-detail')
      return originalSave.call(this, input)
    })
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    aiRun = async (modelName, input) => {
      if (modelName !== GENERATION_MODEL) return model(modelName, input)
      throw new Error('private-provider-detail')
    }
    try {
      auth.current = user('owner')
      const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
      expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'failed' })
      const body = await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json()
      expect(body).toMatchObject({ status: 'failed', error_code: 'provider_error', usage: { attempts: 6, uncertain: 3 } })
      expect(JSON.stringify(log.mock.calls)).not.toContain('private-provider-detail')
      expect(JSON.stringify(log.mock.calls)).not.toContain('private-storage-detail')
      expect(JSON.stringify(body)).not.toContain('private-provider-detail')
      expect(JSON.stringify(body)).not.toContain('private-storage-detail')
      expect(local.sqlite.prepare("SELECT COUNT(*) AS n FROM ct_ai_usage WHERE step_key LIKE 'generate:%' AND state = 'unknown' AND actual_micro_usd IS NULL").get()).toMatchObject({ n: 3 })
    } finally {
      save.mockRestore()
      log.mockRestore()
    }
  })

  it('缺失或格式錯誤的 provider 用量保留未知預留，稽核摘要如實標示', async () => {
    aiRun = async (modelName, input) => {
      const response = object(await model(modelName, input))
      if (modelName !== '@cf/cloudflare/clairic') return response
      if (object(input).state === '支持再生能源。') {
        const { usage: _usage, ...withoutUsage } = response
        return withoutUsage
      }
      return { ...response, usage: { input_tokens: 100, output_tokens: 0, passes: 'invalid' } }
    }
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'ai_draft' })
    const audit = (await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json()) as { provenance: { artifacts: ArtifactSummary[] }; usage: { uncertain: number; reservedMicroUsd: number } }
    const clairic = audit.provenance.artifacts.filter(item => item.kind === 'raw' && item.model?.selector === '@cf/cloudflare/clairic')
    expect(clairic.map(item => item.model?.usage_status).sort((a, b) => (a ?? '').localeCompare(b ?? ''))).toEqual(['malformed', 'missing'])
    for (const summary of clairic) {
      expect(summary.attempt).toMatchObject({ state: 'unknown', actual_micro_usd: null })
      expect(summary.attempt!.estimated_micro_usd).toBeGreaterThan(0)
    }
    expect(audit.usage.uncertain).toBe(2)
    expect(audit.usage.reservedMicroUsd).toBeGreaterThan(0)
  })

  it('重放遇到其他模型的舊 raw 不以新單價結算或重送，未知預留維持原值', async () => {
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    const store = new EvidenceStore(local.asD1())
    const job = await store.getJob(created.job_id, 'owner')
    const snapshot = await store.getSnapshot(job!.executionId)
    const attempt = await store.beginAttempt({
      executionId: job!.executionId,
      stepKey: 'generate:consensus',
      estimateMicroUsd: 1000,
      generations: snapshot!.generations,
    })
    if (attempt.outcome !== 'started') throw new Error('failed to seed interrupted attempt')
    const oldRawPayload = {
      selector: '@cf/openai/gpt-oss-120b',
      request: {},
      response: { usage: { input_tokens: 200, output_tokens: 80 } },
      provenance: {},
    }
    const saved = await store.saveArtifact({
      executionId: job!.executionId,
      attemptId: attempt.attemptId,
      kind: 'raw',
      generations: snapshot!.generations,
      payload: oldRawPayload,
    })
    expect(saved.outcome).toBe('saved')
    if (saved.outcome !== 'saved') throw new Error('failed to seed historical raw')
    const originalRaw = local.sqlite.prepare('SELECT payload FROM ct_ai_artifacts WHERE id = ?').get(saved.artifactId)
    const originalReservation = local.sqlite.prepare('SELECT estimate_micro_usd FROM ct_ai_usage WHERE id = ?').get(attempt.attemptId) as { estimate_micro_usd: number }
    expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'partial_draft' })
    expect(local.sqlite.prepare('SELECT state, actual_micro_usd, estimate_micro_usd FROM ct_ai_usage WHERE id = ?').get(attempt.attemptId)).toMatchObject({
      state: 'unknown',
      actual_micro_usd: null,
      estimate_micro_usd: originalReservation.estimate_micro_usd,
    })
    expect(recordedRequests.filter(request => object(request).messages !== undefined).map(request => {
      const payload = generationPayload(GENERATION_MODEL, request)!
      return payload.section ?? payload.operation
    })).toEqual(['disputes', 'positions', 'fill_missing_fields', 'create_introduction'])
    const result = object(await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json())
    expect(object(result.usage)).toMatchObject({ uncertain: 1, reservedMicroUsd: originalReservation.estimate_micro_usd })
    expect(recordedRequests).toHaveLength(7)
    expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'partial_draft' })
    expect(recordedRequests).toHaveLength(7)
    expect(local.sqlite.prepare('SELECT state, actual_micro_usd, estimate_micro_usd FROM ct_ai_usage WHERE id = ?').get(attempt.attemptId)).toMatchObject({
      state: 'unknown',
      actual_micro_usd: null,
      estimate_micro_usd: originalReservation.estimate_micro_usd,
    })
    expect(local.sqlite.prepare('SELECT payload FROM ct_ai_artifacts WHERE id = ?').get(saved.artifactId)).toEqual(originalRaw)
    const old = await store.getArtifact(job!.executionId, saved.artifactId)
    expect(old!.payload).toEqual(oldRawPayload)
  })

  it('登入守門、CSRF、完整流水線、跨帳號快取及私人修訂', async () => {
    const payload = { consent: true, language: 'zh-TW' }
    expect((await send('POST', '/api/issues/7/evidence-jobs', payload)).status).toBe(401)
    auth.current = user('banned', 'user', true)
    expect((await send('POST', '/api/issues/7/evidence-jobs', payload)).status).toBe(403)
    auth.current = user('owner')
    const cross = await app.request(
      'http://localhost/api/issues/7/evidence-jobs',
      { method: 'POST', headers: { Origin: 'https://evil.test', 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'consent=true' },
      env
    )
    expect(cross.status).toBe(403)
    const before = source.sqlite.prepare('SELECT * FROM ct_materials ORDER BY id').all()
    const created = await send('POST', '/api/issues/7/evidence-jobs', payload)
    expect(created.status).toBe(202)
    const createdJson = (await created.json()) as { job_id: string; cache: string }
    expect(createdJson.cache).toBe('miss')
    expect(await runEvidenceWorkflow(env, createdJson.job_id, testStep())).toEqual({ status: 'ai_draft' })
    expect(source.sqlite.prepare('SELECT * FROM ct_materials ORDER BY id').all()).toEqual(before)
    expect(JSON.stringify(recordedRequests)).not.toContain('private-author')
    expect(JSON.stringify(recordedRequests)).not.toContain('private@example.test')
    expect(JSON.stringify(stepOutputs)).not.toContain('支持再生能源')
    expect(recordedRequests).toHaveLength(8)

    const result = await send('GET', `/api/evidence-jobs/${createdJson.job_id}`)
    expect(result.status).toBe(200)
    const draft = (await result.json()) as {
      data: { consensus: { items: Array<{ description: string }> } }
      citation_map: unknown[]
      diagnostics: { comparisons: { diagnostics: { direct_judgments: number } } }
      usage: { attempts: number }
    }
    expect(draft.data.consensus.items).toHaveLength(1)
    expect(draft.diagnostics.comparisons.diagnostics.direct_judgments).toBe(1)
    expect(draft.usage.attempts).toBe(8)
    const original = JSON.stringify(draft.data)
    const changed = structuredClone(draft.data)
    changed.consensus.items[0].description = '人工修改。'
    const revision = await send('POST', `/api/evidence-jobs/${createdJson.job_id}/revisions`, { parent_revision_id: 'ai', data: changed })
    expect(revision.status).toBe(201)
    expect(await revision.json()).toMatchObject({ verification: 'human_unverified' })
    expect((await send('POST', `/api/evidence-jobs/${createdJson.job_id}/revisions`, { parent_revision_id: 'ai', data: changed })).status).toBe(409)
    const history = (await (await send('GET', `/api/evidence-jobs/${createdJson.job_id}/revisions`)).json()) as {
      ai_base: { data: unknown }
      revisions: Array<{ verification: string; diff: unknown[] }>
    }
    expect(JSON.stringify(history.ai_base.data)).toBe(original)
    expect(history.revisions[0].verification).toBe('human_unverified')
    expect(history.revisions[0].diff).toContainEqual({ path: '/consensus/items/0/description', before: '材料呈現的主張。', after: '人工修改。' })

    auth.current = user('other')
    expect((await send('GET', `/api/evidence-jobs/${createdJson.job_id}`)).status).toBe(404)
    const cached = await send('POST', '/api/issues/7/evidence-jobs', payload)
    expect(cached.status).toBe(200)
    const otherJob = (await cached.json()) as { job_id: string; cache: string }
    expect(otherJob).toMatchObject({ cache: 'hit' })
    expect(otherJob.job_id).not.toBe(createdJson.job_id)
    const otherHistory = (await (await send('GET', `/api/evidence-jobs/${otherJob.job_id}/revisions`)).json()) as { revisions: unknown[] }
    expect(otherHistory.revisions).toEqual([])
    expect(local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_usage').get()).toMatchObject({ n: 8 })
    auth.current = user('admin', 'admin')
    expect((await send('GET', `/api/evidence-jobs/${createdJson.job_id}`)).status).toBe(200)
    expect((await send('POST', `/api/evidence-jobs/${createdJson.job_id}/revisions`, { parent_revision_id: 'ai', data: changed })).status).toBe(404)
  })

  it.each(['compare-0', 'generate-consensus', 'validate-generation-consensus'])('%s 的工件已保存但 checkpoint 未提交，重放只完成剩餘分項而不重付', async pausedStep => {
    let release!: () => void
    let reached!: () => void
    const waiting = new Promise<void>(resolve => {
      release = resolve
    })
    const paused = new Promise<void>(resolve => {
      reached = resolve
    })
    const stalledStep = {
      async do(name: string, _config: unknown, callback: () => Promise<unknown>) {
        const result = await callback()
        if (name === pausedStep) {
          reached()
          await waiting
        }
        return result
      },
    } as unknown as WorkflowStep
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    const interrupted = runEvidenceWorkflow(env, created.job_id, stalledStep)
    await paused
    const store = new EvidenceStore(local.asD1())
    const job = await store.getJob(created.job_id, 'owner')
    expect(job?.status).toBe(pausedStep === 'compare-0' ? 'comparing' : 'generating')
    const oldRaw = await store.listArtifacts(job!.executionId, 'raw')
    const beforeCount = pausedStep === 'compare-0' ? 3 : 4
    expect(oldRaw).toHaveLength(beforeCount)
    expect(recordedRequests).toHaveLength(beforeCount)
    expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'ai_draft' })
    const afterRaw = await store.listArtifacts(job!.executionId, 'raw')
    expect(afterRaw).toHaveLength(8)
    expect(afterRaw.slice(0, beforeCount).map(item => item.id)).toEqual(oldRaw.map(item => item.id))
    expect(recordedRequests).toHaveLength(8)
    release()
    await interrupted
    expect((await store.getJob(created.job_id, 'owner'))?.status).toBe('ai_draft')
  })
  it.each([
    { label: '爭點完成診斷 step 逾時耗盡', stepName: 'finish-generation-disputes', fault: 'timeout' },
    { label: '立場前查核 step 逾時耗盡', stepName: 'prepare-generation-positions', fault: 'timeout' },
    { label: '爭點完成診斷儲存重試耗盡', stepName: 'finish-generation-disputes', fault: 'storage' },
    { label: '爭點完成診斷收到無效儲存操作', stepName: 'finish-generation-disputes', fault: 'invalid_input' },
  ] as const)('$label 時失敗，不啟動立場且保留已驗證工件與已結算費用', async ({ stepName, fault }) => {
    let validated = false
    let injections = 0
    const originalSave = Reflect.get(EvidenceStore.prototype, 'saveArtifact') as EvidenceStore['saveArtifact']
    const save = vi.spyOn(EvidenceStore.prototype, 'saveArtifact').mockImplementation(function (this: EvidenceStore, input) {
      if (fault !== 'timeout' && input.kind === 'diagnostics') {
        const event = object(input.payload)
        if (event.stage === 'generation' && event.phase === 'finished' && object(event.outcome).section === 'disputes') {
          injections++
          throw new EvidenceStoreError(fault === 'storage' ? 'storage_error' : 'invalid_input')
        }
      }
      return originalSave.call(this, input)
    })
    const failingStep = retryingStep(async (name, _attempt, callback) => {
      if (name === stepName && fault === 'timeout') {
        injections++
        throw new Error('simulated_step_timeout')
      }
      const result = await callback()
      if (name === 'validate-generation-disputes') validated = true
      return result
    })
    try {
      auth.current = user('owner')
      const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
      expect(await runEvidenceWorkflow(env, created.job_id, failingStep.step)).toEqual({ status: 'failed' })
      expect(validated).toBe(true)
      expect(injections).toBe(fault === 'invalid_input' ? 1 : 4)
      expect(failingStep.attempts.get(stepName)).toBe(fault === 'invalid_input' ? 1 : 4)
      expect(failingStep.configs.get(stepName)).toMatchObject({ retries: { limit: 3, delay: '1 second', backoff: 'exponential' }, timeout: '30 seconds' })
      for (const [name, config] of failingStep.configs) {
        if (/^(extract|compare|generate)-/.test(name)) expect(config).toMatchObject({ retries: { limit: 0 }, timeout: '10 minutes' })
      }
      const attempts = local.sqlite.prepare('SELECT id, step_key, state, actual_micro_usd FROM ct_ai_usage ORDER BY step_key').all() as Array<{
        id: string
        step_key: string
        state: string
        actual_micro_usd: number | null
      }>
      expect(attempts.map(item => item.step_key)).toEqual(['compare:0', 'extract:2', 'extract:4', 'generate:consensus', 'generate:disputes'])
      for (const attempt of attempts) {
        expect(attempt.state).toBe('settled')
        expect(attempt.actual_micro_usd).not.toBeNull()
      }
      const actual = attempts.reduce((sum, item) => sum + item.actual_micro_usd!, 0)
      const store = new EvidenceStore(local.asD1())
      const job = await store.getJob(created.job_id, 'owner')
      const raw = await store.listArtifacts(job!.executionId, 'raw')
      const sections = (await store.listArtifacts(job!.executionId, 'generation')).filter(item => object(item.payload).stage === 'generation_section')
      expect(raw).toHaveLength(5)
      expect(new Set(sections.map(item => object(object(item.payload).result).section))).toEqual(new Set(['consensus', 'disputes']))
      for (const section of sections) {
        const payload = object(section.payload)
        const name = String(object(payload.result).section)
        const linkedRaw = raw.find(item => item.id === payload.raw_artifact_id)
        expect(linkedRaw?.attemptId).toBe(attempts.find(item => item.step_key === `generate:${name}`)?.id)
        expect(linkedRaw).toBeDefined()
      }
      const response = await send('GET', `/api/evidence-jobs/${created.job_id}`)
      expect(response.status).toBe(200)
      const body = object(await response.json())
      expect(body).toMatchObject({
        status: 'failed',
        error_code: 'internal_error',
        usage: { attempts: 5, actualMicroUsd: actual, reservedMicroUsd: 0, uncertain: 0 },
        generation_progress: { current_section: null, sections: { positions: { status: 'not_started' } } },
      })
      expect(body.data).toBeUndefined()
      const summaries = object(body.provenance).artifacts as ArtifactSummary[]
      for (const item of [...raw, ...sections]) expect(summaries.some(summary => summary.id === item.id)).toBe(true)
      expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'failed' })
      expect(recordedRequests).toHaveLength(5)
    } finally {
      save.mockRestore()
    }
  })

  it.each([
    { label: '寫入前的暫時儲存故障', lostAfterWrite: false },
    { label: '診斷已寫入但回應遺失', lostAfterWrite: true },
  ])('$label 可由銜接 step 重試恢復，不重付或重複完成事件', async ({ lostAfterWrite }) => {
    const originalSave = Reflect.get(EvidenceStore.prototype, 'saveArtifact') as EvidenceStore['saveArtifact']
    let injected = false
    let targetSaveCalls = 0
    const save = vi.spyOn(EvidenceStore.prototype, 'saveArtifact').mockImplementation(async function (this: EvidenceStore, input) {
      if (input.kind === 'diagnostics') {
        const event = object(input.payload)
        if (event.stage === 'generation' && event.phase === 'finished' && object(event.outcome).section === 'disputes') {
          targetSaveCalls++
          if (!injected) {
            injected = true
            if (lostAfterWrite) await originalSave.call(this, input)
            throw new Error('synthetic-private-detail')
          }
        }
      }
      return originalSave.call(this, input)
    })
    const workflow = retryingStep()
    try {
      auth.current = user('owner')
      const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
      expect(await runEvidenceWorkflow(env, created.job_id, workflow.step)).toEqual({ status: 'ai_draft' })
      expect(injected).toBe(true)
      expect(targetSaveCalls).toBe(lostAfterWrite ? 1 : 2)
      expect(workflow.attempts.get('finish-generation-disputes')).toBe(2)
      const observedFailures = workflow.failures.get('finish-generation-disputes')
      expect(observedFailures).toHaveLength(1)
      const observedError = observedFailures![0]
      expect(observedError).toBeInstanceOf(EvidenceStoreError)
      expect(observedError).toMatchObject({ code: 'storage_error', message: 'storage_error' })
      expect(object(observedError)).not.toHaveProperty('cause')
      expect(String(observedError)).not.toContain('synthetic-private-detail')
      expect(JSON.stringify(observedError)).not.toContain('synthetic-private-detail')
      for (const name of ['load-generation-state', 'prepare-generation-disputes', 'finish-generation-disputes']) {
        expect(workflow.configs.get(name)).toMatchObject({ retries: { limit: 3, delay: '1 second', backoff: 'exponential' }, timeout: '30 seconds' })
      }
      for (const [name, config] of workflow.configs) {
        if (/^(extract|compare|generate)-/.test(name)) expect(config).toMatchObject({ retries: { limit: 0 }, timeout: '10 minutes' })
      }
      const store = new EvidenceStore(local.asD1())
      const job = await store.getJob(created.job_id, 'owner')
      const raw = await store.listArtifacts(job!.executionId, 'raw')
      const sections = (await store.listArtifacts(job!.executionId, 'generation')).filter(item => object(item.payload).stage === 'generation_section')
      const events = (await store.listArtifacts(job!.executionId, 'diagnostics')).map(item => object(item.payload))
      expect(raw).toHaveLength(8)
      expect(sections).toHaveLength(3)
      for (const section of ['consensus', 'disputes', 'positions']) {
        expect(events.filter(event => event.stage === 'generation' && event.phase === 'finished' && object(event.outcome).section === section)).toHaveLength(1)
      }
      const usage = local.sqlite.prepare('SELECT step_key, state, actual_micro_usd FROM ct_ai_usage ORDER BY step_key').all() as Array<{
        step_key: string
        state: string
        actual_micro_usd: number | null
      }>
      expect(usage).toHaveLength(8)
      for (const attempt of usage) {
        expect(attempt.state).toBe('settled')
        expect(attempt.actual_micro_usd).not.toBeNull()
      }
      const actual = usage.reduce((sum, item) => sum + item.actual_micro_usd!, 0)
      expect(await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json()).toMatchObject({
        status: 'ai_draft',
        usage: { attempts: 8, actualMicroUsd: actual, reservedMicroUsd: 0, uncertain: 0 },
      })
      expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'ai_draft' })
      expect(recordedRequests).toHaveLength(8)
    } finally {
      save.mockRestore()
    }
  })

  it('爭點完成事件已保存但 finish checkpoint 遺失，重放不重付或重複事件', async () => {
    const { promise: waiting, resolve: release } = Promise.withResolvers<void>()
    const { promise: paused, resolve: reached } = Promise.withResolvers<void>()
    const checkpoints = new Map<string, unknown>()
    let finishRuns = 0
    const replayableStep = {
      async do(name: string, _config: unknown, callback: () => Promise<unknown>) {
        if (checkpoints.has(name)) return checkpoints.get(name)
        const result = await callback()
        if (name === 'finish-generation-disputes' && ++finishRuns === 1) {
          reached()
          await waiting
        }
        checkpoints.set(name, result)
        return result
      },
    } as unknown as WorkflowStep
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    const interrupted = runEvidenceWorkflow(env, created.job_id, replayableStep)
    await paused
    try {
      const store = new EvidenceStore(local.asD1())
      const job = await store.getJob(created.job_id, 'owner')
      const beforeRaw = await store.listArtifacts(job!.executionId, 'raw')
      const beforeSections = (await store.listArtifacts(job!.executionId, 'generation')).filter(item => object(item.payload).stage === 'generation_section')
      const beforeUsage = local.sqlite.prepare("SELECT id, step_key, state, actual_micro_usd FROM ct_ai_usage WHERE step_key IN ('generate:consensus', 'generate:disputes') ORDER BY step_key").all()
      expect(beforeRaw).toHaveLength(5)
      expect(beforeSections).toHaveLength(2)
      expect(await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json()).toMatchObject({
        status: 'generating',
        generation_progress: { sections: { consensus: { status: 'completed' }, disputes: { status: 'completed' } } },
      })
      expect(await runEvidenceWorkflow(env, created.job_id, replayableStep)).toEqual({ status: 'ai_draft' })
      expect(finishRuns).toBe(2)
      const afterRaw = await store.listArtifacts(job!.executionId, 'raw')
      const afterSections = (await store.listArtifacts(job!.executionId, 'generation')).filter(item => object(item.payload).stage === 'generation_section')
      expect(afterRaw).toHaveLength(8)
      expect(afterRaw.slice(0, beforeRaw.length)).toEqual(beforeRaw)
      expect(afterSections.slice(0, beforeSections.length)).toEqual(beforeSections)
      expect(local.sqlite.prepare("SELECT id, step_key, state, actual_micro_usd FROM ct_ai_usage WHERE step_key IN ('generate:consensus', 'generate:disputes') ORDER BY step_key").all()).toEqual(
        beforeUsage
      )
      const events = (await store.listArtifacts(job!.executionId, 'diagnostics')).map(item => object(item.payload))
      for (const section of ['consensus', 'disputes']) {
        expect(events.filter(event => event.stage === 'generation' && event.phase === 'finished' && object(event.outcome).section === section)).toHaveLength(1)
      }
      expect(recordedRequests).toHaveLength(8)
      expect(await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json()).toMatchObject({ status: 'ai_draft', usage: { attempts: 8, uncertain: 0 } })
    } finally {
      release()
      await interrupted
    }
  })

  it.each(['withdrawn', 'erased', 'suspended'] as const)('爭點驗證後遇 %s 防線即停止，不重試或啟動後續分項', async disposition => {
    const revokeAfterValidation = retryingStep(async (name, _attempt, callback) => {
      const result = await callback()
      if (name === 'validate-generation-disputes') {
        if (disposition === 'withdrawn') source.sqlite.prepare('UPDATE ct_materials SET abuse_flagged = 3 WHERE id = 2').run()
        else if (disposition === 'erased') await new EvidenceStore(local.asD1()).eraseSource({ namespace: SOURCE_NAMESPACE, kind: 'material', id: 2, reason: 'request' })
        else
          env.DB_AUTH = {
            prepare() {
              return {
                bind() {
                  return {
                    async first() {
                      return null
                    },
                  }
                },
              }
            },
          } as unknown as D1Database
      }
      return result
    })
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(env, created.job_id, revokeAfterValidation.step)).toEqual({ status: 'failed' })
    expect(revokeAfterValidation.configs.get('finish-generation-disputes')).toMatchObject({ retries: { limit: 3 }, timeout: '30 seconds' })
    expect(revokeAfterValidation.attempts.get('finish-generation-disputes')).toBe(1)
    expect(revokeAfterValidation.attempts.has('prepare-generation-positions')).toBe(false)
    const body = object(await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json())
    const expectedStatus = disposition === 'suspended' ? 'failed' : disposition
    expect(body).toMatchObject({ status: expectedStatus, usage: { attempts: 5, uncertain: 0 } })
    if (disposition === 'suspended') expect(body).toMatchObject({ error_code: 'account_suspended' })
    else for (const field of ['data', 'sources', 'evidence', 'generation_artifact', 'provenance', 'diagnostics']) expect(body).not.toHaveProperty(field)
    expect(body).not.toHaveProperty('data')
    expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: expectedStatus })
    expect(local.sqlite.prepare("SELECT step_key, state FROM ct_ai_usage WHERE step_key LIKE 'generate:%' ORDER BY step_key").all()).toEqual([
      { step_key: 'generate:consensus', state: 'settled' },
      { step_key: 'generate:disputes', state: 'settled' },
    ])
    if (disposition === 'erased') expect(local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_artifacts WHERE payload IS NOT NULL').get()).toMatchObject({ n: 0 })
    expect(recordedRequests).toHaveLength(5)
  })

  it('回應未保存的在途付費重放標不確定，絕不再次呼叫', async () => {
    let release!: () => void
    let started!: () => void
    const waiting = new Promise<void>(resolve => {
      release = resolve
    })
    const called = new Promise<void>(resolve => {
      started = resolve
    })
    let calls = 0
    aiRun = async (modelName, input) => {
      calls++
      // 第一份沒有可抽取主張；第二份在途遺失時，整個工作仍無可交付證據。
      if (calls === 1) {
        const response = object(await model(modelName, input))
        return { ...response, answers: { claims: { type: 'list', value: [], spans: [] } } }
      }
      started()
      await waiting
      return model(modelName, input)
    }
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true, material_ids: [2, 4] })).json()) as { job_id: string }
    const interrupted = runEvidenceWorkflow(env, created.job_id, testStep())
    await called
    expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'failed' })
    const store = new EvidenceStore(local.asD1())
    const uncertain = await store.getJob(created.job_id, 'owner')
    expect(uncertain).toMatchObject({ status: 'failed', errorCode: 'provider_uncertain', usage: { uncertain: 1 } })
    expect(uncertain!.usage.reservedMicroUsd).toBeGreaterThan(0)
    expect(calls).toBe(2)
    const savedRaw = await store.listArtifacts(uncertain!.executionId, 'raw')
    release()
    await interrupted
    expect(calls).toBe(2)
    expect(await store.listArtifacts(uncertain!.executionId, 'raw')).toEqual(savedRaw)
  })

  it('模型已啟動後本機清除，延遲回應不能回到任何工件或 checkpoint', async () => {
    let release!: () => void
    let started!: () => void
    const waiting = new Promise<void>(resolve => {
      release = resolve
    })
    const called = new Promise<void>(resolve => {
      started = resolve
    })
    aiRun = async (modelName, input) => {
      started()
      await waiting
      return model(modelName, input)
    }
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    const running = runEvidenceWorkflow(env, created.job_id, testStep())
    await called
    expect((await send('POST', '/api/evidence-maintenance/erase', { kind: 'material', id: 2 })).status).toBe(403)
    auth.current = user('admin', 'admin')
    expect((await send('POST', '/api/evidence-maintenance/erase', { kind: 'material', id: 2 })).status).toBe(200)
    auth.current = user('owner')
    release()
    await running
    const job = (await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json()) as { status: string }
    expect(job.status).toBe('erased')
    expect(local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_artifacts WHERE payload IS NOT NULL').get()).toMatchObject({ n: 0 })
    expect(local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_sources WHERE payload IS NOT NULL').get()).toMatchObject({ n: 0 })
    expect(local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_revisions WHERE payload IS NOT NULL OR diff IS NOT NULL').get()).toMatchObject({ n: 0 })
    expect(JSON.stringify(stepOutputs)).not.toContain('支持再生能源')
    expect(local.sqlite.prepare('SELECT state FROM ct_ai_usage').get()).toMatchObject({ state: 'settled' })
  })

  it('爭點 provider 失敗保留其他兩段，失敗空段不冒充 no_findings', async () => {
    aiRun = async (modelName, input) => {
      if (generationPayload(modelName, input)?.section === 'disputes') throw new Error('private-provider-failure')
      return model(modelName, input)
    }
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'partial_draft' })
    const detail = (await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json()) as DraftResponse
    expect(detail).toMatchObject({
      status: 'partial_draft',
      usage: { attempts: 8, uncertain: 1 },
      data: { disputes: { Overview: statusOverview('disputes', 'failed', 'zh-TW'), items: [] } },
      diagnostics: {
        partial: true,
        generation: {
          sections: {
            consensus: { status: 'completed' },
            disputes: { status: 'failed', reason: 'provider_error' },
            positions: { status: 'completed' },
          },
        },
      },
    })
    expect(detail.diagnostics.generation).toMatchObject({
      completion: { status: 'completed', targets: ['/consensus/Overview', '/positions/items/0/name', '/positions/items/0/Core_concern'] },
      status_overviews: [{ section: 'disputes', pointer: '/disputes/Overview', kind: 'status', status: 'failed', origin: 'program' }],
    })
    expect(detail.citation_map.some((entry: { pointer: string }) => entry.pointer === '/disputes/Overview')).toBe(false)
    expect(local.sqlite.prepare("SELECT COUNT(*) AS n FROM ct_ai_usage WHERE step_key = 'complete:draft'").get()).toMatchObject({ n: 1 })
    const requestsBefore = recordedRequests.length
    expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'partial_draft' })
    expect(recordedRequests).toHaveLength(requestsBefore)
    expect(await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()).toMatchObject({ cache: 'hit', status: 'partial_draft' })
  })

  it('共識來源只在標題引用仍拒收，其他分項可交付且不自動修復或重打', async () => {
    aiRun = async (modelName, input) => {
      const response = await model(modelName, input)
      if (generationPayload(modelName, input)?.section === 'disputes') {
        responseMessage(response).content = JSON.stringify({ Overview: null, items: [] })
      }
      if (generationPayload(modelName, input)?.section !== 'consensus') return response
      const message = responseMessage(response)
      const data = JSON.parse(String(message.content))
      data.items[0].description[0].evidence_ids = [data.items[0].Title[0].evidence_ids[0]]
      message.content = JSON.stringify(data)
      return response
    }
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'partial_draft' })
    const detail = (await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json()) as DraftResponse
    expect(detail).toMatchObject({
      status: 'partial_draft',
      data: { consensus: { Overview: statusOverview('consensus', 'failed', 'zh-TW'), items: [] } },
      diagnostics: {
        generation: {
          sections: {
            consensus: { status: 'failed', reason: 'invalid_generation', validation_code: 'generation_insufficient_group_citations' },
            disputes: { status: 'no_findings' },
            positions: { status: 'completed' },
          },
        },
      },
    })
    const guide = String(object(detail.data).manual_review_guide)
    expect(guide).toContain('/consensus')
    expect(guide).toContain('generation_insufficient_group_citations')
    const emptyRow = guide.split('\n').find(line => line.startsWith('- `/disputes`:'))
    expect(emptyRow).toBeDefined()
    expect(emptyRow).not.toMatch(/reason=|validation_code=/)
    expect(guide).not.toContain('/introduction')
    const requestsBefore = recordedRequests.length
    expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'partial_draft' })
    expect(recordedRequests).toHaveLength(requestsBefore)
    expect(local.sqlite.prepare("SELECT COUNT(*) AS n FROM ct_ai_usage WHERE step_key = 'complete:draft'").get()).toMatchObject({ n: 1 })
  })

  it.each(['zh-TW', 'en', 'ja', 'de', 'fr'] as const)('三段皆無內容以 %s 狀態文字呈現為 partial，不呼叫補完或建立引用', async language => {
    aiRun = async (modelName, input) => {
      const response = await model(modelName, input)
      const body = generationPayload(modelName, input)
      if (!body || body.operation) return response
      const data =
        body.section === 'consensus'
          ? {
              Overview: null,
              items: [],
              rejected_candidates: (object(body.comparison).consensus_groups as Array<{ candidate_id: string }>).map(group => ({ candidate_id: group.candidate_id, reason: 'no_shared_proposition' })),
            }
          : body.section === 'positions'
            ? { Overview: null, items: [], exclusions: (body.evidence as Array<{ id: string }>).map(item => ({ evidence_id: item.id, reason: 'insufficient_attribution' })) }
            : { Overview: null, items: [] }
      responseMessage(response).content = JSON.stringify(data)
      return response
    }
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true, language })).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'partial_draft' })
    const detail = (await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json()) as DraftResponse
    expect(detail).toMatchObject({
      status: 'partial_draft',
      data: {
        consensus: { Overview: statusOverview('consensus', 'no_findings', language), items: [] },
        disputes: { Overview: statusOverview('disputes', 'no_findings', language), items: [] },
        positions: { Overview: statusOverview('positions', 'no_findings', language), items: [] },
      },
      diagnostics: {
        partial: true,
        generation: {
          sections: {
            consensus: { status: 'no_findings' },
            disputes: { status: 'no_findings' },
            positions: { status: 'no_findings' },
          },
        },
      },
    })
    expect(detail.citation_map).toEqual([])
    expect(detail).toMatchObject({ error_code: null, usage: { attempts: 7, uncertain: 0 } })
    expect(detail.diagnostics.generation).toMatchObject({ introduction: { status: 'completed', reason: null, validation_code: null } })
    const sections = object(object(detail.diagnostics).generation).sections
    for (const section of Object.values(object(sections))) {
      expect(section).toMatchObject({ status: 'no_findings', reason: null, validation_code: null })
    }
    const guide = String(object(detail.data).manual_review_guide)
    for (const section of ['consensus', 'disputes', 'positions']) {
      expect(guide.split('\n').some(line => line.startsWith(`- \`/${section}\`:`))).toBe(true)
    }
    expect(guide).not.toMatch(/reason=|validation_code=/)
    expect(detail.diagnostics.generation.completion).toMatchObject({ status: 'not_needed', targets: [] })
    expect(recordedRequests).toHaveLength(7)
  })

  it('第一段後預算耗盡，保留有效分項但不交付缺少共識摘要的草稿', async () => {
    const budgetStep = {
      async do(name: string, _config: unknown, callback: () => Promise<unknown>) {
        const result = await callback()
        if (name === 'validate-generation-consensus') {
          const others = local.sqlite.prepare("SELECT SUM(actual_micro_usd) AS n FROM ct_ai_usage WHERE step_key <> 'extract:2'").get() as { n: number }
          local.sqlite.prepare("UPDATE ct_ai_usage SET actual_micro_usd = ? WHERE step_key = 'extract:2'").run(5_000_000 - others.n)
        }
        return result
      },
    } as unknown as WorkflowStep
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(env, created.job_id, budgetStep)).toEqual({ status: 'failed' })
    const detail = object(await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json())
    expect(detail).toMatchObject({
      status: 'failed',
      error_code: 'budget_exhausted',
      usage: { attempts: 4, actualMicroUsd: 5_000_000 },
      generation_progress: {
        completion: { status: 'failed', reason: 'budget_exhausted' },
        sections: {
          consensus: { status: 'completed' },
          disputes: { status: 'not_started', reason: 'budget_exhausted' },
          positions: { status: 'not_started', reason: 'budget_exhausted' },
        },
      },
    })
    expect(detail.data).toBeUndefined()
    expect(detail.citation_map).toBeUndefined()
    const store = new EvidenceStore(local.asD1())
    const job = await store.getJob(created.job_id, 'owner')
    if (!job) throw new TypeError('job missing')
    const artifacts = await store.listArtifacts(job.executionId, 'generation')
    expect(artifacts.filter(item => object(item.payload).stage === 'generation_section')).toHaveLength(1)
    expect(local.sqlite.prepare("SELECT COUNT(*) AS n FROM ct_ai_usage WHERE step_key = 'complete:draft'").get()).toMatchObject({ n: 0 })
    expect(local.sqlite.prepare("SELECT step_key FROM ct_ai_usage WHERE step_key LIKE 'generate:%'").all()).toEqual([{ step_key: 'generate:consensus' }])
    expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'failed' })
    expect(recordedRequests).toHaveLength(4)
  })

  it('輪詢顯示目前專項，未完成段不冒充 no_findings', async () => {
    const { promise: waiting, resolve: release } = Promise.withResolvers<void>()
    const { promise: called, resolve: started } = Promise.withResolvers<void>()
    aiRun = async (modelName, input) => {
      if (generationPayload(modelName, input)?.section === 'disputes') {
        started()
        await waiting
      }
      return model(modelName, input)
    }
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    const running = runEvidenceWorkflow(env, created.job_id, testStep())
    await called
    try {
      const detail = await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json()
      expect(detail).toMatchObject({
        status: 'generating',
        generation_progress: {
          current_section: 'disputes',
          sections: {
            consensus: { status: 'completed' },
            disputes: { status: 'running' },
            positions: { status: 'pending' },
          },
        },
      })
    } finally {
      release()
      await running
    }
  })

  it('已保存共識後來源清除，後段回應與成功分項均不可復活', async () => {
    let generationCalls = 0
    aiRun = async (modelName, input) => {
      if (modelName === GENERATION_MODEL) {
        generationCalls++
        if (generationPayload(modelName, input)?.section === 'disputes') {
          await new EvidenceStore(local.asD1()).eraseSource({ namespace: SOURCE_NAMESPACE, kind: 'material', id: 2, reason: 'request' })
        }
      }
      return model(modelName, input)
    }
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'failed' })
    expect(await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json()).toMatchObject({ status: 'erased' })
    expect(generationCalls).toBe(2)
    expect(local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_artifacts WHERE payload IS NOT NULL').get()).toMatchObject({ n: 0 })
    expect(local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_sources WHERE payload IS NOT NULL').get()).toMatchObject({ n: 0 })
    expect(JSON.stringify(stepOutputs)).not.toContain('支持再生能源')
  })

  it('第一段完成後申請者被停權，不再啟動其他段或交付有效草稿', async () => {
    const suspendStep = {
      async do(name: string, _config: unknown, callback: () => Promise<unknown>) {
        const result = await callback()
        if (name === 'validate-generation-consensus') {
          env.DB_AUTH = {
            prepare() {
              return {
                bind() {
                  return {
                    async first() {
                      return null
                    },
                  }
                },
              }
            },
          } as unknown as D1Database
        }
        return result
      },
    } as unknown as WorkflowStep
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(env, created.job_id, suspendStep)).toEqual({ status: 'failed' })
    const detail = object(await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json())
    expect(detail).toMatchObject({ status: 'failed', error_code: 'account_suspended', usage: { attempts: 4 } })
    expect(detail.data).toBeUndefined()
  })

  it('單素材 provider 失敗可產生明示 partial，未知成本不退款', async () => {
    aiRun = async (modelName, input) => {
      if (modelName === '@cf/cloudflare/clairic' && object(input).state === '支持再生能源。') throw new Error('provider interruption')
      return model(modelName, input)
    }
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'partial_draft' })
    const result = (await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json()) as {
      status: string
      diagnostics: { partial: boolean }
      usage: { uncertain: number; reservedMicroUsd: number }
    }
    expect(result.status).toBe('partial_draft')
    expect(result.diagnostics.partial).toBe(true)
    const guide = object(object(result).data).manual_review_guide
    expect(guide).toEqual(expect.any(String))
    expect(String(guide)).toContain('material_id=2')
    expect(String(guide)).toContain('provider_error')
    expect(result.usage.uncertain).toBe(1)
    expect(result.usage.reservedMicroUsd).toBeGreaterThan(0)
  })

  it('只補缺值一次，保留原文、順序與引文，額外嘗試仍屬同一工作', async () => {
    let nativeResponse: unknown
    aiRun = async (modelName, input) => {
      const response = await model(modelName, input)
      if (generationPayload(modelName, input)?.operation === 'fill_missing_fields') nativeResponse = structuredClone(response)
      return response
    }
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    const workflow = retryingStep()
    expect(await runEvidenceWorkflow(env, created.job_id, workflow.step)).toEqual({ status: 'ai_draft' })
    expect(workflow.configs.get('complete-draft')).toMatchObject({ retries: { limit: 0 }, timeout: '10 minutes' })
    expect(workflow.attempts.get('complete-draft')).toBe(1)
    for (const name of ['plan-generation', 'validate-generation-disputes', 'assemble-generation']) {
      expect(workflow.configs.get(name)).toMatchObject({ retries: { limit: 0 }, timeout: '30 seconds' })
    }
    const store = new EvidenceStore(local.asD1())
    const job = await store.getJob(created.job_id, 'owner')
    const artifacts = await store.listArtifacts(job!.executionId, 'generation')
    const planned = artifacts.find(item => object(item.payload).stage === 'completion_plan')!
    const plan = object(planned.payload).plan as {
      base: {
        data: { consensus: { Overview: string | null }; disputes: { Overview: string | null }; positions: { Overview: string | null; items: Array<{ name: string | null; Core_concern: string | null }> } }
        citation_map: Array<{ pointer: string; evidence_ids: string[] }>
      }
      targets: Array<{ pointer: string; evidence_ids: string[] }>
    }
    const detail = (await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json()) as {
      data: typeof plan.base.data
      citation_map: Array<{ pointer: string; evidence_ids: string[] }>
      diagnostics: { generation: { completion: { status: string; targets: string[]; artifact_id: string; raw_artifact_id: string } } }
      provenance: { completion_plan_artifact_id: string; completion_artifact_id: string; completion_raw_artifact_id: string; raw_artifact_ids: string[] }
      generation_progress: { current_section: string | null; completion: { status: string } }
      usage: { attempts: number; uncertain: number }
    }
    const expected = structuredClone(plan.base.data)
    expected.consensus.Overview = '補完欄位。'
    expected.disputes.Overview = '補完欄位。'
    expected.positions.items[0].name = '補完欄位。'
    expected.positions.items[0].Core_concern = '補完欄位。'
    expect(detail.data).toEqual({ ...expected, introduction: '# 議題說明\n\n這是根據議題簡介與已完成分項整理的未驗證說明。' })
    expect(detail.data.positions.Overview).toBe('能源觀點的摘要。')
    expect(detail.citation_map.slice(0, plan.base.citation_map.length)).toEqual(plan.base.citation_map)
    const pointers = ['/consensus/Overview', '/disputes/Overview', '/positions/items/0/name', '/positions/items/0/Core_concern']
    expect(plan.targets.map(target => target.pointer)).toEqual(pointers)
    for (const target of plan.targets) {
      const citations = detail.citation_map.filter(entry => entry.pointer === target.pointer)
      expect(citations.length).toBeGreaterThan(0)
      for (const citation of citations) expect(citation.evidence_ids.every(id => target.evidence_ids.includes(id))).toBe(true)
    }
    const completion = detail.diagnostics.generation.completion
    expect(completion).toMatchObject({ status: 'completed', targets: pointers })
    expect(detail.generation_progress).toMatchObject({ current_section: null, completion: { status: 'completed' } })
    expect(detail.provenance).toMatchObject({
      completion_plan_artifact_id: planned.id,
      completion_artifact_id: completion.artifact_id,
      completion_raw_artifact_id: completion.raw_artifact_id,
    })
    expect(detail.provenance.raw_artifact_ids).toContain(completion.raw_artifact_id)
    const raw = await store.getArtifact(job!.executionId, completion.raw_artifact_id)
    const rawPayload = object(raw!.payload)
    expect(rawPayload.response).toEqual(nativeResponse)
    const request = object(rawPayload.request)
    const requestBody = generationPayload(GENERATION_MODEL, request)!
    const baseEvidence = object(plan.base).evidence
    if (!Array.isArray(baseEvidence)) throw new TypeError('completion evidence missing')
    const canonicalIds = baseEvidence.map(item => String(object(item).id)).sort()
    expect(requestBody).toMatchObject({
      operation: 'fill_missing_fields',
      targets: plan.targets.map(target => ({ ...target, evidence_ids: target.evidence_ids.map(id => `e${canonicalIds.indexOf(id) + 1}`) })),
    })
    expect(JSON.parse(String(responseMessage(rawPayload.response).content))).toMatchObject({ base_hash: requestBody.base_hash })
    expect(JSON.stringify(request)).not.toContain('private-author')
    expect(JSON.stringify(stepOutputs)).not.toContain('補完欄位。')
    expect(JSON.stringify(stepOutputs)).not.toContain('支持再生能源')
    expect(request.max_completion_tokens).toBe(8192)
    const inputBound = new TextEncoder().encode(JSON.stringify(request)).byteLength * 4 + 4096
    const estimate = Math.ceil((inputBound * 10 + Number(request.max_completion_tokens) * 30) / 100)
    expect(local.sqlite.prepare("SELECT state, estimate_micro_usd, actual_micro_usd FROM ct_ai_usage WHERE step_key = 'complete:draft'").get()).toMatchObject({
      state: 'settled',
      estimate_micro_usd: estimate,
      actual_micro_usd: 44,
    })
    expect(detail.usage).toMatchObject({ attempts: 8, uncertain: 0 })
    expect(recordedRequests).toHaveLength(8)
    expect(await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()).toMatchObject({ job_id: created.job_id, cache: 'hit' })
    expect(local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_executions').get()).toMatchObject({ n: 1 })
    expect(local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_jobs').get()).toMatchObject({ n: 1 })
    expect(local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_usage').get()).toMatchObject({ n: 8 })
  })

  it('立場為空仍補完有效共識摘要，空段進度和來源不冒充模型輸出', async () => {
    aiRun = async (modelName, input) => {
      const response = await model(modelName, input)
      const request = generationPayload(modelName, input)
      if (request?.section === 'disputes') {
        responseMessage(response).content = JSON.stringify({ Overview: null, items: [] })
      }
      if (request?.section === 'positions') {
        responseMessage(response).content = JSON.stringify({
          Overview: null,
          items: [],
          exclusions: (request.evidence as Array<{ id: string }>).map(item => ({ evidence_id: item.id, reason: 'insufficient_attribution' })),
        })
      }
      return response
    }
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true, language: 'en' })).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'partial_draft' })
    const detail = (await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json()) as {
      data: { consensus: { Overview: string; items: unknown[] }; disputes: { Overview: string; items: unknown[] }; positions: { Overview: string; items: unknown[] } }
      citation_map: Array<{ pointer: string }>
      diagnostics: { generation: { completion: { status: string; targets: string[]; raw_artifact_id: string }; status_overviews: unknown[] } }
      provenance: { completion_raw_artifact_id: string; raw_artifact_ids: string[] }
      generation_progress: { completion: { status: string } }
    }
    expect(detail.data.disputes).toEqual({ Overview: statusOverview('disputes', 'no_findings', 'en'), items: [] })
    expect(detail.data.positions).toEqual({ Overview: statusOverview('positions', 'no_findings', 'en'), items: [] })
    expect(detail.data.consensus).toEqual({ Overview: '補完欄位。', items: [{ Title: '相容主張。', description: '材料呈現的主張。' }] })
    expect(detail.citation_map.some(entry => entry.pointer === '/disputes/Overview')).toBe(false)
    expect(detail.citation_map.some(entry => entry.pointer.startsWith('/positions/'))).toBe(false)
    expect(detail.diagnostics.generation).toMatchObject({
      completion: { status: 'completed', targets: ['/consensus/Overview'], raw_artifact_id: expect.any(String) },
      status_overviews: [
        { section: 'disputes', pointer: '/disputes/Overview', kind: 'status', status: 'no_findings', origin: 'program' },
        { section: 'positions', pointer: '/positions/Overview', kind: 'status', status: 'no_findings', origin: 'program' },
      ],
    })
    expect(detail.generation_progress.completion.status).toBe('completed')
    expect(detail.provenance.completion_raw_artifact_id).toBe(detail.diagnostics.generation.completion.raw_artifact_id)
    expect(detail.provenance.raw_artifact_ids).toHaveLength(8)
    expect(local.sqlite.prepare("SELECT state, actual_micro_usd FROM ct_ai_usage WHERE step_key = 'complete:draft'").all()).toEqual([{ state: 'settled', actual_micro_usd: 44 }])
    expect(recordedRequests).toHaveLength(8)
  })

  it('有效分項有缺值且其他分項失敗時，補完後仍是標明失敗段的 partial', async () => {
    aiRun = async (modelName, input) => {
      if (generationPayload(modelName, input)?.section === 'disputes') throw new Error('private-provider-detail')
      return model(modelName, input)
    }
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'partial_draft' })
    const detail = (await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json()) as DraftResponse
    expect(detail).toMatchObject({
      status: 'partial_draft',
      usage: { attempts: 8, uncertain: 1 },
      data: {
        consensus: { Overview: '補完欄位。' },
        disputes: { Overview: statusOverview('disputes', 'failed', 'zh-TW'), items: [] },
        positions: { items: [{ name: '補完欄位。', Core_concern: '補完欄位。' }] },
      },
      diagnostics: {
        generation: {
          sections: { disputes: { status: 'failed', reason: 'provider_error' } },
          completion: { status: 'completed', targets: ['/consensus/Overview', '/positions/items/0/name', '/positions/items/0/Core_concern'] },
          status_overviews: [{ section: 'disputes', pointer: '/disputes/Overview', kind: 'status', status: 'failed', origin: 'program' }],
        },
      },
    })
    expect(detail.citation_map.some((entry: { pointer: string }) => entry.pointer === '/disputes/Overview')).toBe(false)
    expect(JSON.stringify(detail)).not.toContain('private-provider-detail')
  })

  it.each(['wrong_base', 'missing', 'duplicate', 'unknown_pointer', 'overwrite', 'wrong_citation', 'unadopted_consensus', 'extra_field', 'invalid_json'] as const)(
    '拒絕補完回應 %s，保留成功分項與原始回應但不交付不完整資料',
    async corruption => {
      if (corruption === 'unadopted_consensus') addThirdMaterial()
      let unadoptedId = ''
      aiRun = async (modelName, input) => {
        const response = await model(modelName, input)
        const request = generationPayload(modelName, input)
        if (corruption === 'unadopted_consensus' && request?.section === 'consensus') {
          if (!Array.isArray(request.evidence)) throw new TypeError('consensus evidence missing')
          const evidence = request.evidence.map(object)
          const excluded = evidence.find(item => item.material_id === 6)?.id
          if (typeof excluded !== 'string') throw new TypeError('unadopted evidence missing')
          unadoptedId = excluded
          const adopted = evidence.filter(item => item.material_id !== 6).map(item => item.id)
          const message = responseMessage(response)
          const data = object(JSON.parse(String(message.content)))
          if (!Array.isArray(data.items)) throw new TypeError('consensus items missing')
          const item = object(data.items[0])
          for (const field of ['Title', 'description']) {
            const sentences = item[field]
            if (!Array.isArray(sentences)) throw new TypeError('consensus sentences missing')
            for (const sentence of sentences) object(sentence).evidence_ids = adopted
          }
          message.content = JSON.stringify(data)
        }
        if (request?.operation !== 'fill_missing_fields') return response
        const message = responseMessage(response)
        const patch = object(JSON.parse(String(message.content)))
        const fills = patch.fills as Array<Record<string, unknown>>
        if (corruption === 'wrong_base') patch.base_hash = 'wrong'
        if (corruption === 'missing') fills.pop()
        if (corruption === 'duplicate') fills.push(structuredClone(fills[0]))
        if (corruption === 'unknown_pointer') fills[0].pointer = '/unknown/Overview'
        if (corruption === 'overwrite') fills[0].pointer = '/positions/Overview'
        if (corruption === 'wrong_citation') object((fills[0].sentences as unknown[])[0]).evidence_ids = ['not-an-evidence-id']
        if (corruption === 'unadopted_consensus') {
          if (!Array.isArray(request.targets)) throw new TypeError('completion targets missing')
          const consensusTarget = request.targets.map(object).find(target => target.pointer === '/consensus/Overview')
          if (!consensusTarget || !Array.isArray(consensusTarget.evidence_ids)) throw new TypeError('consensus target missing')
          expect(consensusTarget.evidence_ids).toHaveLength(2)
          expect(consensusTarget.evidence_ids).not.toContain(unadoptedId)
          const target = fills.find(fill => fill.pointer === '/consensus/Overview')
          if (!target || !Array.isArray(target.sentences)) throw new TypeError('consensus completion missing')
          object(target.sentences[0]).evidence_ids = [unadoptedId]
        }
        if (corruption === 'extra_field') patch.data = { positions: 'not allowed' }
        message.content = corruption === 'invalid_json' ? '{"private_bad_patch"' : JSON.stringify(patch)
        return response
      }
      auth.current = user('owner')
      const summaryBefore = local.sqlite.prepare('SELECT ai_summaries FROM ct_issues WHERE id = 7').get()
      const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
      expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'failed' })
      const detail = object(await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json())
      expect(detail).toMatchObject({
        status: 'failed',
        error_code: 'invalid_generation',
        usage: { attempts: corruption === 'unadopted_consensus' ? 8 : 7, uncertain: 0, reservedMicroUsd: 0 },
        generation_progress: { completion: { status: 'failed', reason: 'invalid_generation' } },
      })
      expect(detail.data).toBeUndefined()
      const events = detail.diagnostics as Array<Record<string, unknown>>
      const finished = events.find(event => event.stage === 'completion' && event.phase === 'finished')!
      const outcome = object(finished.outcome)
      expect(outcome.validation_code).toEqual(expect.stringMatching(/^generation_/))
      if (corruption === 'unadopted_consensus') expect(outcome.validation_code).toBe('generation_cross_candidate_citation')
      expect(outcome.raw_artifact_id).toEqual(expect.any(String))
      expect(JSON.stringify(events)).not.toContain('private_bad_patch')
      const job = await new EvidenceStore(local.asD1()).getJob(created.job_id, 'owner')
      const store = new EvidenceStore(local.asD1())
      expect((await store.listArtifacts(job!.executionId, 'generation')).filter(item => object(item.payload).stage === 'generation_section')).toHaveLength(3)
      expect(await store.getArtifact(job!.executionId, String(outcome.raw_artifact_id))).not.toBeNull()
      expect(local.sqlite.prepare('SELECT ai_summaries FROM ct_issues WHERE id = 7').get()).toEqual(summaryBefore)
      expect(local.sqlite.prepare("SELECT state, actual_micro_usd FROM ct_ai_usage WHERE step_key = 'complete:draft'").all()).toEqual([{ state: 'settled', actual_micro_usd: 44 }])
      expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'failed' })
      expect(recordedRequests).toHaveLength(corruption === 'unadopted_consensus' ? 8 : 7)
    }
  )

  it.each([
    ['name', 'other_group'],
    ['Core_concern', 'other_group'],
    ['Core_concern', 'excluded'],
  ] as const)('補完 %s 不得引用 %s 的有效證據', async (field, violation) => {
    if (violation === 'excluded') addThirdMaterial()
    let excludedEvidenceId = ''
    aiRun = async (modelName, input) => {
      const response = await model(modelName, input)
      const request = generationPayload(modelName, input)
      if (request?.section === 'positions') {
        const evidence = request.evidence as Array<{ id: string; material_id: number }>
        const ids = evidence.map(item => item.id)
        const cite = (text: string, id: string) => [{ text, evidence_ids: [id] }]
        const message = responseMessage(response)
        const data = object(JSON.parse(String(message.content)))
        excludedEvidenceId = violation === 'excluded' ? evidence.find(item => item.material_id === 6)!.id : ''
        const grouped = ids.filter(id => id !== excludedEvidenceId)
        data.Overview = cite('立場摘要。', grouped[0])
        data.items = grouped.map((id, index) => ({
          group_id: `group-${index}`,
          opinions: [{ Title: cite('主張。', id), description: cite('敘述。', id) }],
        }))
        data.exclusions = excludedEvidenceId ? [{ evidence_id: excludedEvidenceId, reason: '無法歸入這些群組' }] : []
        message.content = JSON.stringify(data)
      }
      if (request?.operation === 'fill_missing_fields') {
        const targets = request.targets as Array<{ pointer: string; evidence_ids: string[] }>
        const target = targets.find(item => item.pointer === `/positions/items/0/${field}`)!
        const outside = excludedEvidenceId || targets.find(item => item.pointer === '/positions/items/1/name')!.evidence_ids[0]
        const message = responseMessage(response)
        const patch = object(JSON.parse(String(message.content)))
        const fill = (patch.fills as Array<Record<string, unknown>>).find(item => item.pointer === target.pointer)!
        object((fill.sentences as unknown[])[0]).evidence_ids = [outside]
        message.content = JSON.stringify(patch)
      }
      return response
    }
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'failed' })
    const detail = object(await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json())
    expect(detail).toMatchObject({ status: 'failed', error_code: 'invalid_generation', usage: { attempts: violation === 'excluded' ? 8 : 7 } })
    expect(detail.data).toBeUndefined()
    const events = detail.diagnostics as Array<Record<string, unknown>>
    const finished = events.find(event => event.stage === 'completion' && event.phase === 'finished')!
    expect(object(finished.outcome).validation_code).toBe('generation_cross_candidate_citation')
    expect(recordedRequests).toHaveLength(violation === 'excluded' ? 8 : 7)
  })

  it('補完預算不足即失敗，既有有效分項留存但不交付、不建立新嘗試', async () => {
    aiRun = model
    const budgetStep = {
      async do(name: string, _config: unknown, callback: () => Promise<unknown>) {
        const result = await callback()
        if (name === 'plan-completion') {
          const others = local.sqlite.prepare("SELECT SUM(actual_micro_usd) AS n FROM ct_ai_usage WHERE step_key <> 'extract:2'").get() as { n: number }
          local.sqlite.prepare("UPDATE ct_ai_usage SET actual_micro_usd = ? WHERE step_key = 'extract:2'").run(5_000_000 - others.n)
        }
        return result
      },
    } as unknown as WorkflowStep
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(env, created.job_id, budgetStep)).toEqual({ status: 'failed' })
    const detail = object(await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json())
    expect(detail).toMatchObject({
      status: 'failed',
      error_code: 'budget_exhausted',
      usage: { attempts: 6 },
      generation_progress: {
        completion: { status: 'failed', reason: 'budget_exhausted' },
        sections: { consensus: { status: 'completed' }, disputes: { status: 'completed' }, positions: { status: 'completed' } },
      },
    })
    expect(detail.data).toBeUndefined()
    expect(local.sqlite.prepare("SELECT COUNT(*) AS n FROM ct_ai_usage WHERE step_key = 'complete:draft'").get()).toMatchObject({ n: 0 })
    const store = new EvidenceStore(local.asD1())
    const job = await store.getJob(created.job_id, 'owner')
    expect((await store.listArtifacts(job!.executionId, 'generation')).filter(item => object(item.payload).stage === 'generation_section')).toHaveLength(3)
    expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'failed' })
    expect(recordedRequests).toHaveLength(6)
  })

  it('補完請求超出 context 上限時不付費、不交付缺值結果', async () => {
    aiRun = async (modelName, input) => {
      const response = await model(modelName, input)
      if (generationPayload(modelName, input)?.section === 'consensus') {
        const message = responseMessage(response)
        const data = object(JSON.parse(String(message.content)))
        object((object((data.items as unknown[])[0]).description as unknown[])[0]).text = 'x'.repeat(60_000)
        message.content = JSON.stringify(data)
      }
      return response
    }
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'failed' })
    const detail = object(await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json())
    expect(detail).toMatchObject({ status: 'failed', error_code: 'workflow_limit', usage: { attempts: 6 }, generation_progress: { completion: { status: 'failed', reason: 'workflow_limit' } } })
    expect(detail.data).toBeUndefined()
    expect(recordedRequests).toHaveLength(6)
    expect(local.sqlite.prepare("SELECT COUNT(*) AS n FROM ct_ai_usage WHERE step_key = 'complete:draft'").get()).toMatchObject({ n: 0 })
  })

  it('補完 provider 失敗保留未知成本，不重試、不洩漏例外或假裝完成', async () => {
    let completionCalls = 0
    aiRun = async (modelName, input) => {
      if (generationPayload(modelName, input)?.operation === 'fill_missing_fields') {
        completionCalls++
        throw new Error('private-completion-provider-detail')
      }
      return model(modelName, input)
    }
    auth.current = user('owner')
    const created = await createSummary(0)
    expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'failed' })
    const detail = object(await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json())
    expect(detail).toMatchObject({
      status: 'failed',
      error_code: 'provider_error',
      usage: { attempts: 7, uncertain: 1 },
      generation_progress: { completion: { status: 'failed', reason: 'provider_error' } },
    })
    expect(detail.data).toBeUndefined()
    expect(JSON.stringify(detail)).not.toContain('private-completion-provider-detail')
    expect(await summaryState()).toMatchObject({ has_summary: false, job: { job_id: created.job_id, status: 'failed' }, summary: null })
    expect(local.sqlite.prepare('SELECT ai_summaries FROM ct_issues WHERE id = 7').get()).toEqual({ ai_summaries: '{}' })
    const store = new EvidenceStore(local.asD1())
    const job = await store.getJob(created.job_id, 'owner')
    if (!job) throw new TypeError('job missing')
    const artifacts = await store.listArtifacts(job.executionId, 'generation')
    const planned = artifacts.find(item => object(item.payload).stage === 'completion_plan')
    if (!planned) throw new TypeError('completion plan missing')
    const plan = object(object(planned.payload).plan)
    if (!Array.isArray(plan.targets)) throw new TypeError('completion targets missing')
    expect(plan.targets.map(object).map(target => target.pointer)).toEqual(['/consensus/Overview', '/disputes/Overview', '/positions/items/0/name', '/positions/items/0/Core_concern'])
    expect(object(plan.base).data).toMatchObject({ consensus: { Overview: null }, positions: { items: [{ name: null, Core_concern: null }] } })
    const attempt = local.sqlite.prepare("SELECT state, estimate_micro_usd, actual_micro_usd FROM ct_ai_usage WHERE step_key = 'complete:draft'").get() as {
      state: string
      estimate_micro_usd: number
      actual_micro_usd: number | null
    }
    expect(attempt).toMatchObject({ state: 'unknown', actual_micro_usd: null })
    expect(attempt.estimate_micro_usd).toBeGreaterThan(0)
    expect(object(detail.usage).reservedMicroUsd).toBe(attempt.estimate_micro_usd)
    expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'failed' })
    expect(completionCalls).toBe(1)
  })

  it('補完回應合法但缺用量時僅保留未知費用，不把預留當退款', async () => {
    aiRun = async (modelName, input) => {
      const response = object(await model(modelName, input))
      if (generationPayload(modelName, input)?.operation !== 'fill_missing_fields') return response
      const { usage: _usage, ...withoutUsage } = response
      return withoutUsage
    }
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'ai_draft' })
    const detail = object(await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json())
    expect(detail).toMatchObject({ status: 'ai_draft', usage: { attempts: 8, uncertain: 1 } })
    const attempt = local.sqlite.prepare("SELECT state, estimate_micro_usd, actual_micro_usd FROM ct_ai_usage WHERE step_key = 'complete:draft'").get() as {
      state: string
      estimate_micro_usd: number
      actual_micro_usd: number | null
    }
    expect(attempt).toMatchObject({ state: 'unknown', actual_micro_usd: null })
    expect(object(detail.usage).reservedMicroUsd).toBe(attempt.estimate_micro_usd)
    expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'ai_draft' })
    expect(recordedRequests).toHaveLength(8)
    expect(local.sqlite.prepare("SELECT state, estimate_micro_usd, actual_micro_usd FROM ct_ai_usage WHERE step_key = 'complete:draft'").all()).toEqual([attempt])
  })

  it.each(['plan-completion', 'complete-draft', 'validate-completion', 'prepare-introduction', 'generate-introduction', 'validate-introduction'])('%s 工件已存但 checkpoint 遺失時重放復用，不重付或重做驗證結果', async pausedStep => {
    aiRun = model
    const { promise: waiting, resolve: release } = Promise.withResolvers<void>()
    const { promise: paused, resolve: reached } = Promise.withResolvers<void>()
    const stalled = {
      async do(name: string, _config: unknown, callback: () => Promise<unknown>) {
        const result = await callback()
        if (name === pausedStep) {
          reached()
          await waiting
        }
        return result
      },
    } as unknown as WorkflowStep
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    const interrupted = runEvidenceWorkflow(env, created.job_id, stalled)
    await paused
    const store = new EvidenceStore(local.asD1())
    const job = await store.getJob(created.job_id, 'owner')
    const rawBefore = await store.listArtifacts(job!.executionId, 'raw')
    const resultBefore = (await store.listArtifacts(job!.executionId, 'generation')).filter(item => object(item.payload).stage === 'completion_result')
    expect(rawBefore).toHaveLength(pausedStep === 'plan-completion' ? 6 : ['generate-introduction', 'validate-introduction'].includes(pausedStep) ? 8 : 7)
    expect(resultBefore).toHaveLength(['plan-completion', 'complete-draft'].includes(pausedStep) ? 0 : 1)
    try {
      expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'ai_draft' })
      const rawAfter = await store.listArtifacts(job!.executionId, 'raw')
      expect(rawAfter).toHaveLength(8)
      expect(rawAfter.slice(0, rawBefore.length).map(item => item.id)).toEqual(rawBefore.map(item => item.id))
      const artifacts = await store.listArtifacts(job!.executionId, 'generation')
      expect(artifacts.filter(item => object(item.payload).stage === 'completion_plan')).toHaveLength(1)
      const results = artifacts.filter(item => object(item.payload).stage === 'completion_result')
      expect(results).toHaveLength(1)
      expect(artifacts.filter(item => object(item.payload).stage === 'introduction_result')).toHaveLength(1)
      if (resultBefore.length) expect(results[0].id).toBe(resultBefore[0].id)
      expect(local.sqlite.prepare("SELECT COUNT(*) AS n FROM ct_ai_usage WHERE step_key = 'complete:draft'").get()).toMatchObject({ n: 1 })
      expect(recordedRequests).toHaveLength(8)
    } finally {
      release()
      await interrupted
    }
    expect((await store.getJob(created.job_id, 'owner'))?.status).toBe('ai_draft')
  })

  it('補完進行中 GET 單獨呈現 completion，回應不保存到 checkpoint', async () => {
    const { promise: waiting, resolve: release } = Promise.withResolvers<void>()
    const { promise: called, resolve: started } = Promise.withResolvers<void>()
    aiRun = async (modelName, input) => {
      if (generationPayload(modelName, input)?.operation === 'fill_missing_fields') {
        started()
        await waiting
      }
      return model(modelName, input)
    }
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    const running = runEvidenceWorkflow(env, created.job_id, testStep())
    await called
    try {
      const detail = (await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json()) as { generation_progress: { sections: Record<string, unknown> }; data?: unknown }
      expect(detail).toMatchObject({
        status: 'generating',
        generation_progress: {
          current_section: 'completion',
          completion: { status: 'running' },
          sections: { consensus: { status: 'completed' }, disputes: { status: 'completed' }, positions: { status: 'completed' } },
        },
      })
      expect(Object.keys(detail.generation_progress.sections)).toEqual(['consensus', 'disputes', 'positions'])
      expect(detail.data).toBeUndefined()
    } finally {
      release()
      expect(await running).toEqual({ status: 'ai_draft' })
    }
    expect(JSON.stringify(stepOutputs)).not.toContain('補完欄位。')
    expect(JSON.stringify(stepOutputs)).not.toContain('支持再生能源')
  })

  it('補完進行中冷重放遇到無原始工件的嘗試，只標未知並失敗，不重打模型', async () => {
    const { promise: waiting, resolve: release } = Promise.withResolvers<void>()
    const { promise: called, resolve: started } = Promise.withResolvers<void>()
    let calls = 0
    aiRun = async (modelName, input) => {
      if (generationPayload(modelName, input)?.operation === 'fill_missing_fields') {
        calls++
        started()
        await waiting
      }
      return model(modelName, input)
    }
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    const interrupted = runEvidenceWorkflow(env, created.job_id, testStep())
    await called
    try {
      expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'failed' })
      const detail = object(await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json())
      expect(detail).toMatchObject({
        status: 'failed',
        error_code: 'provider_uncertain',
        usage: { attempts: 7, uncertain: 1 },
        generation_progress: { completion: { status: 'failed', reason: 'provider_uncertain' } },
      })
      expect(detail.data).toBeUndefined()
      expect(object(detail.usage).reservedMicroUsd).toBeGreaterThan(0)
      expect(calls).toBe(1)
    } finally {
      release()
      await interrupted
    }
    expect(calls).toBe(1)
    expect(
      local.sqlite.prepare("SELECT COUNT(*) AS n FROM ct_ai_artifacts a JOIN ct_ai_usage u ON a.attempt_id = u.id WHERE u.step_key = 'complete:draft' AND a.payload IS NOT NULL").get()
    ).toMatchObject({ n: 0 })
  })

  it('規劃補完後來源已清除，不啟動額外付費或復活任何正文', async () => {
    aiRun = model
    const eraseStep = {
      async do(name: string, _config: unknown, callback: () => Promise<unknown>) {
        const result = await callback()
        if (name === 'plan-completion') {
          await new EvidenceStore(local.asD1()).eraseSource({ namespace: SOURCE_NAMESPACE, kind: 'material', id: 2, reason: 'request' })
        }
        return result
      },
    } as unknown as WorkflowStep
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(env, created.job_id, eraseStep)).toEqual({ status: 'failed' })
    expect(await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json()).toMatchObject({ status: 'erased' })
    expect(recordedRequests).toHaveLength(6)
    expect(local.sqlite.prepare("SELECT COUNT(*) AS n FROM ct_ai_usage WHERE step_key = 'complete:draft'").get()).toMatchObject({ n: 0 })
    expect(local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_artifacts WHERE payload IS NOT NULL').get()).toMatchObject({ n: 0 })
    expect(JSON.stringify(stepOutputs)).not.toContain('支持再生能源')
  })

  it('補完呼叫中清除來源，延遲回應與已存計畫、分項均不得復活', async () => {
    const { promise: waiting, resolve: release } = Promise.withResolvers<void>()
    const { promise: called, resolve: started } = Promise.withResolvers<void>()
    aiRun = async (modelName, input) => {
      if (generationPayload(modelName, input)?.operation === 'fill_missing_fields') {
        started()
        await waiting
      }
      return model(modelName, input)
    }
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    const running = runEvidenceWorkflow(env, created.job_id, testStep())
    await called
    try {
      await new EvidenceStore(local.asD1()).eraseSource({ namespace: SOURCE_NAMESPACE, kind: 'material', id: 2, reason: 'request' })
    } finally {
      release()
      expect(await running).toEqual({ status: 'failed' })
    }
    const detail = object(await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json())
    expect(detail).toMatchObject({ status: 'erased' })
    expect(detail.data).toBeUndefined()
    expect(local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_sources WHERE payload IS NOT NULL').get()).toMatchObject({ n: 0 })
    expect(local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_artifacts WHERE payload IS NOT NULL').get()).toMatchObject({ n: 0 })
    expect(JSON.stringify(stepOutputs)).not.toContain('支持再生能源')
    expect(JSON.stringify(stepOutputs)).not.toContain('補完欄位。')
  })

  it.each(['plan-completion', 'complete-draft'])('%s 後帳號停權，不繼續補完或交付資料', async suspendedAfter => {
    aiRun = model
    const suspendStep = {
      async do(name: string, _config: unknown, callback: () => Promise<unknown>) {
        const result = await callback()
        if (name === suspendedAfter)
          env.DB_AUTH = {
            prepare() {
              return {
                bind() {
                  return {
                    async first() {
                      return null
                    },
                  }
                },
              }
            },
          } as unknown as D1Database
        return result
      },
    } as unknown as WorkflowStep
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(env, created.job_id, suspendStep)).toEqual({ status: 'failed' })
    const detail = object(await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json())
    expect(detail).toMatchObject({ status: 'failed', error_code: 'account_suspended', generation_progress: { completion: { status: 'failed', reason: 'account_suspended' } } })
    expect(detail.data).toBeUndefined()
    expect(recordedRequests).toHaveLength(suspendedAfter === 'plan-completion' ? 6 : 7)
    expect(local.sqlite.prepare("SELECT COUNT(*) AS n FROM ct_ai_usage WHERE step_key = 'complete:draft'").get()).toMatchObject({ n: suspendedAfter === 'plan-completion' ? 0 : 1 })
  })
})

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

describe('私人議題摘要與持久化工作流（#210）', () => {
  it('僅套 0018 時，有效空共識與爭點保留 no_findings、交付 partial 並保護既有完整摘要', async () => {
    local.sqlite.close()
    local = createLocalDatabase(false)
    env.DB = local.asD1()
    auth.current = user('owner')
    const first = await createSummary(0)
    expect(await runEvidenceWorkflow(env, first.job_id, testStep())).toEqual({ status: 'ai_draft' })
    const original = await summaryState()
    if (!original.summary) throw new TypeError('complete summary missing')
    const originalData = object(original.summary.data)
    for (const section of ['consensus', 'disputes', 'positions']) {
      expect(object(originalData[section]).items).toHaveLength(1)
    }
    expect(original.summary).toMatchObject({ job_id: first.job_id, status: 'ai_draft', review_required: true })
    const originalJson = local.sqlite.prepare('SELECT ai_summaries FROM ct_issues WHERE id = 7').get()
    addThirdMaterial()
    clearIssueCooldown()
    aiRun = async (modelName, input) => {
      const response = await model(modelName, input)
      const payload = generationPayload(modelName, input)
      if (payload?.section === 'consensus') {
        responseMessage(response).content = JSON.stringify({
          Overview: null,
          items: [],
          rejected_candidates: (object(payload.comparison).consensus_groups as Array<{ candidate_id: string }>).map(group => ({ candidate_id: group.candidate_id, reason: 'no_shared_proposition' })),
        })
      } else if (payload?.section === 'disputes') {
        responseMessage(response).content = JSON.stringify({ Overview: null, items: [] })
      }
      return response
    }
    const next = await createSummary(original.version)
    const pending = await summaryState()
    const callsBefore = recordedRequests.length

    await runEvidenceWorkflow(env, next.job_id, testStep())

    const after = await summaryState()
    const detail = object(await (await send('GET', `/api/evidence-jobs/${next.job_id}`)).json())
    expect({
      status: detail.status,
      job: after.job,
      version: after.version,
      summary: after.summary,
      json: local.sqlite.prepare('SELECT ai_summaries FROM ct_issues WHERE id = 7').get(),
    }).toEqual({
      status: 'partial_draft',
      job: { job_id: next.job_id, status: 'partial_draft' },
      version: pending.version,
      summary: original.summary,
      json: originalJson,
    })
    expect(detail).toMatchObject({
      error_code: null,
      usage: { attempts: 9, uncertain: 0 },
      data: {
        consensus: { items: [] },
        disputes: { items: [] },
        introduction: expect.any(String),
      },
      diagnostics: {
        partial: true,
        generation: {
          sections: {
            consensus: { status: 'no_findings', reason: null, validation_code: null },
            disputes: { status: 'no_findings', reason: null, validation_code: null },
            positions: { status: 'completed', reason: null, validation_code: null },
          },
          introduction: { status: 'completed', reason: null, validation_code: null },
        },
      },
    })
    expect(object(object(detail.data).positions).items).toHaveLength(1)
    expect(recordedRequests.length - callsBefore).toBe(9)
    const calls = recordedRequests.length
    expect(await runEvidenceWorkflow(env, next.job_id, testStep())).toEqual({ status: 'partial_draft' })
    expect(recordedRequests).toHaveLength(calls)
  })

  it('輸入只接受明確同意、支援語言與整數版本，不讀取來源或接受指定工作、素材及結果', async () => {
    auth.current = user('owner')
    const readSource = vi.fn(() => { throw new Error('不得讀取來源') })
    env.SOURCE_DB = { prepare: readSource } as unknown as D1Database
    for (const body of [
      {},
      { consent: false, language: 'zh-TW', expected_version: 0 },
      { consent: 'true', language: 'zh-TW', expected_version: 0 },
      { consent: true, language: 'es', expected_version: 0 },
      { consent: true, language: 'zh-TW', expected_version: -1 },
      { consent: true, language: 'zh-TW', expected_version: 0.5 },
      { consent: true, language: 'zh-TW', expected_version: '0' },
      { consent: true, language: 'zh-TW', expected_version: 0, material_ids: [2, 4] },
      { consent: true, language: 'zh-TW', expected_version: 0, job_id: 'other-job' },
      { consent: true, language: 'zh-TW', expected_version: 0, data: { injected: true } },
      { consent: true, language: 'zh-TW', expected_version: 0, issue_id: 8 },
    ]) {
      const response = await send('POST', '/api/issues/7/evidence-summary', body)
      expect(response.status).toBe(400)
      expect(await response.json()).toEqual({ error: 'invalid_request' })
    }
    for (const query of ['', '?language=es', '?language=en&language=ja', '?language=en&job_id=x']) {
      const response = await send('GET', `/api/issues/7/evidence-summary${query}`)
      expect(response.status).toBe(400)
      expect(await response.json()).toEqual({ error: 'invalid_request' })
    }
    expect(readSource).not.toHaveBeenCalled()
    expect(local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_jobs').get()).toEqual({ n: 0 })
    expect(workflowCreates).toBe(0)
  })

  it.each(['empty', 'one', 'hidden'])('素材 %s 時拒絕並且不建立工作、額度預留或冷卻', async scenario => {
    auth.current = user('owner')
    if (scenario === 'empty') source.sqlite.exec('DELETE FROM ct_materials')
    if (scenario === 'one') source.sqlite.exec('DELETE FROM ct_materials WHERE id = 4')
    if (scenario === 'hidden') source.sqlite.exec('UPDATE ct_materials SET abuse_flagged = 3 WHERE id = 4')
    const response = await requestSummary(0)
    expect(response.status).toBe(422)
    expect(await response.json()).toMatchObject({ error: scenario === 'empty' ? 'no_available_materials' : 'insufficient_materials' })
    for (const table of ['ct_ai_jobs', 'ct_ai_executions', 'ct_ai_usage', 'ct_ai_issue_cooldowns', 'ct_ai_summary_slots']) {
      expect(local.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()).toEqual({ n: 0 })
    }
    expect(workflowCreates).toBe(0)
    expect(recordedRequests).toEqual([])
  })

  it('只處理全部可用素材並列出隱藏排除項', async () => {
    auth.current = user('owner')
    addThirdMaterial()
    source.sqlite.exec('UPDATE ct_materials SET abuse_flagged = 3 WHERE id = 6')
    const created = await createSummary(0)
    expect(created.input_coverage).toEqual({ selection: 'all_eligible', material_ids: [2, 4], exclusions: [{ id: 6, reason: 'hidden' }] })
    const job = await new EvidenceStore(local.asD1()).getJob(created.job_id, 'owner')
    const snapshot = await new EvidenceStore(local.asD1()).getSnapshot(job!.executionId)
    expect(snapshot?.sources.filter(item => item.kind === 'material').map(item => item.id)).toEqual([2, 4])
  })

  it('本機沒有對應議題時不建立工作，也不讀取其他來源議題', async () => {
    auth.current = user('owner')
    const readSource = vi.fn(() => { throw new Error('不得讀取來源') })
    env.SOURCE_DB = { prepare: readSource } as unknown as D1Database
    const response = await send('POST', '/api/issues/999/evidence-summary', { consent: true, language: 'zh-TW', expected_version: 0 })
    expect(response.status).toBe(404)
    expect(readSource).not.toHaveBeenCalled()
    expect(local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_jobs').get()).toEqual({ n: 0 })
  })

  it.each(['ai_draft', 'partial_draft'] as const)('%s 無需瀏覽器維持連線，原子存入議題，且只有工作擁有者與管理員可讀', async status => {
    if (status === 'partial_draft') aiRun = partialSummaryModel
    auth.current = user('owner')
    expect(await summaryState()).toEqual({ version: 0, has_summary: false, job: null, summary: null })
    const created = await createSummary(0)
    expect(created).toMatchObject({ status: 'queued', cache: 'miss', input_coverage: { selection: 'all_eligible', material_ids: [2, 4], exclusions: [] } })
    expect(created.version).toBeGreaterThan(0)
    expect((await summaryState()).job).toEqual({ job_id: created.job_id, status: 'queued' })
    auth.current = user('other')
    expect(await summaryState()).toMatchObject({ has_summary: false, job: null, summary: null })

    expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status })
    const stored = local.sqlite.prepare('SELECT ai_summaries FROM ct_issues WHERE id = 7').get() as { ai_summaries: string }
    const entry = JSON.parse(stored.ai_summaries)['zh-TW'] as Record<string, unknown>
    expect(entry).toMatchObject({ job_id: created.job_id, owner_id: 'owner', status, review_required: true, verification: 'ai_unverified' })
    expect(entry.data).toBeTypeOf('object')
    expect(entry.citation_map).toBeInstanceOf(Array)
    expect(entry).not.toHaveProperty('evidence')
    expect(entry.artifact_id).toBeTypeOf('string')
    expect(entry.execution_id).toBeTypeOf('string')
    const privateToOther = await summaryState()
    expect(privateToOther).toMatchObject({ has_summary: true, job: null, summary: null })
    expect(JSON.stringify(privateToOther)).not.toContain(created.job_id)

    auth.current = user('owner')
    const owner = await summaryState()
    const produced = object(await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json())
    expect(produced.review_required).toBe(true)
    expect(owner.version).toBeGreaterThan(created.version)
    expect(owner).toMatchObject({ has_summary: true, job: { job_id: created.job_id, status }, summary: {
      job_id: created.job_id, status, review_required: true, data: entry.data, citation_map: entry.citation_map, verification: 'ai_unverified', updated_at: entry.updated_at,
    } })
    auth.current = user('admin', 'admin')
    expect((await summaryState()).summary).toEqual(owner.summary)
    auth.current = user('banned', 'user', true)
    expect((await requestSummary(owner.version)).status).toBe(403)
    expect((await send('GET', '/api/issues/7/evidence-summary?language=zh-TW')).status).toBe(403)
    auth.current = null
    expect((await requestSummary(owner.version)).status).toBe(401)
    expect((await send('GET', '/api/issues/7/evidence-summary?language=zh-TW')).status).toBe(401)
  })

  it.each(['ai_draft', 'partial_draft'] as const)('一般 %s 工作不會自動保存；摘要請求接上已完成快取時立即由伺服器保存', async status => {
    auth.current = user('owner')
    if (status === 'partial_draft') aiRun = partialSummaryModel
    const ordinary = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(env, ordinary.job_id, testStep())).toEqual({ status })
    expect(await summaryState()).toEqual({ version: 0, has_summary: false, job: null, summary: null })
    expect(local.sqlite.prepare('SELECT ai_summaries FROM ct_issues WHERE id = 7').get()).toEqual({ ai_summaries: '{}' })
    const count = recordedRequests.length
    const attached = await createSummary(0)
    expect(attached).toMatchObject({ job_id: ordinary.job_id, cache: 'hit', status })
    expect(recordedRequests).toHaveLength(count)
    const saved = await summaryState()
    expect(saved.summary).toMatchObject({ job_id: ordinary.job_id, status, review_required: true, verification: 'ai_unverified' })
    expect(saved.version).toBe(2)
    const replay = await createSummary(saved.version)
    expect(replay).toMatchObject({ job_id: ordinary.job_id, cache: 'hit', status, version: saved.version + 1 })
    expect((await summaryState()).summary).toEqual(saved.summary)
    expect(recordedRequests).toHaveLength(count)
  })

  it('初次 partial 保留至最新完整工作完成，再原子升級摘要及版本', async () => {
    auth.current = user('owner')
    aiRun = partialSummaryModel
    const first = await createSummary(0)
    expect(await runEvidenceWorkflow(env, first.job_id, testStep())).toEqual({ status: 'partial_draft' })
    const initial = await summaryState()
    expect(initial.summary).toMatchObject({ job_id: first.job_id, status: 'partial_draft' })
    addThirdMaterial()
    clearIssueCooldown()
    aiRun = model
    const next = await createSummary(initial.version)
    expect((await summaryState()).summary).toEqual(initial.summary)
    expect(await runEvidenceWorkflow(env, next.job_id, testStep())).toEqual({ status: 'ai_draft' })
    const upgraded = await summaryState()
    expect(upgraded.summary).toMatchObject({ job_id: next.job_id, status: 'ai_draft', review_required: true })
    expect(upgraded.version).toBe(next.version + 1)
    const calls = recordedRequests.length
    expect(await runEvidenceWorkflow(env, first.job_id, testStep())).toEqual({ status: 'partial_draft' })
    expect(await summaryState()).toEqual(upgraded)
    expect(recordedRequests).toHaveLength(calls)
  })

  it('接上進行中的普通工作後，其完成也會持久保存', async () => {
    auth.current = user('owner')
    const ordinary = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    const attached = await createSummary(0)
    expect(attached).toMatchObject({ job_id: ordinary.job_id, cache: 'joined' })
    expect(await runEvidenceWorkflow(env, ordinary.job_id, testStep())).toEqual({ status: 'ai_draft' })
    expect((await summaryState()).summary).toMatchObject({ job_id: ordinary.job_id })
  })

  it('工作流啟動前已註冊摘要，即使同步完成也不會漏存', async () => {
    auth.current = user('owner')
    const workflow = env.EVIDENCE_WORKFLOW
    env.EVIDENCE_WORKFLOW = {
      get: workflow.get.bind(workflow),
      async create({ id, params }: { id: string; params: { jobId: string } }) {
        const slot = local.sqlite.prepare("SELECT job_id, version FROM ct_ai_summary_slots WHERE issue_id = 7 AND language = 'zh-TW'").get()
        expect(slot).toMatchObject({ job_id: params.jobId, version: 1 })
        expect(await runEvidenceWorkflow(env, params.jobId, testStep())).toEqual({ status: 'ai_draft' })
        instances.set(id, 'complete')
        return { id }
      },
    } as unknown as typeof env.EVIDENCE_WORKFLOW
    const created = await createSummary(0)
    expect((await summaryState()).summary).toMatchObject({ job_id: created.job_id, verification: 'ai_unverified' })
  })

  it('工作流確定中斷後讀取摘要會顯示失敗，不能重打或重啟', async () => {
    auth.current = user('owner')
    const created = await createSummary(0)
    const job = await new EvidenceStore(local.asD1()).getJob(created.job_id, 'owner')
    instances.set(job!.executionId, 'errored')
    expect(await summaryState()).toMatchObject({ job: { job_id: created.job_id, status: 'failed' }, summary: null })
    expect(workflowCreates).toBe(1)
    expect(restarts).toBe(0)
    expect(recordedRequests).toEqual([])
  })

  it('版本在完成後也更新；過期或同時送出者不能建立另一項付費工作', async () => {
    auth.current = user('owner')
    const { promise: ready, resolve: bothRead } = Promise.withResolvers<void>()
    const { promise: waiting, resolve: release } = Promise.withResolvers<void>()
    const original = Reflect.get(EvidenceStore.prototype, 'getSummaryState') as EvidenceStore['getSummaryState']
    let initialReads = 0
    const barrier = vi.spyOn(EvidenceStore.prototype, 'getSummaryState').mockImplementation(async function (this: EvidenceStore, ...args) {
      const state = await original.call(this, ...args)
      if (++initialReads <= 2) {
        expect(state?.version).toBe(0)
        if (initialReads === 2) bothRead()
        await waiting
      }
      return state
    })
    const requests = [requestSummary(0), requestSummary(0)]
    await ready
    release()
    const [a, b] = await Promise.all(requests)
    barrier.mockRestore()
    expect([a.status, b.status].sort()).toEqual([202, 409])
    const conflict = a.status === 409 ? a : b
    expect(await conflict.json()).toEqual({ error: 'summary_conflict' })
    const winner = (await (a.status === 202 ? a : b).json()) as { job_id: string; version: number }
    expect(local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_executions').get()).toEqual({ n: 1 })
    expect(workflowCreates).toBe(1)
    expect(await runEvidenceWorkflow(env, winner.job_id, testStep())).toEqual({ status: 'ai_draft' })
    const reads = vi.fn(() => { throw new Error('過期版本不得讀來源') })
    env.SOURCE_DB = { prepare: reads } as unknown as D1Database
    const stale = await requestSummary(winner.version)
    expect(stale.status).toBe(409)
    expect(await stale.json()).toEqual({ error: 'summary_conflict' })
    expect(reads).not.toHaveBeenCalled()
    expect(local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_executions').get()).toEqual({ n: 1 })
  })

  it('五種語言各自保存、獨立計算版本與取得最新工作', async () => {
    auth.current = user('owner')
    const jobs = new Map<string, string>()
    for (const language of ['zh-TW', 'en', 'ja', 'de', 'fr']) {
      clearIssueCooldown()
      expect((await summaryState(language)).version).toBe(0)
      const created = await createSummary(0, language)
      jobs.set(language, created.job_id)
      expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'ai_draft' })
    }
    expect(new Set(jobs.values()).size).toBe(5)
    const versions = new Map<string, number>()
    for (const [language, jobId] of jobs) {
      const state = await summaryState(language)
      expect(state.version).toBeGreaterThan(0)
      versions.set(language, state.version)
      expect(state.summary).toMatchObject({ job_id: jobId })
      expect(state.job).toEqual({ job_id: jobId, status: 'ai_draft' })
    }
    const stored = local.sqlite.prepare('SELECT ai_summaries FROM ct_issues WHERE id = 7').get() as { ai_summaries: string }
    expect(Object.keys(JSON.parse(stored.ai_summaries)).sort()).toEqual(['de', 'en', 'fr', 'ja', 'zh-TW'])
    await new EvidenceStore(local.asD1()).eraseSource({ namespace: SOURCE_NAMESPACE, kind: 'material', id: 2, reason: 'request' })
    expect(local.sqlite.prepare('SELECT ai_summaries FROM ct_issues WHERE id = 7').get()).toEqual({ ai_summaries: '{}' })
    for (const language of jobs.keys()) {
      const state = await summaryState(language)
      expect(state).toMatchObject({ has_summary: false, summary: null, job: { status: 'erased' } })
      expect(state.version).toBeGreaterThan(versions.get(language)!)
    }
  })

  it.each(['ai_draft', 'partial_draft'] as const)('較晚提出的 %s 工作先完成時，舊工作遲到不能覆蓋；最新工作與舊摘要分別授權', async status => {
    auth.current = user('first')
    const first = await createSummary(0)
    addThirdMaterial()
    clearIssueCooldown()
    auth.current = user('second')
    const second = await createSummary(first.version)
    expect(second.job_id).not.toBe(first.job_id)
    if (status === 'partial_draft') aiRun = partialSummaryModel
    expect(await runEvidenceWorkflow(env, second.job_id, testStep())).toEqual({ status })
    const saved = await summaryState()
    expect(saved.summary).toMatchObject({ job_id: second.job_id, status })
    aiRun = model
    expect(await runEvidenceWorkflow(env, first.job_id, testStep())).toEqual({ status: 'ai_draft' })
    expect((await summaryState()).summary).toEqual(saved.summary)
    auth.current = user('first')
    expect(await summaryState()).toMatchObject({ has_summary: true, job: null, summary: null })
    auth.current = user('admin', 'admin')
    expect((await summaryState()).summary).toEqual(saved.summary)
  })

  it.each([
    { initial: 'ai_draft', failedStage: 'disputes', legacy: false },
    { initial: 'ai_draft', failedStage: 'create_introduction', legacy: true },
    { initial: 'partial_draft', failedStage: 'create_introduction', legacy: false },
  ] as const)('$failedStage 產生部分結果及後續失敗不會覆蓋既有 $initial 摘要（legacy=$legacy）', async ({ initial, failedStage, legacy }) => {
    auth.current = user('first')
    if (initial === 'partial_draft') aiRun = partialSummaryModel
    const first = await createSummary(0)
    expect(await runEvidenceWorkflow(env, first.job_id, testStep())).toEqual({ status: initial })
    if (legacy) {
      local.sqlite.exec(`UPDATE ct_issues SET ai_summaries = json_remove(ai_summaries, '$."zh-TW".status', '$."zh-TW".review_required') WHERE id = 7`)
    }
    const original = await summaryState()
    expect(original.summary).toMatchObject({ job_id: first.job_id, status: initial, review_required: true })
    addThirdMaterial()
    clearIssueCooldown()
    auth.current = user('second')
    const partial = await createSummary(original.version)
    auth.current = user('first')
    expect(await summaryState()).toMatchObject({ has_summary: true, job: null, summary: original.summary })
    auth.current = user('second')
    expect(await summaryState()).toMatchObject({ has_summary: true, job: { job_id: partial.job_id }, summary: null })
    let failedCalls = 0
    aiRun = async (modelName, input) => {
      const payload = generationPayload(modelName, input)
      if (payload?.section === failedStage || payload?.operation === failedStage) {
        failedCalls++
        throw new Error('synthetic provider failure')
      }
      return model(modelName, input)
    }
    expect(await runEvidenceWorkflow(env, partial.job_id, testStep())).toEqual({ status: 'partial_draft' })
    expect(failedCalls).toBe(1)
    expect(await runEvidenceWorkflow(env, partial.job_id, testStep())).toEqual({ status: 'partial_draft' })
    expect(failedCalls).toBe(1)
    const partialState = await summaryState()
    const cachedPartial = await createSummary(partialState.version)
    expect(cachedPartial).toMatchObject({ job_id: partial.job_id, status: 'partial_draft', cache: 'hit' })
    expect(failedCalls).toBe(1)
    auth.current = user('first')
    const afterPartial = await summaryState()
    expect(afterPartial.summary).toEqual(original.summary)
    expect(afterPartial.version).toBe(cachedPartial.version)
    source.sqlite.exec("INSERT INTO ct_materials VALUES (8, 7, '丁', NULL, '更多能源意見。', 0, 'private-author', 'private@example.test')")
    clearIssueCooldown()
    auth.current = user('second')
    const failed = await createSummary(afterPartial.version)
    aiRun = async () => { throw new Error('synthetic provider failure') }
    expect(await runEvidenceWorkflow(env, failed.job_id, testStep())).toEqual({ status: 'failed' })
    auth.current = user('first')
    expect((await summaryState()).summary).toEqual(original.summary)
    auth.current = user('second')
    expect(await summaryState()).toMatchObject({ job: { job_id: failed.job_id, status: 'failed' }, summary: null })
  })

  it.each([
    { status: 'ai_draft', disposition: 'hidden' },
    { status: 'ai_draft', disposition: 'changed' },
    { status: 'ai_draft', disposition: 'deleted' },
    { status: 'partial_draft', disposition: 'hidden' },
    { status: 'partial_draft', disposition: 'changed' },
    { status: 'partial_draft', disposition: 'deleted' },
  ] as const)('$status 來源 $disposition 後不再交付並移除摘要複本', async ({ status, disposition }) => {
    auth.current = user('owner')
    if (status === 'partial_draft') aiRun = partialSummaryModel
    const created = await createSummary(0)
    expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status })
    const before = await summaryState()
    expect(before.has_summary).toBe(true)
    if (disposition === 'hidden') source.sqlite.exec('UPDATE ct_materials SET abuse_flagged = 3 WHERE id = 2')
    if (disposition === 'changed') source.sqlite.exec("UPDATE ct_materials SET content = '變更後的內容。' WHERE id = 2")
    if (disposition === 'deleted') source.sqlite.exec('DELETE FROM ct_materials WHERE id = 2')
    const after = await summaryState()
    expect(after).toMatchObject({ has_summary: false, summary: null, job: { status: disposition === 'deleted' ? 'erased' : 'withdrawn' } })
    expect(after.version).toBeGreaterThan(before.version)
    expect(local.sqlite.prepare('SELECT ai_summaries FROM ct_issues WHERE id = 7').get()).toEqual({ ai_summaries: '{}' })
    if (disposition === 'deleted') expect(local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_artifacts WHERE payload IS NOT NULL').get()).toEqual({ n: 0 })
  })

  it('再次申請前發現先前摘要的來源已清除，先清除副本並要求重新確認版本', async () => {
    auth.current = user('owner')
    const created = await createSummary(0)
    expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'ai_draft' })
    const before = await summaryState()
    source.sqlite.exec('DELETE FROM ct_materials WHERE id = 2')
    const response = await requestSummary(before.version)
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'summary_conflict' })
    expect(local.sqlite.prepare('SELECT ai_summaries FROM ct_issues WHERE id = 7').get()).toEqual({ ai_summaries: '{}' })
    expect(local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_executions').get()).toEqual({ n: 1 })
    expect(workflowCreates).toBe(1)
  })

  it('來源查核失聯時 fail closed，不交付或刪除既有摘要', async () => {
    auth.current = user('owner')
    const created = await createSummary(0)
    expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'ai_draft' })
    const before = await summaryState()
    const savedSource = env.SOURCE_DB
    env.SOURCE_DB = { prepare() { throw new Error('private source detail') } } as unknown as D1Database
    const response = await send('GET', '/api/issues/7/evidence-summary?language=zh-TW')
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: 'service_unavailable' })
    env.SOURCE_DB = savedSource
    expect((await summaryState()).summary).toEqual(before.summary)
  })

  it('尾端 introduction 使用議題簡介與完成 JSON，保留三分項並可保存及修訂 Markdown', async () => {
    auth.current = user('owner')
    const created = await createSummary(0)
    expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'ai_draft' })
    const detail = object(await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json())
    const data = object(detail.data)
    expect(data.introduction).toBe('# 議題說明\n\n這是根據議題簡介與已完成分項整理的未驗證說明。')
    const store = new EvidenceStore(local.asD1())
    const job = await store.getJob(created.job_id, 'owner')
    if (!job) throw new Error('job missing')
    const artifacts = await store.listArtifacts(job.executionId, 'generation')
    const completion = artifacts.map(item => object(item.payload)).find(item => item.stage === 'completion_result')
    if (!completion) throw new Error('completion missing')
    const before = object(completion.result)
    expect(data).toEqual({ ...object(before.data), introduction: data.introduction })
    expect(detail.citation_map).toEqual(before.citation_map)
    const rawRow = object(local.sqlite.prepare("SELECT a.payload FROM ct_ai_artifacts a JOIN ct_ai_usage u ON u.id=a.attempt_id WHERE u.step_key='introduction:draft'").get())
    const raw = object(JSON.parse(String(rawRow.payload)))
    const request = generationPayload(GENERATION_MODEL, raw.request)
    expect(request?.issue).toEqual(source.sqlite.prepare('SELECT title,description FROM ct_issues WHERE id=7').get())
    expect(request?.data).toEqual(before.data)
    expect(local.sqlite.prepare("SELECT state,actual_micro_usd FROM ct_ai_usage WHERE step_key='introduction:draft'").all()).toEqual([{ state: 'settled', actual_micro_usd: 44 }])
    expect(detail.generation_progress).toMatchObject({ introduction: { status: 'completed' }, current_section: null })
    const saved = await summaryState()
    expect(object(saved.summary).data).toEqual(data)
    const edited = { ...data, introduction: '# 人工修訂\n\n保留三個分項。' }
    const revision = await send('POST', `/api/evidence-jobs/${created.job_id}/revisions`, { parent_revision_id: 'ai', data: edited })
    expect(revision.status).toBe(201)
    const revisions = object(await (await send('GET', `/api/evidence-jobs/${created.job_id}/revisions`)).json())
    if (!Array.isArray(revisions.revisions)) throw new Error('revisions missing')
    expect(object(revisions.revisions[0]).payload).toEqual(edited)
    const calls = recordedRequests.length
    expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: 'ai_draft' })
    expect(recordedRequests).toHaveLength(calls)
  })

  it.each(['empty_body', 'truncated', 'provider_error', 'missing_usage', 'context_limit'] as const)('introduction %s 保留既有分項及付費紀錄，不重打', async fault => {
    let calls = 0
    aiRun = async (modelName, input) => {
      if (generationPayload(modelName, input)?.operation !== 'create_introduction') return model(modelName, input)
      calls++
      if (fault === 'provider_error') throw new Error('private-introduction-provider-error')
      const response = object(await model(modelName, input))
      if (fault === 'empty_body') responseMessage(response).content = ' \n\t '
      if (fault === 'truncated') {
        if (!Array.isArray(response.choices)) throw new Error('choices missing')
        object(response.choices[0]).finish_reason = 'length'
      }
      if (fault === 'missing_usage') Reflect.deleteProperty(response, 'usage')
      return response
    }
    if (fault === 'context_limit') source.sqlite.prepare('UPDATE ct_issues SET description = ? WHERE id = 7').run('界'.repeat(17000))
    auth.current = user('owner')
    const created = await createSummary(0)
    const expected = fault === 'missing_usage' ? 'ai_draft' : 'partial_draft'
    expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: expected })
    const detail = object(await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json())
    const store = new EvidenceStore(local.asD1())
    const job = await store.getJob(created.job_id, 'owner')
    if (!job) throw new Error('job missing')
    const artifacts = await store.listArtifacts(job.executionId, 'generation')
    expect(artifacts.filter(item => object(item.payload).stage === 'generation_section')).toHaveLength(3)
    expect(artifacts.filter(item => object(item.payload).stage === 'completion_result')).toHaveLength(1)
    expect(local.sqlite.prepare("SELECT state FROM ct_ai_usage WHERE step_key='introduction:draft'").get()).toEqual(fault === 'context_limit' ? undefined : { state: ['provider_error', 'missing_usage'].includes(fault) ? 'unknown' : 'settled' })
    if (fault !== 'missing_usage') {
      const completedBase = artifacts.find(item => object(item.payload).stage === 'completion_result')
      if (!completedBase) throw new Error('completion base missing')
      const base = object(object(completedBase.payload).result)
      const { manual_review_guide, ...content } = object(detail.data)
      expect(content).toEqual(base.data)
      expect(manual_review_guide).toEqual(expect.any(String))
      expect(String(manual_review_guide)).toContain('/introduction')
      const reason = fault === 'context_limit' ? 'workflow_limit' : fault === 'provider_error' ? 'provider_error' : 'invalid_generation'
      expect(String(manual_review_guide)).toContain(reason)
      if (fault === 'truncated') expect(String(manual_review_guide)).toContain('generation_incomplete_completion')
      if (fault === 'empty_body') expect(String(manual_review_guide)).toContain('generation_invalid_schema')
      if (fault === 'truncated') {
        const revision = await send('POST', `/api/evidence-jobs/${created.job_id}/revisions`, { parent_revision_id: 'ai', data: detail.data })
        expect(revision.status).toBe(201)
      }
      expect(detail.citation_map).toEqual(base.citation_map)
      expect(Object.hasOwn(object(detail.data), 'introduction')).toBe(false)
      expect(detail.generation_progress).toMatchObject({ introduction: { status: 'failed' }, current_section: null })
      expect((await summaryState()).summary).toMatchObject({ job_id: created.job_id, status: 'partial_draft', review_required: true, data: detail.data, citation_map: detail.citation_map })
    } else {
      expect(object(detail.data).introduction).toEqual(expect.any(String))
      expect(object(detail.data).manual_review_guide).toBeUndefined()
    }
    expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status: expected })
    expect(calls).toBe(fault === 'context_limit' ? 0 : 1)
    expect(JSON.stringify(detail)).not.toContain('private-introduction-provider-error')
  })

  it.each(['budget', 'erase'] as const)('introduction 前遇到 %s 不啟動額外模型，也不發布缺欄位結果', async barrier => {
    let calls = 0
    aiRun = async (modelName, input) => {
      if (generationPayload(modelName, input)?.operation === 'create_introduction') calls++
      return model(modelName, input)
    }
    const gated = retryingStep(async (name, _attempt, callback) => {
      if (name === 'generate-introduction') {
        if (barrier === 'budget') local.sqlite.exec("UPDATE ct_ai_usage SET actual_micro_usd=5000000 WHERE id=(SELECT id FROM ct_ai_usage WHERE state='settled' LIMIT 1)")
        else await new EvidenceStore(local.asD1()).eraseSource({ namespace: SOURCE_NAMESPACE, kind: 'material', id: 2, reason: 'request' })
      }
      return callback()
    })
    auth.current = user('owner')
    const created = await createSummary(0)
    expect(await runEvidenceWorkflow(env, created.job_id, gated.step)).toEqual({ status: barrier === 'budget' ? 'partial_draft' : 'failed' })
    const detail = object(await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json())
    expect(detail.status).toBe(barrier === 'budget' ? 'partial_draft' : 'erased')
    if (barrier === 'budget') expect(Object.hasOwn(object(detail.data), 'introduction')).toBe(false)
    else expect(detail.data).toBeUndefined()
    expect(local.sqlite.prepare("SELECT COUNT(*) AS n FROM ct_ai_usage WHERE step_key='introduction:draft'").get()).toEqual({ n: 0 })
    expect(calls).toBe(0)
    expect((await summaryState()).has_summary).toBe(barrier === 'budget')
  })

  it.each([false, true])('工作 GET 追上正常完成工件，重讀後清除=%s 仍守住來源 fence', async eraseAfterRead => {
    auth.current = user('owner')
    const created = await createSummary(0)
    const { promise: paused, resolve: reached } = Promise.withResolvers<void>()
    const { promise: waiting, resolve: release } = Promise.withResolvers<void>()
    const gated = retryingStep(async (name, _attempt, callback) => {
      if (name === 'assemble-generation') {
        reached()
        await waiting
      }
      return callback()
    })
    const running = runEvidenceWorkflow(env, created.job_id, gated.step)
    await paused
    const callsBeforeRead = recordedRequests.length
    const originalSummaries = EvidenceStore.prototype.listArtifactSummaries
    const originalArtifact = EvidenceStore.prototype.getArtifact
    let finishDuringRead = true
    let eraseOnRead = false
    const summariesSpy = vi.spyOn(EvidenceStore.prototype, 'listArtifactSummaries').mockImplementation(async function (this: EvidenceStore, ...args) {
      const summaries = await originalSummaries.call(this, ...args)
      if (finishDuringRead) {
        finishDuringRead = false
        release()
        expect(await running).toEqual({ status: 'ai_draft' })
        eraseOnRead = eraseAfterRead
      }
      return summaries
    })
    const artifactSpy = vi.spyOn(EvidenceStore.prototype, 'getArtifact').mockImplementation(async function (this: EvidenceStore, ...args) {
      const artifact = await originalArtifact.call(this, ...args)
      if (eraseOnRead && artifact) {
        eraseOnRead = false
        await this.eraseSource({ namespace: SOURCE_NAMESPACE, kind: 'material', id: 2, reason: 'request' })
      }
      return artifact
    })
    try {
      const response = await send('GET', `/api/evidence-jobs/${created.job_id}`)
      expect(response.status).toBe(200)
      const body = object(await response.json())
      if (eraseAfterRead) {
        expect(body.status).toBe('erased')
        expect(body.data).toBeUndefined()
        expect(body.citation_map).toBeUndefined()
      } else {
        expect(body.status).toBe('ai_draft')
        const saved = await new EvidenceStore(local.asD1()).getJob(created.job_id, 'owner')
        expect(body.generation_artifact).toMatchObject({ id: saved?.artifactId })
        expect(object(body.data).consensus).toMatchObject({ items: [{ Title: '相容主張。' }] })
      }
      expect(recordedRequests).toHaveLength(callsBeforeRead)
    } finally {
      release()
      await running.catch(() => undefined)
      summariesSpy.mockRestore()
      artifactSpy.mockRestore()
    }
  })

  it.each(['ai_draft', 'partial_draft'] as const)('來源清除與 GET 競態時，已讀取的 %s 摘要不會送出', async status => {
    auth.current = user('owner')
    if (status === 'partial_draft') aiRun = partialSummaryModel
    const created = await createSummary(0)
    expect(await runEvidenceWorkflow(env, created.job_id, testStep())).toEqual({ status })
    const { promise: paused, resolve: reached } = Promise.withResolvers<void>()
    const { promise: waiting, resolve: release } = Promise.withResolvers<void>()
    const original = Reflect.get(EvidenceStore.prototype, 'getSummaryState') as EvidenceStore['getSummaryState']
    let reads = 0
    const spy = vi.spyOn(EvidenceStore.prototype, 'getSummaryState').mockImplementation(async function (this: EvidenceStore, ...args) {
      const state = await original.call(this, ...args)
      if (++reads === 1) {
        reached()
        await waiting
      }
      return state
    })
    const pending = Promise.resolve(send('GET', '/api/issues/7/evidence-summary?language=zh-TW'))
    try {
      await paused
      await new EvidenceStore(local.asD1()).eraseSource({ namespace: SOURCE_NAMESPACE, kind: 'material', id: 2, reason: 'request' })
      release()
      const response = await pending
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ has_summary: false, summary: null, job: { status: 'erased' } })
    } finally {
      release()
      await pending.catch(() => undefined)
      spy.mockRestore()
    }
  })

  it('付費工作等待期間清除來源會抹去既有摘要，遲到結果不能復活', async () => {
    auth.current = user('owner')
    const first = await createSummary(0)
    expect(await runEvidenceWorkflow(env, first.job_id, testStep())).toEqual({ status: 'ai_draft' })
    const initial = await summaryState()
    addThirdMaterial()
    clearIssueCooldown()
    const second = await createSummary(initial.version)
    const { promise: called, resolve: started } = Promise.withResolvers<void>()
    const { promise: waiting, resolve: release } = Promise.withResolvers<void>()
    let delayed = false
    aiRun = async (modelName, input) => {
      if (!delayed && modelName === '@cf/cloudflare/clairic') {
        delayed = true
        started()
        await waiting
      }
      return model(modelName, input)
    }
    const running = runEvidenceWorkflow(env, second.job_id, testStep())
    await called
    try {
      await new EvidenceStore(local.asD1()).eraseSource({ namespace: SOURCE_NAMESPACE, kind: 'material', id: 2, reason: 'request' })
    } finally {
      release()
      expect(await running).toEqual({ status: 'failed' })
    }
    expect(await summaryState()).toMatchObject({ has_summary: false, summary: null, job: { status: 'erased' } })
    expect(local.sqlite.prepare('SELECT ai_summaries FROM ct_issues WHERE id = 7').get()).toEqual({ ai_summaries: '{}' })
    expect(local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_artifacts WHERE payload IS NOT NULL').get()).toEqual({ n: 0 })
  })
})
