// 組合 Worker 的頁面、API、中介層與靜態資源入口。
import { Hono } from 'hono'
import { registerApiRoutes } from './api/routes'
import { registerAuthRoutes } from './api/auth'
import { getContributorHistory, registerContributorRoutes } from './api/contributors'
import { apiCsrf } from './api/csrf'
import type { AppBindings } from './api/types'
import { hasEvidenceBindings, withEvidenceSource } from './ai/env'
import type { EvidenceBindings } from './ai/env'
import { evidenceEndpoints } from './ai/endpoints'
import { registerEvidenceRoutes } from './ai/routes'
import { opinionSynthesisEnabled, registerOpinionSynthesisRoute } from './opinions/synthesis'
import { listIssues, listTutorialIssueIds, getIssue, getIssueDetail, getMaterialWithIssue, getOpinionWithIssue } from './db/queries'
import { handleIssueRss, handleRss } from './rss'
import { taipeiDate } from './lib/discussionDeadline'
import { renderPage } from './ssr/render'
import {
  headForAbout,
  headForAdmin,
  headForAppeals,
  headForContribute,
  headForContributor,
  headForFaq,
  headForFaqIllustrated,
  headForHome,
  headForIssue,
  headForMaterial,
  headForNotFound,
  headForOpinion,
  headForPrivacy,
  headForProfile,
  headForTerms,
} from './ssr/heads'
import HomeView from './views/Home.vue'
import AboutView from './views/About.vue'
import FaqView from './views/Faq.vue'
import FaqIllustratedView from './views/FaqIllustrated.vue'
import IssueView from './views/Issue.vue'
import ContributeView from './views/Contribute.vue'
import AdminView from './views/Admin.vue'
import MaterialDetailView from './views/MaterialDetail.vue'
import OpinionDetailView from './views/OpinionDetail.vue'
import NotFoundView from './views/NotFound.vue'
import PrivacyView from './views/Privacy.vue'
import TermsView from './views/Terms.vue'
import ProfileView from './views/Profile.vue'
import ContributorView from './views/Contributor.vue'
import AppealsView from './views/Appeals.vue'
import { readHomeLifecycleTab } from './lib/homeLifecycle'
import { readHomeIssuePreviewId } from './lib/homeIssuePreview'
import { readHomeSearchQuery } from './lib/homeSearch'
import { parseIssueBriefingSlide, parseIssueCommentAction, parseIssueCommentView, parseIssueStep } from './lib/issueNavigation'
import { parseContributorNavigation } from './lib/contributorNavigation'
import { protectDocumentFraming } from './embed/headers'
import { registerEmbedRoutes, type EmbedRenderer } from './embed/routes'
import EmbedError from './embed/EmbedError.vue'

const app = new Hono<{ Bindings: AppBindings }>()

async function notFoundHtml(origin: string): Promise<string> {
  return renderPage(NotFoundView, {}, headForNotFound(origin), {
    hydrate: { page: 'not-found', state: {} },
  })
}

// ⚠️ 必須先於所有 /api 路由註冊。Hono 依註冊順序組 handler chain；若寫在後面，
// 已註冊的路由回應後便不會進入這層，跨站寫入防護會靜默失效。
app.use('/api/*', apiCsrf)

// 通過全域 CSRF 後先檢查功能開關，關閉時不進入認證或資料庫。
for (const [method, path] of evidenceEndpoints) {
  app.on(method, path, async (c, next) => {
    c.header('Cache-Control', 'private, no-store')
    c.header('X-Content-Type-Options', 'nosniff')
    c.header('Vary', 'Cookie', { append: true })
    if (c.env.EVIDENCE_API_ENABLED !== '1') return c.json({ error: 'Not found' }, 404)
    await next()
  })
}

for (const [method, path] of evidenceEndpoints) {
  app.on(method, path, async (c, next) => {
    const env = c.env
    if (!hasEvidenceBindings(env)) return c.json({ error: 'service_unavailable' }, 503)
    c.env = withEvidenceSource(env)
    await next()
  })
}

