<script setup lang="ts">
import { computed, ref } from 'vue'
import { formatDate, useI18n } from '../../l10n'
import type { MessageKey } from '../../l10n/zh-TW'
import type { AbuseReport } from '../../db/queries'
import AdminModerationSnapshot from './AdminModerationSnapshot.vue'

type LiveUserDetails = {
  readonly name: string | null
  readonly email: string
  readonly banned: boolean
  readonly banReason: string | null
}

const props = defineProps<{
  readonly abuseReports: readonly AbuseReport[]
  readonly liveUserCache: Readonly<Partial<Record<string, LiveUserDetails | 'loading' | 'not_found'>>>
  readonly isSuperAdmin: boolean
  readonly currentUserId: string | undefined
}>()
const emit = defineEmits<{
  fetchLiveUser: [userId: string]
  resolveReport: [report: AbuseReport, action: 'false_report' | 'confirmed_abuse' | 'confirmed_broken', banUser?: boolean]
}>()
const { t, locale } = useI18n()
const reportSearch = ref('')

const ABUSE_REASON_LABELS: Record<string, MessageKey> = {
  spam: 'report_reason_spam',
  hate_speech: 'report_reason_hate_speech',
  defamation: 'report_reason_defamation',
  misinformation: 'report_reason_misinformation',
  other: 'report_reason_other',
  broken_link: 'report_reason_broken_link',
}
const REVIEW_STATUS_LABELS: Record<string, MessageKey> = {
  pending: 'adm_rpt_status_pending',
  resolved_false: 'adm_rpt_status_resolved_false',
  resolved_abuse: 'adm_rpt_status_resolved_abuse',
  resolved_broken: 'adm_rpt_status_resolved_broken',
}
const MODERATION_POLICY_LABELS: Record<string, MessageKey> = {
  spam: 'adm_mod_policy_spam',
  sexual_content: 'adm_mod_policy_sexual_content',
  hate_speech: 'adm_mod_policy_hate_speech',
  defamation: 'adm_mod_policy_defamation',
  misinformation: 'adm_mod_policy_misinformation',
  illegal: 'adm_mod_policy_illegal',
}

const filteredReports = computed(() => {
  if (!reportSearch.value.trim()) return props.abuseReports
  const q = reportSearch.value.toLowerCase()
  return props.abuseReports.filter(
    r =>
      (r.reporter_name?.toLowerCase().includes(q) ?? false) ||
      r.reporter_email.toLowerCase().includes(q) ||
      r.reason.toLowerCase().includes(q) ||
      t(ABUSE_REASON_LABELS[r.reason] ?? 'report_reason_other')
        .toLowerCase()
        .includes(q) ||
      (r.description?.toLowerCase().includes(q) ?? false)
  )
})

/** 從快取中取回已確認的 LiveUserDetails；若仍在 loading / not_found / 未查詢，回 null。 */
function liveUser(userId: string): LiveUserDetails | null {
  const v = props.liveUserCache[userId]
  return v && typeof v === 'object' ? v : null
}
</script>

