<script setup lang="ts">
import { computed } from 'vue'
import { Carousel, Navigation, Pagination, Slide } from 'vue3-carousel'
import UiAuthorEmailLink from '../ui/UiAuthorEmailLink.vue'
import UiAuthorName from '../ui/UiAuthorName.vue'
import { useTutorialHighlight } from '../../composables/useTutorialHighlight'
import IssueReadingMarkdown from './IssueReadingMarkdown.vue'
import type { BriefingMarkdownField } from '../../client/clipboard'
import type { AuthState } from '../../composables/useAuth'
import type { ViewerRole } from '../../composables/useViewerRole'
import type { Briefing } from '../../db/queries'
import { formatDate, useI18n } from '../../l10n'
import type { IssueStep } from '../../lib/issueNavigation'

const props = defineProps<{
  issueId: number
  briefing: Briefing | null
  descriptionMarkdown: string
  authState: AuthState
  viewerRole: ViewerRole
  lastBriefingSlideIndex: number
  issueActionsSlide: number
  discussionEnded: boolean
  materialDisabledReason?: string
  canPrintBooklet: boolean
}>()

defineEmits<{
  drag: [delta: { deltaX: number; deltaY: number }]
  navigate: [step: IssueStep]
  copyMarkdown: [field: BriefingMarkdownField]
  report: [id: number]
  openBooklet: []
}>()

const carouselIndex = defineModel<number>({ required: true })
const highlight = useTutorialHighlight()
const carouselHighlight = computed(() => {
  if (highlight('background') !== undefined) return carouselIndex.value < props.lastBriefingSlideIndex ? 'next' : 'previous'
  if (highlight('opinions') !== undefined || (highlight('library') !== undefined && carouselIndex.value < props.issueActionsSlide)) return 'next'
})
const { t, locale } = useI18n()
const carouselI18n = computed(() => ({
  ariaGallery: t('issue_carousel_aria'),
  ariaNextSlide: t('issue_carousel_next'),
  ariaPreviousSlide: t('issue_carousel_previous'),
  ariaNavigateToSlide: t('issue_carousel_goto'),
  itemXofY: t('issue_carousel_position'),
}))
</script>

