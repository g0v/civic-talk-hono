// 驗證導言的 Markdown 交付、模型回應與預算及來源守門。
import { auth, user, useEvidencePipelineFixture } from './evidencePipelineFixture'
import { describe, expect, it } from 'vite-plus/test'
import { runEvidenceWorkflow } from '../ai/runner'
import { EvidenceStore } from '../ai/store'
import { SOURCE_NAMESPACE } from '../ai/source'
import { GENERATION_MODEL, generationPayload, object, responseMessage } from './evidencePipelineModelFixture'

const fixture = useEvidencePipelineFixture()
const { send, testStep, retryingStep, model, summaryState, createSummary } = fixture

describe('私人議題摘要與持久化工作流（#210）', () => {
  it('尾端 introduction 使用議題簡介與完成 JSON，保留三分項並可保存及修訂 Markdown', async () => {
    auth.current = user('owner')
    const created = await createSummary(0)
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'ai_draft' })
    const detail = object(await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json())
    const data = object(detail.data)
    expect(data.introduction).toBe('# 議題說明\n\n這是根據議題簡介與已完成分項整理的未驗證說明。')
    const store = new EvidenceStore(fixture.local.asD1())
    const job = await store.getJob(created.job_id, 'owner')
    if (!job) throw new Error('job missing')
    const artifacts = await store.listArtifacts(job.executionId, 'generation')
    const completion = artifacts.map(item => object(item.payload)).find(item => item.stage === 'completion_result')
    if (!completion) throw new Error('completion missing')
    const before = object(completion.result)
    expect(data).toEqual({ ...object(before.data), introduction: data.introduction })
    expect(detail.citation_map).toEqual(before.citation_map)
    const rawRow = object(fixture.local.sqlite.prepare("SELECT a.payload FROM ct_ai_artifacts a JOIN ct_ai_usage u ON u.id=a.attempt_id WHERE u.step_key='introduction:draft'").get())
    const raw = object(JSON.parse(String(rawRow.payload)))
    const request = generationPayload(GENERATION_MODEL, raw.request)
    expect(request?.issue).toEqual(fixture.source.sqlite.prepare('SELECT title,description FROM ct_issues WHERE id=7').get())
    expect(request?.data).toEqual(before.data)
    expect(fixture.local.sqlite.prepare("SELECT state,actual_micro_usd FROM ct_ai_usage WHERE step_key='introduction:draft'").all()).toEqual([{ state: 'settled', actual_micro_usd: 44 }])
    expect(detail.generation_progress).toMatchObject({ introduction: { status: 'completed' }, current_section: null })
    const saved = await summaryState()
    expect(object(saved.summary).data).toEqual(data)
    const edited = { ...data, introduction: '# 人工修訂\n\n保留三個分項。' }
    const revision = await send('POST', `/api/evidence-jobs/${created.job_id}/revisions`, { parent_revision_id: 'ai', data: edited })
    expect(revision.status).toBe(201)
    const revisions = object(await (await send('GET', `/api/evidence-jobs/${created.job_id}/revisions`)).json())
    if (!Array.isArray(revisions.revisions)) throw new Error('revisions missing')
    expect(object(revisions.revisions[0]).payload).toEqual(edited)
    const calls = fixture.recordedRequests.length
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'ai_draft' })
    expect(fixture.recordedRequests).toHaveLength(calls)
  })

  it.each(['empty_body', 'truncated', 'provider_error', 'missing_usage', 'context_limit'] as const)('introduction %s 保留既有分項及付費紀錄，不重打', async fault => {
    let calls = 0
    fixture.aiRun = async (modelName, input) => {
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
    if (fault === 'context_limit') fixture.source.sqlite.prepare('UPDATE ct_issues SET description = ? WHERE id = 7').run('界'.repeat(17000))
    auth.current = user('owner')
    const created = await createSummary(0)
    const expected = fault === 'missing_usage' ? 'ai_draft' : 'partial_draft'
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: expected })
    const detail = object(await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json())
    const store = new EvidenceStore(fixture.local.asD1())
    const job = await store.getJob(created.job_id, 'owner')
    if (!job) throw new Error('job missing')
    const artifacts = await store.listArtifacts(job.executionId, 'generation')
    expect(artifacts.filter(item => object(item.payload).stage === 'generation_section')).toHaveLength(3)
    expect(artifacts.filter(item => object(item.payload).stage === 'completion_result')).toHaveLength(1)
    expect(fixture.local.sqlite.prepare("SELECT state FROM ct_ai_usage WHERE step_key='introduction:draft'").get()).toEqual(fault === 'context_limit' ? undefined : { state: ['provider_error', 'missing_usage'].includes(fault) ? 'unknown' : 'settled' })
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
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: expected })
    expect(calls).toBe(fault === 'context_limit' ? 0 : 1)
    expect(JSON.stringify(detail)).not.toContain('private-introduction-provider-error')
  })

  it.each(['budget', 'erase'] as const)('introduction 前遇到 %s 不啟動額外模型，也不發布缺欄位結果', async barrier => {
    let calls = 0
    fixture.aiRun = async (modelName, input) => {
      if (generationPayload(modelName, input)?.operation === 'create_introduction') calls++
      return model(modelName, input)
    }
    const gated = retryingStep(async (name, _attempt, callback) => {
      if (name === 'generate-introduction') {
        if (barrier === 'budget') fixture.local.sqlite.exec("UPDATE ct_ai_usage SET actual_micro_usd=5000000 WHERE id=(SELECT id FROM ct_ai_usage WHERE state='settled' LIMIT 1)")
        else await new EvidenceStore(fixture.local.asD1()).eraseSource({ namespace: SOURCE_NAMESPACE, kind: 'material', id: 2, reason: 'request' })
      }
      return callback()
    })
    auth.current = user('owner')
    const created = await createSummary(0)
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, gated.step)).toEqual({ status: barrier === 'budget' ? 'partial_draft' : 'failed' })
    const detail = object(await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json())
    expect(detail.status).toBe(barrier === 'budget' ? 'partial_draft' : 'erased')
    if (barrier === 'budget') expect(Object.hasOwn(object(detail.data), 'introduction')).toBe(false)
    else expect(detail.data).toBeUndefined()
    expect(fixture.local.sqlite.prepare("SELECT COUNT(*) AS n FROM ct_ai_usage WHERE step_key='introduction:draft'").get()).toEqual({ n: 0 })
    expect(calls).toBe(0)
    expect((await summaryState()).has_summary).toBe(barrier === 'budget')
  })
})
