// 把新版彙整 JSON 整理成單頁版型的段落：只調整斷行，不改寫文字；[e1] 引用標記原樣保留。
import type { GenerationData, Position } from '../ai/generationTypes'

export interface OnePageItem {
  title: string
  points: string[]
}
export interface OnePagePosition {
  name: string
  concern: string
  arguments: OnePageItem[]
  sources: Position['Sources']
}
export interface OnePageContent {
  introTitle: string
  introLead: string
  introParts: Array<{ title: string; body: string }>
  consensus: { overview: string; items: OnePageItem[] }
  disputes: { overview: string; items: OnePageItem[] }
  positions: { overview: string; items: OnePagePosition[] }
}

const clean = (text: string) => text.trim()

// 模型以「；」或「。＋空白」串接各論點；拆成短段較好讀。
function points(text: string): string[] {
  return clean(text)
    .split(/；|(?<=。)\s+/)
    .map(part => part.trim())
    .filter(Boolean)
    .map(part => (/[。！？.!?]$/.test(part) ? part : `${part}。`))
}

const toItem = (item: { Title: string; description: string }): OnePageItem => ({ title: clean(item.Title), points: points(item.description) })

export function toOnePageContent(data: GenerationData & { introduction: string }): OnePageContent {
  const title = /^#\s+(.+)$/m.exec(data.introduction)?.[1] ?? ''
  const [lead = '', ...parts] = data.introduction.replace(/^#\s+.+$/m, '').split(/^#{2,3}\s+/m)
  return {
    introTitle: title,
    introLead: lead.trim(),
    introParts: parts.map(part => {
      const [heading = '', ...body] = part.split('\n')
      return { title: heading.trim(), body: body.join('\n').trim() }
    }),
    consensus: { overview: clean(data.consensus.Overview), items: data.consensus.items.map(toItem) },
    disputes: { overview: clean(data.disputes.Overview), items: data.disputes.items.map(toItem) },
    positions: {
      overview: clean(data.positions.Overview),
      items: data.positions.items.map(position => ({
        name: clean(position.name),
        concern: clean(position.Core_concern),
        arguments: position.opinions.map(toItem),
        sources: position.Sources,
      })),
    },
  }
}
