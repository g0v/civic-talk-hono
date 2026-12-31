<script setup lang="ts">
// 單頁版型：四節連續閱讀，意見欄固定在右側；手機改為底部可展開的面板。
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import IssueOnePagePoints from './IssueOnePagePoints.vue'
import IssueOnePageText from './IssueOnePageText.vue'
import IssueReadingMarkdown from './IssueReadingMarkdown.vue'
import { onePageSample } from './issueOnePageSample'
import { useI18n } from '../../l10n'
import { toOnePageContent } from '../../lib/issueOnePage'

const props = defineProps<{ issueId: number; section: number }>()
const emit = defineEmits<{ sectionChange: [index: number] }>()

const { t } = useI18n()
const content = toOnePageContent(onePageSample)
const labels = computed(() => [t('issue_tab_overview'), t('issue_tab_consensus'), t('issue_tab_disputes'), t('issue_tab_positions')])
const lists = computed(() => [
  { id: 'one-page-1', title: t('one_page_consensus'), ...content.consensus },
  { id: 'one-page-2', title: t('one_page_disputes'), ...content.disputes },
])

// 只列彙整本身引用的素材；議題後來新增的素材不是這份整理的依據。
const basedOn = [...new Map(content.positions.items.flatMap(position => position.sources).map(source => [source.material_id, source])).values()]

const active = ref(Math.min(props.section, 3))
const sheetOpen = ref(false)
// 本元件非同步載入，hydration 時登入狀態可能已改變；意見欄等掛載後再畫，避免與 SSR 不一致。
const mounted = ref(false)
// 讀概覽時先不邀請表態；進入共識之後才出現意見欄。手機面板已展開時不強制收起。
const opinionsHidden = computed(() => active.value === 0 && !sheetOpen.value)
watch(active, index => emit('sectionChange', index))
const root = ref<HTMLElement | null>(null)
let observer: IntersectionObserver | null = null

onMounted(async () => {
  mounted.value = true
  await nextTick()
  const sections = [...(root.value?.querySelectorAll<HTMLElement>('[data-section]') ?? [])]
  // 沿用既有 ?tab= 網址：直接捲到對應小節。
  if (active.value > 0) sections[active.value]?.scrollIntoView({ behavior: 'instant' })
  observer = new IntersectionObserver(
    entries => {
      for (const entry of entries) if (entry.isIntersecting) active.value = Number((entry.target as HTMLElement).dataset.section)
    },
    { rootMargin: '-30% 0px -65% 0px' }
  )
  for (const section of sections) observer.observe(section)
})
onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <div ref="root" class="one-page">
    <nav class="one-page-nav" :aria-label="t('issue_tabs_aria')">
      <a v-for="(label, index) in labels" :key="label" :href="`#one-page-${index}`" :aria-current="active === index ? 'true' : undefined">{{ label }}</a>
    </nav>

    <div class="one-page-main">
      <section id="one-page-0" data-section="0" class="one-page-section">
        <p class="one-page-label">{{ labels[0] }}</p>
        <h2>{{ content.introTitle }}</h2>
        <div class="one-page-lead"><IssueReadingMarkdown :source="content.introLead" /></div>
        <div v-for="part in content.introParts" :key="part.title" class="one-page-item">
          <h3>{{ part.title }}</h3>
          <IssueReadingMarkdown :source="part.body" />
        </div>
        <div v-if="basedOn.length" class="one-page-basis" :class="{ 'one-page-basis-hidden': active > 0 }">
          <section :aria-label="t('one_page_based_on')">
            <p class="one-page-basis-title">{{ t('one_page_based_on') }}</p>
            <p>{{ basedOn.length }} {{ t('issue_materials_unit') }}</p>
            <ul>
              <li v-for="source in basedOn" :key="source.material_id">
                <a :href="`/issues/${issueId}/source/${source.material_id}`">{{ source.Title }}</a>
              </li>
            </ul>
            <p>{{ t('one_page_ai_note') }}</p>
          </section>
        </div>
      </section>

      <section v-for="(list, index) in lists" :id="list.id" :key="list.id" :data-section="index + 1" class="one-page-section">
        <p class="one-page-label">{{ labels[index + 1] }}</p>
        <h2>{{ list.title }}</h2>
        <p class="one-page-lead"><IssueOnePageText :text="list.overview" /></p>
        <div v-for="item in list.items" :key="item.title" class="one-page-item">
          <h3><IssueOnePageText :text="item.title" /></h3>
          <IssueOnePagePoints :points="item.points" />
        </div>
      </section>

      <section id="one-page-3" data-section="3" class="one-page-section">
        <p class="one-page-label">{{ labels[3] }}</p>
        <h2>{{ t('one_page_positions') }}</h2>
        <p class="one-page-lead"><IssueOnePageText :text="content.positions.overview" /></p>
        <div v-for="position in content.positions.items" :key="position.name" class="one-page-item">
          <h3><IssueOnePageText :text="position.name" /></h3>
          <div v-if="position.concern" class="one-page-concern">
            <p class="one-page-role">{{ t('one_page_concern') }}</p>
            <p class="one-page-concern-text"><IssueOnePageText :text="position.concern" /></p>
          </div>
          <template v-if="position.arguments.length">
            <p class="one-page-role one-page-arguments-label">{{ t('one_page_arguments') }}</p>
            <ul class="one-page-arguments">
              <li v-for="(argument, index) in position.arguments" :key="index">
                <!-- 模型有時把立場名稱原樣當成論點標題，重複時不再顯示一次。 -->
                <h4 v-if="argument.title !== position.name"><IssueOnePageText :text="argument.title" /></h4>
                <IssueOnePagePoints :points="argument.points" />
              </li>
            </ul>
          </template>
          <p class="one-page-sources">
            <span>{{ t('one_page_sources') }}</span>
            <a v-for="source in position.sources" :key="source.material_id" :href="source.href" target="_blank" rel="noopener noreferrer">{{ source.Title }}</a>
          </p>
        </div>
      </section>

      <p class="one-page-note">{{ t('one_page_ai_note') }}</p>
    </div>

    <aside class="one-page-opinions" :class="{ 'one-page-opinions-open': sheetOpen, 'one-page-opinions-hidden': opinionsHidden }" :aria-label="t('op_start_title')">
      <button type="button" class="one-page-sheet-toggle" :aria-expanded="sheetOpen" aria-controls="one-page-opinions-body" @click="sheetOpen = !sheetOpen">
        {{ t('op_start_title') }}
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 15 6-6 6 6" /></svg>
      </button>
      <div id="one-page-opinions-body" class="one-page-opinions-body">
        <slot v-if="mounted" />
      </div>
    </aside>
  </div>
</template>
