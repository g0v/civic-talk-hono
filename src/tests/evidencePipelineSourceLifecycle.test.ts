// 驗證來源撤下、清除與停權防線，以及競態下的資料交付。
import { auth, user, useEvidencePipelineFixture } from './evidencePipelineFixture'
import type { WorkflowStep } from 'cloudflare:workers'
import { describe, expect, it, vi } from 'vite-plus/test'
import { runEvidenceWorkflow } from '../ai/runner'
import { EvidenceStore } from '../ai/store'
import { SOURCE_NAMESPACE } from '../ai/source'
import type { CompletedDraft } from '../ai/generation'
import { GENERATION_MODEL, generationPayload, object } from './evidencePipelineModelFixture'

const fixture = useEvidencePipelineFixture()
const { send, testStep, retryingStep, model, addThirdMaterial, summaryState, requestSummary, createSummary, clearIssueCooldown, partialSummaryModel } = fixture

describe('evidence API 與實際 SQLite 工作流', () => {
  it('來源查核失聯、隱藏及變更時不得交付任何舊快照', async () => {
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'ai_draft' })
    const liveSource = fixture.env.SOURCE_DB
    fixture.env.SOURCE_DB = {
      prepare() {
        throw new Error('offline')
      },
    } as unknown as D1Database
    const unavailable = await send('GET', `/api/evidence-jobs/${created.job_id}?include_extraction=1`)
    expect(unavailable.status).toBe(503)
    expect(await unavailable.text()).not.toContain('支持再生能源')
    fixture.env.SOURCE_DB = liveSource
    fixture.source.sqlite.prepare('UPDATE ct_materials SET abuse_flagged = 3 WHERE id = 2').run()
    const hidden = await send('GET', `/api/evidence-jobs/${created.job_id}?include_extraction=1`)
    const payload = (await hidden.json()) as { status: string; error_code: string }
    expect(payload).toMatchObject({ status: 'withdrawn', error_code: 'source_withdrawn' })
    expect(JSON.stringify(payload)).not.toContain('支持再生能源')
    fixture.source.sqlite.prepare('UPDATE ct_materials SET abuse_flagged = 0, content = ? WHERE id = 2').run('來源內容已變更。')
    auth.current = user('admin', 'admin')
    expect((await send('POST', '/api/evidence-maintenance/reconcile', {})).status).toBe(200)
    auth.current = user('owner')
    const stale = (await (await send('GET', `/api/evidence-jobs/${created.job_id}?include_extraction=1`)).json()) as { status: string; error_code: string }
    expect(stale).toMatchObject({ status: 'withdrawn', error_code: 'source_stale' })
    expect(JSON.stringify(stale)).not.toContain('支持再生能源')
    fixture.source.sqlite.prepare('DELETE FROM ct_materials WHERE id = 2').run()
    const erased = (await (await send('GET', `/api/evidence-jobs/${created.job_id}?include_extraction=1`)).json()) as { status: string }
    expect(erased.status).toBe('erased')
    expect(fixture.local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_artifacts WHERE payload IS NOT NULL').get()).toMatchObject({ n: 0 })
  })

  it.each([
    { disposition: 'erased', resource: 'job' },
    { disposition: 'withdrawn', resource: 'job' },
    { disposition: 'erased', resource: 'revisions' },
    { disposition: 'withdrawn', resource: 'revisions' },
  ] as const)('$resource 最後一次快照讀取後觀察到 $disposition 時不交付舊正文', async ({ disposition, resource }) => {
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'ai_draft' })
    const store = new EvidenceStore(fixture.local.asD1())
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
        expect(fixture.local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_sources WHERE payload IS NOT NULL').get()).toMatchObject({ n: 0 })
        expect(fixture.local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_artifacts WHERE payload IS NOT NULL').get()).toMatchObject({ n: 0 })
      }
    } finally {
      release()
      await pending.catch(() => undefined)
      barrier.mockRestore()
    }
  })

  it.each(['withdrawn', 'erased', 'suspended'] as const)('爭點驗證後遇 %s 防線即停止，不重試或啟動後續分項', async disposition => {
    const revokeAfterValidation = retryingStep(async (name, _attempt, callback) => {
      const result = await callback()
      if (name === 'validate-generation-disputes') {
        if (disposition === 'withdrawn') fixture.source.sqlite.prepare('UPDATE ct_materials SET abuse_flagged = 3 WHERE id = 2').run()
        else if (disposition === 'erased') await new EvidenceStore(fixture.local.asD1()).eraseSource({ namespace: SOURCE_NAMESPACE, kind: 'material', id: 2, reason: 'request' })
        else
          fixture.env.DB_AUTH = {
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
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, revokeAfterValidation.step)).toEqual({ status: 'failed' })
    expect(revokeAfterValidation.configs.get('finish-generation-disputes')).toMatchObject({ retries: { limit: 3 }, timeout: '30 seconds' })
    expect(revokeAfterValidation.attempts.get('finish-generation-disputes')).toBe(1)
    expect(revokeAfterValidation.attempts.has('prepare-generation-positions')).toBe(false)
    const body = object(await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json())
    const expectedStatus = disposition === 'suspended' ? 'failed' : disposition
    expect(body).toMatchObject({ status: expectedStatus, usage: { attempts: 5, uncertain: 0 } })
    if (disposition === 'suspended') expect(body).toMatchObject({ error_code: 'account_suspended' })
    else for (const field of ['data', 'sources', 'evidence', 'generation_artifact', 'provenance', 'diagnostics']) expect(body).not.toHaveProperty(field)
    expect(body).not.toHaveProperty('data')
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: expectedStatus })
    expect(fixture.local.sqlite.prepare("SELECT step_key, state FROM ct_ai_usage WHERE step_key LIKE 'generate:%' ORDER BY step_key").all()).toEqual([
      { step_key: 'generate:consensus', state: 'settled' },
      { step_key: 'generate:disputes', state: 'settled' },
    ])
    if (disposition === 'erased') expect(fixture.local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_artifacts WHERE payload IS NOT NULL').get()).toMatchObject({ n: 0 })
    expect(fixture.recordedRequests).toHaveLength(5)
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
    fixture.aiRun = async (modelName, input) => {
      started()
      await waiting
      return model(modelName, input)
    }
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    const running = runEvidenceWorkflow(fixture.env, created.job_id, testStep())
    await called
    expect((await send('POST', '/api/evidence-maintenance/erase', { kind: 'material', id: 2 })).status).toBe(403)
    auth.current = user('admin', 'admin')
    expect((await send('POST', '/api/evidence-maintenance/erase', { kind: 'material', id: 2 })).status).toBe(200)
    auth.current = user('owner')
    release()
    await running
    const job = (await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json()) as { status: string }
    expect(job.status).toBe('erased')
    expect(fixture.local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_artifacts WHERE payload IS NOT NULL').get()).toMatchObject({ n: 0 })
    expect(fixture.local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_sources WHERE payload IS NOT NULL').get()).toMatchObject({ n: 0 })
    expect(fixture.local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_revisions WHERE payload IS NOT NULL OR diff IS NOT NULL').get()).toMatchObject({ n: 0 })
    expect(JSON.stringify(fixture.stepOutputs)).not.toContain('支持再生能源')
    expect(fixture.local.sqlite.prepare('SELECT state FROM ct_ai_usage').get()).toMatchObject({ state: 'settled' })
  })

  it('已保存共識後來源清除，後段回應與成功分項均不可復活', async () => {
    let generationCalls = 0
    fixture.aiRun = async (modelName, input) => {
      if (modelName === GENERATION_MODEL) {
        generationCalls++
        if (generationPayload(modelName, input)?.section === 'disputes') {
          await new EvidenceStore(fixture.local.asD1()).eraseSource({ namespace: SOURCE_NAMESPACE, kind: 'material', id: 2, reason: 'request' })
        }
      }
      return model(modelName, input)
    }
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'failed' })
    expect(await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json()).toMatchObject({ status: 'erased' })
    expect(generationCalls).toBe(2)
    expect(fixture.local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_artifacts WHERE payload IS NOT NULL').get()).toMatchObject({ n: 0 })
    expect(fixture.local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_sources WHERE payload IS NOT NULL').get()).toMatchObject({ n: 0 })
    expect(JSON.stringify(fixture.stepOutputs)).not.toContain('支持再生能源')
  })

  it('第一段完成後申請者被停權，不再啟動其他段或交付有效草稿', async () => {
    const suspendStep = {
      async do(name: string, _config: unknown, callback: () => Promise<unknown>) {
        const result = await callback()
        if (name === 'validate-generation-consensus') {
          fixture.env.DB_AUTH = {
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
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, suspendStep)).toEqual({ status: 'failed' })
    const detail = object(await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json())
    expect(detail).toMatchObject({ status: 'failed', error_code: 'account_suspended', usage: { attempts: 4 } })
    expect(detail.data).toBeUndefined()
  })

  it('規劃補完後來源已清除，不啟動額外付費或復活任何正文', async () => {
    fixture.aiRun = model
    const eraseStep = {
      async do(name: string, _config: unknown, callback: () => Promise<unknown>) {
        const result = await callback()
        if (name === 'plan-completion') {
          await new EvidenceStore(fixture.local.asD1()).eraseSource({ namespace: SOURCE_NAMESPACE, kind: 'material', id: 2, reason: 'request' })
        }
        return result
      },
    } as unknown as WorkflowStep
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, eraseStep)).toEqual({ status: 'failed' })
    expect(await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json()).toMatchObject({ status: 'erased' })
    expect(fixture.recordedRequests).toHaveLength(6)
    expect(fixture.local.sqlite.prepare("SELECT COUNT(*) AS n FROM ct_ai_usage WHERE step_key = 'complete:draft'").get()).toMatchObject({ n: 0 })
    expect(fixture.local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_artifacts WHERE payload IS NOT NULL').get()).toMatchObject({ n: 0 })
    expect(JSON.stringify(fixture.stepOutputs)).not.toContain('支持再生能源')
  })

  it('補完呼叫中清除來源，延遲回應與已存計畫、分項均不得復活', async () => {
    const { promise: waiting, resolve: release } = Promise.withResolvers<void>()
    const { promise: called, resolve: started } = Promise.withResolvers<void>()
    fixture.aiRun = async (modelName, input) => {
      if (generationPayload(modelName, input)?.operation === 'fill_missing_fields') {
        started()
        await waiting
      }
      return model(modelName, input)
    }
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    const running = runEvidenceWorkflow(fixture.env, created.job_id, testStep())
    await called
    try {
      await new EvidenceStore(fixture.local.asD1()).eraseSource({ namespace: SOURCE_NAMESPACE, kind: 'material', id: 2, reason: 'request' })
    } finally {
      release()
      expect(await running).toEqual({ status: 'failed' })
    }
    const detail = object(await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json())
    expect(detail).toMatchObject({ status: 'erased' })
    expect(detail.data).toBeUndefined()
    expect(fixture.local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_sources WHERE payload IS NOT NULL').get()).toMatchObject({ n: 0 })
    expect(fixture.local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_artifacts WHERE payload IS NOT NULL').get()).toMatchObject({ n: 0 })
    expect(JSON.stringify(fixture.stepOutputs)).not.toContain('支持再生能源')
    expect(JSON.stringify(fixture.stepOutputs)).not.toContain('補完欄位。')
  })

  it.each(['plan-completion', 'complete-draft'])('%s 後帳號停權，不繼續補完或交付資料', async suspendedAfter => {
    fixture.aiRun = model
    const suspendStep = {
      async do(name: string, _config: unknown, callback: () => Promise<unknown>) {
        const result = await callback()
        if (name === suspendedAfter)
          fixture.env.DB_AUTH = {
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
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, suspendStep)).toEqual({ status: 'failed' })
    const detail = object(await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json())
    expect(detail).toMatchObject({ status: 'failed', error_code: 'account_suspended', generation_progress: { completion: { status: 'failed', reason: 'account_suspended' } } })
    expect(detail.data).toBeUndefined()
    expect(fixture.recordedRequests).toHaveLength(suspendedAfter === 'plan-completion' ? 6 : 7)
    expect(fixture.local.sqlite.prepare("SELECT COUNT(*) AS n FROM ct_ai_usage WHERE step_key = 'complete:draft'").get()).toMatchObject({ n: suspendedAfter === 'plan-completion' ? 0 : 1 })
  })
})

describe('私人議題摘要與持久化工作流（#210）', () => {
  it.each([
    { status: 'ai_draft', disposition: 'hidden' },
    { status: 'ai_draft', disposition: 'changed' },
    { status: 'ai_draft', disposition: 'deleted' },
    { status: 'partial_draft', disposition: 'hidden' },
    { status: 'partial_draft', disposition: 'changed' },
    { status: 'partial_draft', disposition: 'deleted' },
  ] as const)('$status 來源 $disposition 後不再交付並移除摘要複本', async ({ status, disposition }) => {
    auth.current = user('owner')
    if (status === 'partial_draft') fixture.aiRun = partialSummaryModel
    const created = await createSummary(0)
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status })
    const before = await summaryState()
    expect(before.has_summary).toBe(true)
    if (disposition === 'hidden') fixture.source.sqlite.exec('UPDATE ct_materials SET abuse_flagged = 3 WHERE id = 2')
    if (disposition === 'changed') fixture.source.sqlite.exec("UPDATE ct_materials SET content = '變更後的內容。' WHERE id = 2")
    if (disposition === 'deleted') fixture.source.sqlite.exec('DELETE FROM ct_materials WHERE id = 2')
    const after = await summaryState()
    expect(after).toMatchObject({ has_summary: false, summary: null, job: { status: disposition === 'deleted' ? 'erased' : 'withdrawn' } })
    expect(after.version).toBeGreaterThan(before.version)
    expect(fixture.local.sqlite.prepare('SELECT ai_summaries FROM ct_issues WHERE id = 7').get()).toEqual({ ai_summaries: '{}' })
    if (disposition === 'deleted') expect(fixture.local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_artifacts WHERE payload IS NOT NULL').get()).toEqual({ n: 0 })
  })

  it('再次申請前發現先前摘要的來源已清除，先清除副本並要求重新確認版本', async () => {
    auth.current = user('owner')
    const created = await createSummary(0)
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'ai_draft' })
    const before = await summaryState()
    fixture.source.sqlite.exec('DELETE FROM ct_materials WHERE id = 2')
    const response = await requestSummary(before.version)
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'summary_conflict' })
    expect(fixture.local.sqlite.prepare('SELECT ai_summaries FROM ct_issues WHERE id = 7').get()).toEqual({ ai_summaries: '{}' })
    expect(fixture.local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_executions').get()).toEqual({ n: 1 })
    expect(fixture.workflowCreates).toBe(1)
  })

  it('來源查核失聯時 fail closed，不交付或刪除既有摘要', async () => {
    auth.current = user('owner')
    const created = await createSummary(0)
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'ai_draft' })
    const before = await summaryState()
    const savedSource = fixture.env.SOURCE_DB
    fixture.env.SOURCE_DB = { prepare() { throw new Error('private source detail') } } as unknown as D1Database
    const response = await send('GET', '/api/issues/7/evidence-summary?language=zh-TW')
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: 'service_unavailable' })
    fixture.env.SOURCE_DB = savedSource
    expect((await summaryState()).summary).toEqual(before.summary)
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
    const running = runEvidenceWorkflow(fixture.env, created.job_id, gated.step)
    await paused
    const callsBeforeRead = fixture.recordedRequests.length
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
        const saved = await new EvidenceStore(fixture.local.asD1()).getJob(created.job_id, 'owner')
        expect(body.generation_artifact).toMatchObject({ id: saved?.artifactId })
        expect(object(body.data).consensus).toMatchObject({ items: [{ Title: '相容主張。' }] })
      }
      expect(fixture.recordedRequests).toHaveLength(callsBeforeRead)
    } finally {
      release()
      await running.catch(() => undefined)
      summariesSpy.mockRestore()
      artifactSpy.mockRestore()
    }
  })

  it.each(['ai_draft', 'partial_draft'] as const)('來源清除與 GET 競態時，已讀取的 %s 摘要不會送出', async status => {
    auth.current = user('owner')
    if (status === 'partial_draft') fixture.aiRun = partialSummaryModel
    const created = await createSummary(0)
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status })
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
      await new EvidenceStore(fixture.local.asD1()).eraseSource({ namespace: SOURCE_NAMESPACE, kind: 'material', id: 2, reason: 'request' })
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
    expect(await runEvidenceWorkflow(fixture.env, first.job_id, testStep())).toEqual({ status: 'ai_draft' })
    const initial = await summaryState()
    addThirdMaterial()
    clearIssueCooldown()
    const second = await createSummary(initial.version)
    const { promise: called, resolve: started } = Promise.withResolvers<void>()
    const { promise: waiting, resolve: release } = Promise.withResolvers<void>()
    let delayed = false
    fixture.aiRun = async (modelName, input) => {
      if (!delayed && modelName === '@cf/cloudflare/clairic') {
        delayed = true
        started()
        await waiting
      }
      return model(modelName, input)
    }
    const running = runEvidenceWorkflow(fixture.env, second.job_id, testStep())
    await called
    try {
      await new EvidenceStore(fixture.local.asD1()).eraseSource({ namespace: SOURCE_NAMESPACE, kind: 'material', id: 2, reason: 'request' })
    } finally {
      release()
      expect(await running).toEqual({ status: 'failed' })
    }
    expect(await summaryState()).toMatchObject({ has_summary: false, summary: null, job: { status: 'erased' } })
    expect(fixture.local.sqlite.prepare('SELECT ai_summaries FROM ct_issues WHERE id = 7').get()).toEqual({ ai_summaries: '{}' })
    expect(fixture.local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_artifacts WHERE payload IS NOT NULL').get()).toEqual({ n: 0 })
  })
})
