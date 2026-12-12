<script lang="ts">
export type IssueBriefingDraft = Readonly<{ consensus: string; disputes: string; positions: string }>
</script>

<script setup lang="ts">
import GeneralMarkdownEditor from './GeneralMarkdownEditor.vue'
import { useI18n } from '../l10n'

defineProps<{ prefix: 'briefing' | 'synthesis'; draft: IssueBriefingDraft }>()
defineEmits<{ edit: [field: keyof IssueBriefingDraft, value: string] }>()

const { t } = useI18n()
const fields = [
  { field: 'consensus', rows: 3 },
  { field: 'disputes', rows: 3 },
  { field: 'positions', rows: 4 },
] as const
</script>

<template>
  <div v-for="{ field, rows } in fields" :key="field" class="form-group">
    <label :for="`${prefix}-${field}`">{{ t(`vol_label_${field}`) }}</label>
    <GeneralMarkdownEditor
      :id="`${prefix}-${field}`"
      :model-value="draft[field]"
      :label="t(`vol_label_${field}`)"
      :rows="rows"
      :placeholder="t(`vol_ph_${field}`)"
      @update:model-value="$emit('edit', field, $event)"
    />
  </div>
</template>
