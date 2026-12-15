// 註冊濫用檢舉、申訴、匿名回饋與相關的管理員 API。
import { tryGetAuthContext } from '../auth/authorization'
import { createAuth } from '../auth/createAuth'
import { isDevWithAuth } from '../auth/environment'
import * as db from '../db/queries'
import type { AbuseReportReason, ModerationSubmissionType } from '../db/queries'
import { moderateSubmissionWithDiagnostics } from '../moderation/service'
import type { Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { requireUser } from './requireUser'
import { codePointLength, error, parseId, requireAdmin, requireAppealUser } from './routesShared'
import type { App } from './types'

const CONTENTFUL_STATUS_CODES = [
  100, 102, 103, 200, 201, 202, 203, 206, 207, 208, 226, 300, 301, 302, 303, 305, 306, 307, 308, 400, 401, 402, 403, 404, 405, 406, 407, 408, 409, 410, 411, 412, 413, 414, 415, 416, 417, 418, 421,
  422, 423, 424, 425, 426, 428, 429, 431, 451, 500, 501, 502, 503, 504, 505, 506, 507, 508, 510, 511,
] as const satisfies readonly ContentfulStatusCode[]

function contentfulStatusCode(value: unknown): ContentfulStatusCode {
  return CONTENTFUL_STATUS_CODES.find(status => status === value) ?? 500
}

const FEEDBACK_CATEGORIES = ['bug', 'usability', 'suggestion'] as const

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

const PREVIEW_FIELDS: Record<ModerationSubmissionType, string> = {
  issue: 'description',
  material: 'content',
  opinion: 'summary',
  briefing: 'consensus',
}

function isModerationSubmissionType(value: string): value is ModerationSubmissionType {
  return value === 'issue' || value === 'material' || value === 'opinion' || value === 'briefing'
}

export function registerCommunityRoutes(app: App): void {
  // 登入者可回報濫用，不限角色。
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
      if (isDevWithAuth()) return error(c, 'Account ban appeals cannot be resolved in local development', 403)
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
  // 使用 Better Auth admin plugin getUser，不對 DB_AUTH 下自訂 SQL。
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
        if (isDevWithAuth()) return error(c, 'Account bans are disabled in local development', 403)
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
}
