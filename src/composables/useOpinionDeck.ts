// 管理公民意見牌組的位置、切換與拖曳。
import { computed, ref, watch, type Ref } from 'vue'
import type { Opinion, OpinionVoteState } from '../db/queries'

type DeckOpinion = Opinion & Partial<OpinionVoteState>

/** 本次瀏覽的隊列；投票更新不重排，重新進入或更換登入者才重建。 */
export function useOpinionDeck(
  opinions: Readonly<Ref<readonly DeckOpinion[]>>,
  ready: Readonly<Ref<boolean>>,
  viewer: { id: Readonly<Ref<string | null>>; opinionId?: Readonly<Ref<number | null>>; discussionEnded?: Readonly<Ref<boolean | undefined>> }
) {
  const order = ref<number[] | null>(null)
  const reviewed = ref(new Set<number>())
  const readOnly = computed(() => viewer.discussionEnded?.value === true)
  let queueContext: { readonly id: string | null; readonly ended: boolean } | null = null

  watch(
    [ready, viewer.id, readOnly],
    ([isReady, id, ended]) => {
      if (!isReady) return
      if (queueContext?.id === id && queueContext.ended === ended) return
      let preferredId = viewer.opinionId?.value
      if (queueContext?.id === id && ended && !queueContext.ended) {
        const unvoted = new Set(opinions.value.filter(opinion => opinion.abuse_flagged < 2 && opinion.my_vote == null).map(opinion => opinion.id))
        preferredId = order.value?.find(opinionId => unvoted.has(opinionId) && !reviewed.value.has(opinionId)) ?? preferredId
      }
      queueContext = { id, ended }
      reviewed.value = new Set()
      const ids = opinions.value.filter(opinion => opinion.abuse_flagged < 2 && (ended || (!opinion.is_author && opinion.can_vote !== false && opinion.my_vote == null))).map(opinion => opinion.id)
      if (!ended) {
        for (let i = ids.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1))
          ;[ids[i], ids[j]] = [ids[j], ids[i]]
        }
      }
      const preferredIndex = ids.findIndex(id => id === preferredId)
      if (preferredIndex > 0) ids.unshift(...ids.splice(preferredIndex, 1))
      order.value = ids
    },
    { immediate: true }
  )

  // 每次都讀最新公開投影：來源被移除或隱藏後，不繼續顯示舊快照。
  const items = computed(() => {
    const byId = new Map(opinions.value.map(opinion => [opinion.id, opinion]))
    return (order.value ?? []).flatMap(id => {
      const opinion = byId.get(id)
      return opinion && opinion.abuse_flagged < 2 && (readOnly.value || (!opinion.is_author && opinion.can_vote !== false)) ? [opinion] : []
    })
  })
  const isReviewed = (opinion: DeckOpinion) => reviewed.value.has(opinion.id) || (!readOnly.value && opinion.my_vote != null)
  const completed = computed(() => items.value.filter(isReviewed).length)
  const current = computed(() => items.value.find(opinion => !isReviewed(opinion)))
  const total = computed(() => items.value.length)

  function advance(id: number) {
    if (current.value?.id !== id) return
    reviewed.value = new Set([...reviewed.value, id])
  }

  return { current, completed, total, initialized: computed(() => order.value !== null), advance }
}
