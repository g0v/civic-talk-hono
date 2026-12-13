// 驗證共識、爭點與立場各自的採用、引用及輸出契約。
import { describe, expect, it } from 'vite-plus/test'
import { analyzeComparisons, pairKey } from '../ai/comparison'
import { assembleGeneratedDraft, buildGenerationRequest, finalizeDraftCompletion, parseCompletionResponse, parseGenerationResponse, prepareDraftCompletion, type GenerationInput, type GenerationSection } from '../ai/generation'
import { anchored, candidateId, candidateMap, cited, comparison, completion, consensusOutput, disputeOutput, evidence, input, judgment, material, positionsOutput, sources } from './evidenceGenerationFixtures'

const canonicalCandidateId = comparison.consensus_groups[0].id

describe('生成模型專項輸出與出處', () => {
  it('共識依句子引用固定候選子集與補完範圍，不另收成員宣告', async () => {
    const extraSource = material(28, '另一項背景觀察。')
    const extraEvidence = anchored('e4', 28, extraSource.content, extraSource.content)
    const selectedInput: GenerationInput = {
      ...input,
      evidence: [...evidence, extraEvidence],
      sources: [...sources, extraSource],
      comparison: analyzeComparisons([...evidence, extraEvidence], [judgment('e1', 'e2', 'agree'), judgment('e1', 'e4', 'agree'), judgment('e2', 'e4', 'agree')]),
    }
    const item = { candidate_id: 'C1', kind: 'shared_position', Title: [cited('共同方向', 'e1')], description: [cited('兩份素材提出支持。', 'e1', 'e2')] }
    const wire = { Overview: null, items: [item], rejected_candidates: [] }
    const original = structuredClone(wire)
    const primary = await parseGenerationResponse('consensus', completion(wire), selectedInput)
    expect(primary.diagnostics).toMatchObject({ adopted: [{ evidence_ids: ['e1', 'e2'] }] })
    expect(new Set(primary.citation_map.flatMap(entry => entry.sources.map(source => source.material_id)))).toEqual(new Set([25, 26]))
    const assembled = await assembleGeneratedDraft([primary], selectedInput)
    const plan = await prepareDraftCompletion(assembled, [primary], { consensus: 'completed', disputes: 'failed', positions: 'failed' }, selectedInput)
    expect(plan.targets).toEqual([{ pointer: '/consensus/Overview', evidence_ids: ['e1', 'e2'] }])
    await expect(
      parseGenerationResponse('consensus', completion({ ...wire, items: [{ ...item, evidence_ids: ['e1', 'e2', 'e4'] }] }), selectedInput)
    ).rejects.toThrow('generation_invalid_schema')
    expect(buildGenerationRequest('consensus', selectedInput).input.response_format.json_schema.schema).toMatchObject({
      properties: { items: { items: { required: ['candidate_id', 'kind', 'Title', 'description'] } } },
    })
    expect(wire).toEqual(original)
  })

  it('共識先固定採用項目，再只以採用證據補概述', async () => {
    const premature = { ...consensusOutput(), Overview: [cited('先產生的概述。', 'e1', 'e2')] }
    await expect(parseGenerationResponse('consensus', completion(premature), input)).rejects.toThrow('generation_invalid_schema')
    const request = buildGenerationRequest('consensus', input)
    expect(request.input.response_format.json_schema.schema).toMatchObject({ properties: { Overview: { type: 'null' } } })
    const wire = { ...consensusOutput(), Overview: null }
    const original = JSON.stringify(wire)
    const primary = await parseGenerationResponse('consensus', completion(wire), input)
    expect(primary.data.Overview).toBeNull()
    const assembled = await assembleGeneratedDraft([primary], input)
    const plan = await prepareDraftCompletion(assembled, [primary], { consensus: 'completed', disputes: 'failed', positions: 'failed' }, input)
    expect(plan.targets).toEqual([{ pointer: '/consensus/Overview', evidence_ids: ['e1', 'e2'] }])
    await expect(finalizeDraftCompletion(plan, input)).rejects.toThrow('generation_incomplete_draft')
    const fill = { pointer: '/consensus/Overview', sentences: [cited('兩份素材支持方案一。', 'e1', 'e2')] }
    await expect(
      parseCompletionResponse(completion({ base_hash: plan.base_hash, fills: [{ ...fill, sentences: [cited('越過採用集合。', 'e3')] }] }), plan, input)
    ).rejects.toThrow('generation_cross_candidate_citation')
    const completed = await parseCompletionResponse(completion({ base_hash: plan.base_hash, fills: [fill] }), plan, input)
    expect(completed.data.consensus.Overview).toBe('兩份素材支持方案一。')
    expect(completed.data.consensus.items).toEqual(primary.data.items)
    expect(completed.citation_map.slice(0, primary.citation_map.length)).toEqual(primary.citation_map)
    expect(JSON.stringify(wire)).toBe(original)
    expect(primary.data.Overview).toBeNull()
  })

  it('共識短 ID 以 canonical ID 排序，動態 schema 與診斷完整對應採用及拒絕', async () => {
    const analysis = analyzeComparisons(evidence, [judgment('e1', 'e2', 'agree'), judgment('e2', 'e3', 'agree'), judgment('e1', 'e3', 'unrelated')])
    const multiInput: GenerationInput = { ...input, comparison: analysis }
    const mapping = candidateMap(analysis)
    expect(mapping.map(item => item.candidate_id)).toEqual(['C1', 'C2'])
    const request = buildGenerationRequest('consensus', multiInput)
    const payload = JSON.parse(request.input.messages[1].content)
    expect(payload.comparison.consensus_groups).toEqual(mapping.map(({ candidate_id, evidence_ids }) => ({ candidate_id, evidence_ids })))
    const schema = request.input.response_format.json_schema.schema as {
      properties: {
        items: { items: { properties: { candidate_id: { enum: string[] } } } }
        rejected_candidates: { items: { properties: { candidate_id: { enum: string[] } } } }
      }
    }
    expect(schema.properties.items.items.properties.candidate_id.enum).toEqual(['C1', 'C2'])
    expect(schema.properties.rejected_candidates.items.properties.candidate_id.enum).toEqual(['C1', 'C2'])
    const ids = mapping[0].evidence_ids
    const output = {
      Overview: null,
      items: [{ candidate_id: 'C1', kind: 'shared_fact', Title: [cited('共同事實', ...ids)], description: [cited('相同條件下的共同事實。', ...ids)] }],
      rejected_candidates: [{ candidate_id: 'C2', reason: '無共同命題' }],
    }
    const result = await parseGenerationResponse('consensus', completion(output), multiInput)
    if (result.section !== 'consensus') throw new Error('非共識專項')
    expect(result.diagnostics.candidate_map).toEqual(mapping.map(({ candidate_id, canonical_id }) => ({ candidate_id, canonical_id })))
    expect(result.diagnostics.adopted).toMatchObject([{ candidate_id: mapping[0].canonical_id, evidence_ids: ids }])
    expect(result.diagnostics.rejected_candidates).toEqual([{ candidate_id: mapping[1].canonical_id, reason: '無共同命題' }])
    expect(result.citation_map[0].sources.map(source => source.evidence_id)).toEqual(ids)

    const permuted: GenerationInput = {
      ...multiInput,
      evidence: [...evidence].reverse(),
      sources: [...sources].reverse(),
      comparison: { ...analysis, consensus_groups: [...analysis.consensus_groups].reverse().map(group => ({ ...group, evidence_ids: [...group.evidence_ids].reverse() })) },
    }
    const permutedRequest = buildGenerationRequest('consensus', permuted)
    expect(JSON.parse(permutedRequest.input.messages[1].content).comparison.consensus_groups).toEqual(payload.comparison.consensus_groups)
    expect(permutedRequest.input.response_format.json_schema.schema).toEqual(request.input.response_format.json_schema.schema)
    const permutedResult = await parseGenerationResponse('consensus', completion(output), permuted)
    expect(permutedResult.diagnostics).toMatchObject({
      candidate_map: result.diagnostics.candidate_map,
      adopted: result.diagnostics.adopted,
      rejected_candidates: result.diagnostics.rejected_candidates,
    })

    for (const forgedId of [mapping[0].canonical_id, 'C0', 'C01', 'C3', 'e1', '偽造']) {
      const forgedAdoption = structuredClone(output)
      forgedAdoption.items[0].candidate_id = forgedId
      await expect(parseGenerationResponse('consensus', completion(forgedAdoption), multiInput)).rejects.toThrow('generation_invalid_candidate')
      const forgedRejection = structuredClone(output)
      forgedRejection.rejected_candidates[0].candidate_id = forgedId
      await expect(parseGenerationResponse('consensus', completion(forgedRejection), multiInput)).rejects.toThrow('generation_invalid_candidate')
    }
    await expect(parseGenerationResponse('consensus', completion({ ...output, rejected_candidates: [] }), multiInput)).rejects.toThrow('generation_incomplete_coverage')
    await expect(parseGenerationResponse('consensus', completion({ ...output, rejected_candidates: [...output.rejected_candidates, output.rejected_candidates[0]] }), multiInput)).rejects.toThrow(
      'generation_invalid_candidate'
    )
    await expect(parseGenerationResponse('consensus', completion({ ...output, rejected_candidates: [{ candidate_id: 'C1', reason: '同時拒絕' }] }), multiInput)).rejects.toThrow(
      'generation_invalid_candidate'
    )

    const remapped = { ...analysis, consensus_groups: analysis.consensus_groups.map((group, index) => ({ ...group, id: index === 0 ? 'z-候選' : 'a-候選' })) }
    const remappedInput = { ...multiInput, comparison: remapped }
    const remappedOutput = { Overview: null, items: [], rejected_candidates: candidateMap(remapped).map(({ candidate_id }) => ({ candidate_id, reason: '不採用' })) }
    const remappedResult = await parseGenerationResponse('consensus', completion(remappedOutput), remappedInput)
    expect(remappedResult.diagnostics).not.toMatchObject({ candidate_map: result.diagnostics.candidate_map })
    expect(remappedResult.context_hash).not.toBe(result.context_hash)
    await expect(assembleGeneratedDraft([result], remappedInput)).rejects.toThrow('generation_context_mismatch')
  })

  it('無候選時兩個陣列均受空集合限制，不能接受偽造短 ID', async () => {
    const emptyInput: GenerationInput = { ...input, comparison: analyzeComparisons(evidence, []) }
    const request = buildGenerationRequest('consensus', emptyInput)
    const schema = request.input.response_format.json_schema.schema as {
      properties: {
        items: { maxItems: number; items: { properties: { candidate_id: Record<string, unknown> } } }
        rejected_candidates: { maxItems: number; items: { properties: { candidate_id: Record<string, unknown> } } }
      }
    }
    expect(schema.properties.items.maxItems).toBe(0)
    expect(schema.properties.rejected_candidates.maxItems).toBe(0)
    expect(schema.properties.items.items.properties.candidate_id).not.toHaveProperty('enum')
    expect(schema.properties.rejected_candidates.items.properties.candidate_id).not.toHaveProperty('enum')
    const empty = { Overview: null, items: [], rejected_candidates: [] }
    const result = await parseGenerationResponse('consensus', completion(empty), emptyInput)
    expect(result.diagnostics).toMatchObject({ candidate_map: [], adopted: [], rejected_candidates: [] })
    expect(request.input.response_format.json_schema.schema).not.toEqual(buildGenerationRequest('consensus', input).input.response_format.json_schema.schema)
    const nonempty = await parseGenerationResponse('consensus', completion(consensusOutput()), input)
    expect(result.context_hash).not.toBe(nonempty.context_hash)
    await expect(parseGenerationResponse('consensus', completion({ ...empty, items: consensusOutput().items }), emptyInput)).rejects.toThrow('generation_invalid_candidate')
    await expect(parseGenerationResponse('consensus', completion({ ...empty, rejected_candidates: [{ candidate_id: 'C1', reason: '偽造' }] }), emptyInput)).rejects.toThrow(
      'generation_invalid_candidate'
    )
  })

  it('共識不另收成員宣告，句子引用仍不得重複', async () => {
    const repeatedDeclaration = consensusOutput()
    Object.assign(repeatedDeclaration.items[0], { evidence_ids: ['e1', 'e2', 'e1'] })
    await expect(parseGenerationResponse('consensus', completion(repeatedDeclaration), input)).rejects.toThrow('generation_invalid_schema')
    const repeatedCitation = consensusOutput()
    repeatedCitation.items[0].description[0].evidence_ids.push('e1')
    await expect(parseGenerationResponse('consensus', completion(repeatedCitation), input)).rejects.toThrow('generation_unknown_evidence')
  })

  it('共識可拒絕弱候選，採用時 description 必須引用每個參與來源', async () => {
    const rejected = { Overview: null, items: [], rejected_candidates: [{ candidate_id: candidateId, reason: '無法提煉具體共同命題' }] }
    const result = await parseGenerationResponse('consensus', completion(rejected), input)
    expect(result.data).toEqual({ Overview: null, items: [] })
    expect(result.diagnostics).toMatchObject({
      candidate_map: [{ candidate_id: candidateId, canonical_id: canonicalCandidateId }],
      rejected_candidates: [{ candidate_id: canonicalCandidateId, reason: '無法提煉具體共同命題' }],
    })
    await expect(parseGenerationResponse('consensus', completion({ ...rejected, rejected_candidates: [] }), input)).rejects.toThrow('generation_incomplete_coverage')
    const missingSource = consensusOutput()
    missingSource.items[0].Title[0].evidence_ids = ['e1', 'e2']
    missingSource.items[0].description[0].evidence_ids = ['e1']
    await expect(parseGenerationResponse('consensus', completion(missingSource), input)).rejects.toThrow('generation_insufficient_group_citations')
    const wrongCandidate = consensusOutput()
    wrongCandidate.items[0].description[0].evidence_ids.push('e3')
    await expect(parseGenerationResponse('consensus', completion(wrongCandidate), input)).rejects.toThrow('generation_cross_candidate_citation')
    const wrongOverview = { ...consensusOutput(), Overview: [cited('未採用來源的概述。', 'e3')] }
    await expect(parseGenerationResponse('consensus', completion(wrongOverview), input)).rejects.toThrow('generation_invalid_schema')
    const dishonest = consensusOutput()
    dishonest.rejected_candidates.push({ candidate_id: candidateId, reason: '同時拒絕' })
    await expect(parseGenerationResponse('consensus', completion(dishonest), input)).rejects.toThrow('generation_invalid_candidate')
  })

  it('共識三型僅存診斷，分類不冒充 Clef 判斷或改變 data 與引用格式', async () => {
    const commonSources = [material(41, '路線週末停駛。交通受限影響就醫。建議增加週末班次。'), material(42, '路線週末停駛。交通受限影響就醫。建議增加週末班次。')]
    const commonEvidence = commonSources.map((source, index) => anchored(`c${index + 1}`, source.id, source.content, source.content))
    const commonComparison = analyzeComparisons(commonEvidence, [judgment('c1', 'c2', 'agree')])
    const commonInput: GenerationInput = { evidence: commonEvidence, comparison: commonComparison, sources: commonSources, language: 'zh-TW' }
    const commonItems = [
      { kind: 'shared_fact', text: '路線週末停駛。' },
      { kind: 'shared_challenge', text: '交通受限影響就醫。' },
      { kind: 'shared_position', text: '建議增加週末班次。' },
    ].map(({ kind, text }) => ({
      kind,
      candidate_id: 'C1',
      Title: [cited(text, 'c1', 'c2')],
      description: [cited(text, 'c1', 'c2')],
    }))
    const result = await parseGenerationResponse('consensus', completion({ Overview: null, items: commonItems, rejected_candidates: [] }, commonInput), commonInput)
    if (result.section !== 'consensus') throw new Error('unexpected section')
    expect(result.diagnostics.adopted.map(item => ({ kind: item.kind, classification_source: item.classification_source }))).toEqual([
      { kind: 'shared_fact', classification_source: 'generation_proposal' },
      { kind: 'shared_challenge', classification_source: 'generation_proposal' },
      { kind: 'shared_position', classification_source: 'generation_proposal' },
    ])
    expect(result.data.items).toEqual(commonItems.map(item => ({ Title: item.Title[0].text, description: item.description[0].text })))
    expect(result.citation_map.map(item => item.pointer)).toEqual(commonItems.flatMap((_, index) => [`/consensus/items/${index}/Title`, `/consensus/items/${index}/description`]))
    const duplicate = { ...commonItems[0], kind: 'shared_challenge' }
    await expect(parseGenerationResponse('consensus', completion({ Overview: null, items: [commonItems[0], duplicate], rejected_candidates: [] }, commonInput), commonInput)).rejects.toThrow(
      'generation_invalid_candidate'
    )
  })

  it('共識拒絕缺少或未知分類，以及模型偽造分類來源', async () => {
    for (const kind of [undefined, null, 'agree', 'shared_topic']) {
      const output = consensusOutput()
      const item: Record<string, unknown> = output.items[0]
      if (kind === undefined) delete item.kind
      else item.kind = kind
      await expect(parseGenerationResponse('consensus', completion(output), input)).rejects.toThrow('generation_invalid_schema')
    }
    const forged = consensusOutput()
    Object.assign(forged.items[0], { classification_source: 'clef' })
    await expect(parseGenerationResponse('consensus', completion(forged), input)).rejects.toThrow('generation_invalid_schema')
  })

  it('共識三型仍受跨素材候選限制，不能用分類繞過支持範圍', async () => {
    for (const kind of ['shared_fact', 'shared_challenge', 'shared_position']) {
      const outside = consensusOutput()
      outside.items[0].kind = kind
      outside.items[0].description[0].evidence_ids = ['e1', 'e3']
      await expect(parseGenerationResponse('consensus', completion(outside), input)).rejects.toThrow('generation_cross_candidate_citation')
      const single = consensusOutput()
      single.items[0].kind = kind
      single.items[0].description[0].evidence_ids = ['e1']
      await expect(parseGenerationResponse('consensus', completion(single), input)).rejects.toThrow('generation_insufficient_group_citations')
    }
  })

  it('共識拒收額外成員宣告，不自動修剪舊格式回應', async () => {
    const sameSource = anchored('e4', 25, sources[0].content, '不能送出的其他原文。')
    const extended = [...evidence, sameSource]
    const extendedComparison = analyzeComparisons(extended, [...comparison.direct_comparisons, judgment('e2', 'e4', 'agree'), judgment('e3', 'e4', 'unrelated')])
    const selected = extendedComparison.consensus_groups.find(group => ['e1', 'e2', 'e4'].every(id => group.evidence_ids.includes(id)))!
    const extendedInput = { ...input, evidence: extended, comparison: extendedComparison }
    const output = consensusOutput()
    output.items[0].candidate_id = candidateMap(extendedComparison).find(item => item.canonical_id === selected.id)!.candidate_id
    output.rejected_candidates = candidateMap(extendedComparison)
      .filter(group => group.canonical_id !== selected.id)
      .map(group => ({ candidate_id: group.candidate_id, reason: '未採用' }))
    const response = completion({ ...output, items: output.items.map(item => ({ ...item, evidence_ids: ['e1', 'e2', 'e4'] })) })
    const original = structuredClone(response)
    await expect(parseGenerationResponse('consensus', response, extendedInput)).rejects.toThrow('generation_invalid_schema')
    expect(response).toEqual(original)
    const validSubset = await parseGenerationResponse('consensus', completion(output), extendedInput)
    expect(validSubset.diagnostics).toMatchObject({ adopted: [{ evidence_ids: ['e1', 'e2'] }] })
  })

  it('直接支持的較大候選可採用子集，缺邊與反例不能冒充支持', async () => {
    const extraSource = material(28, '額外可引用的內容。')
    const extraEvidence = anchored('e4', 28, extraSource.content, extraSource.content)
    const extended = [...evidence, extraEvidence]
    const extendedComparison = analyzeComparisons(extended, [judgment('e1', 'e2', 'agree'), judgment('e1', 'e4', 'agree'), judgment('e2', 'e4', 'agree'), judgment('e1', 'e3', 'disagree')])
    const selected = extendedComparison.consensus_groups.find(group => group.evidence_ids.includes('e1') && group.evidence_ids.includes('e2') && group.evidence_ids.includes('e4'))!
    const extendedInput: GenerationInput = { ...input, evidence: extended, sources: [...sources, extraSource], comparison: extendedComparison }
    const output = consensusOutput()
    output.items[0].candidate_id = candidateMap(extendedComparison).find(item => item.canonical_id === selected.id)!.candidate_id
    output.rejected_candidates = candidateMap(extendedComparison)
      .filter(group => group.canonical_id !== selected.id)
      .map(group => ({ candidate_id: group.candidate_id, reason: '不採用' }))
    expect((await parseGenerationResponse('consensus', completion(output), extendedInput)).data.items).toHaveLength(1)
    const threeMaterials = structuredClone(output)
    threeMaterials.items[0].description[0].evidence_ids.push('e4')
    const result = await parseGenerationResponse('consensus', completion(threeMaterials), extendedInput)
    expect(result.diagnostics).toMatchObject({ adopted: [{ candidate_id: selected.id, evidence_ids: ['e1', 'e2', 'e4'] }] })
    expect(result.citation_map.find(entry => entry.pointer === '/consensus/items/0/description')?.sources.map(source => source.material_id)).toEqual([25, 26, 28])
    const titleOnly = structuredClone(threeMaterials)
    titleOnly.items[0].Title[0].evidence_ids.push('e4')
    titleOnly.items[0].description[0].evidence_ids = ['e1', 'e2']
    await expect(parseGenerationResponse('consensus', completion(titleOnly), extendedInput)).rejects.toThrow('generation_insufficient_group_citations')
    const forged = { ...comparison, consensus_groups: [{ id: 'bad', evidence_ids: ['e1', 'e2', 'e3'] }] }
    expect(() => buildGenerationRequest('consensus', { ...input, comparison: forged })).toThrow('generation_invalid_candidates')
  })

  it('沒有直接 disagree 也檢視張力，未支持的矛盾只保留提案且不冒充 Clef', async () => {
    const noDirect: GenerationInput = { ...input, comparison: analyzeComparisons(evidence, []) }
    for (const kind of ['tension', 'contradiction'] as const) {
      const result = await parseGenerationResponse('disputes', completion(disputeOutput(kind)), noDirect)
      expect(result.diagnostics).toMatchObject({
        items: [
          { kind, classification_source: 'generation_proposal', origin: 'generation_proposal', formal_relation: null, relations: [{ evidence_ids: ['e1', 'e3'], relation: null, status: 'missing' }] },
        ],
        coverage: expect.arrayContaining([{ evidence_id: 'e2', item_indices: [], status: 'not_selected', reason: 'not_selected_by_model' }]),
        comparison: { incomplete_pairs: expect.arrayContaining([expect.objectContaining({ pair_key: pairKey('e1', 'e3') })]) },
      })
    }
    const direct = await parseGenerationResponse('disputes', completion(disputeOutput()), input)
    expect(direct.diagnostics).toMatchObject({
      items: [{ kind: 'contradiction', classification_source: 'generation_proposal', origin: 'direct_clef', formal_relation: 'disagree', relations: [{ relation: 'disagree', status: 'direct' }] }],
    })
    const knownAgree = { ...input, comparison: analyzeComparisons(evidence, [judgment('e1', 'e3', 'agree')]) }
    await expect(parseGenerationResponse('disputes', completion(disputeOutput()), knownAgree)).rejects.toThrow('generation_invalid_dispute_relation')
    for (const relation of ['agree', 'unrelated'] as const) {
      const relatedInput = { ...input, comparison: analyzeComparisons(evidence, [judgment('e1', 'e3', relation)]) }
      const tension = await parseGenerationResponse('disputes', completion(disputeOutput('tension')), relatedInput)
      expect(tension.data.items).toHaveLength(1)
      expect(tension.diagnostics).toMatchObject({
        items: [{ kind: 'tension', origin: 'generation_proposal', formal_relation: null, relations: [{ relation, status: 'direct' }] }],
      })
    }
    const counterfeit = disputeOutput()
    Object.assign(counterfeit.items[0], { origin: 'direct_clef' })
    await expect(parseGenerationResponse('disputes', completion(counterfeit), noDirect)).rejects.toThrow('generation_invalid_schema')
    const oneSided = disputeOutput()
    oneSided.items[0].description[0].evidence_ids = ['e1']
    await expect(parseGenerationResponse('disputes', completion(oneSided), input)).rejects.toThrow('generation_insufficient_group_citations')
    const sideMismatch = disputeOutput()
    sideMismatch.items[0].sides[0].claim[0].evidence_ids = ['e3']
    await expect(parseGenerationResponse('disputes', completion(sideMismatch), input)).rejects.toThrow('generation_cross_candidate_citation')
  })

  it.each(['contradiction', 'opposition', 'tension'] as const)('同一素材的不同明示論述可構成 %s，但只標為生成提案', async kind => {
    const statements = ['甲方主張增加班次。', '乙方反對增加班次，要求先補足司機。']
    const source = material(41, statements.join(''))
    const localEvidence = statements.map((quote, index) => anchored(`local${index}`, source.id, source.content, quote))
    const localInput: GenerationInput = { evidence: localEvidence, sources: [source], comparison: analyzeComparisons(localEvidence, []), language: 'zh-TW' }
    const item = {
      kind,
      question: [cited('是否應立即增加班次？', 'local0', 'local1')],
      sides: [
        { evidence_ids: ['local0'], claim: [cited(statements[0], 'local0')] },
        { evidence_ids: ['local1'], claim: [cited(statements[1], 'local1')] },
      ],
      comparison_conditions: [cited('同一報導中的不同主張。', 'local0', 'local1')],
      Title: [cited('增班時機的不同主張', 'local0', 'local1')],
      description: [cited(statements.join(''), 'local0', 'local1')],
    }
    const response = { Overview: [cited('雙方對增班時機有不同主張。', 'local0', 'local1')], items: [item] }
    const result = await parseGenerationResponse('disputes', completion(response, localInput), localInput)
    expect(result.data.items).toEqual([{ Title: '增班時機的不同主張', description: statements.join('') }])
    expect(result.diagnostics).toMatchObject({
      items: [{
        kind,
        origin: 'generation_proposal',
        formal_relation: null,
        relations: [{ evidence_ids: ['local0', 'local1'], relation: null, pair_key: null, status: 'same_material' }],
      }],
    })
    expect(new Set(result.citation_map.filter(entry => entry.pointer === '/disputes/items/0/description').flatMap(entry => entry.sources.map(citation => citation.material_id)))).toEqual(new Set([41]))

    const reused = structuredClone(response)
    reused.items[0].sides[1] = { evidence_ids: ['local0'], claim: [cited(statements[1], 'local0')] }
    await expect(parseGenerationResponse('disputes', completion(reused, localInput), localInput)).rejects.toThrow('generation_invalid_dispute_relation')
    const missingSide = structuredClone(response)
    missingSide.items[0].description = [cited(statements[0], 'local0')]
    await expect(parseGenerationResponse('disputes', completion(missingSide, localInput), localInput)).rejects.toThrow('generation_insufficient_group_citations')
    const crossed = structuredClone(response)
    crossed.items[0].sides[0].claim = [cited(statements[0], 'local1')]
    await expect(parseGenerationResponse('disputes', completion(crossed, localInput), localInput)).rejects.toThrow('generation_cross_candidate_citation')
  })

  it('同一爭議問題即使標題、類型和證據不同亦拒收，真正不同問題可共用證據', async () => {
    const first = disputeOutput('tension').items[0]
    first.question = [cited('方案 A 是否適用？', 'e1', 'e3')]
    const second = {
      kind: 'opposition',
      question: [cited('  方案   a 是否適用？  ', 'e2', 'e3')],
      sides: [
        { evidence_ids: ['e2'], claim: [cited('另一份支持。', 'e2')] },
        { evidence_ids: ['e3'], claim: [cited('另一側反對。', 'e3')] },
      ],
      comparison_conditions: [cited('相同條件。', 'e2', 'e3')],
      Title: [cited('不同措辭的標題', 'e2', 'e3')],
      description: [cited('兩份素材對方案有不同主張。', 'e2', 'e3')],
    }
    const duplicate = { Overview: null, items: [first, second] }
    const before = structuredClone(duplicate)
    await expect(parseGenerationResponse('disputes', completion(duplicate), input)).rejects.toThrow('generation_duplicate_question')
    expect(duplicate).toEqual(before)

    const distinct = { ...first, question: [cited('方案 A 是否足夠安全？', 'e1', 'e3')], Title: [cited('安全問題', 'e1', 'e3')] }
    const valid = { Overview: null, items: [first, distinct] }
    const result = await parseGenerationResponse('disputes', completion(valid), input)
    if (result.section !== 'disputes') throw new Error('非爭議專項')
    expect(result.data.items).toEqual([
      { Title: first.Title[0].text, description: first.description[0].text },
      { Title: distinct.Title[0].text, description: distinct.description[0].text },
    ])
    expect(result.diagnostics.items.map(item => item.question)).toEqual([first.question, distinct.question])
    expect(result.citation_map.every(entry => !entry.pointer.includes('/question'))).toBe(true)
    expect(result.diagnostics.items[0].sides.flatMap(side => side.evidence_ids)).toEqual(['e1', 'e3'])
    expect(result.diagnostics.items[1].sides.flatMap(side => side.evidence_ids)).toEqual(['e1', 'e3'])
    expect(valid.items[0]).toEqual(first)

    const missing = { ...first } as Record<string, unknown>
    delete missing.question
    await expect(parseGenerationResponse('disputes', completion({ Overview: null, items: [missing] }), input)).rejects.toThrow('generation_invalid_schema')
    const crossed = { ...first, question: [cited('範圍外？', 'e2')] }
    await expect(parseGenerationResponse('disputes', completion({ Overview: null, items: [crossed] }), input)).rejects.toThrow('generation_cross_candidate_citation')
    const repeated = { ...first, question: [cited('證據重複？', 'e1', 'e1')] }
    await expect(parseGenerationResponse('disputes', completion({ Overview: null, items: [repeated] }), input)).rejects.toThrow('generation_unknown_evidence')
  })

  it('立場從多則意見的標題及敘述推導成員、來源、重疊與排除', async () => {
    const e4 = anchored('e4', 25, sources[0].content, '其他秘密。')
    const extended = [...evidence, e4]
    const extendedInput: GenerationInput = {
      ...input,
      evidence: extended,
      comparison: analyzeComparisons(extended, [judgment('e1', 'e2', 'agree'), judgment('e4', 'e2', 'agree'), judgment('e1', 'e3', 'disagree'), judgment('e2', 'e3', 'uncertain')]),
    }
    const base = positionsOutput()
    const output = {
      ...base,
      items: [
        {
          ...base.items[0],
          opinions: [
            { Title: [cited('方案一', 'e1')], description: [cited('另一來源支持方案。', 'e2')] },
            { Title: [cited('另一項條件', 'e4')], description: [cited('原始主張。', 'e1')] },
          ],
        },
        {
          group_id: 'g2',
          opinions: [{ Title: [cited('面向', 'e1')], description: [cited('來源主張。', 'e1')] }],
        },
      ],
    }
    const result = await parseGenerationResponse('positions', completion(output), extendedInput)
    if (result.section !== 'positions') throw new Error('unexpected section')
    expect(result.data.items).toHaveLength(2)
    expect(result.data.items[0].Sources).toEqual([
      { Title: '來源25', href: 'https://example.org/a', material_id: 25 },
      { Title: '來源26', href: '/issues/13/source/26', material_id: 26 },
    ])
    expect(result.data.items[1].Sources.map(source => source.material_id)).toEqual([25])
    expect(result.diagnostics).toMatchObject({
      groups: [
        { group_id: 'g1', evidence_ids: ['e1', 'e2', 'e4'] },
        { group_id: 'g2', evidence_ids: ['e1'] },
      ],
      coverage: [
        { evidence_id: 'e1', group_ids: ['g1', 'g2'], status: 'overlapping', reason: null },
        { evidence_id: 'e2', group_ids: ['g1'], status: 'grouped' },
        { evidence_id: 'e3', group_ids: [], status: 'excluded', reason: '不足以納入此群' },
        { evidence_id: 'e4', group_ids: ['g1'], status: 'grouped' },
      ],
    })
    expect(result.citation_map.map(entry => entry.pointer)).toEqual([
      '/positions/items/0/opinions/0/Title',
      '/positions/items/0/opinions/0/description',
      '/positions/items/0/opinions/1/Title',
      '/positions/items/0/opinions/1/description',
      '/positions/items/1/opinions/0/Title',
      '/positions/items/1/opinions/0/description',
      '/positions/Overview',
    ])
    const missingOpinion = structuredClone(output)
    missingOpinion.items[0].opinions[1].Title[0].evidence_ids = ['e1']
    await expect(parseGenerationResponse('positions', completion(missingOpinion), extendedInput)).rejects.toThrow('generation_incomplete_coverage')
    const missingExclusion = structuredClone(output)
    missingExclusion.exclusions = []
    await expect(parseGenerationResponse('positions', completion(missingExclusion), extendedInput)).rejects.toThrow('generation_incomplete_coverage')
    const doubleClaim = structuredClone(output)
    doubleClaim.exclusions.push({ evidence_id: 'e1', reason: '已分群仍排除' })
    await expect(parseGenerationResponse('positions', completion(doubleClaim), extendedInput)).rejects.toThrow('generation_incomplete_coverage')
  })

  it('第一階段拒絕未知、相反、舊格式引用與模型自填的群級欄位', async () => {
    const unknownOpinion = positionsOutput()
    unknownOpinion.items[0].opinions[0].Title[0].evidence_ids = ['unknown']
    await expect(parseGenerationResponse('positions', completion(unknownOpinion), input)).rejects.toThrow('generation_unknown_evidence')
    for (const labels of [{ name: [cited('提前命名', 'e1')] }, { Core_concern: null }]) {
      const premature = positionsOutput()
      Object.assign(premature.items[0], labels)
      await expect(parseGenerationResponse('positions', completion(premature), input)).rejects.toThrow('generation_invalid_schema')
    }
    const conflicting = positionsOutput()
    conflicting.items[0].opinions[0].description[0].evidence_ids.push('e3')
    conflicting.exclusions = []
    await expect(parseGenerationResponse('positions', completion(conflicting), input)).rejects.toThrow('generation_contradictory_group')
    const separateOpinions = positionsOutput()
    separateOpinions.items[0].opinions.push({ Title: [cited('反對意見', 'e3')], description: [cited('反對同一方案。', 'e3')] })
    separateOpinions.exclusions = []
    await expect(parseGenerationResponse('positions', completion(separateOpinions), input)).rejects.toThrow('generation_contradictory_group')
    const invented = positionsOutput()
    Object.assign(invented.items[0], { Sources: [{ href: 'https://invented.invalid/' }] })
    await expect(parseGenerationResponse('positions', completion(invented), input)).rejects.toThrow('generation_invalid_schema')
    const oldFormat = positionsOutput()
    Object.assign(oldFormat.items[0], { evidence_ids: ['e1', 'e2'] })
    await expect(parseGenerationResponse('positions', completion(oldFormat), input)).rejects.toThrow('generation_invalid_schema')
    const noCitation = positionsOutput()
    noCitation.items[0].opinions[0].Title[0].evidence_ids = []
    await expect(parseGenerationResponse('positions', completion(noCitation), input)).rejects.toThrow('generation_invalid_schema')
    const noOpinions = positionsOutput()
    noOpinions.items[0].opinions = []
    await expect(parseGenerationResponse('positions', completion(noOpinions), input)).rejects.toThrow('generation_invalid_schema')
    await expect(parseGenerationResponse('positions', completion({ ...positionsOutput(), exclusions: [{ evidence_id: 'missing', reason: '未知' }] }), input)).rejects.toThrow('generation_unknown_evidence')
    for (const exclusions of [
      [
        { evidence_id: 'e3', reason: '排除' },
        { evidence_id: 'e3', reason: '重複排除' },
      ],
      [
        { evidence_id: 'e1', reason: '已採用' },
        { evidence_id: 'e3', reason: '排除' },
      ],
    ]) {
      await expect(parseGenerationResponse('positions', completion({ ...positionsOutput(), exclusions }), input)).rejects.toThrow('generation_incomplete_coverage')
    }
    await expect(parseGenerationResponse('positions', completion({ ...positionsOutput(), exclusions: [{ evidence_id: 'e3', reason: '  ' }] }), input)).rejects.toThrow('generation_invalid_schema')
  })

  it('三段可無發現，但不得以無項目的 Overview 取代可回查的發現', async () => {
    const fixtures: Record<GenerationSection, { Overview: unknown; items: unknown[]; [key: string]: unknown }> = {
      consensus: { Overview: null, items: [], rejected_candidates: [{ candidate_id: candidateId, reason: '不足' }] },
      disputes: { Overview: null, items: [] },
      positions: { Overview: null, items: [], exclusions: evidence.map(item => ({ evidence_id: item.id, reason: '不足' })) },
    }
    for (const section of ['consensus', 'disputes', 'positions'] as const) {
      const result = await parseGenerationResponse(section, completion(fixtures[section]), input)
      expect(result.data).toEqual({ Overview: null, items: [] })
      const invalid = { ...fixtures[section], Overview: [cited('沒有項目。', 'e1')] }
      await expect(parseGenerationResponse(section, completion(invalid), input)).rejects.toThrow('generation_invalid_schema')
    }
  })

  it('一至多個獨立項目均有效，重用候選不能以逐字重複項湊數', async () => {
    const dimensionSources = [
      material(31, '支持改善道路、增加照明、整修排水與增設候車亭。'),
      material(32, '支持改善道路、增加照明、整修排水與增設候車亭。'),
      material(33, '反對改善道路、增加照明、整修排水與增設候車亭。'),
    ]
    const dimensionEvidence = dimensionSources.map((source, index) => anchored(`d${index + 1}`, source.id, source.content, source.content))
    const dimensionComparison = analyzeComparisons(dimensionEvidence, [judgment('d1', 'd2', 'agree'), judgment('d1', 'd3', 'disagree'), judgment('d2', 'd3', 'uncertain')])
    const dimensionInput: GenerationInput = { evidence: dimensionEvidence, comparison: dimensionComparison, sources: dimensionSources, language: 'zh-TW' }
    const dimensions = ['改善道路', '增加照明', '整修排水', '增設候車亭']
    const consensusItems = dimensions.map(dimension => ({
      candidate_id: 'C1',
      kind: 'shared_position',
      Title: [cited(dimension, 'd1', 'd2')],
      description: [cited(`兩份素材支持${dimension}。`, 'd1', 'd2')],
    }))
    const disputeItems = dimensions.map(dimension => ({
      kind: 'opposition',
      question: [cited(`是否應${dimension}？`, 'd1', 'd3')],
      sides: [
        { evidence_ids: ['d1'], claim: [cited(`支持${dimension}。`, 'd1')] },
        { evidence_ids: ['d3'], claim: [cited(`反對${dimension}。`, 'd3')] },
      ],
      comparison_conditions: [cited(`均討論${dimension}。`, 'd1', 'd3')],
      Title: [cited(`${dimension}的選擇`, 'd1', 'd3')],
      description: [cited(`素材對${dimension}有不同主張。`, 'd1', 'd3')],
    }))
    const positionItems = [
      { group_id: 'g1', opinions: [{ Title: [cited('支持設施改善', 'd1')], description: [cited('支持改善道路、照明與排水。', 'd1', 'd2')] }] },
      { group_id: 'g2', opinions: [{ Title: [cited('反對設施改善', 'd3')], description: [cited('反對改善道路、照明與排水。', 'd3')] }] },
      { group_id: 'g3', opinions: [{ Title: [cited('增加照明', 'd2')], description: [cited('支持增加照明。', 'd1', 'd2')] }] },
      { group_id: 'g4', opinions: [{ Title: [cited('增設候車亭', 'd2')], description: [cited('支持增設候車亭。', 'd1', 'd2')] }] },
    ]
    for (const count of [1, 2, 3, 4]) {
      const outputs: Record<GenerationSection, unknown> = {
        consensus: { Overview: null, items: consensusItems.slice(0, count), rejected_candidates: [] },
        disputes: { Overview: null, items: disputeItems.slice(0, count) },
        positions: { Overview: null, items: positionItems.slice(0, count), exclusions: count === 1 ? [{ evidence_id: 'd3', reason: '未採用' }] : [] },
      }
      for (const section of ['consensus', 'disputes', 'positions'] as const) {
        const result = await parseGenerationResponse(section, completion(outputs[section], dimensionInput), dimensionInput)
        expect(result.data.items).toHaveLength(count)
      }
    }
    const duplicate = structuredClone(consensusItems[0])
    duplicate.Title[0].evidence_ids.reverse()
    duplicate.Title[0].text = `  ${duplicate.Title[0].text}  `
    await expect(
      parseGenerationResponse(
        'consensus',
        completion({
          Overview: null,
          items: [consensusItems[0], duplicate],
          rejected_candidates: [],
        }, dimensionInput),
        dimensionInput
      )
    ).rejects.toThrow('generation_invalid_candidate')
  })
})