<template>
  <section>
    <h2 class="mt-0 mb-4 font-serif text-xl">{{ t('adm_rpt_title') }}</h2>
    <div class="mb-3">
      <input
        v-model="reportSearch"
        type="search"
        class="w-full max-w-sm rounded border border-border px-3 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-red"
        :placeholder="t('adm_search_ph')"
      />
    </div>
    <div v-if="!abuseReports.length" class="empty">
      <div class="empty-icon">✅</div>
      {{ t('adm_rpt_empty') }}
    </div>
    <div v-else class="overflow-x-auto rounded-lg border border-border">
      <table class="admin-report-table w-full border-collapse text-sm">
        <thead class="bg-gray-100 dark:bg-gray-800">
          <tr>
            <th class="w-1/12 px-3 py-2 text-left">{{ t('adm_rpt_th_id') }}</th>
            <th class="w-1/6 px-3 py-2 text-left">{{ t('adm_rpt_th_reporter') }}</th>
            <th class="w-1/12 px-3 py-2 text-left">{{ t('adm_rpt_th_target') }}</th>
            <th class="w-1/12 px-3 py-2 text-left">{{ t('adm_rpt_th_reason') }}</th>
            <th class="w-1/4 px-3 py-2 text-left">{{ t('adm_rpt_th_desc') }}</th>
            <th class="w-1/12 px-3 py-2 text-left">{{ t('adm_rpt_th_status') }}</th>
            <th class="w-1/12 px-3 py-2 text-left">{{ t('adm_rpt_th_created') }}</th>
            <th class="w-1/6 px-3 py-2 text-left">{{ t('adm_th_actions') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in filteredReports" :key="r.id" class="border-t border-border">
            <td class="px-3 py-2" :data-label="t('adm_rpt_th_id')">{{ r.id }}</td>
            <td class="px-3 py-2" :data-label="t('adm_rpt_th_reporter')">
              <div>{{ r.reporter_name || t('adm_author_unknown') }}</div>
              <div class="text-xs text-muted">{{ r.reporter_email }}</div>
              <!-- 現值查詢（snapshot 之外） -->
              <div class="mt-1">
                <button v-if="!liveUserCache[r.reporter_id]" type="button" class="text-xs text-muted hover:underline" @click="emit('fetchLiveUser', r.reporter_id)">
                  {{ t('adm_live_user_btn') }}
                </button>
                <span v-else-if="liveUserCache[r.reporter_id] === 'loading'" class="text-xs text-muted">{{ t('loading') }}</span>
                <div v-else-if="liveUserCache[r.reporter_id] === 'not_found'" class="text-xs text-muted">{{ t('adm_live_user_not_found') }}</div>
                <div v-else class="text-xs text-muted border-t border-border mt-1 pt-1">
                  <div>{{ t('adm_live_user_label') }}{{ liveUser(r.reporter_id)?.name || t('author_system') }}</div>
                  <div>{{ liveUser(r.reporter_id)?.email }}</div>
                  <div v-if="liveUser(r.reporter_id)?.banned" class="text-red">{{ t('adm_live_user_banned') }}{{ liveUser(r.reporter_id)?.banReason }}</div>
                </div>
              </div>
            </td>
            <td class="px-3 py-2" :data-label="t('adm_rpt_th_target')">
              <template v-if="r.target_issue_id">
                <a v-if="r.material_id" :href="`/issues/${r.target_issue_id}/source/${r.material_id}`" class="underline" target="_blank" rel="noopener"
                  >{{ t('adm_rpt_target_material') }}{{ r.material_id }}</a
                >
                <a v-else-if="r.opinion_id" :href="`/issues/${r.target_issue_id}/comment/${r.opinion_id}`" class="underline" target="_blank" rel="noopener"
                  >{{ t('adm_rpt_target_opinion') }}{{ r.opinion_id }}</a
                >
                <a v-else-if="r.briefing_id" :href="`/issues/${r.target_issue_id}`" class="underline" target="_blank" rel="noopener"
                  >{{ t('adm_rpt_target_briefing') }}{{ r.briefing_id }}{{ t('adm_rpt_target_issue_suffix', { id: r.target_issue_id }) }}</a
                >
              </template>
              <span v-else class="text-muted text-xs">{{ t('adm_rpt_target_deleted') }}</span>
              <!-- 被回報者現值查詢（有 target_author_id 時才顯示） -->
              <div v-if="r.target_author_id" class="mt-1">
                <button v-if="!liveUserCache[r.target_author_id]" type="button" class="text-xs text-muted hover:underline" @click="emit('fetchLiveUser', r.target_author_id)">
                  {{ t('adm_live_user_btn') }}
                </button>
                <span v-else-if="liveUserCache[r.target_author_id] === 'loading'" class="text-xs text-muted">{{ t('loading') }}</span>
                <div v-else-if="liveUserCache[r.target_author_id] === 'not_found'" class="text-xs text-muted">{{ t('adm_live_user_not_found') }}</div>
                <div v-else class="text-xs text-muted border-t border-border mt-1 pt-1">
                  <div>{{ t('adm_live_user_label') }}{{ liveUser(r.target_author_id)?.name || t('author_system') }}</div>
                  <div>{{ liveUser(r.target_author_id)?.email }}</div>
                  <div v-if="liveUser(r.target_author_id)?.banned" class="text-red">{{ t('adm_live_user_banned') }}{{ liveUser(r.target_author_id)?.banReason }}</div>
                </div>
              </div>
            </td>
            <td class="px-3 py-2" :data-label="t('adm_rpt_th_reason')">
              <div>{{ t(ABUSE_REASON_LABELS[r.reason] ?? 'report_reason_other') }}</div>
              <div v-if="r.source === 'ai'" class="mt-1 text-xs text-red">{{ t('adm_rpt_source_ai') }} · {{ t(MODERATION_POLICY_LABELS[r.policy_code ?? ''] ?? 'report_reason_other') }}</div>
            </td>
            <td class="px-3 py-2 max-w-xs" :data-label="t('adm_rpt_th_desc')">
              <span v-if="r.description" class="whitespace-pre-wrap text-xs">{{ r.description }}</span>
              <span v-else class="text-muted">—</span>
              <div v-if="r.source === 'ai' && r.content_snapshot" class="mt-2">
                <strong class="text-xs">{{ t('adm_rpt_snapshot') }}</strong>
                <AdminModerationSnapshot :snapshot="r.content_snapshot" />
              </div>
            </td>
            <td class="px-3 py-2" :data-label="t('adm_rpt_th_status')">
              <span :class="r.review_status === 'pending' ? 'text-amber' : r.review_status === 'resolved_abuse' ? 'text-red' : r.review_status === 'resolved_broken' ? 'text-amber-600' : 'text-muted'">
                {{ t(REVIEW_STATUS_LABELS[r.review_status] ?? 'adm_rpt_status_pending') }}
              </span>
            </td>
            <td class="px-3 py-2 text-xs text-muted" :data-label="t('adm_rpt_th_created')">{{ formatDate(r.created_at, locale) }}</td>
            <td class="px-3 py-2" :data-label="t('adm_th_actions')">
              <template v-if="r.review_status === 'pending'">
                <div class="flex flex-col gap-1">
                  <!-- 誤報（broken_link 不 ban，其餘停權回報者 → super-admin only） -->
                  <button
                    @click="emit('resolveReport', r, 'false_report', r.source !== 'ai' && r.reason !== 'broken_link')"
                    class="btn btn-ghost btn-sm text-amber-700"
                    :disabled="(r.source !== 'ai' && r.reason !== 'broken_link' && !isSuperAdmin) || (r.source !== 'ai' && r.reporter_id === currentUserId)"
                    :title="
                      r.source !== 'ai' && r.reason !== 'broken_link' && !isSuperAdmin
                        ? t('adm_rpt_need_super_admin')
                        : r.source !== 'ai' && r.reporter_id === currentUserId
                          ? t('adm_rpt_cannot_ban_self')
                          : undefined
                    "
                  >
                    {{ r.source === 'ai' || r.reason === 'broken_link' ? t('adm_rpt_btn_false_no_ban') : t('adm_rpt_btn_false') }}
                  </button>
                  <!-- 確認失效（藏住素材，不停權）→ 所有 admin 都可以；僅 broken_link 顯示 -->
                  <button v-if="r.reason === 'broken_link'" type="button" class="btn btn-ghost btn-sm text-amber-600" @click="emit('resolveReport', r, 'confirmed_broken')">
                    {{ t('adm_rpt_btn_broken') }}
                  </button>
                  <!-- 確認濫用（停權張貼者）→ super-admin only；非 broken_link 才顯示 -->
                  <button
                    v-else
                    type="button"
                    class="btn btn-ghost btn-sm text-red"
                    :disabled="!isSuperAdmin || r.target_author_id === currentUserId"
                    :title="!isSuperAdmin ? t('adm_rpt_need_super_admin') : r.target_author_id === currentUserId ? t('adm_rpt_cannot_ban_self') : undefined"
                    @click="emit('resolveReport', r, 'confirmed_abuse')"
                  >
                    {{ t('adm_rpt_btn_abuse') }}
                  </button>
                  <!-- 不停權裁判只更新內容與回報，所有 admin 皆可使用。 -->
                  <button v-if="r.source !== 'ai' && r.reason !== 'broken_link'" type="button" class="btn btn-ghost btn-sm text-amber-700" @click="emit('resolveReport', r, 'false_report', false)">
                    {{ t('adm_rpt_btn_false_no_ban') }}
                  </button>
                  <button v-if="r.reason !== 'broken_link'" type="button" class="btn btn-ghost btn-sm text-red" @click="emit('resolveReport', r, 'confirmed_abuse', false)">
                    {{ t('adm_rpt_btn_abuse_no_ban') }}
                  </button>
                  <span v-if="!r.target_author_id && r.review_status === 'pending' && r.reason !== 'broken_link'" class="text-xs text-muted">{{ t('adm_rpt_no_author') }}</span>
                </div>
              </template>
              <span v-else class="text-xs text-muted">—</span>
            </td>
          </tr>
          <tr v-if="filteredReports.length === 0">
            <td colspan="8" class="px-3 py-4 text-center text-sm text-muted">
              {{ reportSearch ? t('adm_search_no_result', { keyword: reportSearch }) : t('adm_rpt_empty') }}
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>
