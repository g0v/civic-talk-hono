// 驗證私人議題摘要、語言版本、快取掛載及原子保存。
import { auth, user, useEvidencePipelineFixture } from './evidencePipelineFixture'
import { describe, expect, it, vi } from 'vite-plus/test'
import { runEvidenceWorkflow } from '../ai/runner'
import { EvidenceStore } from '../ai/store'
import { SOURCE_NAMESPACE } from '../ai/source'
import { createLocalDatabase } from './evidencePipelineDatabaseFixture'
import { generationPayload, object, responseMessage } from './evidencePipelineModelFixture'

const fixture = useEvidencePipelineFixture()
const { send, testStep, model, addThirdMaterial, summaryState, requestSummary, createSummary, clearIssueCooldown, partialSummaryModel } = fixture

describe('私人議題摘要與持久化工作流（#210）', () => {
  it('僅套 0018 時，有效空共識與爭點保留 no_findings、交付 partial 並保護既有完整摘要', async () => {
    fixture.local.sqlite.close()
    fixture.local = createLocalDatabase(false)
    fixture.env.DB = fixture.local.asD1()
    auth.current = user('owner')
    const first = await createSummary(0)
    expect(await runEvidenceWorkflow(fixture.env, first.job_id, testStep())).toEqual({ status: 'ai_draft' })
    const original = await summaryState()
    if (!original.summary) throw new TypeError('complete summary missing')
    const originalData = object(original.summary.data)
    for (const section of ['consensus', 'disputes', 'positions']) {
      expect(object(originalData[section]).items).toHaveLength(1)
    }
    expect(original.summary).toMatchObject({ job_id: first.job_id, status: 'ai_draft', review_required: true })
    const originalJson = fixture.local.sqlite.prepare('SELECT ai_summaries FROM ct_issues WHERE id = 7').get()
    addThirdMaterial()
    clearIssueCooldown()
    fixture.aiRun = async (modelName, input) => {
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
    const callsBefore = fixture.recordedRequests.length

    await runEvidenceWorkflow(fixture.env, next.job_id, testStep())

    const after = await summaryState()
    const detail = object(await (await send('GET', `/api/evidence-jobs/${next.job_id}`)).json())
    expect({
      status: detail.status,
      job: after.job,
      version: after.version,
      summary: after.summary,
      json: fixture.local.sqlite.prepare('SELECT ai_summaries FROM ct_issues WHERE id = 7').get(),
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
    expect(fixture.recordedRequests.length - callsBefore).toBe(9)
    const calls = fixture.recordedRequests.length
    expect(await runEvidenceWorkflow(fixture.env, next.job_id, testStep())).toEqual({ status: 'partial_draft' })
    expect(fixture.recordedRequests).toHaveLength(calls)
  })

  it('輸入只接受明確同意、支援語言與整數版本，不讀取來源或接受指定工作、素材及結果', async () => {
    auth.current = user('owner')
    const readSource = vi.fn(() => { throw new Error('不得讀取來源') })
    fixture.env.SOURCE_DB = { prepare: readSource } as unknown as D1Database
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
    expect(fixture.local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_jobs').get()).toEqual({ n: 0 })
    expect(fixture.workflowCreates).toBe(0)
  })

  it.each(['empty', 'one', 'hidden'])('素材 %s 時拒絕並且不建立工作、額度預留或冷卻', async scenario => {
    auth.current = user('owner')
    if (scenario === 'empty') fixture.source.sqlite.exec('DELETE FROM ct_materials')
    if (scenario === 'one') fixture.source.sqlite.exec('DELETE FROM ct_materials WHERE id = 4')
    if (scenario === 'hidden') fixture.source.sqlite.exec('UPDATE ct_materials SET abuse_flagged = 3 WHERE id = 4')
    const response = await requestSummary(0)
    expect(response.status).toBe(422)
    expect(await response.json()).toMatchObject({ error: scenario === 'empty' ? 'no_available_materials' : 'insufficient_materials' })
    for (const table of ['ct_ai_jobs', 'ct_ai_executions', 'ct_ai_usage', 'ct_ai_issue_cooldowns', 'ct_ai_summary_slots']) {
      expect(fixture.local.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()).toEqual({ n: 0 })
    }
    expect(fixture.workflowCreates).toBe(0)
    expect(fixture.recordedRequests).toEqual([])
  })

  it('只處理全部可用素材並列出隱藏排除項', async () => {
    auth.current = user('owner')
    addThirdMaterial()
    fixture.source.sqlite.exec('UPDATE ct_materials SET abuse_flagged = 3 WHERE id = 6')
    const created = await createSummary(0)
    expect(created.input_coverage).toEqual({ selection: 'all_eligible', material_ids: [2, 4], exclusions: [{ id: 6, reason: 'hidden' }] })
    const job = await new EvidenceStore(fixture.local.asD1()).getJob(created.job_id, 'owner')
    const snapshot = await new EvidenceStore(fixture.local.asD1()).getSnapshot(job!.executionId)
    expect(snapshot?.sources.filter(item => item.kind === 'material').map(item => item.id)).toEqual([2, 4])
  })

  it('本機沒有對應議題時不建立工作，也不讀取其他來源議題', async () => {
    auth.current = user('owner')
    const readSource = vi.fn(() => { throw new Error('不得讀取來源') })
    fixture.env.SOURCE_DB = { prepare: readSource } as unknown as D1Database
    const response = await send('POST', '/api/issues/999/evidence-summary', { consent: true, language: 'zh-TW', expected_version: 0 })
    expect(response.status).toBe(404)
    expect(readSource).not.toHaveBeenCalled()
    expect(fixture.local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_jobs').get()).toEqual({ n: 0 })
  })

  it.each(['ai_draft', 'partial_draft'] as const)('%s 無需瀏覽器維持連線，原子存入議題，且只有工作擁有者與管理員可讀', async status => {
    if (status === 'partial_draft') fixture.aiRun = partialSummaryModel
    auth.current = user('owner')
    expect(await summaryState()).toEqual({ version: 0, has_summary: false, job: null, summary: null })
    const created = await createSummary(0)
    expect(created).toMatchObject({ status: 'queued', cache: 'miss', input_coverage: { selection: 'all_eligible', material_ids: [2, 4], exclusions: [] } })
    expect(created.version).toBeGreaterThan(0)
    expect((await summaryState()).job).toEqual({ job_id: created.job_id, status: 'queued' })
    auth.current = user('other')
    expect(await summaryState()).toMatchObject({ has_summary: false, job: null, summary: null })

    expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status })
    const stored = fixture.local.sqlite.prepare('SELECT ai_summaries FROM ct_issues WHERE id = 7').get() as { ai_summaries: string }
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
    if (status === 'partial_draft') fixture.aiRun = partialSummaryModel
    const ordinary = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(fixture.env, ordinary.job_id, testStep())).toEqual({ status })
    expect(await summaryState()).toEqual({ version: 0, has_summary: false, job: null, summary: null })
    expect(fixture.local.sqlite.prepare('SELECT ai_summaries FROM ct_issues WHERE id = 7').get()).toEqual({ ai_summaries: '{}' })
    const count = fixture.recordedRequests.length
    const attached = await createSummary(0)
    expect(attached).toMatchObject({ job_id: ordinary.job_id, cache: 'hit', status })
    expect(fixture.recordedRequests).toHaveLength(count)
    const saved = await summaryState()
    expect(saved.summary).toMatchObject({ job_id: ordinary.job_id, status, review_required: true, verification: 'ai_unverified' })
    expect(saved.version).toBe(2)
    const replay = await createSummary(saved.version)
    expect(replay).toMatchObject({ job_id: ordinary.job_id, cache: 'hit', status, version: saved.version + 1 })
    expect((await summaryState()).summary).toEqual(saved.summary)
    expect(fixture.recordedRequests).toHaveLength(count)
  })

  it('初次 partial 保留至最新完整工作完成，再原子升級摘要及版本', async () => {
    auth.current = user('owner')
    fixture.aiRun = partialSummaryModel
    const first = await createSummary(0)
    expect(await runEvidenceWorkflow(fixture.env, first.job_id, testStep())).toEqual({ status: 'partial_draft' })
    const initial = await summaryState()
    expect(initial.summary).toMatchObject({ job_id: first.job_id, status: 'partial_draft' })
    addThirdMaterial()
    clearIssueCooldown()
    fixture.aiRun = model
    const next = await createSummary(initial.version)
    expect((await summaryState()).summary).toEqual(initial.summary)
    expect(await runEvidenceWorkflow(fixture.env, next.job_id, testStep())).toEqual({ status: 'ai_draft' })
    const upgraded = await summaryState()
    expect(upgraded.summary).toMatchObject({ job_id: next.job_id, status: 'ai_draft', review_required: true })
    expect(upgraded.version).toBe(next.version + 1)
    const calls = fixture.recordedRequests.length
    expect(await runEvidenceWorkflow(fixture.env, first.job_id, testStep())).toEqual({ status: 'partial_draft' })
    expect(await summaryState()).toEqual(upgraded)
    expect(fixture.recordedRequests).toHaveLength(calls)
  })

  it('接上進行中的普通工作後，其完成也會持久保存', async () => {
    auth.current = user('owner')
    const ordinary = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    const attached = await createSummary(0)
    expect(attached).toMatchObject({ job_id: ordinary.job_id, cache: 'joined' })
    expect(await runEvidenceWorkflow(fixture.env, ordinary.job_id, testStep())).toEqual({ status: 'ai_draft' })
    expect((await summaryState()).summary).toMatchObject({ job_id: ordinary.job_id })
  })

  it('工作流啟動前已註冊摘要，即使同步完成也不會漏存', async () => {
    auth.current = user('owner')
    const workflow = fixture.env.EVIDENCE_WORKFLOW
    fixture.env.EVIDENCE_WORKFLOW = {
      get: workflow.get.bind(workflow),
      async create({ id, params }: { id: string; params: { jobId: string } }) {
        const slot = fixture.local.sqlite.prepare("SELECT job_id, version FROM ct_ai_summary_slots WHERE issue_id = 7 AND language = 'zh-TW'").get()
        expect(slot).toMatchObject({ job_id: params.jobId, version: 1 })
        expect(await runEvidenceWorkflow(fixture.env, params.jobId, testStep())).toEqual({ status: 'ai_draft' })
        fixture.instances.set(id, 'complete')
        return { id }
      },
    } as unknown as typeof fixture.env.EVIDENCE_WORKFLOW
    const created = await createSummary(0)
    expect((await summaryState()).summary).toMatchObject({ job_id: created.job_id, verification: 'ai_unverified' })
  })

  it('工作流確定中斷後讀取摘要會顯示失敗，不能重打或重啟', async () => {
    auth.current = user('owner')
    const created = await createSummary(0)
    const job = await new EvidenceStore(fixture.local.asD1()).getJob(created.job_id, 'owner')
    fixture.instances.set(job!.executionId, 'errored')
    expect(await summaryState()).toMatchObject({ job: { job_id: created.job_id, status: 'failed' }, summary: null })
    expect(fixture.workflowCreates).toBe(1)
    expect(fixture.restarts).toBe(0)
    expect(fixture.recordedRequests).toEqual([])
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
    expect(fixture.local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_executions').get()).toEqual({ n: 1 })
    expect(fixture.workflowCreates).toBe(1)
    expect(await runEvidenceWorkflow(fixture.env, winner.job_id, testStep())).toEqual({ status: 'ai_draft' })
    const reads = vi.fn(() => { throw new Error('過期版本不得讀來源') })
    fixture.env.SOURCE_DB = { prepare: reads } as unknown as D1Database
    const stale = await requestSummary(winner.version)
    expect(stale.status).toBe(409)
    expect(await stale.json()).toEqual({ error: 'summary_conflict' })
    expect(reads).not.toHaveBeenCalled()
    expect(fixture.local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_executions').get()).toEqual({ n: 1 })
  })

  it('五種語言各自保存、獨立計算版本與取得最新工作', async () => {
    auth.current = user('owner')
    const jobs = new Map<string, string>()
    for (const language of ['zh-TW', 'en', 'ja', 'de', 'fr']) {
      clearIssueCooldown()
      expect((await summaryState(language)).version).toBe(0)
      const created = await createSummary(0, language)
      jobs.set(language, created.job_id)
      expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'ai_draft' })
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
    const stored = fixture.local.sqlite.prepare('SELECT ai_summaries FROM ct_issues WHERE id = 7').get() as { ai_summaries: string }
    expect(Object.keys(JSON.parse(stored.ai_summaries)).sort()).toEqual(['de', 'en', 'fr', 'ja', 'zh-TW'])
    await new EvidenceStore(fixture.local.asD1()).eraseSource({ namespace: SOURCE_NAMESPACE, kind: 'material', id: 2, reason: 'request' })
    expect(fixture.local.sqlite.prepare('SELECT ai_summaries FROM ct_issues WHERE id = 7').get()).toEqual({ ai_summaries: '{}' })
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
    if (status === 'partial_draft') fixture.aiRun = partialSummaryModel
    expect(await runEvidenceWorkflow(fixture.env, second.job_id, testStep())).toEqual({ status })
    const saved = await summaryState()
    expect(saved.summary).toMatchObject({ job_id: second.job_id, status })
    fixture.aiRun = model
    expect(await runEvidenceWorkflow(fixture.env, first.job_id, testStep())).toEqual({ status: 'ai_draft' })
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
    if (initial === 'partial_draft') fixture.aiRun = partialSummaryModel
    const first = await createSummary(0)
    expect(await runEvidenceWorkflow(fixture.env, first.job_id, testStep())).toEqual({ status: initial })
    if (legacy) {
      fixture.local.sqlite.exec(`UPDATE ct_issues SET ai_summaries = json_remove(ai_summaries, '$."zh-TW".status', '$."zh-TW".review_required') WHERE id = 7`)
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
    fixture.aiRun = async (modelName, input) => {
      const payload = generationPayload(modelName, input)
      if (payload?.section === failedStage || payload?.operation === failedStage) {
        failedCalls++
        throw new Error('synthetic provider failure')
      }
      return model(modelName, input)
    }
    expect(await runEvidenceWorkflow(fixture.env, partial.job_id, testStep())).toEqual({ status: 'partial_draft' })
    expect(failedCalls).toBe(1)
    expect(await runEvidenceWorkflow(fixture.env, partial.job_id, testStep())).toEqual({ status: 'partial_draft' })
    expect(failedCalls).toBe(1)
    const partialState = await summaryState()
    const cachedPartial = await createSummary(partialState.version)
    expect(cachedPartial).toMatchObject({ job_id: partial.job_id, status: 'partial_draft', cache: 'hit' })
    expect(failedCalls).toBe(1)
    auth.current = user('first')
    const afterPartial = await summaryState()
    expect(afterPartial.summary).toEqual(original.summary)
    expect(afterPartial.version).toBe(cachedPartial.version)
    fixture.source.sqlite.exec("INSERT INTO ct_materials VALUES (8, 7, '丁', NULL, '更多能源意見。', 0, 'private-author', 'private@example.test')")
    clearIssueCooldown()
    auth.current = user('second')
    const failed = await createSummary(afterPartial.version)
    fixture.aiRun = async () => { throw new Error('synthetic provider failure') }
    expect(await runEvidenceWorkflow(fixture.env, failed.job_id, testStep())).toEqual({ status: 'failed' })
    auth.current = user('first')
    expect((await summaryState()).summary).toEqual(original.summary)
    auth.current = user('second')
    expect(await summaryState()).toMatchObject({ job: { job_id: failed.job_id, status: 'failed' }, summary: null })
  })
})
