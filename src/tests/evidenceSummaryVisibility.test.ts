// 驗證私有摘要讀取權限及公開投影不洩漏摘要。
import { renderToString } from '@vue/server-renderer'
import { createSSRApp, ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { provideI18n } from '../l10n'
import IssueView from '../views/Issue.vue'
import ContributeView from '../views/Contribute.vue'
import { messages } from '../l10n/zh-TW'

// 測試限定的已登入狀態，讓環境開關實際走到志願者工具；不改應用程式的 SSR 認證規則。
vi.mock('../composables/useAuth', () => {
  return {
    useAuth: () => ({
      authState: ref('signed-in'),
      session: ref({ user: { id: 'visibility-user', name: '測試使用者', email: 'visibility@example.test', image: null }, role: 'user', banned: false, hasDuplicateDisplayName: false }),
      ensureAuthSession: async () => {},
      signOutAndReload: async () => {},
    }),
  }
})

afterEach(() => vi.unstubAllEnvs())

describe('建構中的一鍵彙整僅在 dev 掛載', () => {
  it.each([
    { dev: true, mode: 'development', visible: true },
    { dev: true, mode: 'remote', visible: true },
    { dev: false, mode: 'production', visible: false },
    { dev: false, mode: 'development', visible: false },
  ])('DEV=$dev / MODE=$mode 的登入志願者畫面', async ({ dev, mode, visible }) => {
    vi.stubEnv('DEV', dev)
    vi.stubEnv('MODE', mode)
    const app = createSSRApp(IssueView, {
      issueId: 7,
      initialStep: 'volunteer',
      initialDetail: {
        issue: {
          id: 7, title: '環境顯示驗收', description: '合成議題', status: 'collecting', polis_id: null, tags: [],
          created_at: '2026-11-11T00:00:00Z', is_closed: 0, closure_reason: null, closure_changed_at: null,
          abuse_flagged: 0, author_name: null, author_email: null,
        },
        materials: [], briefing: null, opinions: [],
      },
    })
    provideI18n(app, 'zh-TW')
    const html = await renderToString(app)
    expect(html.includes('data-testid="evidence-summary-start"')).toBe(visible)
    expect(html.includes('data-testid="evidence-summary-dialog"')).toBe(visible)
    // production 仍保留原有的手動彙整工具，不是把整段志願者 UI 一併隱藏。
    expect(html).toContain('id="briefing-consensus"')
    expect(html).toContain('id="briefing-disputes"')
    expect(html).toContain('id="briefing-positions"')
  })
})

describe('討論期限在 SSR 就可見，不等待瀏覽器失敗後才停用', () => {
  it.each([
    ['2026-12-02', true],
    ['2026-12-03', false],
    [null, false],
  ] as const)('日期 %s：志願者動作依截止狀態顯示停用與原因', async (endDate, stopped) => {
    vi.stubEnv('DEV', true)
    const today = '2026-12-03'
    const issue = createSSRApp(IssueView, {
      issueId: 7,
      initialStep: 'volunteer',
      initialDiscussionToday: today,
      initialDetail: {
        issue: {
          id: 7, title: '期限測試', description: '合成議題', status: 'published', polis_id: null, tags: [],
          created_at: '2026-12-01T00:00:00Z', is_closed: 0, closure_reason: null, closure_changed_at: null,
          abuse_flagged: 0, author_name: null, author_email: null, discussion_end_date: endDate,
        },
        materials: [1, 2].map(id => ({
          id, issue_id: 7, source_name: `來源 ${id}`, source_url: null, stance: 'neutral', content: '已發布素材',
          created_at: '2026-12-01T00:00:00Z', verified_count: 1, abuse_flagged: 0, author_name: null, author_email: null,
        })),
        briefing: null,
        opinions: [],
      },
    })
    const contribute = createSSRApp(ContributeView, { issueId: 7, issueTitle: '期限測試', initialDiscussionToday: today, initialDiscussionEndDate: endDate })
    provideI18n(issue, 'zh-TW')
    provideI18n(contribute, 'zh-TW')
    const issueHtml = await renderToString(issue)
    const submit = issueHtml.match(new RegExp(`<button\\b([^>]*)>\\s*${messages.vol_submit_narrative}\\s*</button>`))
    const material = await renderToString(contribute)
    expect(submit, 'narrative submit control should always be present').not.toBeNull()
    expect(submit?.[1].includes(' disabled')).toBe(stopped)
    expect(issueHtml.includes(`title="${messages.deadline_evidence_disabled}"`)).toBe(stopped)
    expect(material.includes(`title="${messages.deadline_material_disabled}"`)).toBe(stopped)
  })
})
