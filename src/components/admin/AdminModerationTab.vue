<script setup lang="ts">
import { formatDate, useI18n } from '../../l10n'
import type { MessageKey } from '../../l10n/zh-TW'
import type { ModerationAppeal } from '../../db/queries'
import AdminModerationSnapshot from './AdminModerationSnapshot.vue'

defineProps<{
  readonly moderationAppeals: readonly ModerationAppeal[]
  readonly isSuperAdmin: boolean
}>()
const emit = defineEmits<{ resolveAppeal: [appeal: ModerationAppeal, action: 'uphold' | 'overturn'] }>()
const { t, locale } = useI18n()

const APPEAL_STATUS_LABELS: Record<string, MessageKey> = {
  pending: 'adm_mod_appeal_pending',
  upheld: 'adm_mod_appeal_upheld',
  overturned: 'adm_mod_appeal_overturned',
}
</script>

<template>
  <section>
    <h2 class="mt-0 mb-4 font-serif text-xl">{{ t('adm_mod_title') }}</h2>

    <div>
      <h3 class="mb-3 font-serif text-lg">{{ t('adm_mod_appeals_title') }}</h3>
      <div v-if="!moderationAppeals.length" class="empty">{{ t('adm_mod_empty_appeals') }}</div>
      <div v-else class="space-y-3">
        <article v-for="appeal in moderationAppeals" :key="appeal.id" class="card">
          <div class="mb-2 flex flex-wrap items-start justify-between gap-2">
            <div>
              <strong>{{ appeal.user_name || t('adm_author_unknown') }}</strong>
              <span class="ml-2 text-sm text-muted">{{ appeal.user_email }}</span>
            </div>
            <span class="text-sm" :class="appeal.status === 'pending' ? 'text-amber' : appeal.status === 'overturned' ? 'text-teal' : 'text-muted'">
              {{ t(APPEAL_STATUS_LABELS[appeal.status] ?? 'adm_mod_appeal_pending') }}
            </span>
          </div>
          <p class="mb-2 text-sm text-muted">
            {{ appeal.appeal_type === 'account_ban' ? t('adm_mod_type_account_ban') : t('adm_mod_type_rejected') }}
            · {{ formatDate(appeal.created_at, locale) }}
          </p>
          <div v-if="appeal.content_snapshot" class="mb-2">
            <strong class="text-sm">{{ t('adm_mod_th_content') }}</strong>
            <AdminModerationSnapshot :snapshot="appeal.content_snapshot" />
          </div>
          <div class="mb-2">
            <strong class="text-sm">{{ t('adm_mod_th_message') }}</strong>
            <p class="mt-1 whitespace-pre-wrap text-sm">{{ appeal.message }}</p>
          </div>
          <div v-if="appeal.status === 'pending'" class="flex flex-wrap gap-2">
            <button type="button" class="btn btn-ghost btn-sm" @click="emit('resolveAppeal', appeal, 'uphold')">
              {{ t('adm_mod_btn_uphold') }}
            </button>
            <button
              type="button"
              class="btn btn-ghost btn-sm text-teal"
              :disabled="appeal.appeal_type === 'account_ban' && !isSuperAdmin"
              :title="appeal.appeal_type === 'account_ban' && !isSuperAdmin ? t('adm_mod_need_super_admin') : undefined"
              @click="emit('resolveAppeal', appeal, 'overturn')"
            >
              {{ t('adm_mod_btn_overturn') }}
            </button>
          </div>
        </article>
      </div>
    </div>
  </section>
</template>
