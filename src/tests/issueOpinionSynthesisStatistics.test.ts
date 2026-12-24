import { describe, expect, it } from 'vite-plus/test'
import { describeSynthesisStatistic } from '../lib/issueOpinionSynthesisStatistics'
import { analyzeOpinionVotes } from '../opinions/synthesisMath'

describe('opinion synthesis statistics presentation', () => {
  it.each([
    [1, 'opinion_synthesis_aggregate_agree'],
    [-1, 'opinion_synthesis_aggregate_disagree'],
  ] as const)('describes an overall tendency without a group comparison for vote %i', (value, label) => {
    const opinions = [1, 2, 3].map(id => ({ id, body: `公開意見 ${id}`, authorId: null }))
    const votes = ['a', 'b', 'c', 'd'].flatMap(voterId => opinions.map(({ id }) => ({ opinionId: id, voterId, value })))
    const { evidence, status } = analyzeOpinionVotes(opinions, votes, null)

    expect(evidence.map(statistic => describeSynthesisStatistic(statistic, status === 'unclustered'))).toEqual(
      opinions.map(({ id, body }) => ({ opinionId: id, body, kind: value === 1 ? 'common_agree' : 'common_disagree', label, groups: [] }))
    )
  })

  it('keeps distinct group directions when a comparison is available', () => {
    const groups = [{ id: 1, direction: 'agree' }, { id: 2, direction: 'disagree' }] as const
    const view = describeSynthesisStatistic({ opinionId: 1, body: '公開意見', kind: 'tension', groups }, false)
    expect(view).toMatchObject({ label: 'opinion_synthesis_tension', groups })
  })
})