<template>
  <section class="issue-carousel-section" :data-tutorial-carousel="carouselHighlight">
    <Carousel
      v-model="carouselIndex"
      class="issue-carousel"
      :class="{ 'issue-carousel-at-end': viewerRole === 'citizen' && carouselIndex === lastBriefingSlideIndex }"
      :items-to-show="1"
      :wrap-around="false"
      :prevent-excessive-dragging="true"
      :touch-drag="true"
      :mouse-drag="false"
      :i18n="carouselI18n"
      @drag="$emit('drag', $event)"
    >
      <Slide :index="0">
        <article class="issue-briefing-card card w-full">
          <div v-if="descriptionMarkdown" class="mb-4">
            <h2 class="mt-0 mb-3 font-serif text-xl">{{ t('idx_label_desc') }}</h2>
            <IssueReadingMarkdown :source="descriptionMarkdown" />
          </div>
          <template v-if="!briefing">
            <div class="alert alert-warn mb-4">{{ t('brief_no_briefing_alert') }}</div>
            <div v-if="!discussionEnded" class="empty">
              <div class="empty-icon">📝</div>
              {{ t('brief_go_volunteer') }}
            </div>
            <p v-else id="carousel-material-deadline" class="mb-0 text-muted" role="status">{{ materialDisabledReason }}</p>
            <div class="mt-4 flex gap-2">
              <button v-if="discussionEnded" type="button" class="btn btn-primary" disabled :title="materialDisabledReason" aria-describedby="carousel-material-deadline">
                {{ t('brief_submit_material') }}
              </button>
              <a v-else :href="`/contribute/${issueId}`" class="btn btn-primary">{{ t('brief_submit_material') }}</a>
              <button type="button" class="btn btn-secondary" @click="$emit('navigate', 'volunteer')">{{ t('tab_volunteer') }}</button>
            </div>
          </template>
          <template v-else-if="briefing.abuse_flagged === 2">
            <div class="alert alert-error">{{ t('flagged_confirmed') }}</div>
          </template>
          <template v-else>
            <h2 class="mt-0 mb-3 font-serif text-xl">{{ t('brief_overview') }}</h2>
            <IssueReadingMarkdown :source="briefing.narrative" />
            <p v-if="briefing.narrative" class="mt-6 flex">
              <button
                type="button"
                class="inline-flex cursor-pointer items-center gap-1 text-xs text-muted hover:text-teal"
                :aria-label="t('brief_copy_md_aria', { section: t('issue_tab_overview') })"
                @click="$emit('copyMarkdown', 'narrative')"
              >
                <svg class="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                  <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                </svg>
                {{ t('brief_copy_md') }}
              </button>
            </p>
          </template>
        </article>
      </Slide>
      <Slide :index="1">
        <article class="issue-briefing-card card w-full">
          <h2 class="mt-0 mb-3 font-serif text-xl">{{ t('brief_consensus') }}</h2>
          <IssueReadingMarkdown v-if="briefing && briefing.abuse_flagged !== 2" :source="briefing.consensus" />
          <div v-else class="empty">{{ t('brief_no_briefing_alert') }}</div>
          <p v-if="briefing && briefing.abuse_flagged !== 2 && briefing.consensus" class="mt-6 flex">
            <button
              type="button"
              class="inline-flex cursor-pointer items-center gap-1 text-xs text-muted hover:text-teal"
              :aria-label="t('brief_copy_md_aria', { section: t('issue_tab_consensus') })"
              @click="$emit('copyMarkdown', 'consensus')"
            >
              <svg class="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
              </svg>
              {{ t('brief_copy_md') }}
            </button>
          </p>
        </article>
      </Slide>
      <Slide :index="2">
        <article class="issue-briefing-card card w-full">
          <h2 class="mt-0 mb-3 font-serif text-xl">{{ t('brief_disputes') }}</h2>
          <IssueReadingMarkdown v-if="briefing && briefing.abuse_flagged !== 2" :source="briefing.disputes" />
          <div v-else class="empty">{{ t('brief_no_briefing_alert') }}</div>
          <p v-if="briefing && briefing.abuse_flagged !== 2 && briefing.disputes" class="mt-6 flex">
            <button
              type="button"
              class="inline-flex cursor-pointer items-center gap-1 text-xs text-muted hover:text-teal"
              :aria-label="t('brief_copy_md_aria', { section: t('issue_tab_disputes') })"
              @click="$emit('copyMarkdown', 'disputes')"
            >
              <svg class="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
              </svg>
              {{ t('brief_copy_md') }}
            </button>
          </p>
        </article>
      </Slide>
      <Slide :index="3">
        <article class="issue-briefing-card card w-full">
          <h2 class="mt-0 mb-3 font-serif text-xl">{{ t('brief_positions') }}</h2>
          <IssueReadingMarkdown v-if="briefing && briefing.abuse_flagged !== 2" :source="briefing.positions" />
          <div v-else class="empty">{{ t('brief_no_briefing_alert') }}</div>
          <template v-if="briefing && briefing.abuse_flagged !== 2">
            <p class="mt-6 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
              <span
                >{{ t('brief_version_prefix') }}{{ briefing.version }}，{{ t('brief_updated') }} {{ formatDate(briefing.created_at, locale) }} · {{ t('brief_author_label') }}：<UiAuthorName
                  :name="briefing.author_name"
                  :public-id="briefing.author_public_id"
              /></span>
              <UiAuthorEmailLink v-if="briefing.author_email" :email="briefing.author_email" :name="briefing.author_name" />
              <button
                v-if="briefing.positions"
                type="button"
                class="inline-flex cursor-pointer items-center gap-1 text-xs text-muted hover:text-teal"
                :aria-label="t('brief_copy_md_aria', { section: t('issue_tab_positions') })"
                @click="$emit('copyMarkdown', 'positions')"
              >
                <svg class="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                  <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                </svg>
                {{ t('brief_copy_md') }}
              </button>
              <button v-if="authState === 'signed-in' && !briefing.abuse_flagged" type="button" class="text-xs text-muted hover:text-red" @click="$emit('report', briefing.id)">
                {{ t('report_btn') }}
              </button>
            </p>
            <div v-if="briefing.abuse_flagged === 1" class="mt-2 text-sm text-amber-600">{{ t('flagged_warning') }}</div>
          </template>
        </article>
      </Slide>
      <Slide v-if="viewerRole === 'volunteer'" :index="issueActionsSlide">
        <article class="issue-briefing-card card w-full">
          <h2 class="mt-0 mb-3 font-serif text-xl">{{ t('tab_volunteer') }}</h2>
          <div class="flex flex-col gap-3">
            <button type="button" class="btn btn-primary" @click="$emit('navigate', 'comments')">{{ t('tab_opinions') }}</button>
            <button type="button" class="btn btn-secondary" :data-tutorial-highlight="carouselIndex === issueActionsSlide ? highlight('library') : undefined" @click="$emit('navigate', 'materials')">{{ t('tab_materials') }}</button>
            <button type="button" class="btn btn-secondary min-h-11 border-vt-border-strong whitespace-normal" @click="$emit('navigate', 'volunteer')">{{ t('tab_volunteer') }}</button>
            <button
              type="button"
              class="btn btn-secondary min-h-11 border-vt-border-strong whitespace-normal"
              :disabled="!canPrintBooklet"
              :title="canPrintBooklet ? undefined : t('issue_booklet_requires_briefing')"
              :aria-describedby="canPrintBooklet ? undefined : 'issue-booklet-action-hint'"
              @click="$emit('openBooklet')"
            >
              <svg class="size-5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M6 9V3h12v6M6 18H3V9h18v9h-3M6 14h12v7H6zM17 12h1" />
              </svg>
              {{ t('issue_booklet_title') }}
            </button>
            <p v-if="!canPrintBooklet" id="issue-booklet-action-hint" class="m-0 text-sm text-muted">{{ t('issue_booklet_requires_briefing') }}</p>
          </div>
        </article>
      </Slide>
      <template #addons>
        <Navigation>
          <template #prev>
            <svg class="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="m15 18-6-6 6-6" />
            </svg>
          </template>
          <template #next>
            <svg class="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="m9 18 6-6-6-6" />
            </svg>
          </template>
        </Navigation>
        <Pagination />
        <button
          v-if="viewerRole === 'citizen' && carouselIndex === lastBriefingSlideIndex"
          type="button"
          class="carousel__next issue-carousel-next"
          :aria-label="t('issue_carousel_next_comments')"
          :title="t('issue_carousel_next_comments')"
          @click="$emit('navigate', 'comments')"
        >
          <svg class="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="m9 18 6-6-6-6" />
          </svg>
        </button>
      </template>
    </Carousel>
  </section>
</template>
