<script setup lang="ts">
import { computed, ref } from 'vue'
import { formatDate, useI18n } from '../l10n'
import type { IssueListItemWithAuthor } from '../db/queries'
import GeneralStatusBadge from './GeneralStatusBadge.vue'

const props = defineProps<{
  readonly issues: readonly IssueListItemWithAuthor[]
  readonly deadlineEnded: (issue: IssueListItemWithAuthor) => boolean
}>()
const emit = defineEmits<{
  openNew: []
  openEdit: [issue: IssueListItemWithAuthor]
  openDeadline: [issue: IssueListItemWithAuthor]
  openBriefing: [issue: IssueListItemWithAuthor]
  openClosure: [issue: IssueListItemWithAuthor, event: MouseEvent]
  deleteIssue: [issue: IssueListItemWithAuthor]
}>()
const { t, locale } = useI18n()
const issueSearch = ref('')

const filteredIssues = computed(() => {
  if (!issueSearch.value.trim()) return props.issues
  const q = issueSearch.value.toLowerCase()
  return props.issues.filter(i => (i.title?.toLowerCase().includes(q) ?? false) || (i.description?.toLowerCase().includes(q) ?? false) || (i.author_name?.toLowerCase().includes(q) ?? false))
})
</script>

<template>
  <section>
    <div class="mb-4 flex items-center justify-between">
      <h2 class="m-0 font-serif text-xl">{{ t('adm_issues_title') }}</h2>
      <button type="button" class="btn btn-primary btn-sm" @click="emit('openNew')">
        {{ t('adm_new_issue_btn') }}
      </button>
    </div>
    <div class="mb-3">
      <input
        v-model="issueSearch"
        type="search"
        class="w-full max-w-sm rounded border border-border px-3 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-red"
        :placeholder="t('adm_search_ph')"
      />
    </div>
    <div class="overflow-x-auto rounded-lg border border-border">
      <table class="w-full border-collapse text-sm">
        <thead class="bg-gray-100 dark:bg-gray-800">
          <tr>
            <th class="px-3 py-2 text-left">{{ t('adm_th_id') }}</th>
            <th class="px-3 py-2 text-left">{{ t('adm_th_title') }}</th>
            <th class="px-3 py-2 text-left">{{ t('adm_th_status') }}</th>
            <th class="px-3 py-2 text-left">{{ t('deadline_label') }}</th>
            <th class="px-3 py-2 text-left">{{ t('adm_th_materials') }}</th>
            <th class="px-3 py-2 text-left">{{ t('adm_th_author') }}</th>
            <th class="px-3 py-2 text-left">{{ t('adm_th_created') }}</th>
            <th class="px-3 py-2 text-left">{{ t('adm_th_actions') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="issue in filteredIssues" :key="issue.id" class="border-t border-border" :class="{ 'bg-vt-wheat-yellow/15': deadlineEnded(issue) }">
            <td class="px-3 py-2">{{ issue.id }}</td>
            <td class="px-3 py-2">
              <a :href="`/issues/${issue.id}`">{{ issue.title }}</a>
              <div v-if="issue.tags.length" class="mt-1 flex flex-wrap gap-1" :aria-label="t('issue_tags_label')">
                <span v-for="tag in issue.tags" :key="tag" class="max-w-full wrap-break-word rounded bg-gray-100 px-2 py-1 text-xs text-ink dark:bg-gray-800">#{{ tag }}</span>
              </div>
            </td>
            <td class="px-3 py-2">
              <GeneralStatusBadge :status="issue.status" short />
              <span class="mt-1 block text-xs text-muted">{{ t(issue.is_closed === 1 ? 'idx_tab_closed' : 'idx_tab_open') }}</span>
            </td>
            <td class="px-3 py-2">
              <template v-if="issue.discussion_end_date">
                <time class="whitespace-nowrap tabular-nums" :datetime="issue.discussion_end_date">
                  {{ new Date(`${issue.discussion_end_date}T00:00:00Z`).toLocaleDateString(locale, { timeZone: 'UTC' }) }}
                </time>
                <span v-if="deadlineEnded(issue)" class="mt-1 block font-semibold text-vt-fg-1">{{ t('deadline_ended') }}</span>
              </template>
              <span v-else class="text-muted">{{ t('adm_deadline_none') }}</span>
            </td>
            <td class="px-3 py-2">{{ issue.material_count }}</td>
            <td class="px-3 py-2">
              <div>{{ issue.author_name || t('adm_author_unknown') }}</div>
              <div v-if="issue.author_id" class="text-xs text-muted">{{ t('adm_author_id') }}{{ issue.author_id }}</div>
              <div v-if="issue.author_email" class="text-xs text-muted">
                {{ t('adm_author_email') }}{{ issue.author_email }} · {{ issue.show_email === 1 ? t('adm_email_public') : t('adm_email_private') }}
              </div>
              <div v-if="issue.terms_version" class="text-xs text-muted">{{ t('adm_terms_record') }}{{ issue.terms_version }} · {{ issue.terms_accepted_at }}</div>
            </td>
            <td class="px-3 py-2">{{ formatDate(issue.created_at, locale) }}</td>
            <td class="px-3 py-2">
              <div class="flex flex-wrap gap-1">
                <button type="button" class="btn btn-ghost btn-sm" @click="emit('openEdit', issue)">
                  {{ t('adm_btn_edit') }}
                </button>
                <button type="button" class="btn btn-ghost btn-sm min-h-11" @click="emit('openDeadline', issue)">
                  {{ t('adm_deadline_edit') }}
                </button>
                <button type="button" class="btn btn-ghost btn-sm" @click="emit('openBriefing', issue)">
                  {{ t('adm_btn_briefing') }}
                </button>
                <button type="button" class="btn btn-ghost btn-sm" @click="emit('openClosure', issue, $event)">
                  {{ t(issue.is_closed === 1 ? 'adm_issue_reopen' : 'adm_issue_close') }}
                </button>
                <button type="button" class="btn btn-ghost btn-sm text-red" @click="emit('deleteIssue', issue)">
                  {{ t('adm_btn_delete') }}
                </button>
              </div>
            </td>
          </tr>
          <tr v-if="filteredIssues.length === 0">
            <td colspan="8" class="px-3 py-4 text-center text-sm text-muted">
              {{ issueSearch ? t('adm_search_no_result', { keyword: issueSearch }) : '' }}
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>
