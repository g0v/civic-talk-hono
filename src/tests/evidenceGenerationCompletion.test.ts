// 驗證分項組裝、必要欄位補完與工件指紋。
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vite-plus/test'
import { analyzeComparisons } from '../ai/comparison'
import { assembleGeneratedDraft, buildCompletionRequest, buildGenerationRequest, finalizeDraftCompletion, GENERATION_MAX_REQUEST_BYTES, GENERATION_OUTPUT_SCHEMAS, GENERATION_SYSTEM_PROMPTS, parseCompletionResponse, parseGenerationResponse, pipelineSettings, prepareDraftCompletion, type DraftCompletionPlan, type GeneratedSection, type GenerationInput, type GenerationSection, type SectionStates } from '../ai/generation'
import { statusOverview } from '../ai/overviewStatus'
import { ModelContextLimitError } from '../ai/models'
import { messages as englishMessages } from '../l10n/en'
import { candidateId, chatText, cited, comparison, completion, consensusOutput, disputeOutput, evidence, input, invalidChatCompletions, positionsOutput, sources } from './evidenceGenerationFixtures'

describe('生成模型專項輸出與出處', () => {
  it('逐句展開 UTF-16 座標及安全來源，分項組裝保留既有 pointer', async () => {
    const output = consensusOutput()
    const title = '😀日本語｡ 価格は1.5です．\r\nNext! 最後。'
    output.items[0].Title = [cited(title, 'e1', 'e2')]
    const consensus = await parseGenerationResponse('consensus', completion(output), input)
    const positions = await parseGenerationResponse('positions', completion(positionsOutput()), input)
    const draft = await assembleGeneratedDraft([positions, consensus], input)
    expect(draft.data.disputes).toEqual({ Overview: null, items: [] })
    expect(draft.data.consensus.items).toEqual([{ Title: title, description: '兩份素材提出支持。' }])
    const text = draft.data.consensus.items[0].Title
    const ranges = draft.citation_map.filter(entry => entry.pointer === '/consensus/items/0/Title')
    expect(ranges.map(entry => text.slice(entry.start, entry.end))).toEqual(['😀日本語｡', '価格は1.5です．', 'Next!', '最後。'])
    expect(ranges[0]).toMatchObject({ start: 0, end: '😀日本語｡'.length, unit: 'utf16', evidence_ids: ['e1', 'e2'] })
    expect(ranges[0].sources[0]).toMatchObject({
      evidence_id: 'e1',
      material_id: 25,
      quote: evidence[0].quote,
      raw_quote: evidence[0].raw_quote,
      raw_span: evidence[0].raw_span,
      expanded_span: evidence[0].expanded_span,
    })
    expect(ranges[0].sources[1].source.href).toBe('/issues/13/source/26')
    expect(draft.citation_map.some(entry => entry.pointer === '/positions/items/0/opinions/0/description')).toBe(true)
  })

  it('組裝拒絕重複、不同語言／比較／來源 context 與壞引用工件', async () => {
    const consensus = await parseGenerationResponse('consensus', completion(consensusOutput()), input)
    const disputes = await parseGenerationResponse('disputes', completion(disputeOutput()), input)
    expect(consensus.context_hash).toBe(disputes.context_hash)
    const reordered: GenerationInput = { sources, language: 'zh-TW', comparison, evidence }
    const replayed = await parseGenerationResponse('disputes', completion(disputeOutput()), reordered)
    expect(replayed.context_hash).toBe(consensus.context_hash)
    await expect(assembleGeneratedDraft([consensus, replayed], reordered)).resolves.toMatchObject({ data: { consensus: consensus.data, disputes: replayed.data } })
    await expect(assembleGeneratedDraft([consensus, consensus], input)).rejects.toThrow('generation_duplicate_section')
    const otherLanguage = await parseGenerationResponse('disputes', completion(disputeOutput()), { ...input, language: 'en' })
    await expect(assembleGeneratedDraft([consensus, otherLanguage], input)).rejects.toThrow('generation_context_mismatch')
    const otherComparison = { ...input, comparison: analyzeComparisons(evidence, []) }
    await expect(assembleGeneratedDraft([consensus], otherComparison)).rejects.toThrow('generation_context_mismatch')
    const changedMetadata = {
      ...input,
      comparison: { ...comparison, direct_comparisons: comparison.direct_comparisons.map((item, index) => (index === 0 ? { ...item, provider_diagnostics: { fixture: 'changed' } } : item)) },
    }
    expect(buildGenerationRequest('consensus', changedMetadata).input.messages[1].content).toBe(buildGenerationRequest('consensus', input).input.messages[1].content)
    await expect(assembleGeneratedDraft([consensus], changedMetadata)).rejects.toThrow('generation_context_mismatch')
    const changedSources = sources.map(source => (source.id === 25 ? { ...source, source_name: '變更' } : source))
    await expect(assembleGeneratedDraft([consensus], { ...input, sources: changedSources })).rejects.toThrow('generation_context_mismatch')
    const broken = structuredClone(consensus)
    broken.citation_map[0].end++
    await expect(assembleGeneratedDraft([broken], input)).rejects.toThrow('generation_invalid_section_artifact')
  })
})

