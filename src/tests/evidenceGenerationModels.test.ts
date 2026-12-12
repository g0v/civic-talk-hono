// 驗證 Clairic 請求與回應，以及 Clef 對稱比較批次。
import { describe, expect, it } from 'vite-plus/test'
import { createEvidencePairs, pairKey, type EvidencePair } from '../ai/comparison'
import { buildClairicRequest, buildClefBatches, CLEF_MAX_QUESTIONS, CLEF_MAX_REQUEST_BYTES, modelUsageStatus, parseClairicResponse, parseClefResponse } from '../ai/models'
import { anchored, evidence } from './evidenceGenerationFixtures'

function validClefAnswer(choice: 'agree' | 'disagree' | 'unrelated' | 'uncertain' = 'agree') {
  return {
    type: 'choice',
    choice,
    confidence: 0.9,
    probabilities: { agree: choice === 'agree' ? 1 : 0, disagree: choice === 'disagree' ? 1 : 0, unrelated: choice === 'unrelated' ? 1 : 0, uncertain: choice === 'uncertain' ? 1 : 0 },
  }
}

describe('固定模型與 Clairic 合約', () => {
  it('逐份 state 原樣傳入 list/text primitive，要求 state_text', () => {
    const raw = '  繁中 😀\r\n原文  '
    const request = buildClairicRequest(raw)
    expect(request.input.state).toBe(raw)
    expect(request.input.fields.claims).toMatchObject({ type: 'list', items: 'text' })
    expect(request.input.options.return_state_text).toBe(true)
    expect(() => buildClairicRequest('')).toThrow('clairic_state_out_of_bounds')
    expect(() => buildClairicRequest('x'.repeat(48 * 1024 + 1))).toThrow('clairic_state_out_of_bounds')
  })

  it('接收完整的 list 回應與 null；拒絕截斷、錯 state 或壞答案', () => {
    const response = { model: 'clairic', state_text: '原文', truncated: false, answers: { claims: { type: 'list', value: ['原文'], spans: [[0, 2]] } }, usage: { input_tokens: 10, output_tokens: 0 } }
    expect(parseClairicResponse(response, '原文')).toEqual(response)
    expect(parseClairicResponse({ ...response, answers: { claims: { type: 'list', value: null } } }).answers.claims.value).toBeNull()
    expect(() => parseClairicResponse({ ...response, truncated: true })).toThrow('clairic_invalid_response')
    expect(() => parseClairicResponse(response, '不同原文')).toThrow('clairic_state_mismatch')
    expect(() => parseClairicResponse({ ...response, answers: { claims: { type: 'list', value: ['原文', 1] } } })).toThrow('clairic_invalid_answer')
    expect(parseClairicResponse({ ...response, model: 'provider-revision-1' }).model).toBe('provider-revision-1')
    expect(() => parseClairicResponse({ ...response, model: null })).toThrow('clairic_invalid_response')
  })

  it('Clairic 用量缺漏或異常不抹除答案，但不得誤稱用量已報告', () => {
    const response = { model: 'clairic', truncated: false, answers: { claims: { type: 'list', value: ['原文'], spans: [[0, 2]] } } }
    for (const providerUsage of [
      undefined,
      null,
      { input_tokens: 10 },
      { input_tokens: 10, output_tokens: '0' },
      { input_tokens: -1, output_tokens: 0 },
      { input_tokens: 10, output_tokens: 0, passes: 'invalid' },
    ]) {
      expect(parseClairicResponse({ ...response, usage: providerUsage }).answers.claims.value).toEqual(['原文'])
      expect(modelUsageStatus(providerUsage)).toBe(providerUsage === undefined ? 'missing' : 'malformed')
    }
    expect(modelUsageStatus({ input_tokens: 10, output_tokens: 0 })).toBe('reported')
  })
})

