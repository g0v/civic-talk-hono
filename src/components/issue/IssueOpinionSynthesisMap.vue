<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from '../../l10n'

type Group = { readonly id: number; readonly size: number; readonly x: number | null; readonly y: number | null }
type MapOpinion = {
  readonly opinionId: number
  readonly body: string
  readonly groups: readonly { readonly id: number; readonly direction: 'agree' | 'disagree' }[]
}

const props = defineProps<{
  groups: readonly Group[]
  statistics: readonly MapOpinion[]
  aggregate: boolean
  qualifiedParticipants: number
  myGroup: number | null
}>()
const { t } = useI18n()

function hasPublicCenter(group: Group): group is Group & { x: number; y: number } {
  return group.x !== null && group.y !== null
}

const opinionSlots = [
  [-37, -25],
  [29, -28],
  [-6, 19],
  [54, 5],
  [-53, 18],
  [26, 38],
  [-4, -14],
  [-33, 42],
  [12, -43],
  [67, 23],
  [-63, -9],
  [9, 48],
  [30, 5],
  [-25, 7],
  [49, -17],
  [-53, -36],
] as const

const opinionRadius = 4.5

const mapGroups = computed(() => {
  const groups = props.groups.filter(hasPublicCenter)
  if (!groups.length) return []
  const xs = groups.map(group => group.x)
  const ys = groups.map(group => group.y)
  const minX = Math.min(...xs)
  const minY = Math.min(...ys)
  const spanX = Math.max(...xs) - minX
  const spanY = Math.max(...ys) - minY
  const scale = 1 / Math.max(spanX / 218, spanY / 40, Number.EPSILON)
  return groups.map(group => ({
    id: group.id,
    size: group.size,
    x: 220 + (group.x - minX - spanX / 2) * scale,
    y: 117 - (group.y - minY - spanY / 2) * scale,
    // 點位只排版公開的群組同意證據，不從投票者的位置、票數或群內分布推導。
    opinions: props.statistics
      .filter(opinion => opinion.groups.some(signal => signal.id === group.id && signal.direction === 'agree'))
      .slice(0, opinionSlots.length)
      .map((opinion, index) => ({ id: opinion.opinionId, body: opinion.body, x: opinionSlots[index][0], y: opinionSlots[index][1] })),
  }))
})

const aggregateCloud = computed(() => {
  const rx = 118
  const ry = 61
  const clearance = opinionRadius + 16
  // 橢圓正規化後，以較短軸換算安全距離，確保整顆點在雲內並留白。
  const scale = (mapGroups.value[0]?.opinions ?? []).reduce(
    (extent, { x, y }) => Math.max(extent, Math.hypot(x / rx, y / ry) + clearance / ry),
    1
  )
  return { rx: rx * scale, ry: ry * scale }
})
</script>

<template>
  <section v-if="groups.length" aria-labelledby="opinion-synthesis-groups" class="space-y-3">
    <h4 id="opinion-synthesis-groups" class="m-0 font-serif text-base">{{ t('opinion_synthesis_groups') }}</h4>
    <p v-if="myGroup !== null" class="m-0 font-medium">{{ t('opinion_synthesis_my_group', { id: myGroup }) }}</p>
    <figure v-if="mapGroups.length" class="m-0 space-y-2">
      <div class="mx-auto w-full max-w-lg rounded-xl border border-vt-border bg-vt-bg-2">
        <p v-if="aggregate" class="m-0 px-3 pt-3 text-center">
          <span class="inline-block rounded-lg bg-vt-fg-1 px-3 py-1 text-sm font-semibold text-vt-bg-2 tabular-nums">
            {{ t('opinion_synthesis_aggregate_badge', { count: qualifiedParticipants }) }}
          </span>
        </p>
        <svg :viewBox="aggregate ? '0 36 440 182' : '0 0 440 218'" role="img" aria-labelledby="opinion-synthesis-map-caption" class="block w-full">
          <g v-for="(group, index) in mapGroups" :key="group.id" :class="index % 2 === 0 ? 'text-vt-jade-green' : 'text-vt-wheat-yellow'" :transform="`translate(${group.x},${group.y})`">
            <ellipse
              v-if="aggregate"
              :rx="aggregateCloud.rx"
              :ry="aggregateCloud.ry"
              fill="currentColor"
              fill-opacity=".16"
              stroke="currentColor"
              stroke-opacity=".64"
              stroke-width="1.5"
            />
            <polygon
              v-else
              points="-90,-12 -70,-53 -22,-68 34,-64 76,-43 89,6 71,47 18,65 -35,61 -78,36"
              :transform="index % 2 === 0 ? undefined : 'scale(-1 1)'"
              fill="currentColor"
              fill-opacity=".16"
              stroke="currentColor"
              stroke-opacity=".64"
              stroke-width="1.5"
              stroke-linejoin="round"
            />
            <circle v-for="opinion in group.opinions" :key="opinion.id" :cx="opinion.x" :cy="opinion.y" :r="opinionRadius" fill="currentColor">
              <title>{{ opinion.body }}</title>
            </circle>
            <text v-if="!aggregate" y="-77" text-anchor="middle" class="fill-vt-fg-1 text-sm font-semibold">
              {{ t('opinion_synthesis_group_size', { id: group.id, count: group.size }) }}
            </text>
          </g>
        </svg>
      </div>
      <figcaption id="opinion-synthesis-map-caption" class="text-sm text-vt-fg-2">{{ t(aggregate ? 'opinion_synthesis_aggregate_map' : 'opinion_synthesis_map') }}</figcaption>
    </figure>
    <ul class="m-0 list-inside list-disc space-y-1 tabular-nums">
      <li v-for="group in groups" :key="group.id">
        {{ aggregate ? t('opinion_synthesis_aggregate_size', { count: group.size }) : t('opinion_synthesis_group_size', { id: group.id, count: group.size }) }}
        <span v-if="!aggregate && !hasPublicCenter(group)" class="ms-1 inline-block rounded-md border border-vt-border px-2 text-sm text-vt-fg-2">
          {{ t('opinion_synthesis_count_only') }}
        </span>
      </li>
    </ul>
  </section>
</template>
