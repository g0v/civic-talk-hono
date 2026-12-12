// 驗證議題頁 SSR 的資料、介面分支與隱私投影。
import { renderToString } from '@vue/server-renderer'
import { createSSRApp, ref } from 'vue'
import { describe, expect, it, vi } from 'vite-plus/test'
import * as viewerRoleState from '../composables/useViewerRole'
import { provideI18n, supportedLocales } from '../l10n'
import { messages } from '../l10n/zh-TW'
import IssueView from '../views/Issue.vue'

describe('Issue SSR', () => {
  const renderBrowseOpinion = async (summary: string, view: 'card' | 'list' = 'list') => {
    const app = createSSRApp(IssueView, {
      issueId: 1,
      initialStep: 'comments',
      initialCommentAction: 'browse',
      initialCommentView: view,
      initialDetail: {
        issue: {
          id: 1,
          title: '測試議題',
          description: '議題說明',
          status: 'published',
          polis_id: null,
          created_at: '2026-08-17 00:00:00',
          tags: [],
          is_closed: 0,
          closure_reason: null,
          closure_changed_at: null,
          abuse_flagged: 0,
          author_name: null,
          author_email: null,
        },
        materials: [],
        briefing: null,
        opinions: [
          {
            id: 1,
            issue_id: 1,
            summary,
            created_at: '2026-08-17 00:00:00',
            author_name: null,
            author_email: null,
            abuse_flagged: 0,
          },
        ],
      },
    })
    provideI18n(app, 'zh-TW')
    return renderToString(app)
  }
  it.each(['citizen', 'volunteer'] as const)('keeps Opinions current in the %s briefing navigation', async role => {
    const state = viewerRoleState.useViewerRole()
    const roleStub = vi.spyOn(viewerRoleState, 'useViewerRole').mockReturnValue({ ...state, viewerRole: ref(role) })
    let html: string
    try {
      html = await renderBrowseOpinion('測試意見')
    } finally {
      roleStub.mockRestore()
    }

    const nav = html.match(/<nav\b[^>]*class="issue-briefing-tabs"[^>]*>([\s\S]*?)<\/nav>/)?.[1] ?? ''
    const tabs = Array.from(nav.matchAll(/<button\b([^>]*)>([^<]*)<\/button>/g), ([, attributes, label]) => ({
      label: label.trim(),
      current: attributes.includes('aria-current="page"'),
    }))

    expect(tabs).toEqual([
      { label: messages.issue_tab_overview, current: false },
      { label: messages.issue_tab_consensus, current: false },
      { label: messages.issue_tab_disputes, current: false },
      { label: messages.issue_tab_positions, current: false },
      ...(role === 'volunteer' ? [{ label: messages.issue_tab_actions, current: false }] : []),
      { label: messages.issue_tab_opinions, current: true },
    ])
  })

  it('renders an issue page with i18n helpers available', async () => {
    const app = createSSRApp(IssueView, {
      issueId: 1,
      initialDetail: {
        issue: {
          id: 1,
          title: '測試議題',
          description: '議題說明',
          status: 'collecting',
          polis_id: null,
          created_at: '2026-08-17 00:00:00',
          tags: [],
          is_closed: 0,
          closure_reason: null,
          closure_changed_at: null,
          abuse_flagged: 0,
          author_name: null,
          author_email: null,
        },
        materials: [],
        briefing: null,
        opinions: [],
      },
    })
    provideI18n(app, 'zh-TW')

    const html = await renderToString(app)

    expect(html).toContain('測試議題')
    expect(html).toContain('2026')
    expect(html).toContain('你認為呢？')
    expect(html).toContain('訂閱本議題 RSS')
    expect(html).not.toContain('href="/issues/1/rss.xml"')
    expect(html).toContain('aria-label="議題說明輪播"')
    expect((html.match(/class="carousel__slide/g) ?? []).length).toBe(4)
    expect(html).not.toContain('class="tabs"')
  })

  it.each(supportedLocales.map(({ code }) => code))('renders a closed, localized embed guide for the current public issue (%s)', async locale => {
    const render = async (abuseFlag: number) => {
      const app = createSSRApp(IssueView, {
        issueId: 15,
        initialDetail: {
          issue: { id: 15, title: 'Public issue fixture', status: 'published', created_at: '2026-08-17 00:00:00', abuse_flagged: abuseFlag },
          materials: [],
          briefing: null,
          opinions: [],
        },
      })
      const { t } = provideI18n(app, locale)
      return { html: await renderToString(app), label: t('issue_embed_action'), readOnly: t('issue_embed_read_only') }
    }
    const { html, label, readOnly } = await render(0)
    expect(html).toContain(`aria-haspopup="dialog">${label}</button>`)
    const guide = html.match(/<dialog\b([^>]*aria-labelledby="issue-embed-help-title"[^>]*)>([\s\S]*?)<\/dialog>/)
    expect(guide?.[1]).not.toMatch(/\bopen\b/)
    expect(guide?.[2]).toContain(readOnly)
    expect(guide?.[2]).toContain(`&lt;iframe\n  src=&quot;/embed/issues/15?view=briefing&amp;amp;language=${locale}&amp;amp;theme=light`)
    expect((await render(3)).html).not.toContain('issue-embed-help-title')
  })

  it.each([0, 3])('only renders issue description Markdown when the issue is public (abuse flag %i)', async abuseFlag => {
    const app = createSSRApp(IssueView, {
      issueId: 1,
      initialDetail: {
        issue: {
          id: 1,
          title: '測試議題',
          description: '[參考資料](https://example.com/issue-context)\n<iframe src="/not-markdown"></iframe>\n![圖片](/not-markdown.png)\n[不安全連結](data:text/html,unsafe)',
          status: 'collecting',
          tags: [],
          created_at: '2026-08-17 00:00:00',
          abuse_flagged: abuseFlag,
        },
        materials: [],
        briefing: null,
        opinions: [],
      },
    })
    provideI18n(app, 'zh-TW')

    const html = await renderToString(app)

    if (abuseFlag === 0) {
      expect(html).toContain('<a href="https://example.com/issue-context">參考資料</a>')
      expect(html).toContain('&lt;iframe')
      expect(html).not.toContain('/not-markdown.png')
    } else {
      expect(html).not.toContain('issue-context')
      expect(html).not.toContain('/not-markdown')
    }
    expect(html).not.toContain('<iframe')
    expect(html).not.toContain('href="data:')
  })

  it('keeps the card view deterministic until viewer-aware data is ready for hydration', async () => {
    const summary = 'SSR must not pick a random opinion'
    const html = await renderBrowseOpinion(summary, 'card')
    expect(html).not.toContain(summary)
    expect(html).toContain('role="status"')
    expect(html).not.toContain('role="progressbar"')
    expect(html).not.toContain('id="opinion-1"')
  })
  it.each([0, 2])('shows the total opinion count (%i) before browsing, independent of search', async count => {
    const app = createSSRApp(IssueView, {
      issueId: 1,
      initialStep: 'comments',
      initialCommentSearch: '沒有符合的搜尋結果',
      initialDetail: {
        issue: {
          id: 1,
          title: '測試議題',
          description: '議題說明',
          status: 'published',
          polis_id: null,
          created_at: '2026-08-17 00:00:00',
          tags: [],
          is_closed: 0,
          closure_reason: null,
          closure_changed_at: null,
          abuse_flagged: 0,
          author_name: null,
          author_email: null,
        },
        materials: [],
        briefing: null,
        opinions: Array.from({ length: count }, (_, index) => ({
          id: index + 1,
          issue_id: 1,
          summary: `公民意見 ${index + 1}`,
          created_at: '2026-08-17 00:00:00',
          author_name: null,
          author_email: null,
          abuse_flagged: 0,
        })),
      },
    })
    provideI18n(app, 'zh-TW')

    const html = await renderToString(app)
    const browseButton = html.match(/<button\b[^>]*class="[^"]*\bbtn-jade-green\b[^"]*"[^>]*>([\s\S]*?)<\/button>/)?.[1]
    const displayedCount = browseButton?.match(/\((\d+)\)/)?.[1]
    expect(displayedCount).toBe(String(count))
  })
  it('shows OPINION.md actions before login while keeping the opinion form gated', async () => {
    const app = createSSRApp(IssueView, {
      issueId: 1,
      initialStep: 'comments',
      initialCommentAction: 'ai_help',
      initialDetail: {
        issue: {
          id: 1,
          title: '測試議題',
          description: '議題說明',
          status: 'published',
          polis_id: null,
          created_at: '2026-08-17 00:00:00',
          tags: [],
          is_closed: 0,
          closure_reason: null,
          closure_changed_at: null,
          abuse_flagged: 0,
          author_name: null,
          author_email: null,
        },
        materials: [],
        briefing: null,
        opinions: [],
      },
    })
    provideI18n(app, 'zh-TW')

    const html = await renderToString(app)

    expect(html).toContain('複製 OPINION.md 到剪貼簿')
    expect(html).toContain('下載 OPINION.md')
    expect(html).not.toContain('id="opinion-content"')
  })
  it('renders opted-in author emails as mailto links only (#60)', async () => {
    const app = createSSRApp(IssueView, {
      issueId: 1,
      initialCommentAction: 'browse',
      initialCommentView: 'list',
      initialDetail: {
        issue: {
          id: 1,
          title: '測試議題',
          description: '議題說明',
          status: 'published',
          polis_id: null,
          created_at: '2026-08-17 00:00:00',
          tags: [],
          is_closed: 0,
          closure_reason: null,
          closure_changed_at: null,
          abuse_flagged: 0,
          author_name: '議題建立者',
          author_email: 'issue@example.com',
        },
        materials: [
          {
            id: 1,
            issue_id: 1,
            source_name: '測試來源',
            source_url: 'https://example.com',
            content: '這是 **測試素材**',
            stance: 'neutral',
            verified_count: 0,
            created_at: '2026-08-17 00:00:00',
            author_name: '素材投稿者',
            author_email: 'material@example.com',
            abuse_flagged: 0,
          },
        ],
        briefing: {
          id: 1,
          issue_id: 1,
          consensus: '共識',
          disputes: '爭點',
          positions: '立場',
          narrative: '說明',
          opinion_prompt: '',
          version: 1,
          created_at: '2026-08-17 00:00:00',
          author_name: '志願者',
          author_email: 'briefing@example.com',
          abuse_flagged: 0,
        },
        opinions: [
          {
            id: 1,
            issue_id: 1,
            summary: '這是 **測試意見**',
            created_at: '2026-08-17 00:00:00',
            author_name: '意見投稿者',
            author_email: 'opinion@example.com',
            abuse_flagged: 0,
          },
        ],
      },
    })
    provideI18n(app, 'zh-TW')

    const html = await renderToString(app)
    expect(html).toContain('<strong>測試素材</strong>')
    expect(html).toContain('<strong>測試意見</strong>')
    const addresses = ['issue@example.com', 'material@example.com', 'briefing@example.com', 'opinion@example.com']

    for (const address of addresses) {
      expect(html).toContain(`mailto:${address}`)
      // 明碼只能存在於 href，不得成為頁面可見文字
      expect(html.replaceAll(`mailto:${address}`, '')).not.toContain(address)
    }

    // 巢狀 <a> 會被瀏覽器拆開而造成 hydration mismatch（註解先去掉，避免誤判）
    const anchors = html.replace(/<!--[\s\S]*?-->/g, '').match(/<a\b|<\/a>/g) ?? []
    let depth = 0
    for (const token of anchors) {
      depth += token === '</a>' ? -1 : 1
      expect(depth).toBeLessThanOrEqual(1)
    }
    expect(depth).toBe(0)
  })

  it('collapses long browse opinions to a 50-code-point preview in SSR', async () => {
    const prefix = '前'.repeat(50)
    const suffix = '後段完整原文不應出現'
    const html = await renderBrowseOpinion(`${prefix}${suffix}`)

    expect(html).toContain(`${prefix}…`)
    expect(html).not.toContain(suffix)
    expect(html).toContain('aria-expanded="false"')
    // SSR keeps long opinions collapsed, so the vote controls are not rendered.
    expect(html).not.toContain('mt-4 border-t border-border pt-3')
  })

  it('renders short browse opinions in full without folding controls', async () => {
    const summary = '短意見完整內容'
    const html = await renderBrowseOpinion(summary)

    expect(html).toContain(`<p>${summary}</p>`)
    expect(html).not.toContain('展開全文')
    expect(html).not.toContain('收合全文')
    // The short opinion is directly rendered and remains vote-eligible.
    expect(html).toContain('mt-4 border-t border-border pt-3')
  })

  it('collapses materials longer than 1000 characters into a character count (#65)', async () => {
    const longContent = '報'.repeat(6000)
    const app = createSSRApp(IssueView, {
      issueId: 1,
      initialDetail: {
        issue: {
          id: 1,
          title: '測試議題',
          description: '議題說明',
          status: 'collecting',
          polis_id: null,
          created_at: '2026-08-17 00:00:00',
          tags: [],
          is_closed: 0,
          closure_reason: null,
          closure_changed_at: null,
          abuse_flagged: 0,
          author_name: null,
          author_email: null,
        },
        materials: [
          {
            id: 7,
            issue_id: 1,
            source_name: '長篇來源',
            source_url: 'https://example.com/long',
            content: longContent,
            stance: 'neutral',
            verified_count: 0,
            created_at: '2026-08-17 00:00:00',
            author_name: null,
            author_email: null,
            abuse_flagged: 0,
          },
          {
            id: 8,
            issue_id: 1,
            source_name: '短篇來源',
            source_url: null,
            content: '短素材內容',
            stance: 'neutral',
            verified_count: 0,
            created_at: '2026-08-17 00:00:00',
            author_name: null,
            author_email: null,
            abuse_flagged: 0,
          },
        ],
        briefing: null,
        opinions: [],
      },
    })
    provideI18n(app, 'zh-TW')

    const html = await renderToString(app)

    expect(html).toContain('全文共 6000 字')
    expect(html).toContain('展開全文')
    // 折疊時不輸出任何原文片段（不截短，符合 CC BY-NC-ND 的禁止改作）
    expect(html).not.toContain('報報報')
    // 短素材照舊直接顯示
    expect(html).toContain('短素材內容')
  })

  it.each(['comments', 'materials', 'volunteer'] as const)('preserves issue heading controls and step-specific status on the %s step', async step => {
    const title = '跨分頁保留的議題標題'
    const app = createSSRApp(IssueView, {
      issueId: 1,
      initialStep: step,
      initialDetail: {
        issue: {
          id: 1,
          title,
          description: '議題說明',
          status: 'published',
          polis_id: null,
          created_at: '2026-08-17 00:00:00',
          tags: [],
          is_closed: 0,
          closure_reason: null,
          closure_changed_at: null,
          abuse_flagged: 0,
          author_name: null,
          author_email: null,
        },
        materials: [],
        briefing: null,
        opinions: [],
      },
    })
    provideI18n(app, 'zh-TW')

    const html = await renderToString(app)
    const headingText = html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/)?.[1].trim()
    const buttonLabels = [...html.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/g)].map(match => match[1].trim())

    expect(headingText).toBe(title)
    expect(buttonLabels).toContain(messages.issue_rss_subscribe)
    // 驗證分頁的狀態顯示規則，不固定翻譯文案或 CSS 實作。
    expect(html.includes(messages.status_published)).toBe(step !== 'comments')
  })
})