describe('Clef 對稱比較批次', () => {
  it('以固定排序分批且不遺漏配對，對調 A/B 使用相同請求及 pair key', () => {
    const many = Array.from({ length: 20 }, (_, index) => anchored(`e${String(index).padStart(2, '0')}`, index + 1, `第${index}段。`, `第${index}段。`))
    const pairs = createEvidencePairs(many)
    const batches = buildClefBatches(many, pairs)
    expect(batches.length).toBeGreaterThan(1)
    expect(
      batches
        .flatMap(batch => batch.pairs)
        .map(pair => pair.pair_key)
        .sort()
    ).toEqual(pairs.map(pair => pair.key).sort())
    for (const batch of batches) {
      expect(batch.selector).toBe('@cf/cloudflare/clef')
      expect(batch.pairs.length).toBeLessThanOrEqual(CLEF_MAX_QUESTIONS)
      expect(batch.request_bytes).toBeLessThanOrEqual(CLEF_MAX_REQUEST_BYTES)
    }
    const reversed: EvidencePair[] = pairs.map(pair => ({ ...pair, a: pair.b, b: pair.a })).reverse()
    expect(buildClefBatches(many, reversed)).toEqual(batches)
    expect(pairKey('a', 'b')).toBe(pairKey('b', 'a'))
  })

  it('拒絕重複、同素材、偽造 pair key 或無法完整容納的單題', () => {
    const pair = createEvidencePairs(evidence)[0]
    expect(() => buildClefBatches(evidence, [pair, { ...pair, a: pair.b, b: pair.a }])).toThrow('clef_duplicate_pair')
    expect(() => buildClefBatches(evidence, [{ ...pair, key: 'fake' }])).toThrow('clef_invalid_pair')
    const sameSource = [{ ...evidence[0] }, { ...evidence[1], material_id: evidence[0].material_id }]
    expect(() => buildClefBatches(sameSource, [{ key: pairKey('e1', 'e2'), a: 'e1', b: 'e2' }])).toThrow('clef_invalid_pair')
    const large = [{ ...evidence[0], quote: '字'.repeat(5000) }, evidence[1]]
    expect(() => buildClefBatches(large, [{ key: pairKey('e1', 'e2'), a: 'e1', b: 'e2' }])).toThrow('clef_single_pair_context_limit')
  })

  it('保留題序及四選項機率，缺題、非法答案和明示截斷都拒絕', () => {
    const batch = buildClefBatches(evidence, [createEvidencePairs(evidence)[0]])[0]
    const response = { model: 'clef', answers: { q0: validClefAnswer('agree') }, usage: { input_tokens: 100, output_tokens: 0 } }
    const [comparison] = parseClefResponse(response, batch)
    expect(comparison).toMatchObject({ pair_key: batch.pairs[0].pair_key, evidence_ids: batch.pairs[0].evidence_ids, relation: 'agree', provider_diagnostics: { question_id: 'q0', truncated: null } })
    expect(parseClefResponse({ ...response, model: 'provider-revision-2' }, batch)[0].provider_diagnostics).toMatchObject({ model: 'provider-revision-2' })
    expect(() => parseClefResponse({ ...response, model: null }, batch)).toThrow('clef_invalid_response')
    expect(() => parseClefResponse({ ...response, truncated: true }, batch)).toThrow('clef_invalid_response')
    expect(() => parseClefResponse({ ...response, answers: {} }, batch)).toThrow('clef_missing_answer')
    expect(() => parseClefResponse({ ...response, answers: { q0: { ...validClefAnswer(), choice: 'disagree' } } }, batch)).toThrow('clef_invalid_choice')
    expect(() => parseClefResponse({ ...response, answers: { q0: { ...validClefAnswer(), probabilities: { agree: 1 } } } }, batch)).toThrow('clef_invalid_probabilities')
    expect(() => parseClefResponse({ ...response, answers: { q0: validClefAnswer(), q1: validClefAnswer() } }, batch)).toThrow('clef_missing_answer')
    for (const providerUsage of [undefined, null, { input_tokens: 100 }, { input_tokens: 100, output_tokens: -1 }]) {
      const [accepted] = parseClefResponse({ ...response, usage: providerUsage }, batch)
      expect(accepted.relation).toBe('agree')
      expect(accepted.provider_diagnostics).toMatchObject({ usage: null, usage_status: providerUsage === undefined ? 'missing' : 'malformed' })
    }
  })
})
