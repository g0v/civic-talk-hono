<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { renderSVG } from 'uqr'
import { useAuth } from '../../composables/useAuth'
import { useTutorialHighlight } from '../../composables/useTutorialHighlight'
import { formatDate, useI18n } from '../../l10n'
import IssueOpinionSynthesisMap from './IssueOpinionSynthesisMap.vue'

const props = defineProps<{ readonly issueId: number; readonly discussionEnded?: boolean; readonly booklet?: boolean }>()
const emit = defineEmits<{ vote: []; compose: []; loading: [boolean]; ready: [] }>()
const { t, locale } = useI18n()
const highlight = useTutorialHighlight()
const { authState, session } = useAuth()
const viewerId = computed(() => (!props.booklet && authState.value === 'signed-in' ? session.value?.user.id : undefined))

const statusKeys = {
  insufficient: 'opinion_synthesis_insufficient',
  unclustered: 'opinion_synthesis_unclustered',
  clustered: 'opinion_synthesis_clustered',
  capacity: 'opinion_synthesis_capacity',
} as const
const statisticKeys = {
  common_agree: 'opinion_synthesis_common_agree',
  common_disagree: 'opinion_synthesis_common_disagree',
  tension: 'opinion_synthesis_tension',
} as const
const reportKeys = {
  unavailable: 'opinion_synthesis_report_unavailable',
  pending: 'opinion_synthesis_report_pending',
  ready: 'opinion_synthesis_report_unavailable',
  failed: 'opinion_synthesis_report_failed',
} as const
const sectionKeys = {
  common_ground: 'opinion_synthesis_common_ground',
  tensions: 'opinion_synthesis_tensions',
  group_perspectives: 'opinion_synthesis_group_perspectives',
} as const

type Group = { readonly id: number; readonly size: number; readonly x: number | null; readonly y: number | null }
type GroupSignal = { readonly id: number; readonly direction: 'agree' | 'disagree' }
type Statistic = { readonly opinionId: number; readonly body: string; readonly kind: keyof typeof statisticKeys; readonly groups: readonly GroupSignal[] }
type ReportSection = { readonly kind: keyof typeof sectionKeys; readonly text: string; readonly opinionIds: readonly number[] }
type Synthesis = {
  readonly status: keyof typeof statusKeys
  readonly qualifiedParticipants: number
  readonly votesRequired: number
  readonly groups: readonly Group[]
  readonly myGroup: number | null
  readonly statistics: readonly Statistic[]
  readonly reportStatus: keyof typeof reportKeys
  readonly report: { readonly sections: readonly ReportSection[]; readonly generatedAt: number } | null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isCoordinate(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isFinite(value))
}

function isSynthesis(value: unknown): value is Synthesis {
  if (!isRecord(value)) return false
  return (
    typeof value.status === 'string' &&
    Object.hasOwn(statusKeys, value.status) &&
    isCount(value.qualifiedParticipants) &&
    isCount(value.votesRequired) &&
    (value.myGroup === null || isCount(value.myGroup)) &&
    Array.isArray(value.groups) &&
    value.groups.every((group: unknown) => isRecord(group) && isCount(group.id) && isCount(group.size) && isCoordinate(group.x) && isCoordinate(group.y)) &&
    Array.isArray(value.statistics) &&
    value.statistics.every(
      (item: unknown) =>
        isRecord(item) &&
        isCount(item.opinionId) &&
        item.opinionId > 0 &&
        typeof item.body === 'string' &&
        typeof item.kind === 'string' &&
        Object.hasOwn(statisticKeys, item.kind) &&
        Array.isArray(item.groups) &&
        item.groups.every((group: unknown) => isRecord(group) && isCount(group.id) && (group.direction === 'agree' || group.direction === 'disagree'))
    ) &&
    typeof value.reportStatus === 'string' &&
    Object.hasOwn(reportKeys, value.reportStatus) &&
    (value.report === null ||
      (isRecord(value.report) &&
        isCount(value.report.generatedAt) &&
        Array.isArray(value.report.sections) &&
        value.report.sections.every(
          (section: unknown) =>
            isRecord(section) &&
            typeof section.kind === 'string' &&
            Object.hasOwn(sectionKeys, section.kind) &&
            typeof section.text === 'string' &&
            Array.isArray(section.opinionIds) &&
            section.opinionIds.every((id: unknown) => isCount(id) && id > 0)
        )))
  )
}