async function missingFieldsFixture() {
  const positions = positionsOutput()
  positions.items[0].opinions[0].description[0].evidence_ids = ['e1']
  positions.items[0].opinions.push({ Title: [cited('另一份支持意見', 'e2')], description: [cited('支持方案一。', 'e1')] })
  positions.items.push({
    group_id: 'g2',
    opinions: [{ Title: [cited('另一種立場', 'e3')], description: [cited('反對方案一。', 'e3')] }],
  })
  positions.exclusions = []
  const sections: GeneratedSection[] = await Promise.all([
    parseGenerationResponse('consensus', completion(consensusOutput()), input),
    parseGenerationResponse('disputes', completion({ ...disputeOutput(), Overview: null }), input),
    parseGenerationResponse('positions', completion(positions), input),
  ])
  const draft = await assembleGeneratedDraft(sections, input)
  const plan = await prepareDraftCompletion(draft, sections, { consensus: 'completed', disputes: 'completed', positions: 'completed' }, input)
  return { sections, draft, plan }
}

function completionPatch(plan: DraftCompletionPlan) {
  return {
    base_hash: plan.base_hash,
    fills: plan.targets.map((target, index) => ({
      pointer: target.pointer,
      sentences: [cited(`😀補完${index}。另一句！`, target.evidence_ids[0])],
    })),
  }
}

