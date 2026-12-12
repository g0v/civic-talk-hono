// 共用素材、引文及合成生成回應。
import { analyzeComparisons, pairKey, type DirectComparison, type Relation } from '../ai/comparison'
import type { Evidence } from '../ai/evidence'
import type { MaterialPayload } from '../ai/store'
import type { GenerationInput } from '../ai/generation'
import { createEvidenceIdAliases, encodeEvidenceReferences } from '../ai/generationEvidenceIds'

export function anchored(id: string, material_id: number, content: string, quote: string, raw_quote = quote): Evidence {
  const quoteStart = content.indexOf(quote)
  const rawStart = content.indexOf(raw_quote, quoteStart)
  return {
    id,
    material_id,
    quote,
    raw_quote,
    raw_span: { start: rawStart, end: rawStart + raw_quote.length, unit: 'utf16' },
    expanded_span: { start: quoteStart, end: quoteStart + quote.length, unit: 'utf16' },
  }
}

export function material(id: number, content: string, source_url: string | null = null): MaterialPayload {
  return { id, issue_id: 13, content, source_name: `來源${id}`, source_url, content_hash: 'fixture-hash' }
}

export const sources = [
  material(25, '不能送出的其他原文。😀支持方案一。其他秘密。', 'https://example.org/a'),
  material(26, '未摘錄的原文。另一份支持方案一。', 'javascript:alert(1)'),
  material(27, '未摘錄的第三份。反對方案一。'),
]
export const evidence = [
  anchored('e1', 25, sources[0].content, '😀支持方案一。', '支持方案一'),
  anchored('e2', 26, sources[1].content, '另一份支持方案一。', '支持方案一'),
  anchored('e3', 27, sources[2].content, '反對方案一。', '反對方案一'),
]
export function judgment(a: string, b: string, relation: Relation): DirectComparison {
  return {
    pair_key: pairKey(a, b),
    evidence_ids: [a, b],
    relation,
    question_version: 'fixture',
    probabilities: { agree: Number(relation === 'agree'), disagree: Number(relation === 'disagree'), unrelated: Number(relation === 'unrelated'), uncertain: Number(relation === 'uncertain') },
    provider_diagnostics: null,
  }
}

export const comparison = analyzeComparisons(evidence, [judgment('e1', 'e2', 'agree'), judgment('e1', 'e3', 'disagree'), judgment('e2', 'e3', 'uncertain')])
export const input: GenerationInput = { evidence, comparison, language: 'zh-TW', sources }
export const candidateId = 'C1'
export function candidateMap(analysis: GenerationInput['comparison']) {
  return [...analysis.consensus_groups]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((group, index) => ({ candidate_id: `C${index + 1}`, canonical_id: group.id, evidence_ids: [...group.evidence_ids].sort() }))
}
export const cited = (text: string, ...evidence_ids: string[]) => ({ text, evidence_ids })

export function consensusOutput() {
  return {
    Overview: null,
    items: [{ candidate_id: candidateId, kind: 'shared_position', Title: [cited('共同方向', 'e1')], description: [cited('兩份素材提出支持。', 'e1', 'e2')] }],
    rejected_candidates: [] as Array<{ candidate_id: string; reason: string }>,
  }
}

export function disputeOutput(kind: 'contradiction' | 'opposition' | 'tension' = 'contradiction') {
  return {
    Overview: [cited('尚有分歧。', 'e1', 'e3')],
    items: [
      {
        kind,
        question: [cited('是否支持方案一？', 'e1', 'e3')],
        sides: [
          { evidence_ids: ['e1'], claim: [cited('第一側。', 'e1')] },
          { evidence_ids: ['e3'], claim: [cited('第二側。', 'e3')] },
        ],
        comparison_conditions: [cited('可對照的條件。', 'e1', 'e3')],
        Title: [cited('兩側主張', 'e1', 'e3')],
        description: [cited('兩份素材意見不同。', 'e1', 'e3')],
      },
    ],
  }
}

export function positionsOutput() {
  return {
    Overview: [cited('呈現不同主張。', 'e1', 'e2')],
    items: [
      {
        group_id: 'g1',
        opinions: [{ Title: [cited('方案一', 'e1')], description: [cited('支持方案一。', 'e1', 'e2')] }],
      },
    ],
    exclusions: [{ evidence_id: 'e3', reason: '不足以納入此群' }],
  }
}

interface ChatFixture {
  object: string
  model: string
  choices: Array<{ index: number; finish_reason: string; message: { role: string; content: string; refusal: null } }>
  usage: { prompt_tokens: number; completion_tokens: number }
}

// 合成回應只檢查結構和邊界，不證明模型的語義品質。
export function chatText(text: string): ChatFixture {
  return {
    object: 'chat.completion',
    model: 'provider-revision-1',
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: text, refusal: null } }],
    usage: { prompt_tokens: 200, completion_tokens: 80 },
  }
}

export function completion(content: unknown, selected?: GenerationInput) {
  return chatText(JSON.stringify(selected ? encodeEvidenceReferences(content, createEvidenceIdAliases(selected.evidence.map(item => item.id))) : content))
}

export function invalidChatCompletions(native: ChatFixture) {
  const choice = native.choices[0]
  const message = choice.message
  const withChoice = (patch: Record<string, unknown>) => ({ ...native, choices: [{ ...choice, ...patch }] })
  const withMessage = (patch: Record<string, unknown>) => withChoice({ message: { ...message, ...patch } })
  return [
    ...[
      null,
      { ...native, model: undefined },
      { ...native, model: null },
      { ...native, choices: undefined },
      { ...native, choices: null },
      { ...native, choices: [] },
      { ...native, choices: [choice, structuredClone(choice)] },
      { ...native, choices: [null] },
      withChoice({ index: 1 }),
      withChoice({ index: undefined }),
    ].map(value => ({ value, code: 'generation_invalid_completion' })),
    ...[
      ...[undefined, null, 'length', 'content_filter', 'tool_calls', 'unknown'].map(finish_reason => withChoice({ finish_reason })),
      { ...native, error: { code: 'server_error' } },
      { ...native, truncated: true },
      withChoice({ truncated: true }),
      withMessage({ truncated: true }),
    ].map(value => ({ value, code: 'generation_incomplete_completion' })),
    ...[
      withChoice({ message: null }),
      withMessage({ role: 'user' }),
      withMessage({ content: undefined }),
      withMessage({ content: null }),
      withMessage({ content: 123 }),
      withMessage({ content: { type: 'text', text: message.content } }),
      withMessage({ content: [{ type: 'text', text: message.content }] }),
      withMessage({ content: [message.content] }),
      withMessage({ refusal: 'refused' }),
      withMessage({ tool_calls: null }),
      withMessage({ tool_calls: {} }),
      withMessage({ tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'unexpected', arguments: '{}' } }] }),
      withMessage({ function_call: { name: 'unexpected', arguments: '{}' } }),
    ].map(value => ({ value, code: 'generation_refusal_or_invalid_message' })),
  ]
}
