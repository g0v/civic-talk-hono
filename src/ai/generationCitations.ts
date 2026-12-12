// 展開證據來源、建立 UTF-16 引用範圍，並核對已保存的引用工件。
import { checkedIds, exactObject, isObject, stableJson, utf16Offset, type GenerationContext } from './generationContext'
import type { CitationMapEntry, ExpandedCitation, GeneratedSection, GenerationSection, Opinion, Source } from './generationTypes'
import type { MaterialPayload } from './store'

export function sourceFor(material: MaterialPayload): Source {
  let href = `/issues/${material.issue_id}/source/${material.id}`
  if (material.source_url) {
    try {
      const url = new URL(material.source_url)
      if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password) href = url.href
    } catch {
      // 來源網址不合法時使用本站既有素材頁。
    }
  }
  return { Title: material.source_name?.trim() || `#${material.id}`, href, material_id: material.id }
}

function expandedCitation(id: string, context: GenerationContext): ExpandedCitation {
  const item = context.evidence.get(id)!
  return {
    evidence_id: id,
    material_id: item.material_id,
    quote: item.quote,
    raw_quote: item.raw_quote,
    raw_span: { ...item.raw_span },
    expanded_span: { ...item.expanded_span },
    ...(item.context ? { context: item.context } : {}),
    source: sourceFor(context.sources.get(item.material_id)!),
  }
}

function addSentenceRanges(text: string, base: number, pointer: string, ids: string[], context: GenerationContext, map: CitationMapEntry[]): void {
  let start = 0
  const emit = (end: number) => {
    let left = start
    let right = end
    while (left < right && /\s/u.test(text[left])) left++
    while (right > left && /\s/u.test(text[right - 1])) right--
    if (right > left) map.push({ pointer, start: base + left, end: base + right, unit: 'utf16', evidence_ids: [...ids], sources: ids.map(id => expandedCitation(id, context)) })
    start = end
  }
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    const dot = char === '.' && !(i > 0 && i + 1 < text.length && /\d/.test(text[i - 1]) && /\d/.test(text[i + 1]))
    if (char === '\r' || char === '\n') {
      if (char === '\r' && text[i + 1] === '\n') i++
      emit(i + 1)
    } else if (dot || '。！？｡．!?…'.includes(char)) {
      while (i + 1 < text.length && '。！？｡．!?…'.includes(text[i + 1])) i++
      while (i + 1 < text.length && '"\'”’」』）】》〉〕)]}'.includes(text[i + 1])) i++
      emit(i + 1)
    }
  }
  emit(text.length)
}

export function citedText(value: unknown, pointer: string, allowed: Set<string>, context: GenerationContext, map: CitationMapEntry[]): string {
  if (!Array.isArray(value) || value.length === 0) throw new Error('generation_invalid_schema')
  let result = ''
  for (const sentence of value) {
    if (!exactObject(sentence, ['text', 'evidence_ids']) || typeof sentence.text !== 'string' || !sentence.text.trim() || !Array.isArray(sentence.evidence_ids) || sentence.evidence_ids.length === 0)
      throw new Error('generation_invalid_schema')
    const ids = checkedIds(sentence.evidence_ids, context)
    if ([...ids].some(id => !allowed.has(id))) throw new Error('generation_cross_candidate_citation')
    const text = sentence.text.trim()
    if (result) result += ' '
    const base = result.length
    result += text
    addSentenceRanges(text, base, pointer, [...ids], context, map)
  }
  return result
}
function citedOptional(value: unknown, pointer: string, allowed: Set<string>, context: GenerationContext, map: CitationMapEntry[]): string | null {
  return value === null ? null : citedText(value, pointer, allowed, context, map)
}
export function citedIds(map: CitationMapEntry[]): Set<string> {
  return new Set(map.flatMap(entry => entry.evidence_ids))
}
export function generatedOpinion(value: unknown, path: string, allowed: Set<string>, context: GenerationContext, map: CitationMapEntry[]): Opinion {
  if (!exactObject(value, ['Title', 'description'])) throw new Error('generation_invalid_schema')
  return { Title: citedText(value.Title, `${path}/Title`, allowed, context, map), description: citedText(value.description, `${path}/description`, allowed, context, map) }
}
export function stringReason(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error('generation_invalid_schema')
  return value.trim()
}
export function overview(value: unknown, section: GenerationSection, itemMap: CitationMapEntry[], context: GenerationContext, map: CitationMapEntry[]): string | null {
  if (itemMap.length === 0 && value !== null) throw new Error('generation_invalid_schema')
  return citedOptional(value, `/${section}/Overview`, citedIds(itemMap), context, map)
}

