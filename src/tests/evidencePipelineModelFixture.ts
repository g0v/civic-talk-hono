// 共用 Clairic、Clef 與 Gemma 的純合成回應，不呼叫模型服務。
export const GENERATION_MODEL = '@cf/google/gemma-4-26b-a4b-it'

export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object') throw new Error('invalid test input')
  return value as Record<string, unknown>
}

function generationResponse(data: unknown) {
  return {
    object: 'chat.completion',
    model: 'gemma-4-26b-a4b-it',
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(data), refusal: null } }],
    usage: { prompt_tokens: 200, completion_tokens: 80 },
  }
}

export async function modelResponse(modelName: string, input: unknown): Promise<unknown> {
  const request = object(input)
  if (modelName === '@cf/cloudflare/clairic') {
    const content = String(request.state)
    return {
      model: 'clairic',
      truncated: false,
      state_text: content,
      answers: { claims: { type: 'list', value: [content], spans: [[0, content.length]] } },
      usage: { input_tokens: 100, output_tokens: 0 },
    }
  }
  if (modelName === '@cf/cloudflare/clef') {
    const questions = object(request.questions)
    return {
      model: 'clef',
      answers: Object.fromEntries(
        Object.keys(questions).map(id => [id, { type: 'choice', choice: 'agree', probabilities: { agree: 0.91, disagree: 0.03, unrelated: 0.03, uncertain: 0.03 }, confidence: 0.91 }])
      ),
      usage: { input_tokens: 120, output_tokens: 0 },
    }
  }
  if (modelName === GENERATION_MODEL) {
    // 合成 provider 只接受本輪使用的原生結構化輸入，不模擬語義品質保證。
    const allowed = ['messages', 'max_completion_tokens', 'temperature', 'chat_template_kwargs', 'stream', 'response_format']
    const messages = request.messages
    const format = object(request.response_format)
    if (
      Object.keys(request).some(key => !allowed.includes(key)) ||
      !Array.isArray(messages) ||
      messages.length !== 2 ||
      object(messages[0]).role !== 'system' ||
      typeof object(messages[0]).content !== 'string' ||
      object(messages[1]).role !== 'user' ||
      typeof object(messages[1]).content !== 'string' ||
      !Number.isSafeInteger(request.max_completion_tokens) ||
      Number(request.max_completion_tokens) <= 0 ||
      object(request.chat_template_kwargs).enable_thinking !== false ||
      request.stream !== false
    ) {
      throw new Error('unsupported native generation request')
    }
    const generatedInput = JSON.parse(String(object(messages[1]).content)) as
      | { operation: 'fill_missing_fields'; base_hash: string; targets: Array<{ pointer: string; evidence_ids: string[] }>; section?: never }
      | { operation: 'create_introduction'; issue: { title: string; description: string }; data: unknown; section?: never }
      | { section: 'consensus'; evidence: Array<{ id: string }>; comparison: { consensus_groups: Array<{ candidate_id: string; evidence_ids: string[] }> }; operation?: never }
      | { section: 'disputes' | 'positions'; evidence: Array<{ id: string }>; operation?: never }
    if (generatedInput.operation === 'create_introduction') {
      if (format.type !== 'text' || Object.keys(format).length !== 1) throw new Error('unsupported narrative format')
      const response = generationResponse({})
      responseMessage(response).content = '# 議題說明\n\n這是根據議題簡介與已完成分項整理的未驗證說明。'
      return response
    }
    const schema = object(format.json_schema)
    if (format.type !== 'json_schema' || schema.strict !== true || typeof schema.name !== 'string' || object(schema.schema).type !== 'object') throw new Error('unsupported structured generation format')
    const expectedName = generatedInput.operation === 'fill_missing_fields' ? 'evidence_completion' : `evidence_${generatedInput.section}`
    if (schema.name !== expectedName) throw new Error('unsupported native generation schema')
    if (generatedInput.operation === 'fill_missing_fields') {
      const data = {
        base_hash: generatedInput.base_hash,
        fills: generatedInput.targets.map(target => ({ pointer: target.pointer, sentences: [{ text: '補完欄位。', evidence_ids: target.evidence_ids }] })),
      }
      return generationResponse(data)
    }
    const cite = (text: string, ids: string[]) => [{ text, evidence_ids: ids }]
    const groups = generatedInput.section === 'consensus' ? generatedInput.comparison.consensus_groups : []
    const group = groups[0]
    const ids = generatedInput.evidence.map(item => item.id)
    const data =
      generatedInput.section === 'consensus'
        ? {
            Overview: null,
            items: group
              ? [
                  {
                    candidate_id: group.candidate_id,
                    kind: 'shared_position',
                    Title: cite('相容主張。', group.evidence_ids),
                    description: cite('材料呈現的主張。', group.evidence_ids),
                  },
                ]
              : [],
            rejected_candidates: groups.slice(1).map(candidate => ({ candidate_id: candidate.candidate_id, reason: 'not_selected' })),
          }
        : generatedInput.section === 'disputes'
          ? {
              Overview: null,
              items: [
                {
                  kind: 'tension',
                  question: cite('如何衡量能源轉型的取捨？', ids),
                  sides: ids.map(id => ({ evidence_ids: [id], claim: cite('一方的主張。', [id]) })),
                  comparison_conditions: cite('比較條件。', ids),
                  Title: cite('待審爭點。', ids),
                  description: cite('兩方素材的敘述。', ids),
                },
              ],
            }
          : {
              Overview: cite('能源觀點的摘要。', ids),
              items: [
                {
                  group_id: 'energy',
                  opinions: [{ Title: cite('能源轉型。', ids), description: cite('素材呈現能源主張。', ids) }],
                },
              ],
              exclusions: [],
            }
    return generationResponse(data)
  }
  throw new Error('unexpected model')
}

export function generationPayload(modelName: string, input: unknown): Record<string, unknown> | null {
  if (modelName !== GENERATION_MODEL) return null
  return object(JSON.parse(String(object((object(input).messages as unknown[])[1]).content)))
}

export function responseMessage(response: unknown): Record<string, unknown> {
  return object(object((object(response).choices as unknown[])[0]).message)
}
