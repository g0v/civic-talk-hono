<script setup lang="ts">
import UiAuthorEmailLink from '../ui/UiAuthorEmailLink.vue'
import UiAuthorName from '../ui/UiAuthorName.vue'
import IssueLongTextContent from './IssueLongTextContent.vue'
import type { AuthState } from '../../composables/useAuth'
import { useTutorialHighlight } from '../../composables/useTutorialHighlight'
import type { Issue, Material } from '../../db/queries'
import { formatDate, useI18n } from '../../l10n'

defineProps<{
  visible: boolean
  issueId: number
  issue: Pick<Issue, 'title' | 'abuse_flagged'>
  materials: readonly Material[]
  expandedFlagged: ReadonlySet<string>
  authState: AuthState
  discussionEnded: boolean
  materialDisabledReason?: string
}>()

defineEmits<{
  copyCollectionPrompt: []
  toggleFlagged: [id: number]
  reportBrokenLink: [id: number]
  report: [id: number]
}>()

const { t, locale } = useI18n()
const highlight = useTutorialHighlight()

function stanceLabel(s: string) {
  if (s === 'pro') return t('stance_pro')
  if (s === 'con') return t('stance_con')
  if (s === 'neutral') return t('stance_neutral')
  return t('stance_unknown')
}

function stanceClass(s: string) {
  if (s === 'pro') return 'stance-pro'
  if (s === 'con') return 'stance-con'
  if (s === 'neutral') return 'stance-neutral'
  return 'text-muted'
}
</script>

<template>
  <section v-show="visible">
    <div class="mb-2 flex flex-wrap items-center justify-between gap-3">
      <h2 class="m-0 font-serif text-xl">{{ t('mat_title') }}</h2>
      <div class="ml-auto flex gap-2">
        <button type="button" class="btn btn-wheat-yellow btn-sm min-h-11 whitespace-normal text-vt-black" :disabled="!issue.title || issue.abuse_flagged >= 2" @click="$emit('copyCollectionPrompt')">
          {{ t('mat_collection_copy_btn') }}
        </button>
        <button v-if="discussionEnded" type="button" class="btn btn-primary btn-sm min-h-11 whitespace-normal" disabled :title="materialDisabledReason" aria-describedby="materials-deadline">
          {{ t('mat_submit_btn') }}
        </button>
        <a v-else :href="`/contribute/${issueId}`" class="btn btn-primary btn-sm min-h-11 whitespace-normal" :data-tutorial-highlight="highlight('contribute')">{{ t('mat_submit_btn') }}</a>
      </div>
    </div>
    <p v-if="discussionEnded" id="materials-deadline" class="alert alert-warn mb-4" role="status">{{ materialDisabledReason }}</p>
    <div v-else class="alert alert-info mb-4">{{ t('mat_alert') }}</div>
    <div v-if="!materials.length" class="empty">
      <div class="empty-icon">📭</div>
      {{ t('mat_empty') }}
    </div>
    <div v-for="m in materials" :key="m.id" class="card mb-4">
      <!-- 已確認違規（2）：完全隱藏，無展開選項 -->
      <p v-if="m.abuse_flagged === 2" class="m-0 py-1 text-sm text-red">{{ t('flagged_confirmed') }}</p>
      <!-- AI 審查違規（3）：只顯示不可展開的佔位，不洩漏內容 -->
      <p v-else-if="m.abuse_flagged === 3" class="m-0 py-1 text-sm text-muted">{{ t('moderation_hidden_placeholder') }}</p>
      <!-- 待審核（1）：折疊 + 可展開 -->
      <div v-else-if="m.abuse_flagged === 1 && !expandedFlagged.has(`material-${m.id}`)" class="mb-2">
        <div class="alert alert-warn mb-2 flex items-center justify-between gap-2 py-2">
          <span class="text-sm">{{ t('flagged_warning') }}</span>
          <button type="button" class="btn btn-ghost btn-sm shrink-0" @click="$emit('toggleFlagged', m.id)">
            {{ t('flagged_expand_btn') }}
          </button>
        </div>
      </div>
      <!-- 正常或待審核已展開：顯示內容 -->
      <template v-if="m.abuse_flagged !== 2 && m.abuse_flagged !== 3 && (!m.abuse_flagged || expandedFlagged.has(`material-${m.id}`))">
        <div v-if="m.abuse_flagged === 1" class="mb-2 flex items-center justify-between gap-2">
          <span class="text-xs text-amber-600">{{ t('flagged_warning') }}</span>
          <button type="button" class="btn btn-ghost btn-sm shrink-0 text-xs" @click="$emit('toggleFlagged', m.id)">
            {{ t('flagged_collapse_btn') }}
          </button>
        </div>
        <div class="mb-2 flex flex-wrap items-center gap-3">
          <span class="font-medium">{{ m.source_name || t('mat_source_unknown') }}</span>
          <span class="text-sm" :class="stanceClass(m.stance)">{{ stanceLabel(m.stance) }}</span>
          <a v-if="m.source_url" :href="m.source_url" target="_blank" rel="noopener noreferrer" class="text-sm">{{ t('mat_link') }}</a>
        </div>
        <IssueLongTextContent :text="m.content ?? ''" :content-id="`material-content-${m.id}`" content-class="markdown-content mobile-readable" render-markdown />
      </template>
      <!-- metadata（已確認或 AI 審查違規時不顯示） -->
      <p v-if="m.abuse_flagged !== 2 && m.abuse_flagged !== 3" class="mt-2 mb-0 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
        <span>{{ formatDate(m.created_at, locale) }} · {{ m.verified_count }} {{ t('mat_contributor') }}</span>
        <span>
          {{ t('mat_author_label') }}：<UiAuthorName :name="m.author_name" :public-id="m.author_public_id" />
          <template v-if="m.author_email">
            <UiAuthorEmailLink :email="m.author_email" :name="m.author_name" />
          </template>
        </span>
        <a :href="`/issues/${issueId}/source/${m.id}`" class="text-xs text-muted hover:underline"> 🔗 {{ t('card_permalink') }} </a>
        <button v-if="authState === 'signed-in' && m.source_url && !m.abuse_flagged" type="button" class="text-xs text-muted hover:text-amber-600" @click="$emit('reportBrokenLink', m.id)">
          {{ t('report_broken_btn') }}
        </button>
        <button v-if="authState === 'signed-in' && !m.abuse_flagged" type="button" class="ml-auto text-xs text-muted hover:text-red" @click="$emit('report', m.id)">
          {{ t('report_btn') }}
        </button>
      </p>
    </div>
  </section>
</template>
