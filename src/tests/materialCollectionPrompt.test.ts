// 驗證素材蒐集工具產生的提示詞內容。
import { renderToString } from '@vue/server-renderer'
import { createSSRApp } from 'vue'
import { expect, it } from 'vite-plus/test'
import { provideI18n } from '../l10n'
import IssueView from '../views/Issue.vue'

it.each([0, 1, 3] as const)('素材庫只允許複製未隱藏議題的收集 Prompt（abuse_flagged=%i）', async abuseFlagged => {
  const app = createSSRApp(IssueView, {
    issueId: 1,
    initialStep: 'materials',
    initialDetail: {
      issue: {
        id: 1,
        title: '測試議題',
        description: '議題簡介',
        status: 'collecting',
        polis_id: null,
        created_at: '2026-11-29',
        tags: [],
        is_closed: 0,
        closure_reason: null,
        closure_changed_at: null,
        abuse_flagged: abuseFlagged,
        author_name: null,
        author_email: null,
      },
      materials: [],
      briefing: null,
      opinions: [],
    },
  })
  const { t } = provideI18n(app)
  const html = await renderToString(app)
  const copyButton = html.match(/<button\b[^>]*>[^<]*<\/button>/g)?.find(button => button.includes(t('mat_collection_copy_btn')))

  expect(copyButton).toBeDefined()
  expect(copyButton?.includes(' disabled')).toBe(abuseFlagged === 3)
})
