<script setup lang="ts">
import { computed } from 'vue'
import { formatDate, useI18n } from '../../l10n'
import type { IssueListItemWithAuthor, OpinionWithAuthor } from '../../db/queries'
import UiSelect from '../ui/UiSelect.vue'

const props = defineProps<{
  readonly issues: readonly IssueListItemWithAuthor[]
  readonly opinions: readonly OpinionWithAuthor[]
}>()
const opIssueId = defineModel<number | ''>('issueId', { required: true })
const opinionSearch = defineModel<string>('search', { required: true })
const emit = defineEmits<{ issueChange: []; deleteOpinion: [opinion: OpinionWithAuthor] }>()
const { t, locale } = useI18n()

const filteredOpinions = computed(() => {
  if (!opinionSearch.value.trim()) return props.opinions
  const q = opinionSearch.value.toLowerCase()
  return props.opinions.filter(o => (o.summary?.toLowerCase().includes(q) ?? false) || (o.author_name?.toLowerCase().includes(q) ?? false))
})
</script>

<template>
  <section>
    <h2 class="mt-0 mb-4 font-serif text-xl">{{ t('adm_op_section_title') }}</h2>
    <div class="form-group max-w-md">
      <label>{{ t('adm_select_issue_label') }}</label>
      <UiSelect v-model="opIssueId" @change="emit('issueChange')">
        <option value="">{{ t('adm_select_placeholder') }}</option>
        <option v-for="issue in issues" :key="issue.id" :value="issue.id">
          {{ issue.title }}
        </option>
      </UiSelect>
    </div>
    <div v-if="!opIssueId" class="empty">{{ t('adm_empty_select') }}</div>
    <div v-else-if="!opinions.length" class="empty">{{ t('adm_empty_opinions') }}</div>
    <template v-else>
      <div class="mb-3 flex flex-wrap items-center gap-3">
        <p class="m-0 text-sm text-muted">
          {{ t('adm_op_count_prefix') }}{{ filteredOpinions.length }}{{ t('adm_op_count_suffix') }}
          <span v-if="opinionSearch && filteredOpinions.length !== opinions.length" class="text-xs">{{ t('adm_search_total', { total: opinions.length }) }}</span>
        </p>
        <input v-model="opinionSearch" type="search" class="rounded border border-border px-3 py-1 text-sm focus:outline-none focus:ring-1 focus:ring-red" :placeholder="t('adm_search_ph')" />
      </div>
      <div v-for="o in filteredOpinions" :key="o.id" class="card mb-3">
        <div class="mb-2 flex items-center justify-between gap-2">
          <span class="text-sm text-muted">{{ formatDate(o.created_at, locale) }}</span>
          <button type="button" class="btn btn-ghost btn-sm text-red" @click="emit('deleteOpinion', o)">
            {{ t('adm_btn_delete') }}
          </button>
        </div>
        <div class="whitespace-pre-wrap text-sm">{{ o.summary }}</div>
        <div class="mt-2 text-sm text-muted">
          <p class="m-0">{{ t('adm_author') }}{{ o.author_name || t('adm_author_unknown') }}</p>
          <p v-if="o.author_id" class="m-0 text-xs">{{ t('adm_author_id') }}{{ o.author_id }}</p>
          <p v-if="o.author_email" class="m-0 text-xs">{{ t('adm_author_email') }}{{ o.author_email }} · {{ o.show_email === 1 ? t('adm_email_public') : t('adm_email_private') }}</p>
          <p v-if="o.terms_version" class="m-0 text-xs">{{ t('adm_terms_record') }}{{ o.terms_version }} · {{ o.terms_accepted_at }}</p>
        </div>
      </div>
      <div v-if="filteredOpinions.length === 0 && opinionSearch" class="empty">
        {{ t('adm_search_no_result', { keyword: opinionSearch }) }}
      </div>
    </template>
  </section>
</template>
