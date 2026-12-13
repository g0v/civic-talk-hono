// 驗證工作流啟動、輪詢、對帳與 checkpoint 重放。
import { auth, user, useEvidencePipelineFixture } from './evidencePipelineFixture'
import type { SQLInputValue } from 'node:sqlite'
import { Hono } from 'hono'
import type { WorkflowStep } from 'cloudflare:workers'
import { describe, expect, it, vi } from 'vite-plus/test'
import { apiCsrf } from '../api/csrf'
import type { EvidenceBindings } from '../ai/env'
import { registerEvidenceRoutes } from '../ai/routes'
import { runEvidenceWorkflow } from '../ai/runner'
import { EvidenceStore, EvidenceStoreError, type ArtifactSummary } from '../ai/store'
import { generationPayload, object } from './evidencePipelineModelFixture'

const fixture = useEvidencePipelineFixture()
const { send, testStep, retryingStep, model } = fixture

describe('evidence API 與實際 SQLite 工作流', () => {
  it('啟動對帳失敗可重試，完成後輪詢只查本工作；管理員可再次全域對帳', async () => {
    fixture.source.sqlite.exec(`
      INSERT INTO ct_issues VALUES (8, '另一議題', '另一說明。', 0, 'private-author', 'private@example.test');
      INSERT INTO ct_materials VALUES (6, 8, '另一來源', NULL, '另一議題的材料。', 0, 'private-author', 'private@example.test');
      INSERT INTO ct_materials VALUES (7, 8, '另一來源乙', NULL, '另一議題的補充材料。', 0, 'private-author', 'private@example.test');
    `)
    auth.current = user('owner')
    const first = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(fixture.env, first.job_id, testStep())).toEqual({ status: 'ai_draft' })
    const second = (await (await send('POST', '/api/issues/8/evidence-jobs', { consent: true })).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(fixture.env, second.job_id, testStep())).toEqual({ status: 'ai_draft' })
    const liveSource = fixture.env.SOURCE_DB
    fixture.env.SOURCE_DB = {
      prepare(sql: string) {
        const statement = fixture.source.prepare(sql)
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
    fixture.app = new Hono<{ Bindings: EvidenceBindings }>()
    fixture.app.use('/api/*', apiCsrf)
    registerEvidenceRoutes(fixture.app)
    expect((await send('GET', `/api/evidence-jobs/${first.job_id}`)).status).toBe(503)
    fixture.env.SOURCE_DB = liveSource
    expect((await send('GET', `/api/evidence-jobs/${first.job_id}`)).status).toBe(200)
    fixture.source.sqlite.prepare('UPDATE ct_materials SET abuse_flagged = 3 WHERE id = 6').run()
    expect((await send('POST', '/api/evidence-maintenance/reconcile', {})).status).toBe(403)
    auth.current = user('admin', 'admin')
    expect((await send('POST', '/api/evidence-maintenance/reconcile', {})).status).toBe(200)
    expect(await new EvidenceStore(fixture.local.asD1()).getJob(second.job_id, 'owner')).toMatchObject({ status: 'withdrawn' })
  })

  it('一般輪詢不重啟進行中工作，也不因 instance 暫時不存在而建立新工作', async () => {
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    const store = new EvidenceStore(fixture.local.asD1())
    const job = await store.getJob(created.job_id, 'owner')
    expect(fixture.workflowCreates).toBe(1)
    for (const status of ['running', 'waiting'] as const) {
      fixture.instances.set(job!.executionId, status)
      expect(await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json()).toMatchObject({ status: 'queued' })
    }
    fixture.instances.delete(job!.executionId)
    expect(await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json()).toMatchObject({ status: 'queued' })
    expect(fixture.restarts).toBe(0)
    expect(fixture.workflowCreates).toBe(1)
    expect(fixture.recordedRequests).toHaveLength(0)
  })

  it.each([
    { observation: 'missing', retryOwner: 'owner' },
    { observation: 'unknown', retryOwner: 'owner' },
    { observation: 'missing', retryOwner: 'other' },
  ] as const)('首次 Workflow create 失敗後，$retryOwner 重送 admission 可恢復 $observation instance 且不重複預留', async ({ observation, retryOwner }) => {
    const originalCreate = fixture.env.EVIDENCE_WORKFLOW.create.bind(fixture.env.EVIDENCE_WORKFLOW)
    let creates = 0
    let scheduledJobId: string | undefined
    fixture.env.EVIDENCE_WORKFLOW.create = (async options => {
      if (++creates === 1) throw new Error('workflow_create_unavailable')
      scheduledJobId = options?.params?.jobId
      return originalCreate(options)
    }) as typeof fixture.env.EVIDENCE_WORKFLOW.create
    auth.current = user('owner')
    const failed = await send('POST', '/api/issues/7/evidence-jobs', { consent: true })
    expect(failed.status).toBe(503)
    expect(await failed.json()).toEqual({ error: 'service_unavailable' })
    const admitted = fixture.local.sqlite.prepare('SELECT id, execution_id FROM ct_ai_jobs').get() as { id: string; execution_id: string }
    const store = new EvidenceStore(fixture.local.asD1())
    const before = await store.getJob(admitted.id, 'owner')
    expect(before).toMatchObject({ status: 'queued', usage: { attempts: 0, uncertain: 0 } })
    if (observation === 'unknown') fixture.instances.set(admitted.execution_id, 'unknown')
    auth.current = user(retryOwner)
    const retried = await send('POST', '/api/issues/7/evidence-jobs', { consent: true })
    expect(retried.status).toBe(202)
    const result = (await retried.json()) as { job_id: string }
    expect(result).toMatchObject({ status: 'queued', cache: 'joined' })
    expect(result.job_id === admitted.id).toBe(retryOwner === 'owner')
    expect((await store.getJob(result.job_id, retryOwner))!.executionId).toBe(admitted.execution_id)
    expect(scheduledJobId).toBe(admitted.id)
    expect(creates).toBe(2)
    expect(fixture.instances.get(admitted.execution_id)).toBe('running')
    expect((await store.getJob(admitted.id, 'owner'))!.usage).toEqual(before!.usage)
    expect(fixture.local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_jobs').get()).toMatchObject({ n: retryOwner === 'owner' ? 1 : 2 })
    for (const table of ['ct_ai_executions', 'ct_ai_usage']) {
      expect(fixture.local.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()).toMatchObject({ n: 1 })
    }
    expect(fixture.recordedRequests).toHaveLength(0)
  })

  it('Workflow create 失敗且查詢仍 unknown 時回 503，保留原 admission 待明確重送恢復', async () => {
    const originalGet = fixture.env.EVIDENCE_WORKFLOW.get.bind(fixture.env.EVIDENCE_WORKFLOW)
    const originalCreate = fixture.env.EVIDENCE_WORKFLOW.create.bind(fixture.env.EVIDENCE_WORKFLOW)
    let creates = 0
    fixture.env.EVIDENCE_WORKFLOW.get = (async () => ({
      async status() {
        return { status: 'unknown' }
      },
    })) as unknown as typeof fixture.env.EVIDENCE_WORKFLOW.get
    fixture.env.EVIDENCE_WORKFLOW.create = (async options => {
      if (++creates < 3) throw new Error('workflow_create_unavailable')
      return originalCreate(options)
    }) as typeof fixture.env.EVIDENCE_WORKFLOW.create
    auth.current = user('owner')
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await send('POST', '/api/issues/7/evidence-jobs', { consent: true })
      expect(response.status).toBe(503)
      expect(await response.json()).toEqual({ error: 'service_unavailable' })
    }
    const admitted = fixture.local.sqlite.prepare('SELECT id FROM ct_ai_jobs').get() as { id: string }
    const store = new EvidenceStore(fixture.local.asD1())
    const before = await store.getJob(admitted.id, 'owner')
    expect(before).toMatchObject({ status: 'queued', usage: { attempts: 0, uncertain: 0 } })
    fixture.env.EVIDENCE_WORKFLOW.get = originalGet
    const recovered = await send('POST', '/api/issues/7/evidence-jobs', { consent: true })
    expect(recovered.status).toBe(202)
    expect(await recovered.json()).toMatchObject({ job_id: admitted.id, status: 'queued', cache: 'joined' })
    expect(creates).toBe(3)
    expect((await store.getJob(admitted.id, 'owner'))!.usage).toEqual(before!.usage)
    for (const table of ['ct_ai_jobs', 'ct_ai_executions', 'ct_ai_usage']) {
      expect(fixture.local.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()).toMatchObject({ n: 1 })
    }
    expect(fixture.recordedRequests).toHaveLength(0)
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
    await expect(runEvidenceWorkflow(fixture.env, created.job_id, brokenCleanup.step)).rejects.toThrow('evidence_workflow_cleanup_failed')
    expect(validated).toBe(true)
    for (const name of ['finish-generation-disputes', 'fail-workflow']) {
      expect(brokenCleanup.attempts.get(name)).toBe(4)
      expect(brokenCleanup.configs.get(name)).toMatchObject({ retries: { limit: 3, delay: '1 second', backoff: 'exponential' }, timeout: '30 seconds' })
    }
    const store = new EvidenceStore(fixture.local.asD1())
    const before = await store.getJob(created.job_id, 'owner')
    expect(before).toMatchObject({ status: 'generating', usage: { attempts: 5, uncertain: 0 } })
    const savedRaw = await store.listArtifacts(before!.executionId, 'raw')
    const savedSections = (await store.listArtifacts(before!.executionId, 'generation')).filter(item => object(item.payload).stage === 'generation_section')
    expect(savedRaw).toHaveLength(5)
    expect(savedSections).toHaveLength(2)
    fixture.instances.set(before!.executionId, state)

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
    expect(fixture.local.sqlite.prepare("SELECT step_key, state FROM ct_ai_usage WHERE step_key LIKE 'generate:%' ORDER BY step_key").all()).toEqual([
      { step_key: 'generate:consensus', state: 'settled' },
      { step_key: 'generate:disputes', state: 'settled' },
    ])
    expect(fixture.recordedRequests).toHaveLength(5)
    expect(fixture.workflowCreates).toBe(1)
    expect(fixture.restarts).toBe(0)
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
      expect(await runEvidenceWorkflow(fixture.env, created.job_id, workflow.step)).toEqual({ status: 'failed' })
      expect(workflow.attempts.get('finish-generation-disputes')).toBe(4)
      expect(workflow.attempts.get('fail-workflow')).toBe(2)
      expect(markCalls).toBe(2)
      const response = await send('GET', `/api/evidence-jobs/${created.job_id}`)
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ status: 'failed', error_code: 'internal_error', usage: { attempts: 5, uncertain: 0, reservedMicroUsd: 0 } })
      expect(fixture.local.sqlite.prepare("SELECT step_key, state FROM ct_ai_usage WHERE step_key LIKE 'generate:%' ORDER BY step_key").all()).toEqual([
        { step_key: 'generate:consensus', state: 'settled' },
        { step_key: 'generate:disputes', state: 'settled' },
      ])
      expect(fixture.recordedRequests).toHaveLength(5)
    } finally {
      mark.mockRestore()
    }
  })

  it.each(['poll', 'startup', 'maintenance'] as const)('%s：native 查詢失聯或 unknown 不誤判在途工作，明確終態才保留未知預留', async scenario => {
    const { promise: waiting, resolve: release } = Promise.withResolvers<void>()
    const { promise: called, resolve: started } = Promise.withResolvers<void>()
    let disputeCalls = 0
    fixture.aiRun = async (modelName, input) => {
      if (generationPayload(modelName, input)?.section === 'disputes') {
        disputeCalls++
        started()
        await waiting
      }
      return model(modelName, input)
    }
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    const running = runEvidenceWorkflow(fixture.env, created.job_id, testStep())
    await called
    const store = new EvidenceStore(fixture.local.asD1())
    const before = await store.getJob(created.job_id, 'owner')
    try {
      const attempt = fixture.local.sqlite.prepare("SELECT state, estimate_micro_usd, actual_micro_usd FROM ct_ai_usage WHERE step_key = 'generate:disputes'").get() as {
        state: string
        estimate_micro_usd: number
        actual_micro_usd: number | null
      }
      expect(attempt).toMatchObject({ state: 'started', actual_micro_usd: null })
      for (const probe of ['running', 'waiting', 'get', 'status', 'unknown'] as const) {
        fixture.workflowProbeFailure = probe === 'get' || probe === 'status' ? probe : null
        fixture.instances.set(before!.executionId, probe === 'unknown' ? 'unknown' : probe === 'waiting' ? 'waiting' : 'running')
        if (scenario === 'startup') {
          fixture.app = new Hono<{ Bindings: EvidenceBindings }>()
          fixture.app.use('/api/*', apiCsrf)
          registerEvidenceRoutes(fixture.app)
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
        expect(fixture.local.sqlite.prepare("SELECT state, estimate_micro_usd, actual_micro_usd FROM ct_ai_usage WHERE step_key = 'generate:disputes'").get()).toMatchObject(attempt)
      }
      fixture.workflowProbeFailure = null
      fixture.instances.set(before!.executionId, 'terminated')
      const response = await send('GET', `/api/evidence-jobs/${created.job_id}`)
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({
        status: 'failed',
        error_code: 'provider_uncertain',
        usage: { attempts: 5, actualMicroUsd: before!.usage.actualMicroUsd, reservedMicroUsd: attempt.estimate_micro_usd, uncertain: 1 },
      })
      expect(fixture.local.sqlite.prepare("SELECT state, actual_micro_usd FROM ct_ai_usage WHERE step_key = 'generate:disputes'").get()).toMatchObject({ state: 'unknown', actual_micro_usd: null })
      expect(disputeCalls).toBe(1)
      expect(fixture.recordedRequests).toHaveLength(4)
      expect(fixture.workflowCreates).toBe(1)
      expect(fixture.restarts).toBe(0)
    } finally {
      release()
      await running
    }
    const after = await store.getJob(created.job_id, 'owner')
    expect(after).toMatchObject({ status: 'failed', errorCode: 'provider_uncertain', usage: { attempts: 5, reservedMicroUsd: 0, uncertain: 0 } })
    expect(after!.usage.actualMicroUsd).toBeGreaterThan(before!.usage.actualMicroUsd)
    expect(await store.listArtifacts(before!.executionId, 'raw')).toHaveLength(4)
    expect(disputeCalls).toBe(1)
    expect(fixture.recordedRequests).toHaveLength(5)
    expect(fixture.local.sqlite.prepare("SELECT COUNT(*) AS n FROM ct_ai_usage WHERE step_key = 'generate:positions'").get()).toMatchObject({ n: 0 })
  })

  it('設定指紋改變後舊工作不混入新 prompt，未付費預留得釋放', async () => {
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    const store = new EvidenceStore(fixture.local.asD1())
    const job = await store.getJob(created.job_id, 'owner')
    const snapshot = await store.getSnapshot(job!.executionId)
    const manifest = structuredClone(snapshot!.manifest)
    const settings = manifest.settings as { hashes: { config: string } }
    settings.hashes.config = '0'.repeat(64)
    fixture.local.sqlite.prepare('UPDATE ct_ai_executions SET manifest = ? WHERE id = ?').run(JSON.stringify(manifest), job!.executionId)
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'failed' })
    expect(await store.getJob(created.job_id, 'owner')).toMatchObject({ status: 'failed', errorCode: 'configuration_changed' })
    expect(fixture.recordedRequests).toHaveLength(0)
    expect((await store.budget()).committedMicroUsd).toBe(0)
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
    const interrupted = runEvidenceWorkflow(fixture.env, created.job_id, stalledStep)
    await paused
    const store = new EvidenceStore(fixture.local.asD1())
    const job = await store.getJob(created.job_id, 'owner')
    expect(job?.status).toBe(pausedStep === 'compare-0' ? 'comparing' : 'generating')
    const oldRaw = await store.listArtifacts(job!.executionId, 'raw')
    const beforeCount = pausedStep === 'compare-0' ? 3 : 4
    expect(oldRaw).toHaveLength(beforeCount)
    expect(fixture.recordedRequests).toHaveLength(beforeCount)
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'ai_draft' })
    const afterRaw = await store.listArtifacts(job!.executionId, 'raw')
    expect(afterRaw).toHaveLength(8)
    expect(afterRaw.slice(0, beforeCount).map(item => item.id)).toEqual(oldRaw.map(item => item.id))
    expect(fixture.recordedRequests).toHaveLength(8)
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
      expect(await runEvidenceWorkflow(fixture.env, created.job_id, failingStep.step)).toEqual({ status: 'failed' })
      expect(validated).toBe(true)
      expect(injections).toBe(fault === 'invalid_input' ? 1 : 4)
      expect(failingStep.attempts.get(stepName)).toBe(fault === 'invalid_input' ? 1 : 4)
      expect(failingStep.configs.get(stepName)).toMatchObject({ retries: { limit: 3, delay: '1 second', backoff: 'exponential' }, timeout: '30 seconds' })
      for (const [name, config] of failingStep.configs) {
        if (/^(extract|compare|generate)-/.test(name)) expect(config).toMatchObject({ retries: { limit: 0 }, timeout: '10 minutes' })
      }
      const attempts = fixture.local.sqlite.prepare('SELECT id, step_key, state, actual_micro_usd FROM ct_ai_usage ORDER BY step_key').all() as Array<{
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
      const store = new EvidenceStore(fixture.local.asD1())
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
      expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'failed' })
      expect(fixture.recordedRequests).toHaveLength(5)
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
      expect(await runEvidenceWorkflow(fixture.env, created.job_id, workflow.step)).toEqual({ status: 'ai_draft' })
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
      const store = new EvidenceStore(fixture.local.asD1())
      const job = await store.getJob(created.job_id, 'owner')
      const raw = await store.listArtifacts(job!.executionId, 'raw')
      const sections = (await store.listArtifacts(job!.executionId, 'generation')).filter(item => object(item.payload).stage === 'generation_section')
      const events = (await store.listArtifacts(job!.executionId, 'diagnostics')).map(item => object(item.payload))
      expect(raw).toHaveLength(8)
      expect(sections).toHaveLength(3)
      for (const section of ['consensus', 'disputes', 'positions']) {
        expect(events.filter(event => event.stage === 'generation' && event.phase === 'finished' && object(event.outcome).section === section)).toHaveLength(1)
      }
      const usage = fixture.local.sqlite.prepare('SELECT step_key, state, actual_micro_usd FROM ct_ai_usage ORDER BY step_key').all() as Array<{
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
      expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'ai_draft' })
      expect(fixture.recordedRequests).toHaveLength(8)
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
    const interrupted = runEvidenceWorkflow(fixture.env, created.job_id, replayableStep)
    await paused
    try {
      const store = new EvidenceStore(fixture.local.asD1())
      const job = await store.getJob(created.job_id, 'owner')
      const beforeRaw = await store.listArtifacts(job!.executionId, 'raw')
      const beforeSections = (await store.listArtifacts(job!.executionId, 'generation')).filter(item => object(item.payload).stage === 'generation_section')
      const beforeUsage = fixture.local.sqlite.prepare("SELECT id, step_key, state, actual_micro_usd FROM ct_ai_usage WHERE step_key IN ('generate:consensus', 'generate:disputes') ORDER BY step_key").all()
      expect(beforeRaw).toHaveLength(5)
      expect(beforeSections).toHaveLength(2)
      expect(await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json()).toMatchObject({
        status: 'generating',
        generation_progress: { sections: { consensus: { status: 'completed' }, disputes: { status: 'completed' } } },
      })
      expect(await runEvidenceWorkflow(fixture.env, created.job_id, replayableStep)).toEqual({ status: 'ai_draft' })
      expect(finishRuns).toBe(2)
      const afterRaw = await store.listArtifacts(job!.executionId, 'raw')
      const afterSections = (await store.listArtifacts(job!.executionId, 'generation')).filter(item => object(item.payload).stage === 'generation_section')
      expect(afterRaw).toHaveLength(8)
      expect(afterRaw.slice(0, beforeRaw.length)).toEqual(beforeRaw)
      expect(afterSections.slice(0, beforeSections.length)).toEqual(beforeSections)
      expect(fixture.local.sqlite.prepare("SELECT id, step_key, state, actual_micro_usd FROM ct_ai_usage WHERE step_key IN ('generate:consensus', 'generate:disputes') ORDER BY step_key").all()).toEqual(
        beforeUsage
      )
      const events = (await store.listArtifacts(job!.executionId, 'diagnostics')).map(item => object(item.payload))
      for (const section of ['consensus', 'disputes']) {
        expect(events.filter(event => event.stage === 'generation' && event.phase === 'finished' && object(event.outcome).section === section)).toHaveLength(1)
      }
      expect(fixture.recordedRequests).toHaveLength(8)
      expect(await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json()).toMatchObject({ status: 'ai_draft', usage: { attempts: 8, uncertain: 0 } })
    } finally {
      release()
      await interrupted
    }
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
    fixture.aiRun = async (modelName, input) => {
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
    const interrupted = runEvidenceWorkflow(fixture.env, created.job_id, testStep())
    await called
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'failed' })
    const store = new EvidenceStore(fixture.local.asD1())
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

  it.each(['plan-completion', 'complete-draft', 'validate-completion', 'prepare-introduction', 'generate-introduction', 'validate-introduction'])('%s 工件已存但 checkpoint 遺失時重放復用，不重付或重做驗證結果', async pausedStep => {
    fixture.aiRun = model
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
    const interrupted = runEvidenceWorkflow(fixture.env, created.job_id, stalled)
    await paused
    const store = new EvidenceStore(fixture.local.asD1())
    const job = await store.getJob(created.job_id, 'owner')
    const rawBefore = await store.listArtifacts(job!.executionId, 'raw')
    const resultBefore = (await store.listArtifacts(job!.executionId, 'generation')).filter(item => object(item.payload).stage === 'completion_result')
    expect(rawBefore).toHaveLength(pausedStep === 'plan-completion' ? 6 : ['generate-introduction', 'validate-introduction'].includes(pausedStep) ? 8 : 7)
    expect(resultBefore).toHaveLength(['plan-completion', 'complete-draft'].includes(pausedStep) ? 0 : 1)
    try {
      expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'ai_draft' })
      const rawAfter = await store.listArtifacts(job!.executionId, 'raw')
      expect(rawAfter).toHaveLength(8)
      expect(rawAfter.slice(0, rawBefore.length).map(item => item.id)).toEqual(rawBefore.map(item => item.id))
      const artifacts = await store.listArtifacts(job!.executionId, 'generation')
      expect(artifacts.filter(item => object(item.payload).stage === 'completion_plan')).toHaveLength(1)
      const results = artifacts.filter(item => object(item.payload).stage === 'completion_result')
      expect(results).toHaveLength(1)
      expect(artifacts.filter(item => object(item.payload).stage === 'introduction_result')).toHaveLength(1)
      if (resultBefore.length) expect(results[0].id).toBe(resultBefore[0].id)
      expect(fixture.local.sqlite.prepare("SELECT COUNT(*) AS n FROM ct_ai_usage WHERE step_key = 'complete:draft'").get()).toMatchObject({ n: 1 })
      expect(fixture.recordedRequests).toHaveLength(8)
    } finally {
      release()
      await interrupted
    }
    expect((await store.getJob(created.job_id, 'owner'))?.status).toBe('ai_draft')
  })

  it('補完進行中冷重放遇到無原始工件的嘗試，只標未知並失敗，不重打模型', async () => {
    const { promise: waiting, resolve: release } = Promise.withResolvers<void>()
    const { promise: called, resolve: started } = Promise.withResolvers<void>()
    let calls = 0
    fixture.aiRun = async (modelName, input) => {
      if (generationPayload(modelName, input)?.operation === 'fill_missing_fields') {
        calls++
        started()
        await waiting
      }
      return model(modelName, input)
    }
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    const interrupted = runEvidenceWorkflow(fixture.env, created.job_id, testStep())
    await called
    try {
      expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'failed' })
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
      fixture.local.sqlite.prepare("SELECT COUNT(*) AS n FROM ct_ai_artifacts a JOIN ct_ai_usage u ON a.attempt_id = u.id WHERE u.step_key = 'complete:draft' AND a.payload IS NOT NULL").get()
    ).toMatchObject({ n: 0 })
  })
})