// 子路由保留自己的錯誤處理，不覆蓋正式站其他 API 的錯誤或中介層。
const evidenceApp = new Hono<{ Bindings: EvidenceBindings }>()
registerEvidenceRoutes(evidenceApp)
app.route('/', evidenceApp)

// 先掛 auth：/api/auth/* 與 /api/me 要在 registerApiRoutes 的 /api/* 泛用處理之前命中。
registerAuthRoutes(app)
registerContributorRoutes(app)
registerOpinionSynthesisRoute(app)
registerApiRoutes(app)

// ── 舊網址導向（只能新增、不能刪除）──────────────────────────
app.get('/index.html', c => c.redirect('/', 301))
app.get('/about.html', c => c.redirect('/about', 301))
app.get('/admin.html', c => c.redirect('/admin', 301))
app.get('/issue.html', c => {
  const id = c.req.query('id')
  if (id && /^\d+$/.test(id)) return c.redirect(`/issues/${id}`, 302)
  return c.redirect('/', 302)
})
app.get('/contribute.html', c => {
  const id = c.req.query('id')
  if (id && /^\d+$/.test(id)) return c.redirect(`/contribute/${id}`, 302)
  return c.redirect('/', 302)
})

// ── RSS feed ──────────────────────────────────────────────────
app.get('/rss.xml', c => handleRss(c.env.DB, c.req.raw, c.executionCtx))
app.get('/issues/:id/rss.xml', async c => {
  const rawId = c.req.param('id')
  if (!/^\d+$/.test(rawId)) return c.notFound()
  const id = Number.parseInt(rawId, 10)
  if (!Number.isSafeInteger(id) || id <= 0) return c.notFound()
  const issue = await getIssue(c.env.DB, id)
  // AI 審查隱藏的議題不可透過 feed 間接揭露其名稱或子內容。
  if (!issue || issue.abuse_flagged === 3) return c.notFound()
  return handleIssueRss(c.env.DB, c.req.raw, c.executionCtx, issue)
})

app.get('/', async c => {
  const requestUrl = new URL(c.req.url)
  const origin = requestUrl.origin
  const [initialIssues, tutorialIssueIds] = await Promise.all([
    listIssues(c.env.DB, requestUrl),
    listTutorialIssueIds(c.env.DB),
  ])
  const initialPreviewIssueId = readHomeIssuePreviewId(requestUrl)
  const initialSearchQuery = readHomeSearchQuery(requestUrl)
  const initialLifecycleTab = readHomeLifecycleTab(requestUrl)
  const homeState = { initialIssues, tutorialIssueIds, initialPreviewIssueId, initialSearchQuery, initialLifecycleTab, initialDiscussionToday: taipeiDate() }
  const html = await renderPage(HomeView, homeState, headForHome(origin), {
    hydrate: { page: 'home', state: homeState },
  })
  return c.html(html)
})

app.get('/about', async c => {
  const origin = new URL(c.req.url).origin
  const html = await renderPage(AboutView, {}, headForAbout(origin), {
    hydrate: { page: 'about', state: {} },
  })
  return c.html(html)
})

app.get('/faq', async c => {
  const origin = new URL(c.req.url).origin
  const html = await renderPage(FaqView, {}, headForFaq(origin), {
    hydrate: { page: 'faq', state: {} },
  })
  return c.html(html)
})

app.get('/faq-illustrated', async c => {
  const origin = new URL(c.req.url).origin
  const html = await renderPage(FaqIllustratedView, {}, headForFaqIllustrated(origin), {
    hydrate: { page: 'faq-illustrated', state: {} },
  })
  return c.html(html)
})
for (const path of ['/faq-illustrated/', '/faq-illustrated/index.html']) {
  app.get(path, c => c.redirect(`/faq-illustrated${new URL(c.req.url).search}`, 301))
}

