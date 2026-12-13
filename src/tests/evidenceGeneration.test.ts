// 驗證生成模型的請求投影、比較工件及原生回應邊界。
import { describe, expect, it } from 'vite-plus/test'
import { analyzeComparisons, createEvidencePairs, pairKey } from '../ai/comparison'
import { extractClairicEvidence, type Evidence } from '../ai/evidence'
import { buildClefBatches, ModelContextLimitError } from '../ai/models'
import { buildGenerationRequest, GENERATION_MAX_REQUEST_BYTES, parseGenerationResponse, type GenerationInput, type GenerationSection } from '../ai/generation'
import { anchored, candidateId, candidateMap, chatText, cited, comparison, completion, consensusOutput, disputeOutput, evidence, input, invalidChatCompletions, judgment, material, positionsOutput, sources } from './evidenceGenerationFixtures'

function attributedInput(): GenerationInput {
  const source = material(25, '協會說明：😀支持方案一。')
  const item: Evidence = {
    ...anchored('e1', 25, source.content, '😀支持方案一。', '支持方案一'),
    context: { id: `context:25:fixture:0:${source.content.length}`, text: source.content, span: { start: 0, end: source.content.length, unit: 'utf16' } },
  }
  return { ...input, sources: [source, ...sources.slice(1)], evidence: [item, ...evidence.slice(1)] }
}