const mounted = ref(false)
const retry = ref(0)
const result = ref<Synthesis | null>(null)
const visibleReport = computed(() => {
  const synthesis = result.value
  return synthesis?.groups.length && synthesis.reportStatus === 'ready' && synthesis.report?.sections.length ? synthesis.report : null
})
watch(visibleReport, report => {
  if (!props.booklet && report) emit('ready')
}, { flush: 'post' })
const failed = ref(false)
const aggregate = computed(() => result.value?.status === 'unclustered')
const myGroup = computed(() => {
  const current = result.value
  if (props.booklet || !viewerId.value || current?.status !== 'clustered') return null
  return current.groups.find(group => group.id === current.myGroup)?.id ?? null
})

function opinionUrl(id: number): string {
  return `${props.booklet ? 'https://civic.vtaiwan.tw' : ''}/issues/${props.issueId}/comment/${id}`
}

const opinionQrSources = computed(() => {
  const sources = new Map<number, string>()
  const current = result.value
  if (!props.booklet || !current) return sources
  function add(id: number) {
    if (!sources.has(id)) sources.set(id, `data:image/svg+xml,${encodeURIComponent(renderSVG(opinionUrl(id), { border: 4, pixelSize: 1, ecc: 'M' }))}`)
  }
  for (const item of current.statistics) add(item.opinionId)
  for (const section of current.report?.sections ?? []) {
    for (const id of section.opinionIds) add(id)
  }
  return sources
})

watch([mounted, () => props.issueId, locale, () => props.booklet, () => (props.booklet ? undefined : authState.value), viewerId, retry], ([active, issueId, language, booklet, auth], _, onCleanup) => {
  result.value = null
  failed.value = false
  if (!active || (!booklet && auth === 'loading')) return

  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  let loading = false
  function setLoading(value: boolean) {
    if (loading === value) return
    loading = value
    emit('loading', value)
  }
  onCleanup(() => {
    controller.abort()
    clearTimeout(timer)
    setLoading(false)
  })

  async function load(remainingPolls: number) {
    setLoading(true)
    try {
      const endpoint = booklet ? 'synthesis/report' : 'synthesis'
      const response = await fetch(`/api/issues/${issueId}/opinions/${endpoint}?language=${language}${booklet ? '&include=statistics' : ''}`, {
        credentials: booklet ? 'omit' : 'same-origin',
        cache: 'no-store',
        signal: booklet ? AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]) : controller.signal,
      })
      const payload: unknown = response.ok ? await response.json() : null
      if (controller.signal.aborted) return
      if (!isSynthesis(payload)) {
        if (!result.value) failed.value = true
        return
      }
      result.value = payload
      if (!booklet && payload.reportStatus === 'pending' && remainingPolls > 0) {
        timer = setTimeout(() => void load(remainingPolls - 1), 4000)
      }
    } catch {
      if (!controller.signal.aborted && !result.value) failed.value = true
    } finally {
      // 已取消的請求由 cleanup 結束，不得解除下一個請求的載入狀態。
      if (!controller.signal.aborted) setLoading(false)
    }
  }

  void load(3)
})

onMounted(() => {
  mounted.value = true
})
</script>