app.get('/issues/:id', async c => {
  const id = Number.parseInt(c.req.param('id'), 10)
  if (!Number.isFinite(id) || id <= 0) return c.redirect('/', 302)
  const requestUrl = new URL(c.req.url)
  const origin = requestUrl.origin
  const detail = await getIssueDetail(c.env.DB, id)
  if (!detail) return c.html(await notFoundHtml(origin), 404)
  const initialStep = parseIssueStep(requestUrl.search)
  const initialCommentAction = parseIssueCommentAction(requestUrl.search)
  const initialCommentView = parseIssueCommentView(requestUrl.search)
  const initialCommentSearch = requestUrl.searchParams.get('search') ?? ''
  const initialBriefingSlide = parseIssueBriefingSlide(requestUrl.search)
  const issueProps = {
    issueId: id, initialDetail: detail, initialStep, initialCommentAction, initialCommentView, initialCommentSearch, initialBriefingSlide,
    initialDiscussionToday: taipeiDate(),
    ...(opinionSynthesisEnabled(c.env) && detail.issue.abuse_flagged === 0 ? { opinionSynthesisEnabled: true } : {}),
  }
  const html = await renderPage(IssueView, issueProps, headForIssue(detail.issue.title ?? '', detail.issue.description ?? '', id, origin), {
    hydrate: {
      page: 'issue',
      state: issueProps,
    },
  })
  return c.html(html)
})

app.get('/issues/:id/source/:materialId', async c => {
  const issueId = Number.parseInt(c.req.param('id'), 10)
  const materialId = Number.parseInt(c.req.param('materialId'), 10)
  if (!Number.isFinite(issueId) || issueId <= 0 || !Number.isFinite(materialId) || materialId <= 0) return c.redirect('/', 302)
  const origin = new URL(c.req.url).origin
  const data = await getMaterialWithIssue(c.env.DB, materialId)
  // 素材不存在，或 URL 裡的 issueId 與素材實際所屬不符 → 404
  if (!data || data.material.issue_id !== issueId) return c.html(await notFoundHtml(origin), 404)
  // 已確認違規（abuse_flagged = 2）→ 410 Gone，不渲染任何內容
  if (data.material.abuse_flagged === 2) return c.html(await notFoundHtml(origin), 410)
  const { material, issue } = data
  const html = await renderPage(MaterialDetailView, { issueId, materialId, initialData: { material, issue } }, headForMaterial(material.source_name, issue.title ?? '', issueId, materialId, origin), {
    hydrate: { page: 'material', state: { issueId, materialId, initialData: { material, issue } } },
  })
  return c.html(html)
})

app.get('/issues/:id/comment/:opinionId', async c => {
  const issueId = Number.parseInt(c.req.param('id'), 10)
  const opinionId = Number.parseInt(c.req.param('opinionId'), 10)
  if (!Number.isFinite(issueId) || issueId <= 0 || !Number.isFinite(opinionId) || opinionId <= 0) return c.redirect('/', 302)
  const origin = new URL(c.req.url).origin
  const data = await getOpinionWithIssue(c.env.DB, opinionId)
  // 意見不存在，或 URL 裡的 issueId 與意見實際所屬不符 → 404
  if (!data || data.opinion.issue_id !== issueId) return c.html(await notFoundHtml(origin), 404)
  // 已確認違規（abuse_flagged = 2）→ 410 Gone，不渲染任何內容
  if (data.opinion.abuse_flagged === 2) return c.html(await notFoundHtml(origin), 410)
  const { opinion, issue } = data
  const opinionProps = { issueId, opinionId, initialData: { opinion, issue }, initialDiscussionToday: taipeiDate() }
  const html = await renderPage(OpinionDetailView, opinionProps, headForOpinion(opinion.summary ?? '', issue.title ?? '', issueId, opinionId, origin), {
    hydrate: { page: 'opinion', state: opinionProps },
  })
  return c.html(html)
})