describe('必要欄位補完與不可變 primary 工件', () => {
  it('立場先固定意見與來源，再以群內白名單生成群名及核心關注', async () => {
    const output = positionsOutput()
    const firstPass = { ...output, items: output.items.map(({ group_id, opinions }) => ({ group_id, opinions })) }
    const primary = await parseGenerationResponse('positions', completion(firstPass), input)
    const draft = await assembleGeneratedDraft([primary], input)
    const plan = await prepareDraftCompletion(draft, [primary], { consensus: 'failed', disputes: 'failed', positions: 'completed' }, input)
    const before = structuredClone({ firstPass, primary, plan })

    expect(draft.data.positions.items[0]).toMatchObject({ name: null, Core_concern: null })
    expect(plan.targets).toEqual([
      { pointer: '/positions/items/0/name', evidence_ids: ['e1', 'e2'] },
      { pointer: '/positions/items/0/Core_concern', evidence_ids: ['e1', 'e2'] },
    ])
    const secondPass = JSON.parse(buildCompletionRequest(plan, input).input.messages[1].content)
    expect(secondPass.evidence.map((item: { id: string }) => item.id)).toEqual(['e1', 'e2'])
    await expect(finalizeDraftCompletion(plan, input)).rejects.toThrow('generation_incomplete_draft')
    const result = await parseCompletionResponse(completion(completionPatch(plan)), plan, input)

    expect(result.data.positions.items[0]).toEqual({
      name: '😀補完0。另一句！',
      Core_concern: '😀補完1。另一句！',
      Sources: [
        { Title: '來源25', href: 'https://example.org/a', material_id: 25 },
        { Title: '來源26', href: '/issues/13/source/26', material_id: 26 },
      ],
      opinions: [{ Title: '方案一', description: '支持方案一。' }],
    })
    expect(result.citation_map.slice(0, draft.citation_map.length)).toEqual(draft.citation_map)
    expect({ firstPass, primary, plan }).toEqual(before)
  })

  it('只補 null 白名單，保留原文、來源、順序及既有 citations，引用逐句展開', async () => {
    const { sections, draft, plan } = await missingFieldsFixture()
    const before = structuredClone({ sections, draft, plan })
    expect(plan.targets).toEqual([
      { pointer: '/consensus/Overview', evidence_ids: ['e1', 'e2'] },
      { pointer: '/disputes/Overview', evidence_ids: ['e1', 'e3'] },
      { pointer: '/positions/items/0/name', evidence_ids: ['e1', 'e2'] },
      { pointer: '/positions/items/0/Core_concern', evidence_ids: ['e1', 'e2'] },
      { pointer: '/positions/items/1/name', evidence_ids: ['e3'] },
      { pointer: '/positions/items/1/Core_concern', evidence_ids: ['e3'] },
    ])
    const request = buildCompletionRequest(plan, input)
    expect(request.input.messages).toEqual([
      { role: 'system', content: expect.any(String) },
      { role: 'user', content: expect.any(String) },
    ])
    expect(request.input.messages[0].content.length).toBeGreaterThan(0)
    expect(request.input.response_format).toMatchObject({
      type: 'json_schema',
      json_schema: {
        name: 'evidence_completion',
        strict: true,
        schema: { type: 'object', required: expect.arrayContaining(['base_hash', 'fills']), properties: { fills: { type: 'array' } } },
      },
    })
    expect(request.input).toMatchObject({ max_completion_tokens: 8192, temperature: 0.2, chat_template_kwargs: { enable_thinking: false }, stream: false })
    const payload = JSON.parse(request.input.messages[1].content)
    expect(payload).toMatchObject({ operation: 'fill_missing_fields', base_hash: plan.base_hash, language: 'zh-TW', targets: plan.targets })
    expect(payload.evidence.map((item: { id: string }) => item.id)).toEqual(['e1', 'e2', 'e3'])
    expect(JSON.stringify(payload)).not.toContain('不能送出的其他原文')
    expect(JSON.stringify(payload)).not.toContain('其他秘密')
    expect(JSON.stringify(payload)).not.toContain('https://example.org/a')
    expect(payload.existing_data.positions.items[0]).not.toHaveProperty('Sources')
    expect(payload.consensus_items).toEqual([{ pointer: '/consensus/items/0', kind: 'shared_position', evidence_ids: ['e1', 'e2'] }])
    expect(request.request_bytes).toBeLessThanOrEqual(GENERATION_MAX_REQUEST_BYTES)
    await expect(finalizeDraftCompletion(plan, input)).rejects.toThrow('generation_incomplete_draft')

    const result = await parseCompletionResponse(completion(completionPatch(plan)), plan, input)
    const reordered = completionPatch(plan)
    reordered.fills.reverse()
    expect(await parseCompletionResponse(completion(reordered), plan, input)).toEqual(result)
    const titleOnly = completionPatch(plan)
    titleOnly.fills[3].sentences[0].evidence_ids = ['e2']
    const titleOnlyResult = await parseCompletionResponse(completion(titleOnly), plan, input)
    expect(titleOnlyResult.citation_map.slice(draft.citation_map.length).find(entry => entry.pointer === '/positions/items/0/Core_concern')?.evidence_ids).toEqual(['e2'])
    const expected = structuredClone(draft.data)
    expected.consensus.Overview = '😀補完0。另一句！'
    expected.disputes.Overview = '😀補完1。另一句！'
    expected.positions.items[0].name = '😀補完2。另一句！'
    expected.positions.items[0].Core_concern = '😀補完3。另一句！'
    expected.positions.items[1].name = '😀補完4。另一句！'
    expected.positions.items[1].Core_concern = '😀補完5。另一句！'
    expect(result.data).toEqual(expected)
    expect(result.data.positions.Overview).toBe(draft.data.positions.Overview)
    expect(result.data.positions.items.map(item => item.Sources)).toEqual(draft.data.positions.items.map(item => item.Sources))
    expect(result.evidence).toEqual(draft.evidence)
    expect(result.citation_map.slice(0, draft.citation_map.length)).toEqual(draft.citation_map)
    for (const [index, target] of plan.targets.entries()) {
      const text = `😀補完${index}。另一句！`
      const ranges = result.citation_map.slice(draft.citation_map.length).filter(entry => entry.pointer === target.pointer)
      expect(ranges.map(entry => text.slice(entry.start, entry.end))).toEqual([`😀補完${index}。`, '另一句！'])
      expect(ranges.every(entry => entry.evidence_ids.length === 1 && entry.evidence_ids[0] === target.evidence_ids[0])).toBe(true)
      expect(ranges[0].sources[0].quote).toBe(evidence.find(item => item.id === target.evidence_ids[0])!.quote)
    }
    expect({ sections, draft, plan }).toEqual(before)
    expect(result.data.positions.items.every(item => item.name.trim() && item.Core_concern.trim())).toBe(true)
    expect(
      ['consensus', 'disputes', 'positions'].every(section => typeof result.data[section as GenerationSection].Overview === 'string' && result.data[section as GenerationSection].Overview.trim())
    ).toBe(true)
  })

  it('共識 Overview 缺值補完保留事實／挑戰分型，分型綁定 base 且不改 data', async () => {
    const plans: DraftCompletionPlan[] = []
    for (const kind of ['shared_fact', 'shared_challenge']) {
      const primary = consensusOutput()
      primary.items[0].kind = kind
      const section = await parseGenerationResponse('consensus', completion({ ...primary, Overview: null }), input)
      const draft = await assembleGeneratedDraft([section], input)
      const plan = await prepareDraftCompletion(draft, [section], { consensus: 'completed', disputes: 'failed', positions: 'not_started' }, input)
      const before = structuredClone({ section, draft, plan })
      const payload = JSON.parse(buildCompletionRequest(plan, input).input.messages[1].content)
      expect(payload.consensus_items).toEqual([{ pointer: '/consensus/items/0', kind, evidence_ids: ['e1', 'e2'] }])
      expect(payload.existing_data.consensus.items[0]).not.toHaveProperty('kind')
      expect(plan.targets).toEqual([{ pointer: '/consensus/Overview', evidence_ids: ['e1', 'e2'] }])
      const result = await parseCompletionResponse(completion(completionPatch(plan)), plan, input)
      expect(result.data.consensus.items).toEqual(draft.data.consensus.items)
      expect(result.data.consensus.Overview).toBe('😀補完0。另一句！')
      expect(result.citation_map.slice(0, draft.citation_map.length)).toEqual(draft.citation_map)
      expect({ section, draft, plan }).toEqual(before)
      plans.push(plan)
    }
    expect(plans[0].base).toEqual(plans[1].base)
    expect(plans[0].base_hash).not.toBe(plans[1].base_hash)
    await expect(parseCompletionResponse(completion(completionPatch(plans[0])), plans[1], input)).rejects.toThrow('generation_completion_base_mismatch')
  })

  it('未知、重複、缺漏、非法指標、覆寫、額外操作及錯誤引用全部拒收，不部分套用', async () => {
    const { draft, plan } = await missingFieldsFixture()
    const original = structuredClone({ draft, plan })
    const valid = completionPatch(plan)
    const badGroup = structuredClone(valid)
    badGroup.fills[2].sentences[0].evidence_ids = ['e3']
    const badGroupCore = structuredClone(valid)
    badGroupCore.fills[3].sentences[0].evidence_ids = ['e3']
    const badOverview = structuredClone(valid)
    badOverview.fills[1].sentences[0].evidence_ids = ['e2']
    const unknownEvidence = structuredClone(valid)
    unknownEvidence.fills[1].sentences[0].evidence_ids = ['missing']
    const noEvidence = structuredClone(valid)
    noEvidence.fills[1].sentences[0].evidence_ids = []
    const emptyText = structuredClone(valid)
    emptyText.fills[1].sentences[0].text = ' \n '
    const withFirstLabel = (patch: Record<string, unknown>) => ({ ...valid, fills: valid.fills.map((fill, index) => index === 2 ? { ...fill, ...patch } : fill) })
    const tests: Array<{ patch: unknown; code: string }> = [
      { patch: { ...valid, base_hash: 'stale' }, code: 'generation_completion_base_mismatch' },
      { patch: { ...valid, fills: valid.fills.slice(1) }, code: 'generation_invalid_completion_patch' },
      { patch: { ...valid, fills: [...valid.fills, valid.fills[0]] }, code: 'generation_invalid_completion_patch' },
      { patch: { ...valid, fills: [...valid.fills, { pointer: '/unknown', sentences: [cited('內容', 'e1')] }] }, code: 'generation_invalid_completion_patch' },
      { patch: withFirstLabel({ pointer: '/positions/items/00/name' }), code: 'generation_invalid_completion_patch' },
      { patch: withFirstLabel({ pointer: '/positions/items/0/opinions/0/Title' }), code: 'generation_invalid_completion_patch' },
      { patch: withFirstLabel({ pointer: '/positions/Overview' }), code: 'generation_invalid_completion_patch' },
      { patch: { ...valid, data: { consensus: '覆寫' } }, code: 'generation_invalid_completion_patch' },
      { patch: { ...valid, operation: 'replace' }, code: 'generation_invalid_completion_patch' },
      { patch: withFirstLabel({ value: '覆寫' }), code: 'generation_invalid_completion_patch' },
      { patch: badGroup, code: 'generation_cross_candidate_citation' },
      { patch: badGroupCore, code: 'generation_cross_candidate_citation' },
      { patch: badOverview, code: 'generation_cross_candidate_citation' },
      { patch: unknownEvidence, code: 'generation_unknown_evidence' },
      { patch: noEvidence, code: 'generation_invalid_schema' },
      { patch: emptyText, code: 'generation_invalid_schema' },
      { patch: withFirstLabel({ sentences: [] }), code: 'generation_invalid_schema' },
      { patch: withFirstLabel({ sentences: [{ text: '沒有來源' }] }), code: 'generation_invalid_schema' },
      { patch: withFirstLabel({ sentences: [{ ...valid.fills[1].sentences[0], extra: true }] }), code: 'generation_invalid_schema' },
    ]
    for (const { patch, code } of tests) {
      await expect(parseCompletionResponse(completion(patch), plan, input)).rejects.toThrow(code)
      expect({ draft, plan }).toEqual(original)
    }
    const singleGroup = await parseGenerationResponse('positions', completion(positionsOutput()), input)
    const singleDraft = await assembleGeneratedDraft([singleGroup], input)
    const singlePlan = await prepareDraftCompletion(singleDraft, [singleGroup], { consensus: 'failed', disputes: 'failed', positions: 'completed' }, input)
    for (const field of ['name', 'Core_concern']) {
      const excludedCitation = completionPatch(singlePlan)
      const fill = excludedCitation.fills.find(item => item.pointer === `/positions/items/0/${field}`)
      if (!fill) throw new Error('缺少立場第二階段欄位')
      fill.sentences[0].evidence_ids = ['e3']
      await expect(parseCompletionResponse(completion(excludedCitation), singlePlan, input)).rejects.toThrow('generation_cross_candidate_citation')
    }
  })

  it('綁定 primary、目標、完整 base 與語言／來源 context，任何舊工件不能重放', async () => {
    const { sections, draft, plan } = await missingFieldsFixture()
    const changedDraft = structuredClone(draft)
    changedDraft.data.consensus.items[0].Title = '被更改'
    await expect(prepareDraftCompletion(changedDraft, sections, { consensus: 'completed', disputes: 'completed', positions: 'completed' }, input)).rejects.toThrow('generation_invalid_completion_plan')
    await expect(prepareDraftCompletion(draft, sections, { consensus: 'failed', disputes: 'completed', positions: 'completed' }, input)).rejects.toThrow('generation_invalid_completion_plan')
    const altered = structuredClone(plan)
    altered.base.data.consensus.items[0].Title = '被更改'
    expect(() => buildCompletionRequest(altered, input)).toThrow('generation_completion_base_mismatch')
    await expect(parseCompletionResponse(completion(completionPatch(plan)), altered, input)).rejects.toThrow('generation_completion_base_mismatch')
    const alteredTargets = structuredClone(plan)
    alteredTargets.targets[1].evidence_ids.push('e3')
    expect(() => buildCompletionRequest(alteredTargets, input)).toThrow('generation_completion_base_mismatch')
    expect(() => buildCompletionRequest(plan, { ...input, language: 'en' })).toThrow('generation_context_mismatch')
    await expect(parseCompletionResponse(completion(completionPatch(plan)), plan, { ...input, language: 'ja' })).rejects.toThrow('generation_context_mismatch')
    const renamedSources = sources.map(source => (source.id === 25 ? { ...source, source_name: '新名稱' } : source))
    expect(() => buildCompletionRequest(plan, { ...input, sources: renamedSources })).toThrow('generation_context_mismatch')
  })

  it('三語狀態文案參與 pipeline 及每個 section 的 context 指紋', async () => {
    const { plan } = await missingFieldsFixture()
    const baseline = await pipelineSettings()
    const catalog = englishMessages as unknown as Record<string, string>
    const original = catalog.ai_overview_failed
    try {
      catalog.ai_overview_failed = `${original} changed`
      expect((await pipelineSettings()).hashes.config).not.toBe(baseline.hashes.config)
      const generated = await parseGenerationResponse('disputes', completion(disputeOutput()), input)
      expect(generated.context_hash).not.toBe(plan.context_hash)
      expect(() => buildCompletionRequest(plan, input)).toThrow('generation_context_mismatch')
    } finally {
      catalog.ai_overview_failed = original
    }
  })

  it('專項提示或 schema 變更時，不可重用舊 context 與設定指紋', async () => {
    const { plan } = await missingFieldsFixture()
    const baseline = await pipelineSettings()
    const originalPrompt = GENERATION_SYSTEM_PROMPTS.positions
    try {
      GENERATION_SYSTEM_PROMPTS.positions = `${originalPrompt}\n`
      const changed = await pipelineSettings()
      expect(changed.hashes.generation_prompt).not.toBe(baseline.hashes.generation_prompt)
      expect(changed.hashes.parameters).not.toBe(baseline.hashes.parameters)
      expect(changed.hashes.config).not.toBe(baseline.hashes.config)
      expect(() => buildCompletionRequest(plan, input)).toThrow('generation_context_mismatch')
    } finally {
      GENERATION_SYSTEM_PROMPTS.positions = originalPrompt
    }
    const schema = GENERATION_OUTPUT_SCHEMAS.positions as unknown as Record<string, unknown>
    try {
      schema['x-fingerprint-test'] = true
      const changed = await pipelineSettings()
      expect(changed.hashes.generation_schema).not.toBe(baseline.hashes.generation_schema)
      expect(changed.hashes.config).not.toBe(baseline.hashes.config)
      expect(() => buildCompletionRequest(plan, input)).toThrow('generation_context_mismatch')
    } finally {
      delete schema['x-fingerprint-test']
    }
  })

  it('重新計算 base hash 仍須驗證 null 目標及共識分型索引與引用範圍', async () => {
    const { plan } = await missingFieldsFixture()
    const wrongTarget = structuredClone(plan)
    wrongTarget.targets[1].evidence_ids.push('e3')
    const missingKind = structuredClone(plan)
    missingKind.consensus_items = []
    const wrongKind = structuredClone(plan)
    Object.assign(wrongKind.consensus_items[0], { kind: 'shared_topic' })
    const wrongPointer = structuredClone(plan)
    wrongPointer.consensus_items[0].pointer = '/consensus/items/1'
    const wrongEvidence = structuredClone(plan)
    wrongEvidence.consensus_items[0].evidence_ids.push('e3')
    for (const forged of [wrongTarget, missingKind, wrongKind, wrongPointer, wrongEvidence]) {
      const stable = JSON.stringify(
        { context_hash: forged.context_hash, base: forged.base, targets: forged.targets, consensus_items: forged.consensus_items, status_overviews: forged.status_overviews },
        (_key, value: unknown) => {
          if (value === null || typeof value !== 'object' || Array.isArray(value)) return value
          const object = value as Record<string, unknown>
          return Object.fromEntries(
            Object.keys(object)
              .sort()
              .map(key => [key, object[key]])
          )
        }
      )
      forged.base_hash = createHash('sha256').update(stable, 'utf8').digest('hex')
      expect(() => buildCompletionRequest(forged, input)).toThrow('generation_invalid_completion_plan')
      await expect(parseCompletionResponse(completion(completionPatch(forged)), forged, input)).rejects.toThrow('generation_invalid_completion_plan')
    }
  })

  it('補完請求使用相同 byte 上限，過大時拒絕而不截斷既有內容', async () => {
    const positions = positionsOutput()
    positions.items[0].opinions[0].description = [cited('長'.repeat(30_000), 'e1', 'e2')]
    const sections = await Promise.all([
      parseGenerationResponse('consensus', completion(consensusOutput()), input),
      parseGenerationResponse('disputes', completion(disputeOutput()), input),
      parseGenerationResponse('positions', completion(positions), input),
    ])
    const draft = await assembleGeneratedDraft(sections, input)
    const plan = await prepareDraftCompletion(draft, sections, { consensus: 'completed', disputes: 'completed', positions: 'completed' }, input)
    expect(() => buildCompletionRequest(plan, input)).toThrow(ModelContextLimitError)
    expect(plan.base.data.positions.items[0].opinions[0].description).toHaveLength(30_000)
  })

  it('五語空分區的三種處理狀態由程式產生，不偽造引用，也不用呼叫模型', async () => {
    for (const language of ['zh-TW', 'en', 'ja', 'de', 'fr'] as const) {
      const localizedInput = { ...input, language }
      const empty = { Overview: null, items: [], rejected_candidates: [{ candidate_id: candidateId, reason: '不足' }] }
      const section = await parseGenerationResponse('consensus', completion(empty), localizedInput)
      const draft = await assembleGeneratedDraft([section], localizedInput)
      const plan = await prepareDraftCompletion(draft, [section], { consensus: 'no_findings', disputes: 'failed', positions: 'not_started' }, localizedInput)
      expect(plan.targets).toEqual([])
      expect(plan.status_overviews).toEqual([
        { section: 'consensus', pointer: '/consensus/Overview', kind: 'status', status: 'no_findings', origin: 'program' },
        { section: 'disputes', pointer: '/disputes/Overview', kind: 'status', status: 'failed', origin: 'program' },
        { section: 'positions', pointer: '/positions/Overview', kind: 'status', status: 'not_started', origin: 'program' },
      ])
      expect(() => buildCompletionRequest(plan, localizedInput)).toThrow('generation_completion_not_needed')
      const final = await finalizeDraftCompletion(plan, localizedInput)
      expect(final.data.consensus.Overview).toBe(statusOverview('consensus', 'no_findings', language))
      expect(final.data.disputes.Overview).toBe(statusOverview('disputes', 'failed', language))
      expect(final.data.positions.Overview).toBe(statusOverview('positions', 'not_started', language))
      expect(final.citation_map).toEqual([])
      expect(draft.data.consensus.Overview).toBeNull()
      const emptyOutputs: Record<GenerationSection, unknown> = {
        consensus: empty,
        disputes: { Overview: null, items: [] },
        positions: { Overview: null, items: [], exclusions: evidence.map(item => ({ evidence_id: item.id, reason: '不足' })) },
      }
      for (const sectionName of ['consensus', 'disputes', 'positions'] as const) {
        for (const state of ['no_findings', 'failed', 'not_started'] as const) {
          const primary = state === 'no_findings' ? [await parseGenerationResponse(sectionName, completion(emptyOutputs[sectionName]), localizedInput)] : []
          const states: SectionStates = { consensus: 'not_started', disputes: 'not_started', positions: 'not_started' }
          states[sectionName] = state
          const emptyDraft = await assembleGeneratedDraft(primary, localizedInput)
          const emptyPlan = await prepareDraftCompletion(emptyDraft, primary, states, localizedInput)
          const emptyFinal = await finalizeDraftCompletion(emptyPlan, localizedInput)
          expect(emptyFinal.data[sectionName].Overview).toBe(statusOverview(sectionName, state, language))
          expect(emptyPlan.status_overviews.find(item => item.section === sectionName)).toMatchObject({ status: state, origin: 'program' })
          expect(emptyFinal.citation_map).toEqual([])
        }
      }
    }
  })

  it('沒有共識採用或立場群組且其餘 primary 完整時保留引用，不發出補完請求', async () => {
    const emptyPositions = { Overview: null, items: [], exclusions: evidence.map(item => ({ evidence_id: item.id, reason: '不分群' })) }
    const emptyConsensus = { Overview: null, items: [], rejected_candidates: [{ candidate_id: candidateId, reason: '不採用' }] }
    const sections = await Promise.all([
      parseGenerationResponse('consensus', completion(emptyConsensus), input),
      parseGenerationResponse('disputes', completion(disputeOutput()), input),
      parseGenerationResponse('positions', completion(emptyPositions), input),
    ])
    const draft = await assembleGeneratedDraft(sections, input)
    const plan = await prepareDraftCompletion(draft, sections, { consensus: 'no_findings', disputes: 'completed', positions: 'no_findings' }, input)
    expect(plan.targets).toEqual([])
    expect(plan.status_overviews).toEqual([
      { section: 'consensus', pointer: '/consensus/Overview', kind: 'status', status: 'no_findings', origin: 'program' },
      { section: 'positions', pointer: '/positions/Overview', kind: 'status', status: 'no_findings', origin: 'program' },
    ])
    expect(() => buildCompletionRequest(plan, input)).toThrow('generation_completion_not_needed')
    await expect(parseCompletionResponse(completion({ base_hash: plan.base_hash, fills: [] }), plan, input)).rejects.toThrow('generation_completion_not_needed')
    const final = await finalizeDraftCompletion(plan, input)
    expect(final).toEqual({
      ...draft,
      data: {
        ...draft.data,
        consensus: { Overview: statusOverview('consensus', 'no_findings', 'zh-TW'), items: [] },
        positions: { Overview: statusOverview('positions', 'no_findings', 'zh-TW'), items: [] },
      },
    })
  })

  it('補完只採用 Chat 最終文字，沿用完整外框及回應邊界規則', async () => {
    const { plan } = await missingFieldsFixture()
    const patch = completionPatch(plan)
    const native = completion(patch)
    const choice = native.choices[0]
    const fake = structuredClone(patch)
    fake.fills[0].sentences[0].text = '僅在 reasoning 中。'
    const expected = await parseCompletionResponse(native, plan, input)
    expect(expected.data.consensus.Overview).toBe('😀補完0。另一句！')
    for (const field of ['reasoning', 'reasoning_content'] as const) {
      const message = { ...choice.message, [field]: JSON.stringify(fake) }
      const withReasoning = { ...native, choices: [{ ...choice, message }] }
      await expect(parseCompletionResponse(withReasoning, plan, input)).resolves.toEqual(expected)
      const invalidFinal = { ...native, choices: [{ ...choice, message: { ...message, content: '不是 JSON' } }] }
      await expect(parseCompletionResponse(invalidFinal, plan, input)).rejects.toThrow('generation_invalid_json')
      const missingFinal = { ...native, choices: [{ ...choice, message: { ...message, content: null } }] }
      await expect(parseCompletionResponse(missingFinal, plan, input)).rejects.toThrow('generation_refusal_or_invalid_message')
    }
    const fenced = chatText(` \r\n\`\`\`json\r\n${JSON.stringify(patch)}\r\n\`\`\`\r\n`)
    await expect(parseCompletionResponse(fenced, plan, input)).resolves.toEqual(expected)
    const invalidFence = chatText(`說明\n\`\`\`json\n${JSON.stringify(patch)}\n\`\`\``)
    await expect(parseCompletionResponse(invalidFence, plan, input)).rejects.toThrow('generation_invalid_json')
    for (const { value, code } of invalidChatCompletions(native)) {
      await expect(parseCompletionResponse(value, plan, input)).rejects.toThrow(code)
    }
  })
})
