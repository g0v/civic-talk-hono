<script setup lang="ts">
import { useI18n } from '../../l10n'
import UiSelect from '../ui/UiSelect.vue'

defineEmits<{ submit: []; close: [] }>()
const reportReason = defineModel<string>('reason', { required: true })
const reportDesc = defineModel<string>('description', { required: true })
const { t } = useI18n()
</script>

<template>
  <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" @click.self="$emit('close')">
    <div class="card w-full max-w-md">
      <h2 class="mt-0 mb-4 font-serif text-lg">{{ t('report_modal_title') }}</h2>
      <div class="form-group">
        <label>{{ t('report_reason_label') }}</label>
        <UiSelect v-model="reportReason">
          <option value="spam">{{ t('report_reason_spam') }}</option>
          <option value="hate_speech">{{ t('report_reason_hate_speech') }}</option>
          <option value="defamation">{{ t('report_reason_defamation') }}</option>
          <option value="misinformation">{{ t('report_reason_misinformation') }}</option>
          <option value="other">{{ t('report_reason_other') }}</option>
        </UiSelect>
      </div>
      <div class="form-group">
        <label>{{ t('report_desc_label') }}</label>
        <textarea v-model="reportDesc" rows="3" :placeholder="t('report_desc_ph')" />
      </div>
      <div class="flex gap-2">
        <button type="button" class="btn btn-primary" @click="$emit('submit')">{{ t('report_submit_btn') }}</button>
        <button type="button" class="btn btn-secondary" @click="$emit('close')">{{ t('report_cancel_btn') }}</button>
      </div>
    </div>
  </div>
</template>