<template>
  <section class="mx-auto mb-8 max-w-prose space-y-6 wrap-anywhere" aria-labelledby="opinion-synthesis-title">
    <h3 id="opinion-synthesis-title" class="m-0 font-serif text-lg">{{ t('opinion_synthesis_view') }}</h3>
    <div v-if="failed" class="space-y-2">
      <p role="alert">{{ t('opinion_synthesis_load_error') }}</p>
      <button type="button" class="btn btn-secondary min-h-11 focus-visible:outline-2 focus-visible:outline-offset-4" :class="{ 'print:hidden': booklet }" :data-tutorial-highlight="booklet ? undefined : highlight('synthesis')" @click="retry++">
        {{ t('op_card_retry') }}
      </button>
    </div>
    <p v-else-if="!result" role="status">{{ t('loading') }}</p>
    <template v-else>
      <div role="status" class="space-y-2">
        <p class="m-0 font-medium">{{ t(statusKeys[result.status]) }}</p>
        <p v-if="result.status !== 'capacity'" class="m-0 text-sm text-vt-fg-2 tabular-nums">
          {{ t('opinion_synthesis_progress', { count: result.qualifiedParticipants, votes: result.votesRequired }) }}
        </p>
      </div>
      <div v-if="!booklet && (result.status === 'insufficient' || result.status === 'unclustered')" class="flex flex-wrap gap-2">
        <button
          v-if="result.votesRequired > 0"
          type="button"
          class="btn btn-primary min-h-11 focus-visible:outline-2 focus-visible:outline-offset-4"
          :disabled="discussionEnded"
          :title="discussionEnded ? t('deadline_vote_disabled') : undefined"
          @click="emit('vote')"
        >
          {{ t('opinion_synthesis_vote') }}
        </button>
        <button
          type="button"
          class="btn btn-secondary min-h-11 focus-visible:outline-2 focus-visible:outline-offset-4"
          :disabled="discussionEnded"
          :title="discussionEnded ? t('deadline_opinion_disabled') : undefined"
          @click="emit('compose')"
        >
          {{ t('op_start_commit') }}
        </button>
      </div>

      <IssueOpinionSynthesisMap
        :groups="result.groups"
        :statistics="result.statistics"
        :aggregate="aggregate"
        :qualified-participants="result.qualifiedParticipants"
        :my-group="myGroup"
      />

      <template v-if="result.groups.length">
        <section aria-labelledby="opinion-synthesis-statistics" class="space-y-3">
          <h4 id="opinion-synthesis-statistics" class="m-0 font-serif text-base">{{ t('opinion_synthesis_statistics') }}</h4>
          <p v-if="!result.statistics.length" class="m-0 text-vt-fg-2">{{ t(aggregate ? 'opinion_synthesis_aggregate_no_statistics' : 'opinion_synthesis_no_statistics') }}</p>
          <ul v-else class="m-0 list-none divide-y divide-vt-border p-0">
            <li v-for="item in result.statistics" :key="`${item.opinionId}-${item.kind}`" class="space-y-2 py-3">
              <p class="m-0 text-sm font-medium">
                {{ t(aggregate && item.kind !== 'tension' ? (item.kind === 'common_agree' ? 'opinion_synthesis_aggregate_agree' : 'opinion_synthesis_aggregate_disagree') : statisticKeys[item.kind]) }}
              </p>
              <p class="m-0 whitespace-pre-wrap">{{ item.body }}</p>
              <ul v-if="!aggregate && item.groups.length" class="m-0 list-inside list-disc text-sm text-vt-fg-2">
                <li v-for="group in item.groups" :key="group.id">
                  {{ t(group.direction === 'agree' ? 'opinion_synthesis_group_agree' : 'opinion_synthesis_group_disagree', { id: group.id }) }}
                </li>
              </ul>
              <a
                :href="opinionUrl(item.opinionId)"
                class="inline-flex min-h-11 items-center gap-2 text-vt-fg-1 underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 print:min-h-0"
                :class="{ 'break-inside-avoid': booklet }"
              >
                {{ t('opinion_synthesis_citation', { id: item.opinionId }) }}
                <img v-if="booklet" :src="opinionQrSources.get(item.opinionId)" alt="" class="size-20 shrink-0" />
              </a>
            </li>
          </ul>
        </section>

        <section aria-labelledby="opinion-synthesis-report" class="space-y-3">
          <h4 id="opinion-synthesis-report" class="m-0 font-serif text-base">{{ t('opinion_synthesis_report') }}</h4>
          <p class="m-0 text-sm text-vt-fg-2">{{ t(aggregate ? 'opinion_synthesis_aggregate_report_notice' : 'opinion_synthesis_report_notice') }}</p>
          <template v-if="visibleReport">
            <p v-if="booklet" class="m-0 text-sm text-vt-fg-2">
              {{ t('brief_updated') }}
              <time :datetime="new Date(visibleReport.generatedAt).toISOString()">{{ formatDate(new Date(visibleReport.generatedAt).toISOString(), locale) }}</time>
            </p>
            <div v-for="section in visibleReport.sections" :key="section.kind" class="space-y-2 border-t border-vt-border pt-3">
              <h5 class="m-0 font-medium">{{ t(aggregate && section.kind === 'common_ground' ? 'opinion_synthesis_aggregate_report_heading' : sectionKeys[section.kind]) }}</h5>
              <p class="m-0 whitespace-pre-wrap">{{ section.text }}</p>
              <ul class="m-0 flex list-none flex-wrap gap-x-4 p-0">
                <li v-for="id in section.opinionIds" :key="id">
                  <a
                    :href="opinionUrl(id)"
                    class="inline-flex min-h-11 items-center gap-2 text-vt-fg-1 underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 print:min-h-0"
                    :class="{ 'break-inside-avoid': booklet }"
                  >
                    {{ t('opinion_synthesis_citation', { id }) }}
                    <img v-if="booklet" :src="opinionQrSources.get(id)" alt="" class="size-20 shrink-0" />
                  </a>
                </li>
              </ul>
            </div>
          </template>
          <p v-else class="m-0" role="status">{{ t(reportKeys[result.reportStatus]) }}</p>
        </section>
      </template>
    </template>

    <p v-if="!booklet" class="m-0 border-t border-vt-border pt-4 text-sm text-vt-fg-2">{{ t('opinion_synthesis_privacy') }}</p>
  </section>
</template>