// 驗證工件的 pointer、範圍與來源展開；空白以外的生成文字都必須被引文覆蓋。
export function validateSectionCitations(result: Pick<GeneratedSection, 'section' | 'data' | 'citation_map'>, context: GenerationContext, statusPointers: ReadonlySet<string> = new Set()): void {
  const fields = new Map<string, string>()
  const add = (pointer: string, value: unknown, nullable = false) => {
    if (nullable && value === null) return
    if (typeof value !== 'string' || !value.trim()) throw new Error('generation_invalid_section_artifact')
    fields.set(pointer, value)
  }
  if (!isObject(result.data) || !Array.isArray(result.data.items)) throw new Error('generation_invalid_section_artifact')
  if (!statusPointers.has(`/${result.section}/Overview`)) add(`/${result.section}/Overview`, result.data.Overview, true)
  for (const [index, item] of result.data.items.entries()) {
    if (!isObject(item)) throw new Error('generation_invalid_section_artifact')
    const path = `/${result.section}/items/${index}`
    if (result.section === 'positions') {
      if (!Array.isArray(item.opinions) || !Array.isArray(item.Sources)) throw new Error('generation_invalid_section_artifact')
      add(`${path}/name`, item.name, true)
      add(`${path}/Core_concern`, item.Core_concern, true)
      for (const [opinionIndex, opinion] of item.opinions.entries()) {
        if (!isObject(opinion)) throw new Error('generation_invalid_section_artifact')
        add(`${path}/opinions/${opinionIndex}/Title`, opinion.Title)
        add(`${path}/opinions/${opinionIndex}/description`, opinion.description)
      }
    } else {
      add(`${path}/Title`, item.Title)
      add(`${path}/description`, item.description)
    }
  }
  if (!Array.isArray(result.citation_map)) throw new Error('generation_invalid_section_artifact')
  const covered = new Map<string, Array<[number, number]>>()
  for (const entry of result.citation_map) {
    const text = fields.get(entry.pointer)
    if (
      text === undefined ||
      entry.unit !== 'utf16' ||
      !Number.isSafeInteger(entry.start) ||
      !Number.isSafeInteger(entry.end) ||
      entry.start < 0 ||
      entry.start >= entry.end ||
      entry.end > text.length ||
      utf16Offset(text, entry.start, 'utf16') === null ||
      utf16Offset(text, entry.end, 'utf16') === null ||
      !Array.isArray(entry.evidence_ids) ||
      !Array.isArray(entry.sources)
    )
      throw new Error('generation_invalid_section_artifact')
    let ids: Set<string>
    try {
      ids = checkedIds(entry.evidence_ids, context)
    } catch {
      throw new Error('generation_invalid_section_artifact')
    }
    if (stableJson(entry.sources) !== stableJson([...ids].map(id => expandedCitation(id, context)))) throw new Error('generation_invalid_section_artifact')
    const ranges = covered.get(entry.pointer) ?? []
    ranges.push([entry.start, entry.end])
    covered.set(entry.pointer, ranges)
  }
  for (const [pointer, text] of fields) {
    const ranges = (covered.get(pointer) ?? []).sort((a, b) => a[0] - b[0])
    let end = 0
    for (const [start, next] of ranges) {
      if (start < end || text.slice(end, start).trim()) throw new Error('generation_invalid_section_artifact')
      end = next
    }
    if (text.slice(end).trim()) throw new Error('generation_invalid_section_artifact')
  }
}
