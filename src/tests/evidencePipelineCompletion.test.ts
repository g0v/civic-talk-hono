// 驗證必要欄位補完、回應驗證、費用及完成進度。
import { auth, user, type DraftResponse, useEvidencePipelineFixture } from './evidencePipelineFixture'
import type { WorkflowStep } from 'cloudflare:workers'
import { describe, expect, it } from 'vite-plus/test'
import { runEvidenceWorkflow } from '../ai/runner'
import { statusOverview } from '../ai/overviewStatus'
import { EvidenceStore } from '../ai/store'
import { GENERATION_MODEL, generationPayload, object, responseMessage } from './evidencePipelineModelFixture'

const fixture = useEvidencePipelineFixture()
const { send, testStep, retryingStep, model, addThirdMaterial, summaryState, createSummary } = fixture

describe('evidence API 與實際 SQLite 工作流', () => {
  it('只補缺值一次，保留原文、順序與引文，額外嘗試仍屬同一工作', async () => {
    let nativeResponse: unknown
    fixture.aiRun = async (modelName, input) => {
      const response = await model(modelName, input)
      if (generationPayload(modelName, input)?.operation === 'fill_missing_fields') nativeResponse = structuredClone(response)
      return response
    }
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    const workflow = retryingStep()
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, workflow.step)).toEqual({ status: 'ai_draft' })
    expect(workflow.configs.get('complete-draft')).toMatchObject({ retries: { limit: 0 }, timeout: '10 minutes' })
    expect(workflow.attempts.get('complete-draft')).toBe(1)
    for (const name of ['plan-generation', 'validate-generation-disputes', 'assemble-generation']) {
      expect(workflow.configs.get(name)).toMatchObject({ retries: { limit: 0 }, timeout: '30 seconds' })
    }
    const store = new EvidenceStore(fixture.local.asD1())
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
    expect(JSON.stringify(fixture.stepOutputs)).not.toContain('補完欄位。')
    expect(JSON.stringify(fixture.stepOutputs)).not.toContain('支持再生能源')
    expect(request.max_completion_tokens).toBe(8192)
    const inputBound = new TextEncoder().encode(JSON.stringify(request)).byteLength * 4 + 4096
    const estimate = Math.ceil((inputBound * 10 + Number(request.max_completion_tokens) * 30) / 100)
    expect(fixture.local.sqlite.prepare("SELECT state, estimate_micro_usd, actual_micro_usd FROM ct_ai_usage WHERE step_key = 'complete:draft'").get()).toMatchObject({
      state: 'settled',
      estimate_micro_usd: estimate,
      actual_micro_usd: 44,
    })
    expect(detail.usage).toMatchObject({ attempts: 8, uncertain: 0 })
    expect(fixture.recordedRequests).toHaveLength(8)
    expect(await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()).toMatchObject({ job_id: created.job_id, cache: 'hit' })
    expect(fixture.local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_executions').get()).toMatchObject({ n: 1 })
    expect(fixture.local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_jobs').get()).toMatchObject({ n: 1 })
    expect(fixture.local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_usage').get()).toMatchObject({ n: 8 })
  })

  it('立場為空仍補完有效共識摘要，空段進度和來源不冒充模型輸出', async () => {
    fixture.aiRun = async (modelName, input) => {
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
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'partial_draft' })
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
    expect(fixture.local.sqlite.prepare("SELECT state, actual_micro_usd FROM ct_ai_usage WHERE step_key = 'complete:draft'").all()).toEqual([{ state: 'settled', actual_micro_usd: 44 }])
    expect(fixture.recordedRequests).toHaveLength(8)
  })

  it('有效分項有缺值且其他分項失敗時，補完後仍是標明失敗段的 partial', async () => {
    fixture.aiRun = async (modelName, input) => {
      if (generationPayload(modelName, input)?.section === 'disputes') throw new Error('private-provider-detail')
      return model(modelName, input)
    }
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'partial_draft' })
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
      fixture.aiRun = async (modelName, input) => {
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
      const summaryBefore = fixture.local.sqlite.prepare('SELECT ai_summaries FROM ct_issues WHERE id = 7').get()
      const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
      expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'failed' })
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
      const job = await new EvidenceStore(fixture.local.asD1()).getJob(created.job_id, 'owner')
      const store = new EvidenceStore(fixture.local.asD1())
      expect((await store.listArtifacts(job!.executionId, 'generation')).filter(item => object(item.payload).stage === 'generation_section')).toHaveLength(3)
      expect(await store.getArtifact(job!.executionId, String(outcome.raw_artifact_id))).not.toBeNull()
      expect(fixture.local.sqlite.prepare('SELECT ai_summaries FROM ct_issues WHERE id = 7').get()).toEqual(summaryBefore)
      expect(fixture.local.sqlite.prepare("SELECT state, actual_micro_usd FROM ct_ai_usage WHERE step_key = 'complete:draft'").all()).toEqual([{ state: 'settled', actual_micro_usd: 44 }])
      expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'failed' })
      expect(fixture.recordedRequests).toHaveLength(corruption === 'unadopted_consensus' ? 8 : 7)
    }
  )

  it.each([
    ['name', 'other_group'],
    ['Core_concern', 'other_group'],
    ['Core_concern', 'excluded'],
  ] as const)('補完 %s 不得引用 %s 的有效證據', async (field, violation) => {
    if (violation === 'excluded') addThirdMaterial()
    let excludedEvidenceId = ''
    fixture.aiRun = async (modelName, input) => {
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
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'failed' })
    const detail = object(await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json())
    expect(detail).toMatchObject({ status: 'failed', error_code: 'invalid_generation', usage: { attempts: violation === 'excluded' ? 8 : 7 } })
    expect(detail.data).toBeUndefined()
    const events = detail.diagnostics as Array<Record<string, unknown>>
    const finished = events.find(event => event.stage === 'completion' && event.phase === 'finished')!
    expect(object(finished.outcome).validation_code).toBe('generation_cross_candidate_citation')
    expect(fixture.recordedRequests).toHaveLength(violation === 'excluded' ? 8 : 7)
  })

  it('補完預算不足即失敗，既有有效分項留存但不交付、不建立新嘗試', async () => {
    fixture.aiRun = model
    const budgetStep = {
      async do(name: string, _config: unknown, callback: () => Promise<unknown>) {
        const result = await callback()
        if (name === 'plan-completion') {
          const others = fixture.local.sqlite.prepare("SELECT SUM(actual_micro_usd) AS n FROM ct_ai_usage WHERE step_key <> 'extract:2'").get() as { n: number }
          fixture.local.sqlite.prepare("UPDATE ct_ai_usage SET actual_micro_usd = ? WHERE step_key = 'extract:2'").run(5_000_000 - others.n)
        }
        return result
      },
    } as unknown as WorkflowStep
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, budgetStep)).toEqual({ status: 'failed' })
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
    expect(fixture.local.sqlite.prepare("SELECT COUNT(*) AS n FROM ct_ai_usage WHERE step_key = 'complete:draft'").get()).toMatchObject({ n: 0 })
    const store = new EvidenceStore(fixture.local.asD1())
    const job = await store.getJob(created.job_id, 'owner')
    expect((await store.listArtifacts(job!.executionId, 'generation')).filter(item => object(item.payload).stage === 'generation_section')).toHaveLength(3)
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'failed' })
    expect(fixture.recordedRequests).toHaveLength(6)
  })

  it('補完請求超出 context 上限時不付費、不交付缺值結果', async () => {
    fixture.aiRun = async (modelName, input) => {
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
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'failed' })
    const detail = object(await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json())
    expect(detail).toMatchObject({ status: 'failed', error_code: 'workflow_limit', usage: { attempts: 6 }, generation_progress: { completion: { status: 'failed', reason: 'workflow_limit' } } })
    expect(detail.data).toBeUndefined()
    expect(fixture.recordedRequests).toHaveLength(6)
    expect(fixture.local.sqlite.prepare("SELECT COUNT(*) AS n FROM ct_ai_usage WHERE step_key = 'complete:draft'").get()).toMatchObject({ n: 0 })
  })

  it('補完 provider 失敗保留未知成本，不重試、不洩漏例外或假裝完成', async () => {
    let completionCalls = 0
    fixture.aiRun = async (modelName, input) => {
      if (generationPayload(modelName, input)?.operation === 'fill_missing_fields') {
        completionCalls++
        throw new Error('private-completion-provider-detail')
      }
      return model(modelName, input)
    }
    auth.current = user('owner')
    const created = await createSummary(0)
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'failed' })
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
    expect(fixture.local.sqlite.prepare('SELECT ai_summaries FROM ct_issues WHERE id = 7').get()).toEqual({ ai_summaries: '{}' })
    const store = new EvidenceStore(fixture.local.asD1())
    const job = await store.getJob(created.job_id, 'owner')
    if (!job) throw new TypeError('job missing')
    const artifacts = await store.listArtifacts(job.executionId, 'generation')
    const planned = artifacts.find(item => object(item.payload).stage === 'completion_plan')
    if (!planned) throw new TypeError('completion plan missing')
    const plan = object(object(planned.payload).plan)
    if (!Array.isArray(plan.targets)) throw new TypeError('completion targets missing')
    expect(plan.targets.map(object).map(target => target.pointer)).toEqual(['/consensus/Overview', '/disputes/Overview', '/positions/items/0/name', '/positions/items/0/Core_concern'])
    expect(object(plan.base).data).toMatchObject({ consensus: { Overview: null }, positions: { items: [{ name: null, Core_concern: null }] } })
    const attempt = fixture.local.sqlite.prepare("SELECT state, estimate_micro_usd, actual_micro_usd FROM ct_ai_usage WHERE step_key = 'complete:draft'").get() as {
      state: string
      estimate_micro_usd: number
      actual_micro_usd: number | null
    }
    expect(attempt).toMatchObject({ state: 'unknown', actual_micro_usd: null })
    expect(attempt.estimate_micro_usd).toBeGreaterThan(0)
    expect(object(detail.usage).reservedMicroUsd).toBe(attempt.estimate_micro_usd)
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'failed' })
    expect(completionCalls).toBe(1)
  })

  it('補完回應合法但缺用量時僅保留未知費用，不把預留當退款', async () => {
    fixture.aiRun = async (modelName, input) => {
      const response = object(await model(modelName, input))
      if (generationPayload(modelName, input)?.operation !== 'fill_missing_fields') return response
      const { usage: _usage, ...withoutUsage } = response
      return withoutUsage
    }
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'ai_draft' })
    const detail = object(await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json())
    expect(detail).toMatchObject({ status: 'ai_draft', usage: { attempts: 8, uncertain: 1 } })
    const attempt = fixture.local.sqlite.prepare("SELECT state, estimate_micro_usd, actual_micro_usd FROM ct_ai_usage WHERE step_key = 'complete:draft'").get() as {
      state: string
      estimate_micro_usd: number
      actual_micro_usd: number | null
    }
    expect(attempt).toMatchObject({ state: 'unknown', actual_micro_usd: null })
    expect(object(detail.usage).reservedMicroUsd).toBe(attempt.estimate_micro_usd)
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'ai_draft' })
    expect(fixture.recordedRequests).toHaveLength(8)
    expect(fixture.local.sqlite.prepare("SELECT state, estimate_micro_usd, actual_micro_usd FROM ct_ai_usage WHERE step_key = 'complete:draft'").all()).toEqual([attempt])
  })

  it('補完進行中 GET 單獨呈現 completion，回應不保存到 checkpoint', async () => {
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
    expect(JSON.stringify(fixture.stepOutputs)).not.toContain('補完欄位。')
    expect(JSON.stringify(fixture.stepOutputs)).not.toContain('支持再生能源')
  })
})
