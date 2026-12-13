<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from '../../l10n'
import { isValidDiscussionEndDate } from '../../lib/discussionDeadline'

const props = defineProps<{ id: string; today: string; disabled?: boolean }>()
const date = defineModel<string>({ required: true })
const { t } = useI18n()
const input = ref<HTMLInputElement | null>(null)
const badInput = ref(false)
const invalid = computed(() => badInput.value || (date.value !== '' && !isValidDiscussionEndDate(date.value, props.today)))

function clear() {
  if (input.value) {
    input.value.value = ''
    input.value.focus()
  }
  date.value = ''
  badInput.value = false
}

defineExpose({ invalid, clear })
</script>

<template>
  <div class="form-group">
    <label :for="id">{{ t('deadline_label') }}</label>
    <div class="flex flex-wrap items-center gap-2 sm:flex-nowrap">
      <input
        :id="id"
        ref="input"
        v-model="date"
        type="date"
        class="min-h-11 min-w-0 sm:w-auto"
        :min="today"
        :disabled="disabled"
        :aria-invalid="invalid || undefined"
        :aria-describedby="`${id}-hint ${id}-error`"
        @input="badInput = input?.validity.badInput ?? false"
      />
      <button type="button" class="btn btn-secondary min-h-11" :disabled="disabled || (!date && !badInput)" @click="clear">
        {{ t('deadline_remove') }}
      </button>
    </div>
    <p :id="`${id}-hint`" class="mt-1 mb-0 text-sm text-muted">{{ t('deadline_date_hint') }}</p>
    <p :id="`${id}-error`" class="m-0 text-sm text-vt-fg-1" role="alert">{{ invalid ? t('deadline_date_invalid') : '' }}</p>
  </div>
</template>
