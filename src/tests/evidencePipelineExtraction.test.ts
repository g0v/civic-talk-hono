// 驗證錨點轉換、提取診斷與原始資料的存取限制。
import { auth, user, useEvidencePipelineFixture } from './evidencePipelineFixture'
import { describe, expect, it, vi } from 'vite-plus/test'
import { runEvidenceWorkflow } from '../ai/runner'
import { EvidenceStore } from '../ai/store'
import type { ExtractionDebug } from '../ai/extractionDebug'
import { GENERATION_MODEL, object } from './evidencePipelineModelFixture'

const fixture = useEvidencePipelineFixture()
const { send, testStep, model } = fixture

describe('evidence API 與實際 SQLite 工作流', () => {
  it('正式工作將三個raw錨點轉成兩方完整主張，保留全部raw對應', async () => {
    const title = '自學團體籲補助國中小自學生 全教總：對「偽自學」產生巨大誘因'
    fixture.source.sqlite.prepare('UPDATE ct_materials SET content = ? WHERE id = 2').run(title)
    auth.current = user('owner')
    fixture.aiRun = async (name, input) => {
      const response = await model(name, input)
      if (name !== '@cf/cloudflare/clairic' || object(input).state !== title) return response
      // 合成協議fixture，重現發言者標籤與警告分選的實測形狀；沒有真模型呼叫。
      return { ...object(response), answers: { claims: { type: 'list', value: [title.slice(0, 13), title.slice(14, 18), title.slice(18)], spans: [[0, 13], [14, 18], [18, 30]] } } }
    }
    const created = object(await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json())
    if (typeof created.job_id !== 'string') throw new TypeError('job id missing')

    await runEvidenceWorkflow(fixture.env, created.job_id, testStep())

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

  it('dev opt-in 可讀失敗工作的 raw 與 claim/context，但不洩漏未選前後文、作者或其他模型回應', async () => {
    fixture.source.sqlite.prepare('UPDATE ct_materials SET content = ? WHERE id = 2').run('未選取的私人前文。支持再生能源。未選取的私人後文。')
    fixture.aiRun = async (modelName, input) => {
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
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'failed' })
    const callsBefore = fixture.recordedRequests.length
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
    expect(fixture.recordedRequests.length).toBe(callsBefore)
  })

  it('相同正文的兩份素材仍以付費 step key 正確歸屬，且診斷只限 owner／admin', async () => {
    fixture.source.sqlite.prepare('UPDATE ct_materials SET content = ? WHERE id = 4').run('支持再生能源。')
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    await runEvidenceWorkflow(fixture.env, created.job_id, testStep())
    const path = `/api/evidence-jobs/${created.job_id}?include_extraction=1`
    const body = (await (await send('GET', path)).json()) as { extraction_debug: ExtractionDebug }
    expect(body.extraction_debug.entries.filter(entry => entry.kind === 'raw').map(entry => entry.material_id)).toEqual([2, 4])
    for (const entry of body.extraction_debug.entries.filter(entry => entry.kind === 'raw')) {
      const attempt = fixture.local.sqlite.prepare('SELECT u.step_key FROM ct_ai_artifacts a JOIN ct_ai_usage u ON u.id = a.attempt_id WHERE a.id = ?').get(entry.artifact.id)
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
    fixture.aiRun = async (modelName, input) => {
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
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'failed' })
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
    fixture.aiRun = async () => { throw new Error('private-extraction-failure') }
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    await runEvidenceWorkflow(fixture.env, created.job_id, testStep())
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
    await runEvidenceWorkflow(fixture.env, created.job_id, testStep())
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

  it('單素材 provider 失敗可產生明示 partial，未知成本不退款', async () => {
    fixture.aiRun = async (modelName, input) => {
      if (modelName === '@cf/cloudflare/clairic' && object(input).state === '支持再生能源。') throw new Error('provider interruption')
      return model(modelName, input)
    }
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'partial_draft' })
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
})