describe('生成模型專項輸出與出處', () => {
  it('比較與三分區收到獨立語境，quote仍是選定主張', () => {
    const selected = attributedInput()
    const expected = { id: 'e1', material_id: 25, quote: '😀支持方案一。', context: '協會說明：😀支持方案一。' }

    const clef = buildClefBatches(selected.evidence, createEvidencePairs(selected.evidence))
    const generation = (['consensus', 'disputes', 'positions'] as const).map(section => buildGenerationRequest(section, selected))

    expect(clef[0].input.state.evidence).toEqual(expect.arrayContaining([expect.objectContaining(expected)]))
    for (const request of generation) expect(JSON.parse(request.input.messages[1].content).evidence).toEqual(expect.arrayContaining([expect.objectContaining(expected)]))
  })

  it.each(['text', 'containment'])('語境%s不符合原文或主張時，在模型呼叫前拒絕', variant => {
    const selected = attributedInput()
    const item = selected.evidence[0]
    const context = item.context
    if (!context) throw new TypeError('context fixture missing')
    selected.evidence[0] = {
      ...item,
      context: variant === 'text' ? { ...context, text: '來源沒有的文字' } : { ...context, text: '協會', span: { start: 0, end: 2, unit: 'utf16' } },
    }

    expect(() => buildGenerationRequest('positions', selected)).toThrow('generation_evidence_mismatch')
  })

  it('詞級錨點只作定位，Clef 與三項生成收到完整單位而非單字主張', () => {
    const units = ['甲方要求增加班次，前提是先補足司機。', '乙方反對立即增班，擔心排班負擔。']
    const content = units.join('')
    const extracted = extractClairicEvidence({
      material_id: 25,
      content,
      state: content,
      response: { truncated: false, answers: { claims: { type: 'list', value: ['甲', '司機', '乙'] } } },
    })
    expect(extracted.status).toBe('complete')
    expect(extracted.evidence.map(item => item.raw_quote)).toEqual(['甲', '乙'])
    expect(extracted.evidence.map(item => item.quote)).toEqual(units)
    expect(extracted.duplicates).toBe(1)
    expect(extracted.evidence[0].id).not.toBe(extracted.evidence[1].id)
    const other = material(26, '丙方要求延長營運時間。')
    const allEvidence = [...extracted.evidence, anchored('other', other.id, other.content, other.content)]
    const batches = buildClefBatches(allEvidence, createEvidencePairs(allEvidence))
    for (const unit of extracted.evidence) {
      const projected = batches.flatMap(batch => batch.input.state.evidence).find(item => item.id === unit.id)
      expect(projected).toEqual({ id: unit.id, material_id: 25, quote: unit.quote })
    }
    const groupedInput: GenerationInput = {
      evidence: allEvidence,
      comparison: analyzeComparisons(allEvidence, []),
      language: 'zh-TW',
      sources: [material(25, content), other],
    }
    const orderedIds = allEvidence.map(item => item.id).sort()
    for (const section of ['consensus', 'disputes', 'positions'] as const) {
      const payload = JSON.parse(buildGenerationRequest(section, groupedInput).input.messages[1].content)
      for (const unit of extracted.evidence) {
        const id = `e${orderedIds.indexOf(unit.id) + 1}`
        expect(payload.evidence.find((item: { id: string }) => item.id === id)).toEqual({
          id, material_id: 25, quote: unit.quote, ...(section === 'positions' ? { incompatible_with: [] } : {}),
        })
      }
      const otherId = `e${orderedIds.indexOf('other') + 1}`
      expect(payload.evidence.find((item: { id: string }) => item.id === otherId)).toEqual({
        id: otherId, material_id: 26, quote: other.content, ...(section === 'positions' ? { incompatible_with: [] } : {}),
      })
    }
  })

  it('各專項僅接收完整引文與其職責所需的關係，不洩漏額外來源或比較 metadata', async () => {
    const extraSources = [material(28, '第四份原文中的條件。'), material(29, '第五份原文中的觀察。')]
    const extraEvidence = extraSources.map(source => anchored(`e${source.id - 24}`, source.id, source.content, source.content))
    const mixedEvidence = [evidence[2], extraEvidence[1], evidence[0], extraEvidence[0], evidence[1]]
    const analysis = analyzeComparisons(
      mixedEvidence,
      [judgment('e1', 'e2', 'agree'), judgment('e2', 'e3', 'agree'), judgment('e1', 'e3', 'disagree'), judgment('e1', 'e4', 'uncertain'), judgment('e2', 'e4', 'unrelated')],
      [{ pair_key: pairKey('e1', 'e5'), error_code: 'comparison_failed' }],
      [judgment('e2', 'e1', 'disagree')]
    )
    const mixedInput: GenerationInput = { evidence: mixedEvidence, comparison: analysis, language: 'zh-TW', sources: [...sources, ...extraSources] }
    const original = structuredClone(mixedInput)
    for (const section of ['consensus', 'disputes', 'positions'] as const) {
      const request = buildGenerationRequest(section, mixedInput)
      const payload = JSON.parse(request.input.messages[1].content)
      expect(payload.section).toBe(section)
      expect(payload.language).toBe('zh-TW')
      expect(payload.evidence).toEqual([
        { id: 'e1', material_id: 25, quote: evidence[0].quote, ...(section === 'positions' ? { incompatible_with: ['e3'] } : {}) },
        { id: 'e2', material_id: 26, quote: evidence[1].quote, ...(section === 'positions' ? { incompatible_with: [] } : {}) },
        { id: 'e3', material_id: 27, quote: evidence[2].quote, ...(section === 'positions' ? { incompatible_with: ['e1'] } : {}) },
        { id: 'e4', material_id: 28, quote: extraSources[0].content, ...(section === 'positions' ? { incompatible_with: [] } : {}) },
        { id: 'e5', material_id: 29, quote: extraSources[1].content, ...(section === 'positions' ? { incompatible_with: [] } : {}) },
      ])
      expect(payload.comparison.direct_comparisons).toEqual(analysis.direct_comparisons.map(({ evidence_ids, relation }) => ({ evidence_ids, relation })))
      expect(payload.comparison.reverse_diagnostics).toEqual([{ evidence_ids: ['e2', 'e1'], relation: 'disagree' }])
      expect(payload.comparison.incomplete_pairs).toEqual(analysis.incomplete_pairs.map(({ evidence_ids, status }) => ({ evidence_ids, status })))
      expect(payload.comparison.incomplete_pairs).toEqual(
        expect.arrayContaining([
          { evidence_ids: ['e1', 'e5'], status: 'failed' },
          { evidence_ids: ['e3', 'e4'], status: 'missing' },
        ])
      )
      if (section === 'consensus') {
        expect(payload.comparison.consensus_groups).toEqual(candidateMap(analysis).map(({ candidate_id, evidence_ids }) => ({ candidate_id, evidence_ids })))
        expect(payload.comparison).not.toHaveProperty('disputes')
      } else if (section === 'disputes') {
        expect(payload.comparison.disputes).toEqual(analysis.disputes.map(({ evidence_ids }) => ({ evidence_ids })))
        expect(payload.comparison).not.toHaveProperty('consensus_groups')
      } else {
        expect(payload.comparison).not.toHaveProperty('consensus_groups')
        expect(payload.comparison).not.toHaveProperty('disputes')
      }
      const serialized = JSON.stringify(payload)
      for (const secret of [
        '不能送出的其他原文',
        '其他秘密',
        'https://example.org/a',
        '"raw_quote"',
        '"pair_key"',
        '"question_version"',
        '"probabilities"',
        '"provider_diagnostics"',
        '"candidate_paths"',
        '"diagnostics"',
        '"unclassified_evidence_ids"',
        '"pairs"',
      ]) {
        expect(serialized).not.toContain(secret)
      }
      expect(request.input.messages).toEqual([
        { role: 'system', content: expect.any(String) },
        { role: 'user', content: expect.any(String) },
      ])
      expect(request.input.messages[0].content.length).toBeGreaterThan(0)
      expect(request.input).toMatchObject({
        max_completion_tokens: 8192,
        temperature: section === 'positions' ? 0.2 : 0,
        chat_template_kwargs: { enable_thinking: false },
        stream: false,
        response_format: {
          type: 'json_schema',
          json_schema: {
            name: `evidence_${section}`,
            strict: true,
            schema: { type: 'object', required: expect.arrayContaining(['Overview', 'items']), properties: { items: { type: 'array' } } },
          },
        },
      })
      expect(request.request_bytes).toBeLessThanOrEqual(GENERATION_MAX_REQUEST_BYTES)
    }
    const output = positionsOutput()
    output.exclusions.push({ evidence_id: 'e4', reason: '不屬於此群' }, { evidence_id: 'e5', reason: '不屬於此群' })
    const parsed = await parseGenerationResponse('positions', completion(output), mixedInput)
    expect(parsed.diagnostics.comparison).toMatchObject({
      direct_relations: expect.arrayContaining([{ pair_key: pairKey('e1', 'e2'), evidence_ids: ['e1', 'e2'], relation: 'agree' }]),
      candidate_paths: expect.arrayContaining([expect.objectContaining({ pair_key: pairKey('e1', 'e3'), status: 'disagree' })]),
      incomplete_pairs: expect.arrayContaining([expect.objectContaining({ pair_key: pairKey('e1', 'e5'), status: 'failed', error_code: 'comparison_failed' })]),
    })
    expect(mixedInput).toEqual(original)
  })

  it('超出 context 上限時拒絕完整輸入而不截斷', () => {
    const hugeSources = [material(1, '甲'.repeat(9000)), material(2, '乙'.repeat(9000))]
    const hugeEvidence = hugeSources.map(source => anchored(`e${source.id}`, source.id, source.content, source.content))
    const hugeInput: GenerationInput = { evidence: hugeEvidence, comparison: analyzeComparisons(hugeEvidence, []), language: 'ja', sources: hugeSources }
    let diagnostic: unknown
    try {
      buildGenerationRequest('positions', hugeInput)
    } catch (error) {
      diagnostic = error
    }
    expect(diagnostic).toBeInstanceOf(ModelContextLimitError)
    expect(diagnostic).toMatchObject({ code: 'generation_context_limit', limit_bytes: GENERATION_MAX_REQUEST_BYTES })
    expect((diagnostic as ModelContextLimitError).request_bytes).toBeGreaterThan(GENERATION_MAX_REQUEST_BYTES)
  })

  it('21 段跨三素材的完整關係可容納於上限內，不因重複配對索引阻止全部專項', () => {
    const counts = [2, 3, 16]
    const denseSources = counts.map((count, index) =>
      material(index + 25, Array.from({ length: count }, (_, item) => `證據${index}-${item}：${'可追溯的重要主張與完整適用條件'.repeat(12)}。`).join('\n'))
    )
    const denseEvidence = denseSources.flatMap(source =>
      source.content.split('\n').map(quote => {
        const start = source.content.indexOf(quote)
        return anchored(`e:${source.id}:${start}:${start + quote.length}`, source.id, source.content, quote, quote.slice(0, quote.indexOf('：')))
      })
    )
    const pairs = createEvidencePairs(denseEvidence)
    const direct = pairs.map((pair, index) => judgment(pair.a, pair.b, index === 0 ? 'agree' : index === 1 ? 'disagree' : index === 2 ? 'uncertain' : 'unrelated'))
    const analysis = analyzeComparisons(denseEvidence, direct)
    const canonicalIds = denseEvidence.map(item => item.id).sort()
    const canonical = (modelId: string) => canonicalIds[Number(modelId.slice(1)) - 1]
    expect(pairs).toHaveLength(86)
    for (const section of ['consensus', 'disputes', 'positions'] as const) {
      const request = buildGenerationRequest(section, { evidence: denseEvidence, comparison: analysis, language: 'zh-TW', sources: denseSources })
      expect(request.request_bytes).toBeLessThanOrEqual(GENERATION_MAX_REQUEST_BYTES)
      const payload = JSON.parse(request.input.messages[1].content)
      expect(request.evidence_id_map).toEqual(canonicalIds.map((evidence_id, index) => ({ model_id: `e${index + 1}`, evidence_id })))
      expect(new Set(payload.evidence.map((item: { id: string }) => item.id))).toEqual(new Set(canonicalIds.map((_, index) => `e${index + 1}`)))
      expect(payload.comparison.direct_comparisons.map((item: { evidence_ids: string[]; relation: string }) => ({ ...item, evidence_ids: item.evidence_ids.map(canonical) }))).toEqual(
        analysis.direct_comparisons.map(({ evidence_ids, relation }) => ({ evidence_ids, relation }))
      )
      expect(
        new Set([
          ...payload.comparison.direct_comparisons.map((item: { evidence_ids: [string, string] }) => pairKey(canonical(item.evidence_ids[0]), canonical(item.evidence_ids[1]))),
          ...payload.comparison.incomplete_pairs.map((item: { evidence_ids: [string, string] }) => pairKey(canonical(item.evidence_ids[0]), canonical(item.evidence_ids[1]))),
        ])
      ).toEqual(new Set(pairs.map(pair => pair.key)))
    }
  })

  it('完整單一 json 外框可解析，保留 CRLF、引用與字串內的反引號，不改寫原回應', async () => {
    const output = positionsOutput()
    output.items[0].opinions[0].description = [cited('文字可提及 ```json，不能因此截斷。', 'e1', 'e2')]
    const wrapped = ` \r\n\`\`\`json\r\n${JSON.stringify(output)}\r\n\`\`\`\t\r\n`
    const response = chatText(wrapped)
    const result = await parseGenerationResponse('positions', response, input)
    if (result.section !== 'positions') throw new Error('unexpected section')
    expect(result.data.items[0].opinions[0].description).toBe('文字可提及 ```json，不能因此截斷。')
    expect(result.data.items[0].Sources.map(source => source.material_id)).toEqual([25, 26])
    expect(result.citation_map.find(entry => entry.pointer === '/positions/items/0/opinions/0/description')?.evidence_ids).toEqual(['e1', 'e2'])
    expect(response.choices[0].message.content).toBe(wrapped)
  })

  it('無語言標記的完整單一外框可保留合法的空分區', async () => {
    const response = chatText(`\`\`\`\n${JSON.stringify({ Overview: null, items: [] })}\n\`\`\``)
    const result = await parseGenerationResponse('disputes', response, input)
    expect(result.data).toEqual({ Overview: null, items: [] })
    expect(result.citation_map).toEqual([])
  })

  it('拒絕外框前後說明、多個／未閉合外框、其他語言及不合法 JSON，不猜測可用片段', async () => {
    const body = JSON.stringify({ Overview: null, items: [] })
    for (const content of [
      `說明\n\`\`\`json\n${body}\n\`\`\``,
      `\`\`\`json\n${body}\n\`\`\`\n說明`,
      `\`\`\`json\n${body}\n\`\`\`\n\`\`\`json\n${body}\n\`\`\``,
      `\`\`\`json\n${body}`,
      `\`\`\`json\n${body}\n\`\`\`\``,
      `\`\`\`javascript\n${body}\n\`\`\``,
      `\`\`\`json\n${body}${body}\n\`\`\``,
      '```json\n{"Overview":null,"items":[],}\n```',
    ]) {
      await expect(parseGenerationResponse('disputes', chatText(content), input)).rejects.toThrow('generation_invalid_json')
    }
  })

  it('完整外框內仍拒絕單句概述物件、空清單附概述及未知引用，不正規化欄位', async () => {
    const objectOverview = { ...consensusOutput(), Overview: cited('共同方向。', 'e1', 'e2') }
    await expect(parseGenerationResponse('consensus', chatText(`\`\`\`json\n${JSON.stringify(objectOverview)}\n\`\`\``), input)).rejects.toThrow('generation_invalid_schema')
    const emptyWithOverview = { Overview: [cited('沒有項目可供支持。', 'e1')], items: [] }
    await expect(parseGenerationResponse('disputes', chatText(`\`\`\`json\n${JSON.stringify(emptyWithOverview)}\n\`\`\``), input)).rejects.toThrow('generation_invalid_schema')
    const output = positionsOutput()
    output.items[0].opinions[0].description[0].evidence_ids = ['unknown']
    await expect(parseGenerationResponse('positions', chatText(`\`\`\`json\n${JSON.stringify(output)}\n\`\`\``), input)).rejects.toThrow('generation_unknown_evidence')
  })

  it('三段只採用 Chat 最終文字，即使思考欄位包含另一份有效 JSON 也不採用或回退', async () => {
    const fixtures: Record<GenerationSection, unknown> = { consensus: consensusOutput(), disputes: disputeOutput(), positions: positionsOutput() }
    const fake: Record<GenerationSection, unknown> = {
      consensus: { Overview: null, items: [], rejected_candidates: [{ candidate_id: candidateId, reason: '僅存在於推理中' }] },
      disputes: { Overview: null, items: [] },
      positions: { Overview: null, items: [], exclusions: evidence.map(item => ({ evidence_id: item.id, reason: '僅存在於推理中' })) },
    }
    for (const section of ['consensus', 'disputes', 'positions'] as const) {
      const native = completion(fixtures[section])
      const choice = native.choices[0]
      const expected = await parseGenerationResponse(section, native, input)
      const pointer = `/${section}/items/0/${section === 'positions' ? 'opinions/0/Title' : 'Title'}`
      expect(expected.data.items).toHaveLength(1)
      expect(expected.citation_map.find(entry => entry.pointer === pointer)?.sources.map(source => source.material_id)).toEqual(section === 'disputes' ? [25, 27] : [25])
      await expect(parseGenerationResponse(section, { model: native.model, choices: native.choices, usage: native.usage }, input)).resolves.toEqual(expected)
      const { role, content } = choice.message
      await expect(parseGenerationResponse(section, { ...native, choices: [{ ...choice, message: { role, content } }] }, input)).resolves.toEqual(expected)
      const noTools = {
        ...native,
        error: null,
        truncated: false,
        choices: [{ ...choice, truncated: false, message: { ...choice.message, truncated: false, tool_calls: [], function_call: null } }],
      }
      await expect(parseGenerationResponse(section, noTools, input)).resolves.toEqual(expected)
      for (const field of ['reasoning', 'reasoning_content'] as const) {
        const message = { ...choice.message, [field]: JSON.stringify(fake[section]) }
        const withReasoning = { ...native, choices: [{ ...choice, message }] }
        await expect(parseGenerationResponse(section, withReasoning, input)).resolves.toEqual(expected)
        const invalidFinal = { ...native, choices: [{ ...choice, message: { ...message, content: `說明\n${JSON.stringify(fixtures[section])}` } }] }
        await expect(parseGenerationResponse(section, invalidFinal, input)).rejects.toThrow('generation_invalid_json')
        const missingFinal = { ...native, choices: [{ ...choice, message: { ...message, content: null } }] }
        await expect(parseGenerationResponse(section, missingFinal, input)).rejects.toThrow('generation_refusal_or_invalid_message')
      }
    }
  })

  it('三段拒絕不完整、拒答、工具、非字串內容及無效或多個 choices', async () => {
    const fixtures: Record<GenerationSection, unknown> = { consensus: consensusOutput(), disputes: disputeOutput(), positions: positionsOutput() }
    for (const section of ['consensus', 'disputes', 'positions'] as const) {
      for (const { value, code } of invalidChatCompletions(completion(fixtures[section]))) {
        await expect(parseGenerationResponse(section, value, input)).rejects.toThrow(code)
      }
    }
  })

  it('拒絕舊 Responses 外層，即使內容是有效 JSON', async () => {
    const legacy = {
      object: 'response',
      model: 'provider-revision-1',
      status: 'completed',
      output: [{ type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: JSON.stringify(positionsOutput()) }] }],
    }
    await expect(parseGenerationResponse('positions', legacy, input)).rejects.toThrow('generation_invalid_completion')
  })

  it('送出及解析前核對來源、引文與 UTF-8／UTF-16 span 邊界', async () => {
    const falsified = [{ ...evidence[0], quote: '捏造的引文。' }, evidence[1], evidence[2]]
    const invalidInput = { ...input, evidence: falsified }
    expect(() => buildGenerationRequest('positions', invalidInput)).toThrow('generation_evidence_mismatch')
    await expect(parseGenerationResponse('positions', completion(positionsOutput()), invalidInput)).rejects.toThrow('generation_evidence_mismatch')
    const wrongSource = [{ ...evidence[0], material_id: 26 }, evidence[1], evidence[2]]
    expect(() => buildGenerationRequest('positions', { ...input, evidence: wrongSource })).toThrow('generation_evidence_mismatch')
    const wrongRaw = [{ ...evidence[0], raw_quote: '偽造' }, evidence[1], evidence[2]]
    expect(() => buildGenerationRequest('positions', { ...input, evidence: wrongRaw })).toThrow('generation_evidence_mismatch')
    await expect(parseGenerationResponse('positions', completion(positionsOutput()), { ...input, sources: sources.filter(source => source.id !== 25) })).rejects.toThrow('generation_missing_source')
    const prefix = sources[0].content.slice(0, evidence[0].raw_span.start)
    const rawEnd = prefix + evidence[0].raw_quote
    const utf8Evidence: Evidence[] = [
      { ...evidence[0], raw_span: { start: new TextEncoder().encode(prefix).length, end: new TextEncoder().encode(rawEnd).length, unit: 'utf8' } },
      evidence[1],
      evidence[2],
    ]
    const utf8Input = { ...input, evidence: utf8Evidence }
    const result = await parseGenerationResponse('positions', completion(positionsOutput()), utf8Input)
    expect(result.citation_map.flatMap(entry => entry.sources).find(source => source.evidence_id === 'e1')?.raw_span.unit).toBe('utf8')
    utf8Evidence[0].raw_span.start++
    expect(() => buildGenerationRequest('positions', utf8Input)).toThrow('generation_evidence_mismatch')
    const splitSurrogate = [{ ...evidence[0], expanded_span: { ...evidence[0].expanded_span, start: evidence[0].expanded_span.start + 1 } }, evidence[1], evidence[2]]
    expect(() => buildGenerationRequest('positions', { ...input, evidence: splitSurrogate })).toThrow('generation_evidence_mismatch')
  })

  it('所有專項仍以完整比較工件核對配對覆蓋與正式候選關係', async () => {
    const fixtures: Record<GenerationSection, unknown> = { consensus: consensusOutput(), disputes: disputeOutput(), positions: positionsOutput() }
    const missing = { ...comparison, direct_comparisons: comparison.direct_comparisons.slice(1) }
    const wrongRelation = {
      ...comparison,
      direct_comparisons: comparison.direct_comparisons.map(item => (item.pair_key === pairKey('e1', 'e2') ? { ...item, relation: 'uncertain' as const } : item)),
    }
    const missingDispute = { ...comparison, disputes: [] }
    for (const section of ['consensus', 'disputes', 'positions'] as const) {
      for (const [invalid, code] of [
        [missing, 'generation_invalid_comparison'],
        [wrongRelation, 'generation_invalid_candidates'],
        [missingDispute, 'generation_invalid_candidates'],
      ] as const) {
        const invalidInput = { ...input, comparison: invalid }
        expect(() => buildGenerationRequest(section, invalidInput)).toThrow(code)
        await expect(parseGenerationResponse(section, completion(fixtures[section]), invalidInput)).rejects.toThrow(code)
      }
    }
  })
})
