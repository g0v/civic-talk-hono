<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from '../../l10n'
import type { IssueListItemWithAuthor, MaterialWithAuthor } from '../../db/queries'
import UiSelect from '../ui/UiSelect.vue'

const props = defineProps<{
  readonly issues: readonly IssueListItemWithAuthor[]
  readonly materials: readonly MaterialWithAuthor[]
}>()
const matIssueId = defineModel<number | ''>('issueId', { required: true })
const materialSearch = defineModel<string>('search', { required: true })
const emit = defineEmits<{ issueChange: []; deleteMaterial: [material: MaterialWithAuthor] }>()
const { t } = useI18n()

const filteredMaterials = computed(() => {
  if (!materialSearch.value.trim()) return props.materials
  const q = materialSearch.value.toLowerCase()
  return props.materials.filter(
    m =>
      (m.source_name?.toLowerCase().includes(q) ?? false) ||
      (m.source_url?.toLowerCase().includes(q) ?? false) ||
      (m.content?.toLowerCase().includes(q) ?? false) ||
      (m.author_name?.toLowerCase().includes(q) ?? false)
  )
})
</script>

<template>
  <section>
    <h2 class="mt-0 mb-4 font-serif text-xl">{{ t('adm_mat_section_title') }}</h2>
    <div class="form-group max-w-md">
      <label>{{ t('adm_select_issue_label') }}</label>
      <UiSelect v-model="matIssueId" @change="emit('issueChange')">
        <option value="">{{ t('adm_select_placeholder') }}</option>
        <option v-for="issue in issues" :key="issue.id" :value="issue.id">
          {{ issue.title }}
        </option>
      </UiSelect>
    </div>
    <div v-if="!matIssueId" class="empty">{{ t('adm_empty_select') }}</div>
    <div v-else-if="!materials.length" class="empty">{{ t('adm_empty_materials') }}</div>
    <template v-else>
      <div class="mb-3 flex flex-wrap items-center gap-3">
        <p class="m-0 text-sm text-muted">
          {{ t('adm_mat_count_prefix') }}{{ filteredMaterials.length }}{{ t('adm_mat_count_suffix') }}
          <span v-if="materialSearch && filteredMaterials.length !== materials.length" class="text-xs">{{ t('adm_search_total', { total: materials.length }) }}</span>
        </p>
        <input v-model="materialSearch" type="search" class="rounded border border-border px-3 py-1 text-sm focus:outline-none focus:ring-1 focus:ring-red" :placeholder="t('adm_search_ph')" />
      </div>
      <div v-for="m in filteredMaterials" :key="m.id" class="card mb-3">
        <div class="mb-2 flex flex-wrap items-center justify-between gap-2">
          <strong>{{ m.source_name || t('adm_mat_source_unknown') }}</strong>
          <button type="button" class="btn btn-ghost btn-sm text-red" @click="emit('deleteMaterial', m)">
            {{ t('adm_btn_delete') }}
          </button>
        </div>
        <a v-if="m.source_url" :href="m.source_url" target="_blank" rel="noopener noreferrer" class="text-sm">{{ t('adm_mat_link') }}</a>
        <div class="mt-2 whitespace-pre-wrap text-sm">{{ m.content }}</div>
        <div class="mt-2 text-sm text-muted">
          <p class="m-0">{{ t('adm_author') }}{{ m.author_name || t('adm_author_unknown') }}</p>
          <p v-if="m.author_id" class="m-0 text-xs">{{ t('adm_author_id') }}{{ m.author_id }}</p>
          <p v-if="m.author_email" class="m-0 text-xs">{{ t('adm_author_email') }}{{ m.author_email }} · {{ m.show_email === 1 ? t('adm_email_public') : t('adm_email_private') }}</p>
          <p v-if="m.terms_version" class="m-0 text-xs">{{ t('adm_terms_record') }}{{ m.terms_version }} · {{ m.terms_accepted_at }}</p>
        </div>
      </div>
      <div v-if="filteredMaterials.length === 0 && materialSearch" class="empty">
        {{ t('adm_search_no_result', { keyword: materialSearch }) }}
      </div>
    </template>
  </section>
</template>
