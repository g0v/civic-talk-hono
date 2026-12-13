<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from '../../l10n'
import { discussionDaysLeft, taipeiDate } from '../../lib/discussionDeadline'

const props = defineProps<{
  endDate: string | null
  today?: string
  ended?: boolean
}>()

const { t, locale } = useI18n()
const label = computed(() => {
  const days = discussionDaysLeft(props.endDate, props.today ?? taipeiDate())
  if (!props.endDate || days === null || !Number.isFinite(days)) return null
  if (props.ended || days < 0) {
    return t('deadline_ended')
  }
  const date = new Intl.DateTimeFormat(locale.value, { timeZone: 'UTC', year: '2-digit', month: '2-digit', day: '2-digit' }).format(new Date(`${props.endDate}T00:00:00Z`))
  return t('deadline_left', { date, days })
})
</script>

<template>
  <span v-if="label" class="status-badge max-w-full bg-vt-bg-2 text-ink [overflow-wrap:anywhere]">
    {{ label }}
  </span>
</template>
