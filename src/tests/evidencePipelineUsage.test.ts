// 驗證模型費用預留、結算、未知成本及安全診斷。
import { auth, user, useEvidencePipelineFixture } from './evidencePipelineFixture'
import { describe, expect, it, vi } from 'vite-plus/test'
import { runEvidenceWorkflow } from '../ai/runner'
import { EvidenceStore, type ArtifactSummary } from '../ai/store'
import { GENERATION_MODEL, generationPayload, object } from './evidencePipelineModelFixture'

const fixture = useEvidencePipelineFixture()
const { send, testStep, model } = fixture

describe('evidence API 與實際 SQLite 工作流', () => {
  it('生成費用預留包含原生請求宣告的最大輸出 token，不只計入輸入', async () => {
    const generationInputs: Record<string, unknown>[] = []
    fixture.aiRun = async (modelName, input) => {
      if (modelName === GENERATION_MODEL) generationInputs.push(object(input))
      return model(modelName, input)
    }
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'ai_draft' })
    expect(generationInputs).toHaveLength(5)
    for (const request of generationInputs) {
      if (typeof request.max_completion_tokens !== 'number') throw new Error('missing native output limit')
      expect(request.max_completion_tokens).toBe(8192)
      const inputBound = new TextEncoder().encode(JSON.stringify(request)).byteLength * 4 + 4096
      const expectedMicroUsd = Math.ceil((inputBound * 10 + request.max_completion_tokens * 30) / 100)
      const payload = generationPayload(GENERATION_MODEL, request)!
      const stepKey = payload.operation === 'fill_missing_fields' ? 'complete:draft' : payload.operation === 'create_introduction' ? 'introduction:draft' : `generate:${payload.section}`
      const attempt = fixture.local.sqlite.prepare('SELECT estimate_micro_usd, state FROM ct_ai_usage WHERE step_key = ?').get(stepKey)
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
    fixture.aiRun = async (modelName, input) => {
      if (modelName !== GENERATION_MODEL) return model(modelName, input)
      generationCalls++
      throw error
    }
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'failed' })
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
    const stored = fixture.local.sqlite.prepare("SELECT payload FROM ct_ai_artifacts WHERE kind = 'diagnostics'").all()
    expect(JSON.stringify(stored)).not.toContain('private-provider-detail')
    const attempts = fixture.local.sqlite.prepare("SELECT state, actual_micro_usd, estimate_micro_usd FROM ct_ai_usage WHERE step_key LIKE 'generate:%'").all() as Array<{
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
    fixture.aiRun = async (modelName, input) => {
      if (modelName !== GENERATION_MODEL) return model(modelName, input)
      throw new Error('private-provider-detail')
    }
    try {
      auth.current = user('owner')
      const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
      expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'failed' })
      const body = await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json()
      expect(body).toMatchObject({ status: 'failed', error_code: 'provider_error', usage: { attempts: 6, uncertain: 3 } })
      expect(JSON.stringify(log.mock.calls)).not.toContain('private-provider-detail')
      expect(JSON.stringify(log.mock.calls)).not.toContain('private-storage-detail')
      expect(JSON.stringify(body)).not.toContain('private-provider-detail')
      expect(JSON.stringify(body)).not.toContain('private-storage-detail')
      expect(fixture.local.sqlite.prepare("SELECT COUNT(*) AS n FROM ct_ai_usage WHERE step_key LIKE 'generate:%' AND state = 'unknown' AND actual_micro_usd IS NULL").get()).toMatchObject({ n: 3 })
    } finally {
      save.mockRestore()
      log.mockRestore()
    }
  })

  it('缺失或格式錯誤的 provider 用量保留未知預留，稽核摘要如實標示', async () => {
    fixture.aiRun = async (modelName, input) => {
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
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'ai_draft' })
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
    const store = new EvidenceStore(fixture.local.asD1())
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
    const originalRaw = fixture.local.sqlite.prepare('SELECT payload FROM ct_ai_artifacts WHERE id = ?').get(saved.artifactId)
    const originalReservation = fixture.local.sqlite.prepare('SELECT estimate_micro_usd FROM ct_ai_usage WHERE id = ?').get(attempt.attemptId) as { estimate_micro_usd: number }
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'partial_draft' })
    expect(fixture.local.sqlite.prepare('SELECT state, actual_micro_usd, estimate_micro_usd FROM ct_ai_usage WHERE id = ?').get(attempt.attemptId)).toMatchObject({
      state: 'unknown',
      actual_micro_usd: null,
      estimate_micro_usd: originalReservation.estimate_micro_usd,
    })
    expect(fixture.recordedRequests.filter(request => object(request).messages !== undefined).map(request => {
      const payload = generationPayload(GENERATION_MODEL, request)!
      return payload.section ?? payload.operation
    })).toEqual(['disputes', 'positions', 'fill_missing_fields', 'create_introduction'])
    const result = object(await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json())
    expect(object(result.usage)).toMatchObject({ uncertain: 1, reservedMicroUsd: originalReservation.estimate_micro_usd })
    expect(fixture.recordedRequests).toHaveLength(7)
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'partial_draft' })
    expect(fixture.recordedRequests).toHaveLength(7)
    expect(fixture.local.sqlite.prepare('SELECT state, actual_micro_usd, estimate_micro_usd FROM ct_ai_usage WHERE id = ?').get(attempt.attemptId)).toMatchObject({
      state: 'unknown',
      actual_micro_usd: null,
      estimate_micro_usd: originalReservation.estimate_micro_usd,
    })
    expect(fixture.local.sqlite.prepare('SELECT payload FROM ct_ai_artifacts WHERE id = ?').get(saved.artifactId)).toEqual(originalRaw)
    const old = await store.getArtifact(job!.executionId, saved.artifactId)
    expect(old!.payload).toEqual(oldRawPayload)
  })
})
