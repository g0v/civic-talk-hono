export const statisticKeys = {
  common_agree: 'opinion_synthesis_common_agree',
  common_disagree: 'opinion_synthesis_common_disagree',
  tension: 'opinion_synthesis_tension',
} as const

type GroupSignal = { readonly id: number; readonly direction: 'agree' | 'disagree' }
export type SynthesisStatistic = {
  readonly opinionId: number
  readonly body: string
  readonly kind: keyof typeof statisticKeys
  readonly groups: readonly GroupSignal[]
}

export function describeSynthesisStatistic(statistic: SynthesisStatistic, aggregate: boolean) {
  const { kind } = statistic
  const label = aggregate && kind !== 'tension' ? (kind === 'common_agree' ? 'opinion_synthesis_aggregate_agree' : 'opinion_synthesis_aggregate_disagree') : statisticKeys[kind]
  return { ...statistic, label, groups: aggregate ? [] : statistic.groups }
}
