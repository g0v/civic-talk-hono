import type {
  AbuseReportReason,
  AuthorSnapshotInput,
  Briefing,
  BriefingWithAuthor,
  Issue,
  IssueListItem,
  IssueListItemWithAuthor,
  IssueStatus,
  Material,
  MaterialWithAuthor,
  OpinionVoteValue,
  ModerationSubmissionType,
  Stance,
} from '../db/queries'
import * as db from '../db/queries'
import { formatCommentsCsv, toCommentsCsvRows } from '../opinions/export'
import { scheduleOpinionSynthesisAfterVote } from '../opinions/synthesis'
import { hasDuplicateDisplayName, isAdminRole, tryGetAuthContext, type AuthContext } from '../auth/authorization'
import { createAuth } from '../auth/createAuth'
import { TERMS_VERSION } from '../legal/terms'
import { DUPLICATE_NAME_EMAIL_REQUIRED_CODE } from '../lib/profile-name'
import { normalizeIssueTags } from '../lib/issueTags'
import { ISSUE_DESCRIPTION_MAX_CHARS, isIssueDescriptionTooLong } from '../lib/issueDescription'
import { MATERIAL_CONTENT_MAX_CHARS, isMaterialContentTooLong, normalizeMaterialContent } from '../lib/materialContent'
import { isValidDiscussionEndDate, taipeiDate } from '../lib/discussionDeadline'
import { moderationReasonForPolicy, moderateSubmission, moderateSubmissionWithDiagnostics, type ModerationDecision, type ModerationSubmission } from '../moderation/service'
import type { Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { createMiddleware } from 'hono/factory'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { requireUser } from './requireUser'
import type { App, AppBindings } from './types'

const CONTENTFUL_STATUS_CODES = [
  100, 102, 103, 200, 201, 202, 203, 206, 207, 208, 226, 300, 301, 302, 303, 305, 306, 307, 308, 400, 401, 402, 403, 404, 405, 406, 407, 408, 409, 410, 411, 412, 413, 414, 415, 416, 417, 418, 421,
  422, 423, 424, 425, 426, 428, 429, 431, 451, 500, 501, 502, 503, 504, 505, 506, 507, 508, 510, 511,
] as const satisfies readonly ContentfulStatusCode[]

function contentfulStatusCode(value: unknown): ContentfulStatusCode {
  return CONTENTFUL_STATUS_CODES.find(status => status === value) ?? 500
}

/** 公開唯讀資料允許第三方瀏覽器取用；不開 credentials，也不套用到登入或管理端資料。 */
function publicJson(c: Context, data: object | null, status: ContentfulStatusCode = 200): Response {
  return c.json(data, status, {
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    Vary: 'Cookie',
  })
}

function error(c: Context, msg: string, status: ContentfulStatusCode = 400): Response {
  return c.json({ error: msg }, status)
}

const MIN_SUMMARY_MATERIALS = 2

function insufficientMaterials(c: Context, count: number): Response | null {
  if (count >= MIN_SUMMARY_MATERIALS) return null
  return c.json({ error: 'insufficient_materials', minimum: MIN_SUMMARY_MATERIALS, count }, 422)
}

function publicError(c: Context, msg: string, status: ContentfulStatusCode = 400): Response {
  return publicJson(c, { error: msg }, status)
}

const FEEDBACK_CATEGORIES = ['bug', 'usability', 'suggestion'] as const

function codePointLength(value: string): number {
  let length = 0
  for (let index = 0; index < value.length; index++) {
    if (value.codePointAt(index)! > 0xffff) index++
    length++
  }
  return length
}

function isSafeFeedbackPagePath(pagePath: string): boolean {
  if (!pagePath.startsWith('/') || pagePath.startsWith('//') || pagePath.includes('#') || pagePath.includes('\\')) return false

  for (const character of pagePath) {
    const codePoint = character.codePointAt(0)!
    if (codePoint <= 0x20 || (codePoint >= 0x7f && codePoint <= 0x9f)) return false
  }
  for (let index = 0; index < pagePath.length; index++) {
    if (pagePath[index] !== '%') continue
    const firstHexDigit = pagePath.charCodeAt(index + 1)
    const secondHexDigit = pagePath.charCodeAt(index + 2)
    const firstIsHex = (firstHexDigit >= 48 && firstHexDigit <= 57) || (firstHexDigit >= 65 && firstHexDigit <= 70) || (firstHexDigit >= 97 && firstHexDigit <= 102)
    const secondIsHex = (secondHexDigit >= 48 && secondHexDigit <= 57) || (secondHexDigit >= 65 && secondHexDigit <= 70) || (secondHexDigit >= 97 && secondHexDigit <= 102)
    if (!firstIsHex || !secondIsHex) return false
    index += 2
  }

  try {
    const parsed = new URL(pagePath, 'https://feedback.invalid')
    return parsed.origin === 'https://feedback.invalid' && parsed.hash === ''
  } catch {
    return false
  }
}

function factCheckUnavailable(c: Context): Response {
  return c.json(
    {
      status: 'error',
      error: 'UPSTREAM_UNAVAILABLE',
      message: 'Fact-check service is temporarily unavailable',
    },
    503,
    { 'Cache-Control': 'no-store' }
  )
}

/**
 * 管理權限守衛：通過回 null，否則回該擋下的 Response。
 *
 * 角色來自共用 auth DB 的 `user.role`（見 src/auth/authorization.ts），本站只讀不寫——
 * 升降權一律在 vTaiwan-hono 後台做（AGENTS.md 不變量 11）。
 *
 * 401 與 403 要分清楚：未登入是 401（前端該引導登入），已登入但權限不足是 403
 * （前端該說「這個帳號沒有權限」，引導再登入一次只會繞圈）。
 */
async function requireAdmin(c: Context): Promise<Response | null> {
  const context = await tryGetAuthContext(c.env, c.req.raw.headers)
  if (!context) return error(c, 'Unauthorized', 401)
  // 停權帳號即使有 admin 角色也不得操作：先判 banned，再判角色（#11）
  if (context.banned) return error(c, 'Forbidden: account is banned', 403)
  if (!isAdminRole(context.role)) return error(c, 'Forbidden', 403)
  return null
}
async function adminBanUser(c: Context, userId: string, banReason: string): Promise<Response | null> {
  try {
    await createAuth(c.env).api.banUser({
      body: { userId, banReason },
      headers: c.req.raw.headers,
    })
    return null
  } catch (banErr) {
    const apiErr = banErr as { statusCode?: number; body?: { message?: string } }
    const status = contentfulStatusCode(apiErr.statusCode)
    const message = apiErr.body?.message ?? 'Ban failed'
    console.error('banUser failed', { userId, caught: banErr })
    return error(c, message, status)
  }
}

async function adminUnbanUser(c: Context, userId: string): Promise<Response | null> {
  try {
    await createAuth(c.env).api.unbanUser({
      body: { userId },
      headers: c.req.raw.headers,
    })
    return null
  } catch (unbanErr) {
    const apiErr = unbanErr as { statusCode?: number; body?: { message?: string } }
    const status = contentfulStatusCode(apiErr.statusCode)
    const message = apiErr.body?.message ?? 'Unban failed'
    console.error('unbanUser failed', { userId, caught: unbanErr })
    return error(c, message, status)
  }
}

/**
 * 申訴守衛只要求仍有有效 session，不檢查 banned；
 * 被停權的人仍可送出申訴。這支只用在申訴端點，不可拿來寫投稿。
 */
async function requireAppealUser(c: Context): Promise<{ context: AuthContext } | { denied: Response }> {
  const context = await tryGetAuthContext(c.env, c.req.raw.headers)
  if (!context) return { denied: error(c, 'Unauthorized', 401) }
  return { context }
}

/**
 * 完整作者快照只提供給可操作管理端的帳號。停權的管理員不得藉由公開讀取端點
 * 取得 author_id、未 opt-in 的 email 或條款同意紀錄。
 */
export function canReadAdminSnapshots(context: AuthContext | null): boolean {
  return context !== null && !context.banned && isAdminRole(context.role)
}

const PREVIEW_FIELDS: Record<ModerationSubmissionType, string> = {
  issue: 'description',
  material: 'content',
  opinion: 'summary',
  briefing: 'consensus',
}

function isModerationSubmissionType(value: string): value is ModerationSubmissionType {
  return value === 'issue' || value === 'material' || value === 'opinion' || value === 'briefing'
}
function parseId(raw: string): number | null {
  const n = Number.parseInt(raw, 10)
  return Number.isFinite(n) && n > 0 ? n : null
}

type SubmissionOptions = {
  show_email?: unknown
  terms_accepted?: unknown
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string')
}

export function validateSubmissionOptions(body: SubmissionOptions): Response | null {
  if (body.terms_accepted !== true) return Response.json({ error: 'terms_accepted must be true' }, { status: 400 })
  if (body.show_email !== undefined && typeof body.show_email !== 'boolean') return Response.json({ error: 'show_email must be a boolean' }, { status: 400 })
  return null
}

/** 僅在 email 未明確公開時查同名；同名則要求 client 取得本次投稿的明確同意後重送。 */
async function requireDuplicateNameEmail(c: Context, context: AuthContext, showEmail: unknown): Promise<Response | null> {
  if (showEmail === true) return null
  const duplicate = await hasDuplicateDisplayName(c.env.DB_AUTH, context.user.id, context.user.name)
  return duplicate ? c.json({ code: DUPLICATE_NAME_EMAIL_REQUIRED_CODE }, 409) : null
}

export function buildAuthorSnapshot(user: AuthContext['user'], showEmail: boolean): AuthorSnapshotInput {
  const name = user.name?.trim()
  return {
    author_id: user.id,
    // 公開名稱不可退回 email，否則未勾選公開 email 仍可能經 author_name 洩漏。
    author_name: name || null,
    author_email: user.email,
    show_email: showEmail,
  }
}
type SubmissionModeration = {
  decision: ModerationDecision
  hidden: boolean
}

async function moderateSubmissionForWrite(request: Request, env: AppBindings, submission: ModerationSubmission): Promise<SubmissionModeration> {
  const decision = await moderateSubmission(env.OPEN_ROUTER_API_KEY, env.ASSETS, request.url, submission)
  return { decision, hidden: decision.outcome === 'violation' }
}

function moderationMetadata(decision: Extract<ModerationDecision, { outcome: 'violation' }>, reportId: number | undefined) {
  return {
    hidden: true,
    policy_code: decision.policy_code,
    rationale: decision.rationale,
    report_id: reportId ?? null,
    appeal_allowed: true,
  }
}

function logModerationAuditFailure(kind: string, error: unknown): void {
  console.error('ai_moderation_audit_failure', {
    kind,
    error: error instanceof Error ? error.name : 'unknown',
  })
}

async function recordModerationViolation(
  env: AppBindings,
  context: AuthContext,
  submission: ModerationSubmission,
  decision: Extract<ModerationDecision, { outcome: 'violation' }>,
  target: { issue_id: number | null; material_id: number | null; briefing_id: number | null; opinion_id: number | null }
): Promise<number | undefined> {
  const user = context.user
  try {
    return await db.createAiModerationReport(env.DB, {
      user_id: user.id,
      user_name: user.name?.trim() || null,
      user_email: user.email,
      policy_code: decision.policy_code,
      reason: moderationReasonForPolicy(decision.policy_code),
      submission_type: submission.type,
      content_snapshot: JSON.stringify(submission.fields),
      description: decision.rationale,
      ...target,
    })
  } catch (error) {
    logModerationAuditFailure('create_ai_moderation_report', error)
    return undefined
  }
}

const requireMaterialUser = createMiddleware<{ Bindings: AppBindings; Variables: { materialAuth: AuthContext } }>(async (c, next) => {
  const auth = await requireUser(c)
  if ('denied' in auth) return auth.denied
  c.set('materialAuth', auth.context)
  await next()
})

const materialBodyLimit = bodyLimit({
  // 正文的補充平面字元若以 JSON surrogate pair 表示，每字最多 12 bytes，共 120,000。
  // 另預留 60,000 bytes 給來源名稱、12,288 bytes 給網址（參考查核的 2,048 個 UTF-16 code units × 6），
  // 其餘 63,712 bytes 給立場、同意欄位、首尾空白與 JSON 結構。這些是整包請求的估算，沒有個別欄位上限。
  maxSize: 256_000,
  onError: c => error(c, 'Payload Too Large', 413),
})

export function registerApiRoutes(app: App): void {
  // 瀏覽器只呼叫同源 Civic Talk API；真正的查核核心沒有公開 route，改由
  // Cloudflare Service Binding 直接轉送。Service Binding 本身就是對核心 Worker 的
  // capability，因此不另發前端 token，也不把 Cookie／Authorization 轉交給核心。
  app.post(
    '/api/fact-check',
    requireMaterialUser,
    bodyLimit({
      // 與查核核心的請求大小上限一致，先限制要解析的 JSON。
      maxSize: 128_000,
      onError: c => c.json({ status: 'error', error: 'PAYLOAD_TOO_LARGE', message: '請求內容過大。' }, 413, { 'Cache-Control': 'no-store' }),
    }),
    async c => {
      const input = await c.req.json<{ text?: unknown; url?: unknown }>().catch(() => null)
      const text = typeof input?.text === 'string' ? normalizeMaterialContent(input.text) : ''
      if (!text || isMaterialContentTooLong(text)) {
        return c.json({ status: 'error', error: 'INVALID_INPUT', message: `text 必填且不得超過 ${MATERIAL_CONTENT_MAX_CHARS} 字。` }, 400, { 'Cache-Control': 'no-store' })
      }
      const url = input?.url
      if (url !== undefined && typeof url !== 'string') {
        return c.json({ status: 'error', error: 'INVALID_INPUT', message: 'url 選填且須為公開 HTTP／HTTPS 網址。' }, 400, { 'Cache-Control': 'no-store' })
      }

      try {
        return await c.env.FACT_CHECK_CORE.fetch('https://fact-check-core/fact-check', {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': c.req.header('Content-Type') || 'application/json',
          },
          // 核心只讀 text 與 url；不重編碼其餘欄位，以免轉送後超過核心的 byte 上限。
          body: JSON.stringify({ text, url }),
          redirect: 'manual',
          signal: c.req.raw.signal,
        })
      } catch (caught) {
        console.error(
          JSON.stringify({
            event: 'fact_check_core_unavailable',
            error: caught instanceof Error ? caught.name : 'unknown',
          })
        )
        return factCheckUnavailable(c)
      }
    }
  )

  // POST /api/admin/login 已隨密碼制一併移除（#5）：管理身分改由 Better Auth session
  // 決定，登入入口是 /api/auth/sign-in/social。前端 Admin.vue 已不再呼叫它。

  app.get('/api/admin/stats', async c => {
    const denied = await requireAdmin(c)
    if (denied) return denied
    const stats = await db.getAdminStats(c.env.DB)
    return c.json(stats)
  })
  // GET /api/me/moderation-reports — 只回傳目前登入者待複核的 AI 回報。
  app.get('/api/me/moderation-reports', async c => {
    const auth = await requireUser(c)
    if ('denied' in auth) return auth.denied
    return c.json(await db.listPendingAiModerationReportsForUser(c.env.DB, auth.context.user.id))
  })
  // GET /api/me/appealable-moderation-items — 新的集中式「濫用與申訴」頁面資料。
  // 與投稿守衛不同，停權者必須能讀到帳號停權項目並提出申訴。
  app.get('/api/me/appealable-moderation-items', async c => {
    const auth = await requireAppealUser(c)
    if ('denied' in auth) return auth.denied
    const userId = auth.context.user.id
    const [reports, accountBanAppealPending] = await Promise.all([
      db.listAppealableAiModerationReportsForUser(c.env.DB, userId),
      auth.context.banned ? db.findPendingModerationAppeal(c.env.DB, userId, null, 'account_ban') : Promise.resolve(false),
    ])
    return c.json({
      account_ban: auth.context.banned && !accountBanAppealPending,
      reports,
    })
  })

  // 一般讀取只拿公開作者投影；管理員另拿完整快照與條款同意記錄。
  app.get('/api/issues', async c => {
    const context = await tryGetAuthContext(c.env, c.req.raw.headers)
    const issues: IssueListItem[] | IssueListItemWithAuthor[] = canReadAdminSnapshots(context) ? await db.listIssuesWithAuthor(c.env.DB, c.req.url) : await db.listIssues(c.env.DB, c.req.url)
    return publicJson(c, issues)
  })

  // 建立議題同樣需要登入（#9 的延伸，使用者裁示）：議題是所有素材與意見的容器，
  // 開放匿名建立等於開一扇沒有守門的門。
  app.post('/api/issues', async c => {
    const auth = await requireUser(c)
    if ('denied' in auth) return auth.denied
    let body: { title?: string; description?: string; polis_id?: string | null; tags?: unknown; discussion_end_date?: unknown } & SubmissionOptions
    try {
      body = await c.req.json()
    } catch {
      return error(c, 'Invalid JSON')
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return error(c, 'Request body must be an object')
    if (body.tags !== undefined && !isStringArray(body.tags)) return error(c, 'tags must be an array of strings')
    const tags = body.tags === undefined ? [] : normalizeIssueTags(body.tags)
    if (!body.title?.trim()) return error(c, 'title is required')
    if (body.description != null && typeof body.description !== 'string') return error(c, 'description must be a string')
    if (isIssueDescriptionTooLong(body.description ?? '')) return error(c, `description must be at most ${ISSUE_DESCRIPTION_MAX_CHARS} code points`)
    const date = body.discussion_end_date ?? null
    if (date !== null && !isValidDiscussionEndDate(date, taipeiDate())) return error(c, 'invalid_discussion_end_date')
    const invalidOptions = validateSubmissionOptions(body)
    if (invalidOptions) return invalidOptions
    const duplicateNameEmailPreflight = await requireDuplicateNameEmail(c, auth.context, body.show_email)
    if (duplicateNameEmailPreflight) return duplicateNameEmailPreflight
    const moderation = await moderateSubmissionForWrite(c.req.raw, c.env, {
      type: 'issue',
      fields: {
        title: body.title.trim(),
        description: body.description ?? '',
        tags: tags.join(', '),
      },
    })
    const duplicateNameEmail = await requireDuplicateNameEmail(c, auth.context, body.show_email)
    if (duplicateNameEmail) return duplicateNameEmail
    const id = await db.createIssue(
      c.env.DB,
      {
        title: body.title.trim(),
        description: body.description ?? '',
        polis_id: body.polis_id ?? null,
        tags,
        discussion_end_date: date,
        ...buildAuthorSnapshot(auth.context.user, body.show_email === true),
        terms_version: TERMS_VERSION,
      },
      { moderationHidden: moderation.hidden }
    )
    if (id === null) return error(c, 'invalid_discussion_end_date')
    if (!moderation.hidden || moderation.decision.outcome !== 'violation') return c.json({ id, title: body.title.trim() }, 201)
    const reportId = await recordModerationViolation(
      c.env,
      auth.context,
      {
        type: 'issue',
        fields: {
          title: body.title.trim(),
          description: body.description ?? '',
          tags: tags.join(', '),
        },
      },
      moderation.decision,
      { issue_id: id, material_id: null, briefing_id: null, opinion_id: null }
    )
    return c.json({ id, title: body.title.trim(), moderation: moderationMetadata(moderation.decision, reportId) }, 201)
  })

  app.delete('/api/materials/:id', async c => {
    const denied = await requireAdmin(c)
    if (denied) return denied
    const id = parseId(c.req.param('id'))
    if (!id) return error(c, 'Invalid id')
    await db.deleteMaterial(c.env.DB, id)
    return c.json({ ok: true })
  })

  app.delete('/api/opinions/:id', async c => {
    const denied = await requireAdmin(c)
    if (denied) return denied
    const id = parseId(c.req.param('id'))
    if (!id) return error(c, 'Invalid id')
    await db.deleteOpinion(c.env.DB, id)
    return c.json({ ok: true })
  })

  app.get('/api/issues/:id', async c => {
    const id = parseId(c.req.param('id'))
    if (!id) return publicError(c, 'Invalid id')
    const detail = await db.getIssueDetail(c.env.DB, id)
    if (!detail) return publicError(c, 'Issue not found', 404)
    return publicJson(c, detail)
  })

  app.put('/api/issues/:id', async c => {
    const denied = await requireAdmin(c)
    if (denied) return denied
    const id = parseId(c.req.param('id'))
    if (!id) return error(c, 'Invalid id')
    const existing = await db.getIssue(c.env.DB, id)
    if (!existing) return error(c, 'Issue not found', 404)
    let body: {
      title?: string
      description?: string
      status?: IssueStatus
      polis_id?: string | null
      tags?: unknown
    }
    try {
      body = await c.req.json()
    } catch {
      return error(c, 'Invalid JSON')
    }
    if (!body.title?.trim()) return error(c, 'title is required')
    if (body.tags !== undefined && !isStringArray(body.tags)) return error(c, 'tags must be an array of strings')
    const tags = body.tags === undefined ? undefined : normalizeIssueTags(body.tags)
    await db.updateIssue(c.env.DB, id, {
      title: body.title.trim(),
      description: body.description ?? '',
      status: body.status ?? 'collecting',
      polis_id: body.polis_id ?? null,
      tags,
    })
    return c.json({ ok: true })
  })

  app.patch('/api/issues/:id/closure', async c => {
    const denied = await requireAdmin(c)
    if (denied) return denied
    const id = parseId(c.req.param('id'))
    if (!id) return error(c, 'Invalid id')

    let value: unknown
    try {
      value = await c.req.json()
    } catch {
      return error(c, 'Invalid JSON')
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return error(c, 'Request body must be an object')
    const body = value as { closed?: unknown; reason?: unknown }
    if (typeof body.closed !== 'boolean') return error(c, 'closed must be a boolean')
    if (typeof body.reason !== 'string') return error(c, 'reason must be a string')
    const reason = body.reason.trim()
    if (!reason) return error(c, 'reason is required')
    if (codePointLength(reason) > 1000) return error(c, 'reason must be at most 1000 code points')

    const result = await db.transitionIssueClosure(c.env.DB, id, body.closed, reason)
    if (result === 'missing') return error(c, 'Issue not found', 404)
    if (result === 'conflict') return error(c, 'Issue closure state conflict', 409)
    return c.json({ ok: true })
  })

  app.patch('/api/issues/:id/deadline', async c => {
    const denied = await requireAdmin(c)
    if (denied) return denied
    const id = parseId(c.req.param('id'))
    if (!id) return error(c, 'Invalid id')

    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return error(c, 'Invalid JSON')
    }
    if (typeof body !== 'object' || body === null || Array.isArray(body)) return error(c, 'Request body must be an object')
    const { discussion_end_date: date } = body as { discussion_end_date?: unknown }
    if (date !== null && !isValidDiscussionEndDate(date, taipeiDate())) return error(c, 'invalid_discussion_end_date')
    const result = await db.updateIssueDeadline(c.env.DB, id, date)
    if (result === 'missing') return error(c, 'Issue not found', 404)
    if (result === 'past') return error(c, 'invalid_discussion_end_date')
    return c.json({ ok: true })
  })

  app.delete('/api/issues/:id', async c => {
    const denied = await requireAdmin(c)
    if (denied) return denied
    const id = parseId(c.req.param('id'))
    if (!id) return error(c, 'Invalid id')
    await db.deleteIssueCascade(c.env.DB, id)
    return c.json({ ok: true })
  })

  // 一般讀取公開顯示名稱與 opt-in email；管理員另拿完整快照與條款同意記錄。
  app.get('/api/issues/:id/materials', async c => {
    const id = parseId(c.req.param('id'))
    if (!id) return publicError(c, 'Invalid id')
    const context = await tryGetAuthContext(c.env, c.req.raw.headers)
    const materials: Material[] | MaterialWithAuthor[] = canReadAdminSnapshots(context) ? await db.listMaterialsWithAuthor(c.env.DB, id) : await db.listMaterials(c.env.DB, id)
    return publicJson(c, materials)
  })

  // #9：素材投稿必須登入（品質把關 + 濫用時可追溯）。這是不變量 5 的授權例外之一，
  // 由 issue #9 明確授權：路徑、方法與成功回應形狀照舊，只是未登入改回 401。
  app.post('/api/issues/:id/materials', requireMaterialUser, materialBodyLimit, async c => {
    const auth = c.get('materialAuth')
    const id = parseId(c.req.param('id'))
    if (!id) return error(c, 'Invalid id')
    const issue = await db.getIssue(c.env.DB, id)
    if (!issue) return error(c, 'Issue not found', 404)
    if (issue.discussion_end_date && issue.discussion_end_date < taipeiDate()) return error(c, 'discussion_ended', 409)
    let body: {
      content?: string
      source_name?: string
      source_url?: string
      stance?: Stance
    } & SubmissionOptions
    try {
      body = await c.req.json()
    } catch {
      return error(c, 'Invalid JSON')
    }
    const content = typeof body?.content === 'string' ? normalizeMaterialContent(body.content) : ''
    if (!content) return error(c, 'content is required')
    if (isMaterialContentTooLong(content)) return error(c, `content must be at most ${MATERIAL_CONTENT_MAX_CHARS} code points`)
    if (typeof body.source_name !== 'string' || !body.source_name.trim()) return error(c, 'source_name is required')
    if (typeof body.source_url !== 'string' || !body.source_url.trim()) return error(c, 'source_url is required')
    const invalidOptions = validateSubmissionOptions(body)
    if (invalidOptions) return invalidOptions
    const duplicateNameEmailPreflight = await requireDuplicateNameEmail(c, auth, body.show_email)
    if (duplicateNameEmailPreflight) return duplicateNameEmailPreflight
    const submission: ModerationSubmission = {
      type: 'material',
      fields: {
        source_name: body.source_name.trim(),
        source_url: body.source_url.trim(),
        stance: body.stance ?? 'unknown',
        content,
      },
    }
    const moderation = await moderateSubmissionForWrite(c.req.raw, c.env, submission)
    const duplicateNameEmail = await requireDuplicateNameEmail(c, auth, body.show_email)
    if (duplicateNameEmail) return duplicateNameEmail
    const materialId = await db.createMaterial(
      c.env.DB,
      id,
      {
        content,
        source_name: body.source_name.trim(),
        source_url: body.source_url.trim(),
        stance: body.stance ?? 'unknown',
        ...buildAuthorSnapshot(auth.user, body.show_email === true),
        terms_version: TERMS_VERSION,
      },
      { moderationHidden: moderation.hidden, skipStatusTransition: moderation.hidden }
    )
    if (materialId === null) {
      if (!(await db.getIssue(c.env.DB, id))) return error(c, 'Issue not found', 404)
      return error(c, 'discussion_ended', 409)
    }
    if (!moderation.hidden || moderation.decision.outcome !== 'violation') return c.json({ id: materialId }, 201)
    const reportId = await recordModerationViolation(c.env, auth, submission, moderation.decision, {
      issue_id: null,
      material_id: materialId,
      briefing_id: null,
      opinion_id: null,
    })
    return c.json({ id: materialId, moderation: moderationMetadata(moderation.decision, reportId) }, 201)
  })

  app.get('/api/issues/:id/briefing', async c => {
    const id = parseId(c.req.param('id'))
    if (!id) return publicError(c, 'Invalid id')
    const context = await tryGetAuthContext(c.env, c.req.raw.headers)
    const briefing: Briefing | BriefingWithAuthor | null = canReadAdminSnapshots(context) ? await db.getLatestBriefingWithAuthor(c.env.DB, id) : await db.getLatestBriefing(c.env.DB, id)
    return publicJson(c, briefing)
  })

  app.post('/api/issues/:id/briefing', async c => {
    // 志願者工具會產生 prompt 並回寫彙整／說明頁；與其他投稿一樣要求登入，
    // 才能確保工具使用與內容異動都有可追溯的帳號。
    const auth = await requireUser(c)
    if ('denied' in auth) return auth.denied
    const id = parseId(c.req.param('id'))
    if (!id) return error(c, 'Invalid id')
    const issue = await db.getIssue(c.env.DB, id)
    if (!issue) return error(c, 'Issue not found', 404)
    if (issue.discussion_end_date && issue.discussion_end_date < taipeiDate()) return error(c, 'discussion_ended', 409)
    let body: {
      consensus?: string
      disputes?: string
      positions?: string
      narrative?: string
      opinion_prompt?: string
      show_email?: unknown
    }
    try {
      body = await c.req.json()
    } catch {
      return error(c, 'Invalid JSON')
    }
    if (body.show_email !== undefined && typeof body.show_email !== 'boolean') return error(c, 'show_email must be a boolean')
    // 僅更新說明頁或意見引導時沿用原行為；只要提交彙整內容就必須先達門檻。
    if ([body.consensus, body.disputes, body.positions].some(value => typeof value === 'string' && value.trim().length > 0)) {
      const insufficient = insufficientMaterials(c, await db.countMaterialsForPrompt(c.env.DB, id))
      if (insufficient) return insufficient
    }
    const duplicateNameEmailPreflight = await requireDuplicateNameEmail(c, auth.context, body.show_email)
    if (duplicateNameEmailPreflight) return duplicateNameEmailPreflight
    const submission: ModerationSubmission = {
      type: 'briefing',
      fields: {
        consensus: body.consensus ?? '',
        disputes: body.disputes ?? '',
        positions: body.positions ?? '',
        narrative: body.narrative ?? '',
        opinion_prompt: body.opinion_prompt ?? '',
      },
    }
    const moderation = await moderateSubmissionForWrite(c.req.raw, c.env, submission)
    const duplicateNameEmail = await requireDuplicateNameEmail(c, auth.context, body.show_email)
    if (duplicateNameEmail) return duplicateNameEmail
    const version = await db.createBriefing(c.env.DB, id, buildAuthorSnapshot(auth.context.user, body.show_email === true), body, {
      moderationHidden: moderation.hidden,
      skipStatusTransition: moderation.hidden,
    })
    if (version === null) {
      if (!(await db.getIssue(c.env.DB, id))) return error(c, 'Issue not found', 404)
      return error(c, 'discussion_ended', 409)
    }
    if (!moderation.hidden || moderation.decision.outcome !== 'violation') return c.json({ version }, 201)
    const briefingId = await db.getBriefingIdByVersion(c.env.DB, id, version)
    const reportId =
      briefingId === null
        ? undefined
        : await recordModerationViolation(c.env, auth.context, submission, moderation.decision, {
            issue_id: null,
            material_id: null,
            briefing_id: briefingId,
            opinion_id: null,
          })
    return c.json({ version, moderation: moderationMetadata(moderation.decision, reportId) }, 201)
  })

  app.put('/api/issues/:id/briefing', async c => {
    const denied = await requireAdmin(c)
    if (denied) return denied
    const id = parseId(c.req.param('id'))
    if (!id) return error(c, 'Invalid id')
    let body: {
      consensus?: string
      disputes?: string
      positions?: string
      narrative?: string
    }
    try {
      body = await c.req.json()
    } catch {
      return error(c, 'Invalid JSON')
    }
    const ok = await db.updateLatestBriefing(c.env.DB, id, body)
    if (!ok) return error(c, 'No briefing found', 404)
    return c.json({ ok: true })
  })

  app.get('/api/issues/:id/opinions/comments.csv', async c => {
    const context = await tryGetAuthContext(c.env, c.req.raw.headers)
    if (!context) return error(c, 'Unauthorized', 401)
    const issueId = parseId(c.req.param('id'))
    if (!issueId) return error(c, 'Invalid id')
    const rows = await db.listOpinionsForExport(c.env.DB, issueId)
    const csv = formatCommentsCsv(toCommentsCsvRows(rows))
    return new Response(csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="civic-talk-issue-${issueId}-comments.csv"`,
        'Cache-Control': 'private, no-store',
        Vary: 'Cookie',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  })

  // 一般讀取公開顯示名稱與 opt-in email；管理員另拿完整快照與條款同意記錄。
  app.get('/api/issues/:id/opinions', async c => {
    const id = parseId(c.req.param('id'))
    if (!id) return publicError(c, 'Invalid id')
    const sortParam = c.req.query('sort') ?? 'recent'
    if (sortParam !== 'recent' && sortParam !== 'responses') return publicError(c, 'sort must be "recent" or "responses"')
    const context = await tryGetAuthContext(c.env, c.req.raw.headers)
    const viewerId = context?.user.id ?? null
    const opinions = canReadAdminSnapshots(context) ? await db.listOpinionsWithAuthorForViewer(c.env.DB, id, viewerId, sortParam) : await db.listOpinionsForViewer(c.env.DB, id, viewerId, sortParam)
    return publicJson(c, opinions)
  })

  // 意見投稿同樣需要登入（#9 的延伸，使用者裁示），並記錄完整作者快照以便問責。
  app.post('/api/issues/:id/opinions', async c => {
    const auth = await requireUser(c)
    if ('denied' in auth) return auth.denied
    const id = parseId(c.req.param('id'))
    if (!id) return error(c, 'Invalid id')
    const issue = await db.getIssue(c.env.DB, id)
    if (!issue) return error(c, 'Issue not found', 404)
    if (issue.discussion_end_date && issue.discussion_end_date < taipeiDate()) return error(c, 'discussion_ended', 409)
    let body: { summary?: string } & SubmissionOptions
    try {
      body = await c.req.json()
    } catch {
      return error(c, 'Invalid JSON')
    }
    if (!body.summary?.trim()) return error(c, 'summary is required')
    const invalidOptions = validateSubmissionOptions(body)
    if (invalidOptions) return invalidOptions
    const duplicateNameEmailPreflight = await requireDuplicateNameEmail(c, auth.context, body.show_email)
    if (duplicateNameEmailPreflight) return duplicateNameEmailPreflight
    const submission: ModerationSubmission = {
      type: 'opinion',
      fields: { summary: body.summary.trim() },
    }
    const moderation = await moderateSubmissionForWrite(c.req.raw, c.env, submission)
    const duplicateNameEmail = await requireDuplicateNameEmail(c, auth.context, body.show_email)
    if (duplicateNameEmail) return duplicateNameEmail
    const opinionId = await db.createOpinion(
      c.env.DB,
      id,
      {
        summary: body.summary.trim(),
        ...buildAuthorSnapshot(auth.context.user, body.show_email === true),
        terms_version: TERMS_VERSION,
      },
      { moderationHidden: moderation.hidden }
    )
    if (opinionId === null) {
      if (!(await db.getIssue(c.env.DB, id))) return error(c, 'Issue not found', 404)
      return error(c, 'discussion_ended', 409)
    }
    if (!moderation.hidden || moderation.decision.outcome !== 'violation') return c.json({ id: opinionId }, 201)
    const reportId = await recordModerationViolation(c.env, auth.context, submission, moderation.decision, {
      issue_id: null,
      material_id: null,
      briefing_id: null,
      opinion_id: opinionId,
    })
    return c.json({ id: opinionId, moderation: moderationMetadata(moderation.decision, reportId) }, 201)
  })

  app.post('/api/opinions/:id/vote', async c => {
    const auth = await requireUser(c)
    if ('denied' in auth) return auth.denied
    const opinionId = parseId(c.req.param('id'))
    if (!opinionId) return error(c, 'Invalid id')
    let body: { value?: unknown }
    try {
      body = await c.req.json()
    } catch {
      return error(c, 'Invalid JSON')
    }
    if (typeof body.value !== 'number' || !Number.isInteger(body.value) || !([-1, 0, 1] as number[]).includes(body.value)) return error(c, 'value must be -1, 0, or 1')
    const result = await db.upsertOpinionVote(c.env.DB, opinionId, auth.context.user.id, body.value as OpinionVoteValue)
    if ('error' in result) {
      if (result.error === 'not_found') return error(c, 'Opinion not found', 404)
      if (result.error === 'discussion_ended') return error(c, 'discussion_ended', 409)
      if (result.error === 'author') return error(c, 'Authors cannot vote on their own opinions')
      return error(c, 'This opinion cannot be voted on')
    }
    scheduleOpinionSynthesisAfterVote(c, opinionId)
    return c.json(result.state)
  })

  app.delete('/api/opinions/:id/vote', async c => {
    const auth = await requireUser(c)
    if ('denied' in auth) return auth.denied
    const opinionId = parseId(c.req.param('id'))
    if (!opinionId) return error(c, 'Invalid id')
    const result = await db.deleteOpinionVote(c.env.DB, opinionId, auth.context.user.id)
    if ('error' in result) {
      if (result.error === 'discussion_ended') return error(c, 'discussion_ended', 409)
      return error(c, result.error === 'not_found' ? 'Opinion not found' : 'No vote to withdraw', 404)
    }
    return c.json(result.state)
  })

  app.get('/api/issues/:id/prompt', async c => {
    // Prompt 是志願者工具的一部分，不對匿名使用者提供。
    const auth = await requireUser(c)
    if ('denied' in auth) return auth.denied
    const id = parseId(c.req.param('id'))
    if (!id) return error(c, 'Invalid id')
    const type = c.req.query('type') ?? 'summarize'
    const issue: Issue | null = await db.getIssue(c.env.DB, id)
    if (!issue) return error(c, 'Issue not found', 404)
    if (type === 'summarize' || type === 'synthesis') {
      const insufficient = insufficientMaterials(c, await db.countMaterialsForPrompt(c.env.DB, id))
      if (insufficient) return insufficient
    }
    const materials = await db.listMaterialsForPrompt(c.env.DB, id)
    // 計數後素材仍可能被刪除或標記，實際產生 Prompt 時再核對清單。
    if (type === 'summarize' || type === 'synthesis') {
      const insufficient = insufficientMaterials(c, materials.length)
      if (insufficient) return insufficient
    }
    if (materials.length === 0) return error(c, '尚無素材，請先新增素材再生成 Prompt。')

    const materialsText = materials.map((m, i) => `【素材 ${i + 1}】來源：${m.source_name || '未知'}（${m.source_url || '無連結'}）\n立場：${m.stance}\n內容：\n${m.content}`).join('\n\n---\n\n')

    let prompt = ''
    if (type === 'summarize') {
      prompt = `你是一位公民審議助理。請根據以下關於「${issue.title}」的素材，整理出：\n\n1. **共識**：大多數立場都同意的事實或前提（2-4 點）\n2. **爭點**：各方有明顯分歧的核心問題（2-4 點）\n3. **立場地圖**：誰在乎哪些面向、各自的論據是什麼（分立場描述）\n\n要求：忠實呈現原始素材的內容，不添加立場判斷。格式使用繁體中文 Markdown。\n\n以下是素材：\n\n${materialsText}`
    } else if (type === 'narrative') {
      const briefing = await db.getLatestBriefing(c.env.DB, id)
      if (!briefing) return error(c, '請先完成彙整再生成說明頁。')
      prompt = `你是一位公民議題編輯。請根據以下彙整結果，寫一份一頁式說明（800字以內，繁體中文）：\n\n議題：${issue.title}\n共識：${briefing.consensus}\n爭點：${briefing.disputes}\n立場地圖：${briefing.positions}`
    } else if (type === 'synthesis') {
      const opinions = await db.listOpinionSummaries(c.env.DB, id, 50)
      const briefing = await db.getLatestBriefing(c.env.DB, id)
      if (opinions.length === 0) return error(c, '尚無公民意見。')
      const opinionsText = opinions.map((o, i) => `【意見 ${i + 1}】\n${o.summary}`).join('\n\n---\n\n')
      prompt = `你是一位公民審議助理。請把以下公民個人意見整合進既有彙整，產出**更新後的完整三個區塊**，讓志願者可以直接貼回相應欄位。\n\n議題：${issue.title}\n\n---\n\n## 一、素材（有來源可查證的一手依據，共 ${materials.length} 筆）\n\n${materialsText}\n\n---\n\n## 二、既有彙整\n\n**共識**：\n${briefing?.consensus ?? '（尚無）'}\n\n**爭點**：\n${briefing?.disputes ?? '（尚無）'}\n\n**立場地圖**：\n${briefing?.positions ?? '（尚無）'}\n\n---\n\n## 三、公民個人意見（共 ${opinions.length} 份）\n\n${opinionsText}\n\n---\n\n## 輸出要求\n\n### 素材與意見的權重\n\n- **素材**（第一節）是有來源、可查證的一手依據（新聞、法條、報告、NGO 聲明等），權重高於個人意見。\n- **公民意見**（第三節）是個人觀點，未經查證。意見的作用是**補充素材尚未涵蓋的面向**，不是覆蓋或稀釋素材的結論。\n- 當素材與意見衝突時，**以素材為準**；意見中與素材矛盾的論點請降低優先度，但可以在立場地圖中如實呈現為「部分公民的主張」。\n\n### 雷同意見的處理\n\n- 先把內容或論點**高度相似**的意見合併為同一個觀點，合併後只計為**一份**權重，不因出現次數多就提高重要性。\n- 判斷某個觀點是否值得進入立場地圖，看的是**論點本身是否成立、是否有素材支撐**，不是有多少人這樣說。\n- 若發現異常大量的雷同意見，請在三個區塊之後附上「**【志願者注意】**」段落，說明「有 N 份意見內容高度相似，已合併為一個觀點，請評估是否有帶風向的情形」。此段**不屬於要貼回欄位的三個區塊**，僅供志願者參考。\n\n### 輸出格式\n\n請依序輸出以下三個區塊（格式與「既有彙整」相同）：\n\n1. **共識**：整合後完整的共識內容（若無新增，保留原文）\n2. **爭點**：整合後完整的爭點內容（若無新增，保留原文）\n3. **立場地圖**：整合後完整的立場地圖（若有新立場或論據，補充進去；若無變化，保留原文）\n\n要求：忠實呈現素材與意見，不添加立場判斷；每個區塊都必須輸出完整內容，不可省略；格式使用繁體中文 Markdown。`
    } else {
      return error(c, 'Invalid prompt type')
    }

    return c.json({ prompt, type, material_count: materials.length })
  })

  // POST /api/abuse-reports — 登入者回報濫用（需登入，不看角色）
  app.post('/api/abuse-reports', async c => {
    const auth = await requireUser(c)
    if ('denied' in auth) return auth.denied

    let body: {
      material_id?: unknown
      briefing_id?: unknown
      opinion_id?: unknown
      reason?: unknown
      description?: unknown
    }
    try {
      body = await c.req.json()
    } catch {
      return error(c, 'Invalid JSON')
    }

    const materialId = typeof body.material_id === 'number' && body.material_id > 0 ? body.material_id : null
    const briefingId = typeof body.briefing_id === 'number' && body.briefing_id > 0 ? body.briefing_id : null
    const opinionId = typeof body.opinion_id === 'number' && body.opinion_id > 0 ? body.opinion_id : null
    const nonNullCount = [materialId, briefingId, opinionId].filter(v => v !== null).length
    if (nonNullCount !== 1) return error(c, 'Exactly one of material_id, briefing_id, opinion_id must be a positive number')

    const validReasons: AbuseReportReason[] = ['spam', 'hate_speech', 'defamation', 'misinformation', 'other', 'broken_link']
    if (!body.reason || !validReasons.includes(body.reason as AbuseReportReason)) {
      return error(c, 'reason must be one of: ' + validReasons.join(', '))
    }

    // broken_link 回報只允許 material_id（素材才有 source_url）
    if (body.reason === 'broken_link' && (briefingId !== null || opinionId !== null)) {
      return error(c, 'broken_link reports only support material_id')
    }

    const descriptionRaw = typeof body.description === 'string' ? body.description.trim() : null
    const user = auth.context.user
    const reportId = await db.createAbuseReport(c.env.DB, {
      reporter_id: user.id,
      reporter_name: user.name?.trim() || null,
      reporter_email: user.email,
      reason: body.reason as AbuseReportReason,
      description: descriptionRaw || null,
      material_id: materialId,
      briefing_id: briefingId,
      opinion_id: opinionId,
    })
    if (reportId === null) return error(c, '此內容已有待審核的回報，請等待管理員處理後再回報', 409)

    return c.json({ ok: true }, 201)
  })

  // POST /api/feedback — 匿名意見回饋；只驗證並保存表單明確提供的三個欄位。
  app.post('/api/feedback', async c => {
    let value: unknown
    try {
      value = await c.req.json()
    } catch {
      return error(c, 'Invalid JSON')
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return error(c, 'Request body must be an object')

    const body = value as Record<string, unknown>
    if (Object.keys(body).some(key => key !== 'category' && key !== 'description' && key !== 'page_path')) return error(c, 'Unexpected request field')

    if (typeof body.category !== 'string' || !FEEDBACK_CATEGORIES.includes(body.category as (typeof FEEDBACK_CATEGORIES)[number])) {
      return error(c, 'category must be "bug", "usability", or "suggestion"')
    }
    if (typeof body.description !== 'string') return error(c, 'description must be a string')
    const description = body.description.trim()
    if (!description) return error(c, 'description is required')
    if (codePointLength(description) > 10_000) return error(c, 'description must be at most 10000 code points')
    if (typeof body.page_path !== 'string') return error(c, 'page_path must be a string')
    if (codePointLength(body.page_path) > 4096 || !isSafeFeedbackPagePath(body.page_path)) {
      return error(c, 'page_path must be a safe same-origin path without a fragment')
    }

    await db.createFeedback(c.env.DB, {
      category: body.category as (typeof FEEDBACK_CATEGORIES)[number],
      description,
      page_path: body.page_path,
    })
    return c.json({ ok: true }, 201)
  })

  app.post('/api/appeals', async c => {
    const auth = await requireAppealUser(c)
    if ('denied' in auth) return auth.denied

    let body: { abuse_report_id?: unknown; appeal_type?: unknown; content_snapshot?: unknown; message?: unknown }
    try {
      body = await c.req.json()
    } catch {
      return error(c, 'Invalid JSON')
    }
    if (body.appeal_type !== 'rejected_submission' && body.appeal_type !== 'account_ban') {
      return error(c, 'appeal_type must be "rejected_submission" or "account_ban"')
    }
    const reportId = typeof body.abuse_report_id === 'number' && body.abuse_report_id > 0 ? body.abuse_report_id : null
    if (body.appeal_type === 'rejected_submission' && reportId === null) return error(c, 'abuse_report_id is required for rejected submission appeals')

    const report = reportId === null ? null : await db.getAiAbuseReportForUser(c.env.DB, reportId, auth.context.user.id)
    if (reportId !== null && !report) return error(c, 'Moderation report not found', 404)
    if (body.appeal_type === 'account_ban' && !auth.context.banned) return error(c, 'No active account ban to appeal', 409)
    if (report && report.review_status !== 'pending' && body.appeal_type === 'rejected_submission') {
      return error(c, 'Moderation report already resolved', 409)
    }

    const message = typeof body.message === 'string' ? body.message.trim() : ''
    if (!message) return error(c, 'message is required')
    if (message.length > 10_000) return error(c, 'message is too long')
    if (await db.findPendingModerationAppeal(c.env.DB, auth.context.user.id, reportId, body.appeal_type)) {
      return error(c, 'An appeal is already pending', 409)
    }

    const submittedSnapshot = typeof body.content_snapshot === 'string' ? body.content_snapshot.trim() : null
    const appealId = await db.createModerationAppeal(c.env.DB, {
      user_id: auth.context.user.id,
      user_name: auth.context.user.name?.trim() || null,
      user_email: auth.context.user.email,
      abuse_report_id: reportId,
      appeal_type: body.appeal_type,
      content_snapshot: report?.content_snapshot ?? submittedSnapshot,
      message,
    })
    return c.json({ id: appealId, status: 'pending' }, 201)
  })

  // GET /api/admin/moderation/appeals — 管理端查看拒絕／帳號停權申訴。
  app.get('/api/admin/moderation/appeals', async c => {
    const denied = await requireAdmin(c)
    if (denied) return denied
    return c.json(await db.listModerationAppeals(c.env.DB))
  })

  app.get('/api/admin/moderation/preview', async c => {
    const denied = await requireAdmin(c)
    if (denied) return denied

    const text = c.req.query('text')?.trim() ?? ''
    if (!text) return error(c, 'text is required')
    const rawType = c.req.query('type') ?? 'opinion'
    if (!isModerationSubmissionType(rawType)) return error(c, 'type must be "issue", "material", "opinion", or "briefing"')

    const evaluation = await moderateSubmissionWithDiagnostics(c.env.OPEN_ROUTER_API_KEY, c.env.ASSETS, c.req.url, {
      type: rawType,
      fields: { [PREVIEW_FIELDS[rawType]]: text },
    })
    return c.json({
      type: rawType,
      verdict: evaluation.model?.verdict ?? null,
      policy_code: evaluation.model?.policy_code ?? null,
      rationale: evaluation.model?.rationale ?? null,
      confidence: evaluation.model?.confidence ?? null,
      decision: evaluation.decision,
      finish_reason: evaluation.diagnostics.finish_reason,
      usage: evaluation.diagnostics.usage,
      failure_kind: evaluation.diagnostics.failure_kind,
    })
  })

  // PATCH /api/admin/moderation/appeals/:id/resolve — 維持或推翻申訴。
  // 帳號停權申訴的 uphold/overturn 會先透過 Better Auth ban/unban，再更新本地記錄。
  app.patch('/api/admin/moderation/appeals/:id/resolve', async c => {
    const denied = await requireAdmin(c)
    if (denied) return denied
    const id = parseId(c.req.param('id'))
    if (!id) return error(c, 'Invalid ID', 400)
    let body: { action?: unknown; review_note?: unknown }
    try {
      body = await c.req.json()
    } catch {
      return error(c, 'Invalid JSON')
    }
    if (body.action !== 'uphold' && body.action !== 'overturn') return error(c, 'action must be "uphold" or "overturn"')
    const appeal = await db.getModerationAppeal(c.env.DB, id)
    if (!appeal) return error(c, 'Appeal not found', 404)
    if (appeal.status !== 'pending') return error(c, 'Appeal already resolved', 409)
    const admin = await tryGetAuthContext(c.env, c.req.raw.headers)
    if (!admin) return error(c, 'Unauthorized', 401)

    if (appeal.appeal_type === 'account_ban') {
      let targetBanned = false
      try {
        const target = await createAuth(c.env).api.getUser({ query: { id: appeal.user_id }, headers: c.req.raw.headers })
        targetBanned = target?.banned === true
      } catch {
        return error(c, 'User not found', 404)
      }
      if (body.action === 'uphold' && !targetBanned) {
        const banError = await adminBanUser(c, appeal.user_id, '帳號申訴維持：管理員確認停權')
        if (banError) return banError
      } else if (body.action === 'overturn' && targetBanned) {
        const unbanError = await adminUnbanUser(c, appeal.user_id)
        if (unbanError) return unbanError
      }
    }

    if (appeal.abuse_report_id !== null) {
      const report = await db.getAbuseReport(c.env.DB, appeal.abuse_report_id)
      if (!report) return error(c, 'Moderation report not found', 404)
      await db.resolveAbuseReport(c.env.DB, appeal.abuse_report_id, body.action === 'uphold' ? 'resolved_abuse' : 'resolved_false')
      if (body.action === 'uphold') await db.confirmFlagContent(c.env.DB, report)
      else await db.unflagContent(c.env.DB, report)
    }
    await db.resolveModerationAppeal(
      c.env.DB,
      id,
      body.action === 'uphold' ? 'upheld' : 'overturned',
      { id: admin.user.id, name: admin.user.name?.trim() || null },
      typeof body.review_note === 'string' ? body.review_note.trim() || null : null
    )
    return c.json({ ok: true })
  })
  // 使用 Better Auth admin plugin getUser，不對 DB_AUTH 下自訂 SQL（不變量 11）。
  // 用途：確認某投稿者提交後是否改名換 email，或目前是否已被停權。
  app.get('/api/admin/users/:userId', async c => {
    const denied = await requireAdmin(c)
    if (denied) return denied

    const userId = c.req.param('userId')
    if (!userId) return error(c, 'userId is required', 400)

    try {
      const result = await createAuth(c.env).api.getUser({
        query: { id: userId },
        headers: c.req.raw.headers,
      })
      if (!result) return error(c, 'User not found', 404)
      // 只回傳管理端需要的欄位，不把整個 session 物件洩漏出去
      return c.json({
        id: result.id,
        name: result.name,
        email: result.email,
        role: result.role ?? null,
        banned: result.banned ?? false,
        banReason: result.banReason ?? null,
      })
    } catch {
      return error(c, 'User not found', 404)
    }
  })

  // GET /api/admin/abuse-reports — 管理端查看所有濫用回報
  app.get('/api/admin/abuse-reports', async c => {
    const denied = await requireAdmin(c)
    if (denied) return denied
    const reports = await db.listAbuseReports(c.env.DB)
    return c.json(reports)
  })

  // GET /api/admin/feedback — 管理端私下瀏覽匿名意見回饋。
  app.get('/api/admin/feedback', async c => {
    const denied = await requireAdmin(c)
    if (denied) {
      denied.headers.set('Cache-Control', 'private, no-store')
      denied.headers.set('Vary', 'Cookie')
      return denied
    }
    return c.json(await db.listFeedback(c.env.DB), 200, {
      'Cache-Control': 'private, no-store',
      Vary: 'Cookie',
    })
  })

  // 誤報 → 使用者回報時停權回報者；AI 回報誤報不處置任何人；→ 清除旗標 → resolved_false
  // 確認濫用 → 停權張貼者（ban）→ resolved_abuse（旗標維持）
  //
  // ban 先做，成功後才寫 DB——確保失敗時 review_status 保持 pending，
  // 前端拿到真實錯誤碼而非假的 { ok: true }。
  // ban 操作只有 super-admin（adminAc）的 session 才能通過 Better Auth hasPermission 檢查；
  // admin role（userAc）會得到 FORBIDDEN（403）。APIError 在此 catch 後直接轉譯 status + message，
  // 避免錯誤被 Hono 攔截成 500（例如「You cannot ban yourself」原本就是 400）。
  app.patch('/api/admin/abuse-reports/:id/resolve', async c => {
    const denied = await requireAdmin(c)
    if (denied) return denied

    const id = parseId(c.req.param('id'))
    if (!id) return error(c, 'Invalid ID', 400)

    let body: { action?: unknown; banUser?: unknown }
    try {
      body = await c.req.json()
    } catch {
      return error(c, 'Invalid JSON')
    }
    if (body.action !== 'false_report' && body.action !== 'confirmed_abuse' && body.action !== 'confirmed_broken') {
      return error(c, 'action must be "false_report", "confirmed_abuse", or "confirmed_broken"')
    }
    if (body.banUser !== undefined && typeof body.banUser !== 'boolean') {
      return error(c, 'banUser must be a boolean')
    }

    const report = await db.getAbuseReport(c.env.DB, id)
    if (!report) return error(c, 'Report not found', 404)
    if (report.review_status !== 'pending') return error(c, 'Report already resolved', 409)

    // AI 回報的 reporter_id 是投稿者本人；確認誤報時絕不因同一個人被誤判而停權。
    // banUser=false 只省略停權，不解除既有停權；省略選項時保留原流程。
    const shouldBan = body.banUser !== false && (body.action === 'confirmed_abuse' || (body.action === 'false_report' && report.source !== 'ai' && report.reason !== 'broken_link'))

    if (shouldBan) {
      const targetUserId = body.action === 'false_report' ? report.reporter_id : report.target_author_id
      const banReason = body.action === 'false_report' ? '濫用回報：誤報，已停權' : '發布違規內容：已確認濫用'
      // ban 先做——Better Auth 的 APIError 會帶 statusCode 與 body.message，
      // catch 後直接轉譯回前端（FORBIDDEN 403、BAD_REQUEST 400 等），DB 不更新。
      if (targetUserId) {
        try {
          await createAuth(c.env).api.banUser({
            body: { userId: targetUserId, banReason },
            headers: c.req.raw.headers,
          })
        } catch (banErr) {
          const apiErr = banErr as { statusCode?: number; body?: { message?: string } }
          const status = contentfulStatusCode(apiErr.statusCode)
          const message = apiErr.body?.message ?? 'Ban failed'
          console.error('banUser failed', { reportId: id, action: body.action, caught: banErr })
          return error(c, message, status)
        }
      }
    }

    // ban 成功（或不需要 ban）才更新業務 DB
    if (body.action === 'false_report') {
      await db.resolveAbuseReport(c.env.DB, id, 'resolved_false')
      await db.unflagContent(c.env.DB, report)
    } else if (body.action === 'confirmed_broken') {
      await db.resolveAbuseReport(c.env.DB, id, 'resolved_broken')
      await db.confirmFlagContent(c.env.DB, report)
    } else {
      await db.resolveAbuseReport(c.env.DB, id, 'resolved_abuse')
      await db.confirmFlagContent(c.env.DB, report)
    }

    return c.json({ ok: true })
  })

  app.all('/api/*', c => error(c, 'Not found', 404))
}
