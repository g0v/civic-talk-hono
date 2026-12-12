// 驗證分項生成、工件出處、引用限制與部分結果。
import { auth, user, type DraftResponse, useEvidencePipelineFixture } from './evidencePipelineFixture'
import type { WorkflowStep } from 'cloudflare:workers'
import { describe, expect, it } from 'vite-plus/test'
import { runEvidenceWorkflow } from '../ai/runner'
import { statusOverview } from '../ai/overviewStatus'
import { EvidenceStore, type ArtifactSummary } from '../ai/store'
import { sha256 } from '../ai/source'
import type { CompletedDraft } from '../ai/generation'
import { GENERATION_MODEL, generationPayload, object, responseMessage } from './evidencePipelineModelFixture'

const fixture = useEvidencePipelineFixture()
const { send, testStep, model, addThirdMaterial } = fixture

describe('evidence API 與實際 SQLite 工作流', () => {
  it('忽略原生推理並採用最終結構化結果；擁有者及管理員取得正確工件雜湊與白名單 provenance', async () => {
    fixture.aiRun = async (modelName, input) => {
      const response = await model(modelName, input)
      if (generationPayload(modelName, input)?.section === 'consensus') {
        responseMessage(response).reasoning = 'private-reasoning-not-final-json'
      }
      return response
    }
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'ai_draft' })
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
    const generation = fixture.local.sqlite.prepare('SELECT payload_hash, payload FROM ct_ai_artifacts WHERE id = ? AND kind = ?').get(audit.generation_artifact.id, 'generation') as {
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
      const stored = fixture.local.sqlite.prepare('SELECT payload_hash, payload FROM ct_ai_artifacts WHERE id = ?').get(summary.id) as { payload_hash: string; payload: string }
      const payload = JSON.parse(stored.payload) as { request: unknown }
      expect(summary.sha256).toBe(stored.payload_hash)
      expect(summary.sha256).toBe(await sha256(stored.payload))
      expect(summary.model?.request_sha256).toBe(await sha256(JSON.stringify(payload.request)))
      expect(summary.attempt).toMatchObject({ state: 'settled' })
    }
    // 模型只見短 ID，擁有者的診斷仍能追溯到原始比較候選；不可改寫 raw 回應。
    const comparisons = fixture.local.sqlite.prepare("SELECT payload FROM ct_ai_artifacts WHERE kind = 'comparison'").all() as Array<{ payload: string }>
    const analysis = comparisons.map(row => object(JSON.parse(row.payload))).find(payload => payload.analysis !== undefined)!
    const canonical = object((object(analysis.analysis).consensus_groups as unknown[])[0]).id
    const consensusDetails = audit.diagnostics.generation.sections.consensus.details
    expect(consensusDetails.candidate_map).toEqual([{ candidate_id: 'C1', canonical_id: canonical }])
    expect(consensusDetails.adopted[0].candidate_id).toBe(canonical)
    const consensusRaw = fixture.local.sqlite.prepare("SELECT a.payload FROM ct_ai_artifacts a JOIN ct_ai_usage u ON u.id = a.attempt_id WHERE a.kind = 'raw' AND u.step_key = 'generate:consensus'").get() as {
      payload: string
    }
    const native = object(JSON.parse(consensusRaw.payload))
    expect(responseMessage(native.response).reasoning).toBe('private-reasoning-not-final-json')
    expect(fixture.local.sqlite.prepare("SELECT state, actual_micro_usd FROM ct_ai_usage WHERE step_key = 'generate:consensus'").get()).toMatchObject({ state: 'settled', actual_micro_usd: 44 })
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
    fixture.aiRun = async (modelName, input) => {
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
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'ai_draft' })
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
    const store = new EvidenceStore(fixture.local.asD1())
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
    const completionRaw = object(fixture.local.sqlite.prepare("SELECT a.payload FROM ct_ai_artifacts a JOIN ct_ai_usage u ON u.id = a.attempt_id WHERE a.kind = 'raw' AND u.step_key = 'complete:draft'").get())
    if (typeof completionRaw.payload !== 'string') throw new TypeError('completion raw missing')
    const completionRequest = generationPayload(GENERATION_MODEL, object(JSON.parse(completionRaw.payload)).request)
    if (!completionRequest || !Array.isArray(completionRequest.evidence)) throw new TypeError('completion request missing')
    expect(completionRequest.evidence.map(object).map(item => item.id)).toEqual(['e1', 'e2'])
    expect(completionRequest.targets).toEqual(canonicalTargets.map(target => ({ ...target, evidence_ids: target.evidence_ids.map(id => modelIds.get(id)) })))
    const consensusRaw = object(fixture.local.sqlite.prepare("SELECT a.payload FROM ct_ai_artifacts a JOIN ct_ai_usage u ON u.id = a.attempt_id WHERE a.kind = 'raw' AND u.step_key = 'generate:consensus'").get())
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
    expect(fixture.local.sqlite.prepare("SELECT state, actual_micro_usd FROM ct_ai_usage WHERE step_key = 'complete:draft'").all()).toEqual([{ state: 'settled', actual_micro_usd: 44 }])
    expect(fixture.recordedRequests).toHaveLength(9)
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
    fixture.aiRun = async (modelName, input) => {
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
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'partial_draft' })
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
    expect(fixture.local.sqlite.prepare("SELECT step_key, state FROM ct_ai_usage WHERE step_key LIKE 'generate:%' ORDER BY step_key").all()).toEqual([
      { step_key: 'generate:consensus', state: 'settled' },
      { step_key: 'generate:disputes', state: 'settled' },
      { step_key: 'generate:positions', state: 'settled' },
    ])
    expect(fixture.local.sqlite.prepare("SELECT state, actual_micro_usd FROM ct_ai_usage WHERE step_key = 'complete:draft'").all()).toEqual([{ state: 'settled', actual_micro_usd: 44 }])
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'partial_draft' })
    expect(await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()).toMatchObject({ job_id: created.job_id, cache: 'hit', status: 'partial_draft' })
    expect(fixture.recordedRequests).toHaveLength(9)
  })

  it.each([
    ['共識候選無效', 'invalid_candidate', 'generation_invalid_candidate'],
    ['原生回應未完成', 'incomplete', 'generation_incomplete_completion'],
  ] as const)('%s 時只拒收該段，保留其他有效分項及已回報費用', async (_label, failure, validationCode) => {
    fixture.aiRun = async (modelName, input) => {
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
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'partial_draft' })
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
      const saved = fixture.local.sqlite.prepare("SELECT a.payload FROM ct_ai_artifacts a JOIN ct_ai_usage u ON u.id = a.attempt_id WHERE a.kind = 'raw' AND u.step_key = 'generate:consensus'").get() as {
        payload: string
      }
      const raw = object(object(JSON.parse(saved.payload)).response)
      expect(raw).toMatchObject({ choices: [{ index: 0, finish_reason: 'length' }], usage: { prompt_tokens: 200, completion_tokens: 80 } })
      expect(JSON.parse(String(responseMessage(raw).content))).toMatchObject({ items: [{ candidate_id: 'C1' }] })
    }
    const attempts = fixture.local.sqlite.prepare("SELECT step_key, state, actual_micro_usd FROM ct_ai_usage WHERE step_key LIKE 'generate:%' ORDER BY step_key").all()
    expect(attempts).toEqual([
      { step_key: 'generate:consensus', state: 'settled', actual_micro_usd: 44 },
      { step_key: 'generate:disputes', state: 'settled', actual_micro_usd: 44 },
      { step_key: 'generate:positions', state: 'settled', actual_micro_usd: 44 },
    ])
    const total = fixture.local.sqlite.prepare('SELECT SUM(actual_micro_usd) AS total FROM ct_ai_usage').get() as { total: number }
    expect(object(body.usage).actualMicroUsd).toBe(total.total)
    const citations = body.citation_map as Array<{ pointer: string }>
    expect(citations.some(entry => entry.pointer.startsWith('/consensus/'))).toBe(false)
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'partial_draft' })
    expect(fixture.recordedRequests).toHaveLength(8)
    expect(fixture.local.sqlite.prepare("SELECT step_key, state, actual_micro_usd FROM ct_ai_usage WHERE step_key LIKE 'generate:%' ORDER BY step_key").all()).toEqual(attempts)
  })

  it('爭點 provider 失敗保留其他兩段，失敗空段不冒充 no_findings', async () => {
    fixture.aiRun = async (modelName, input) => {
      if (generationPayload(modelName, input)?.section === 'disputes') throw new Error('private-provider-failure')
      return model(modelName, input)
    }
    auth.current = user('owner')
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'partial_draft' })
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
    expect(fixture.local.sqlite.prepare("SELECT COUNT(*) AS n FROM ct_ai_usage WHERE step_key = 'complete:draft'").get()).toMatchObject({ n: 1 })
    const requestsBefore = fixture.recordedRequests.length
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'partial_draft' })
    expect(fixture.recordedRequests).toHaveLength(requestsBefore)
    expect(await (await send('POST', '/api/issues/7/evidence-jobs', { consent: true })).json()).toMatchObject({ cache: 'hit', status: 'partial_draft' })
  })

  it('共識來源只在標題引用仍拒收，其他分項可交付且不自動修復或重打', async () => {
    fixture.aiRun = async (modelName, input) => {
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
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'partial_draft' })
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
    const requestsBefore = fixture.recordedRequests.length
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'partial_draft' })
    expect(fixture.recordedRequests).toHaveLength(requestsBefore)
    expect(fixture.local.sqlite.prepare("SELECT COUNT(*) AS n FROM ct_ai_usage WHERE step_key = 'complete:draft'").get()).toMatchObject({ n: 1 })
  })

  it.each(['zh-TW', 'en', 'ja', 'de', 'fr'] as const)('三段皆無內容以 %s 狀態文字呈現為 partial，不呼叫補完或建立引用', async language => {
    fixture.aiRun = async (modelName, input) => {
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
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'partial_draft' })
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
    expect(fixture.recordedRequests).toHaveLength(7)
  })

  it('第一段後預算耗盡，保留有效分項但不交付缺少共識摘要的草稿', async () => {
    const budgetStep = {
      async do(name: string, _config: unknown, callback: () => Promise<unknown>) {
        const result = await callback()
        if (name === 'validate-generation-consensus') {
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
    const store = new EvidenceStore(fixture.local.asD1())
    const job = await store.getJob(created.job_id, 'owner')
    if (!job) throw new TypeError('job missing')
    const artifacts = await store.listArtifacts(job.executionId, 'generation')
    expect(artifacts.filter(item => object(item.payload).stage === 'generation_section')).toHaveLength(1)
    expect(fixture.local.sqlite.prepare("SELECT COUNT(*) AS n FROM ct_ai_usage WHERE step_key = 'complete:draft'").get()).toMatchObject({ n: 0 })
    expect(fixture.local.sqlite.prepare("SELECT step_key FROM ct_ai_usage WHERE step_key LIKE 'generate:%'").all()).toEqual([{ step_key: 'generate:consensus' }])
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'failed' })
    expect(fixture.recordedRequests).toHaveLength(4)
  })

  it('輪詢顯示目前專項，未完成段不冒充 no_findings', async () => {
    const { promise: waiting, resolve: release } = Promise.withResolvers<void>()
    const { promise: called, resolve: started } = Promise.withResolvers<void>()
    fixture.aiRun = async (modelName, input) => {
      if (generationPayload(modelName, input)?.section === 'disputes') {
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
})
