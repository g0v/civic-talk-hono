// 依題目產生固定的 FAQ 圖解座標、連線與標籤。
export type FaqIllustrationKind = 'listening' | 'bridge' | 'deadline' | 'background' | 'opinion' | 'votes' | 'permission' | 'licenses' | 'law' | 'platforms'
export type FaqIllustrationTone = 'ink' | 'red' | 'muted'
type Dot = { readonly x: number; readonly y: number; readonly tone: FaqIllustrationTone; readonly radius: number }
type Edge = { readonly from: Dot; readonly to: Dot; readonly flow: boolean }

/** 固定座標讓 SSR 與 hydration 一致；圖形採同一 viewBox 隨容器縮放。 */
export function faqIllustration(kind: FaqIllustrationKind) {
  const dots: Dot[] = []
  const edges: Edge[] = []
  const outlines: string[] = []
  const accents: string[] = []
  const labels: { x: number; y: number; text: string }[] = []
  const random = (seed: number) => {
    const value = Math.sin(seed * 127.1 + 311.7) * 43758.5453
    return value - Math.floor(value)
  }
  const dot = (x: number, y: number, tone: FaqIllustrationTone = 'ink'): Dot => {
    const point = { x, y, tone, radius: 3 }
    dots.push(point)
    return point
  }
  const join = (from: Dot, to: Dot, flow = false) => edges.push({ from, to, flow })
  const page = ({ x, y, rows, tone = 'ink' }: { readonly x: number; readonly y: number; readonly rows: number; readonly tone?: FaqIllustrationTone }) => {
    outlines.push(`M${x},${y}h140v180h-140Z`)
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < 6; col++) dot(x + 20 + col * 20, y + 22 + row * 18, tone)
    }
  }

  switch (kind) {
    case 'listening': {
      const center = dot(300, 140, 'red')
      for (let group = 0; group < 4; group++) {
        const x = group % 2 ? 410 : 190
        const y = group < 2 ? 65 : 215
        const hub = dot(x, y)
        join(hub, center, true)
        for (let i = 0; i < 14; i++) {
          const angle = random(group * 14 + i) * Math.PI * 2
          const radius = 16 + random(group * 14 + i + 90) * 36
          join(dot(x + Math.cos(angle) * radius, y + Math.sin(angle) * radius), hub)
        }
      }
      break
    }
    case 'bridge': {
      const talk = dot(180, 140, 'red')
      const joinHub = dot(500, 140)
      for (let i = 0; i < 36; i++) {
        const angle = random(i) * Math.PI * 2
        const radius = 30 + random(i + 40) * 70
        join(dot(180 + Math.cos(angle) * radius, 140 + Math.sin(angle) * radius, 'red'), talk)
      }
      const proposals = Array.from({ length: 7 }, (_, i) => dot(420, 50 + i * 30))
      for (const proposal of proposals) join(proposal, joinHub)
      join(talk, proposals[3], true)
      break
    }
    case 'deadline': {
      outlines.push('M50,220H550')
      accents.push('M410,35V230')
      for (let i = 0; i < 52; i++) {
        const x = 55 + (i % 13) * 40
        dot(x, 200 - Math.floor(i / 13) * 32 - random(i) * 10, x > 410 ? 'muted' : 'ink')
      }
      break
    }
    case 'background': {
      outlines.push('M280,80H440V235H280Z', 'M280,80l50,-35h160v155l-50,35', 'M440,80l50,-35', 'M280,235l50,-35h160')
      for (let i = 0; i < 30; i++) dot(300 + random(i) * 120, 100 + random(i + 50) * 110)
      for (let i = 0; i < 12; i++) join(dot(90 + random(i) * 55, 60 + i * 13, 'red'), dots[i], true)
      break
    }
    case 'opinion': {
      const ai = dot(280, 140, 'red')
      for (let i = 0; i < 20; i++) join(dot(60 + random(i) * 110, 45 + random(i + 40) * 190, 'muted'), ai)
      page({ x: 390, y: 50, rows: 7 })
      join(ai, dots[21], true)
      break
    }
    case 'votes': {
      for (let i = 0; i < 48; i++) {
        dot(90 + (i % 8) * 60, 40 + Math.floor(i / 8) * 40, i % 3 === 0 ? 'ink' : i % 3 === 1 ? 'red' : 'muted')
      }
      outlines.push('M300,160a20,20 0 1,0 40,0a20,20 0 1,0 -40,0')
      break
    }
    case 'permission': {
      page({ x: 60, y: 50, rows: 8, tone: 'muted' })
      page({ x: 400, y: 50, rows: 2, tone: 'red' })
      join(dots[5], dots[48], true)
      join(dots[11], dots[54], true)
      break
    }
    case 'licenses': {
      const names = ['BY', 'NC', 'ND', 'SA']
      for (let group = 0; group < 4; group++) {
        const x = group % 2 ? 420 : 180
        const y = group < 2 ? 75 : 215
        labels.push({ x, y, text: names[group] })
        for (let i = 0; i < 20; i++) {
          const angle = (i / 20) * Math.PI * 2
          dot(x + Math.cos(angle) * 55, y + Math.sin(angle) * 55, group % 2 ? 'ink' : 'red')
        }
      }
      break
    }
    case 'law': {
      page({ x: 135, y: 50, rows: 8 })
      labels.push({ x: 435, y: 155, text: '©' })
      accents.push('M390,190L480,100')
      break
    }
    case 'platforms': {
      labels.push({ x: 150, y: 46, text: 'Polis.tw' }, { x: 450, y: 46, text: 'Civic Talk' })
      outlines.push('M300,82V238')
      const contributor = dot(365, 160, 'red')
      accents.push('M350,160a15,15 0 1,0 30,0a15,15 0 1,0 -30,0')
      for (const y of [108, 160, 212]) {
        outlines.push(`M68,${y - 16}h168v32h-144l-12,8v-8h-12Z`, `M428,${y - 16}h112v32h-112Z`)
        dot(88, y, 'muted')
        for (const x of [112, 128, 144, 160, 176]) dot(x, y, 'muted')
        join(contributor, dot(440, y, 'red'), true)
        for (const x of [462, 478, 494, 510, 526]) dot(x, y)
      }
      break
    }
    default: {
      const exhaustive: never = kind
      return exhaustive
    }
  }
  return { dots, edges, outlines, accents, labels }
}
