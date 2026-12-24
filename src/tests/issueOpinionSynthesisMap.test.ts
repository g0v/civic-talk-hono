import { createSSRApp } from 'vue'
import { renderToString } from '@vue/server-renderer'
import { describe, expect, it } from 'vite-plus/test'
import IssueOpinionSynthesisMap from '../components/issue/IssueOpinionSynthesisMap.vue'
import { provideI18n } from '../l10n'
import { analyzeOpinionVotes } from '../opinions/synthesisMath'

type Vote = Parameters<typeof analyzeOpinionVotes>[1][number]

async function renderMap(first: number, second = 0, opinionCount = 10) {
  const opinions = Array.from({ length: opinionCount }, (_, i) => ({ id: i + 1, body: `Public opinion ${i + 1}`, authorId: null }))
  const votes = Array.from({ length: first + second }, (_, i) =>
    opinions.map<Vote>(({ id }, j) => {
      const value = second ? (i >= first && j < 5 ? -1 : 1) : (j === i % 10 ? 0 : 1)
      return { opinionId: id, voterId: `voter-${i}`, value }
    })
  ).flat()
  const { status, groups, evidence, qualifiedParticipants } = analyzeOpinionVotes(opinions, votes, null)
  const app = createSSRApp(IssueOpinionSynthesisMap, {
    aggregate: status === 'unclustered',
    qualifiedParticipants,
    groups,
    statistics: evidence,
    myGroup: null,
  })
  provideI18n(app, 'zh-TW')
  const html = await renderToString(app)
  const figure = html.match(/<figure\b[^>]*>([\s\S]*?)<\/figure>/)?.[1]
  return {
    figure,
    labels: Array.from(figure?.matchAll(/<text\b[^>]*>([^<]+)<\/text>/g) ?? [], match => match[1]),
    areas: figure?.match(/<(?:ellipse|polygon)\b/g)?.length ?? 0,
    opinions: figure?.match(/<circle\b/g)?.length ?? 0,
    legend: Array.from(html.matchAll(/<li>([\s\S]*?)<\/li>/g), match => match[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()),
  }
}

describe('opinion synthesis map', () => {
  it.each([12, 120])('distinguishes a combined view of %i qualified participants from a voting group', async count => {
    const view = await renderMap(count)
    expect(view.figure).toContain(`合併呈現 · ${count} 位達標者`)
    expect(view.figure).toContain('不代表所有人的投票一致')
    expect(view).toMatchObject({ labels: [], areas: 1, opinions: 10 })
  })

  it('keeps clearance around the whole disc of every public opinion at full map capacity', async () => {
    const { figure, opinions } = await renderMap(16, 0, 16)
    expect(opinions).toBe(16)
    const cloud = figure?.match(/<ellipse\b[^>]*\brx="([^"]+)"[^>]*\bry="([^"]+)"/)
    expect(cloud).not.toBeNull()
    const rx = Number(cloud?.[1])
    const ry = Number(cloud?.[2])
    const dots = Array.from(figure?.matchAll(/<circle\b[^>]*\bcx="([^"]+)"[^>]*\bcy="([^"]+)"[^>]*\br="([^"]+)"/g) ?? [])
    expect(dots).toHaveLength(16)
    for (const [, cx, cy, radius] of dots) {
      // 檢查整圈，而非只測圓心；留白需涵蓋輪廓筆畫。
      for (let sample = 0; sample < 24; sample++) {
        const angle = sample * Math.PI / 12
        const clearance = Number(radius) + 15
        const x = Number(cx) + clearance * Math.cos(angle)
        const y = Number(cy) + clearance * Math.sin(angle)
        expect(Math.hypot(x / rx, y / ry)).toBeLessThan(1)
      }
    }
  })

  it('labels both drawable groups without presenting them as an aggregate', async () => {
    const view = await renderMap(6, 6)
    expect(view).toMatchObject({ labels: ['群組 1：6 人', '群組 2：6 人'], areas: 2, opinions: 15 })
    expect(view.figure).not.toContain('合併呈現')
    expect(view.legend).toEqual(['群組 1：6 人', '群組 2：6 人'])
  })

  it('labels only the undisclosed group as count-only even when the visible group is centered', async () => {
    const view = await renderMap(2, 3)
    expect(view).toMatchObject({ labels: ['群組 2：3 人'], areas: 1, opinions: 0 })
    expect(view.figure).not.toContain('合併呈現')
    expect(view.legend).toEqual(['群組 1：2 人 只列人數', '群組 2：3 人'])
  })

  it('keeps a count-only list and no map when both group centers are undisclosed', async () => {
    const view = await renderMap(2, 2)
    expect(view.figure).toBeUndefined()
    expect(view.legend).toEqual(['群組 1：2 人 只列人數', '群組 2：2 人 只列人數'])
  })

  it('shows neither a map nor a group legend with insufficient participation', async () => {
    const view = await renderMap(2)
    expect(view.figure).toBeUndefined()
    expect(view.legend).toEqual([])
  })
})