app.get('/contribute/:id', async c => {
  const id = Number.parseInt(c.req.param('id'), 10)
  if (!Number.isFinite(id) || id <= 0) return c.redirect('/', 302)
  const origin = new URL(c.req.url).origin
  const issue = await getIssue(c.env.DB, id)
  if (!issue) return c.html(await notFoundHtml(origin), 404)
  const contributeProps = {
    issueId: id,
    issueTitle: issue.title ?? '',
    tutorialIssue: { status: issue.status, abuse_flagged: issue.abuse_flagged, is_closed: issue.is_closed, description: issue.description },
    initialDiscussionEndDate: issue.discussion_end_date,
    initialDiscussionToday: taipeiDate(),
  }
  const html = await renderPage(ContributeView, contributeProps, headForContribute(issue.title ?? '', id, origin), {
    hydrate: {
      page: 'contribute',
      state: contributeProps,
    },
  })
  return c.html(html)
})

app.get('/admin', async c => {
  const origin = new URL(c.req.url).origin
  const html = await renderPage(AdminView, {}, headForAdmin(origin), {
    hydrate: { page: 'admin', state: {} },
  })
  return c.html(html)
})
app.get('/profile', async c => {
  const origin = new URL(c.req.url).origin
  const html = await renderPage(ProfileView, {}, headForProfile(origin), {
    hydrate: { page: 'profile', state: {} },
  })
  return c.html(html)
})
app.get('/contributors/:publicId', async c => {
  const origin = new URL(c.req.url).origin
  c.header('Cache-Control', 'private, no-store')
  c.header('X-Content-Type-Options', 'nosniff')
  c.header('Vary', 'Cookie')
  const history = await getContributorHistory(c.env, c.req.param('publicId'))
  if (!history) return c.html(await notFoundHtml(origin), 404)
  const navigation = parseContributorNavigation(new URL(c.req.url).search)
  const state = {
    initialHistory: history,
    initialView: navigation.view,
    initialExpanded: [...navigation.expanded],
  }
  return c.html(
    await renderPage(ContributorView, state, headForContributor(history.name, history.public_id, origin), {
      hydrate: { page: 'contributor', state },
    })
  )
})
app.get('/appeals', async c => {
  const origin = new URL(c.req.url).origin
  const html = await renderPage(AppealsView, {}, headForAppeals(origin), {
    hydrate: { page: 'appeals', state: {} },
  })
  return c.html(html)
})
app.get('/privacy', async c => {
  const origin = new URL(c.req.url).origin
  const html = await renderPage(PrivacyView, {}, headForPrivacy(origin), {
    hydrate: { page: 'privacy', state: {} },
  })
  return c.html(html)
})

app.get('/terms', async c => {
  const origin = new URL(c.req.url).origin
  const html = await renderPage(TermsView, {}, headForTerms(origin), {
    hydrate: { page: 'terms', state: {} },
  })
  return c.html(html)
})

app.get('*', async c => {
  const origin = new URL(c.req.url).origin
  if (!c.env.ASSETS) return c.html(await notFoundHtml(origin), 404)
  const assetResponse = await c.env.ASSETS.fetch(c.req.raw)
  if (assetResponse.status === 404) return c.html(await notFoundHtml(origin), 404)
  return assetResponse
})

const renderEmbedPage: EmbedRenderer = page => {
  const { language, theme } = page.query
  const options = { embed: { language, theme } }
  return page.kind === 'issue'
    ? renderPage(IssueView, { issueId: page.issueId, embed: { data: page.data, query: page.query } }, page.head, options)
    : renderPage(EmbedError, { status: page.status }, page.head, options)
}

export function createApp(renderEmbed: EmbedRenderer = renderEmbedPage): Hono<{ Bindings: AppBindings }> {
  const root = new Hono<{ Bindings: AppBindings }>()
  root.use('*', protectDocumentFraming)
  registerEmbedRoutes(root, renderEmbed)
  return root.route('/', app)
}

export default createApp()
