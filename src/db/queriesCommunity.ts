// 保存及查詢檢舉、審查、申訴與匿名意見回饋，僅操作 ct_* 表。
export type AbuseReportReason = 'spam' | 'hate_speech' | 'defamation' | 'misinformation' | 'other' | 'broken_link'
export type AbuseReportSource = 'user' | 'ai'
export type ModerationPolicyCode = 'spam' | 'sexual_content' | 'hate_speech' | 'defamation' | 'misinformation' | 'illegal'
export type ModerationSubmissionType = 'issue' | 'material' | 'opinion' | 'briefing'
export type AbuseReviewStatus = 'pending' | 'resolved_false' | 'resolved_abuse' | 'resolved_broken'

export type ModerationAppealType = 'rejected_submission' | 'account_ban'
export type ModerationAppealStatus = 'pending' | 'upheld' | 'overturned'
export type FeedbackCategory = 'bug' | 'usability' | 'suggestion'

/** 透過匿名意見回饋送出的內容；不包含任何使用者或請求識別資訊。 */
export interface Feedback {
  id: number
  category: FeedbackCategory
  description: string
  page_path: string
  created_at: string
}

/** 濫用回報記錄（管理端查看用） */
export interface AbuseReport {
  id: number
  reporter_id: string
  reporter_name: string | null
  reporter_email: string
  reason: AbuseReportReason
  issue_id: number | null
  description: string | null
  material_id: number | null
  briefing_id: number | null
  opinion_id: number | null
  review_status: AbuseReviewStatus
  created_at: string
  source: AbuseReportSource
  policy_code: ModerationPolicyCode | null
  submission_type: ModerationSubmissionType | null
  content_snapshot: string | null
  target_user_id: string | null
  /** JOIN 取回的所屬議題 ID；若目標已被級聯刪除則為 null */
  target_issue_id: number | null
  /** JOIN 取回的內容作者 ID（停權張貼者用）；舊資料或已刪除則為 null */
  target_author_id: string | null
}

export interface CreateAbuseReportInput {
  reporter_id: string
  reporter_name: string | null
  reporter_email: string
  reason: AbuseReportReason
  description: string | null
  material_id: number | null
  briefing_id: number | null
  opinion_id: number | null
  issue_id?: number | null
  source?: AbuseReportSource
  policy_code?: ModerationPolicyCode | null
  submission_type?: ModerationSubmissionType | null
  content_snapshot?: string | null
  target_user_id?: string | null
}

type AbuseReportTarget = Pick<CreateAbuseReportInput, 'issue_id' | 'material_id' | 'briefing_id' | 'opinion_id'>

export interface CreateAiModerationReportInput {
  user_id: string
  user_name: string | null
  user_email: string
  policy_code: ModerationPolicyCode
  reason: AbuseReportReason
  submission_type: ModerationSubmissionType
  content_snapshot: string
  description: string
  issue_id: number | null
  material_id: number | null
  briefing_id: number | null
  opinion_id: number | null
}

export interface ModerationAppeal {
  id: number
  user_id: string
  user_name: string | null
  user_email: string
  abuse_report_id: number | null
  appeal_type: ModerationAppealType
  content_snapshot: string | null
  message: string
  status: ModerationAppealStatus
  admin_id: string | null
  admin_name: string | null
  review_note: string | null
  created_at: string
  reviewed_at: string | null
}

export interface MyModerationReport {
  id: number
  policy_code: ModerationPolicyCode
  submission_type: ModerationSubmissionType
  content_snapshot: string
  description: string | null
  review_status: 'pending'
  created_at: string
}
export interface CreateModerationAppealInput {
  user_id: string
  user_name: string | null
  user_email: string
  abuse_report_id: number | null
  appeal_type: ModerationAppealType
  content_snapshot: string | null
  message: string
}

/**
 * 建立一筆濫用回報，並立即將目標內容的 abuse_flagged 設為 1（第 1 次回報即打標）。
 * 使用者回報在單一 D1 batch 內進行去重、INSERT 與打標，避免平行請求留下不一致資料。
 * 呼叫端必須先過 requireUser()。AI 審查回報沒有公開內容列，會以 source='ai'
 * 搭配 target_user_id 與 content_snapshot 保存供管理員複核。
 */
export async function createAbuseReport(db: D1Database, input: CreateAbuseReportInput): Promise<number | null> {
  const source = input.source ?? 'user'
  const target: AbuseReportTarget = {
    issue_id: input.issue_id ?? null,
    material_id: input.material_id ?? null,
    briefing_id: input.briefing_id ?? null,
    opinion_id: input.opinion_id ?? null,
  }
  const targetKey = source === 'user' ? abuseReportTargetKey(target) : null
  const values = [
    input.reporter_id,
    input.reporter_name,
    input.reporter_email,
    input.reason,
    input.description ?? null,
    target.issue_id,
    target.material_id,
    target.briefing_id,
    target.opinion_id,
    source,
    input.policy_code ?? null,
    input.submission_type ?? null,
    input.content_snapshot ?? null,
    input.target_user_id ?? null,
    targetKey,
  ]
  const insert = db
    .prepare(
      source === 'user'
        ? `INSERT INTO ct_abuse_reports (
             reporter_id, reporter_name, reporter_email, reason, description, issue_id, material_id,
             briefing_id, opinion_id, source, policy_code, submission_type, content_snapshot,
             target_user_id, pending_target_key
           )
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
           WHERE NOT EXISTS (
             SELECT 1 FROM ct_abuse_reports
             WHERE source = 'user' AND review_status = 'pending'
               AND issue_id IS ? AND material_id IS ? AND briefing_id IS ? AND opinion_id IS ?
           )`
        : 'INSERT INTO ct_abuse_reports (reporter_id, reporter_name, reporter_email, reason, description, issue_id, material_id, briefing_id, opinion_id, source, policy_code, submission_type, content_snapshot, target_user_id, pending_target_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    )
    .bind(...values, ...(source === 'user' ? [target.issue_id, target.material_id, target.briefing_id, target.opinion_id] : []))

  // AI 投稿在 INSERT 時已帶 abuse_flagged = 3；使用者回報才需要打上待審旗標。
  if (source !== 'user') {
    const { meta } = await insert.run()
    return meta.last_row_id
  }

  const flag = flagContentForPendingReport(db, target)
  const [created] = await db.batch([insert, flag])
  return created?.meta.changes === 1 ? created.meta.last_row_id : null
}

function abuseReportTargetKey(target: AbuseReportTarget): string {
  if (target.issue_id != null) return `issue:${target.issue_id}`
  if (target.material_id != null) return `material:${target.material_id}`
  if (target.briefing_id != null) return `briefing:${target.briefing_id}`
  if (target.opinion_id != null) return `opinion:${target.opinion_id}`
  throw new Error('Abuse report requires exactly one target')
}

function flagContentForPendingReport(db: D1Database, target: AbuseReportTarget): D1PreparedStatement {
  // AND abuse_flagged = 0 防止使用者回報把 AI 遮蔽（3）或管理員確認（2）降級為待審（1）
  if (target.issue_id != null) return db.prepare('UPDATE ct_issues    SET abuse_flagged = 1 WHERE id = ? AND abuse_flagged = 0').bind(target.issue_id)
  if (target.material_id != null) return db.prepare('UPDATE ct_materials SET abuse_flagged = 1 WHERE id = ? AND abuse_flagged = 0').bind(target.material_id)
  if (target.briefing_id != null) return db.prepare('UPDATE ct_briefings SET abuse_flagged = 1 WHERE id = ? AND abuse_flagged = 0').bind(target.briefing_id)
  if (target.opinion_id != null) return db.prepare('UPDATE ct_opinions  SET abuse_flagged = 1 WHERE id = ? AND abuse_flagged = 0').bind(target.opinion_id)
  throw new Error('Abuse report requires exactly one target')
}
/** 建立 AI 審查判定違規的回報，直接指向已寫入且暫時隱藏的投稿列。 */
export async function createAiModerationReport(db: D1Database, input: CreateAiModerationReportInput): Promise<number> {
  const id = await createAbuseReport(db, {
    reporter_id: input.user_id,
    reporter_name: input.user_name,
    reporter_email: input.user_email,
    reason: input.reason,
    description: input.description,
    issue_id: input.issue_id,
    material_id: input.material_id,
    briefing_id: input.briefing_id,
    opinion_id: input.opinion_id,
    source: 'ai',
    policy_code: input.policy_code,
    submission_type: input.submission_type,
    content_snapshot: input.content_snapshot,
    target_user_id: input.user_id,
  })
  if (id === null) throw new Error('AI moderation report unexpectedly deduplicated')
  return id
}

/** 管理端：列出所有濫用回報（按建立時間降冪），LEFT JOIN 取回目標所屬議題與作者 ID。
 *  呼叫端必須先過 requireAdmin()。AI 回報也包含私有投稿快照，供申訴複核。 */
export async function listAbuseReports(db: D1Database): Promise<AbuseReport[]> {
  const { results } = await db
    .prepare(
      `SELECT r.id, r.reporter_id, r.reporter_name, r.reporter_email,
              r.reason, r.description,
              r.issue_id, r.material_id, r.briefing_id, r.opinion_id,
              r.review_status, r.created_at, r.source, r.policy_code,
              r.submission_type, r.content_snapshot, r.target_user_id,
              COALESCE(r.issue_id, m.issue_id, b.issue_id, o.issue_id) AS target_issue_id,
              COALESCE(r.target_user_id, m.author_id, b.author_id, o.author_id) AS target_author_id
       FROM ct_abuse_reports r
       LEFT JOIN ct_materials m ON r.material_id = m.id
       LEFT JOIN ct_briefings b ON r.briefing_id = b.id
       LEFT JOIN ct_opinions  o ON r.opinion_id  = o.id
       ORDER BY r.created_at DESC`
    )
    .all<AbuseReport>()
  return results ?? []
}

/** 建立匿名意見回饋；只持久化表單欄位，不讀取或保存請求者識別資訊。 */
export async function createFeedback(db: D1Database, input: Pick<Feedback, 'category' | 'description' | 'page_path'>): Promise<void> {
  await db.prepare('INSERT INTO ct_feedback (category, description, page_path) VALUES (?, ?, ?)').bind(input.category, input.description, input.page_path).run()
}

/** 管理端按建立時間及 ID 降冪瀏覽匿名意見回饋；呼叫端必須先通過管理員守衛。 */
export async function listFeedback(db: D1Database): Promise<Feedback[]> {
  const { results } = await db.prepare('SELECT id, category, description, page_path, created_at FROM ct_feedback ORDER BY created_at DESC, id DESC').all<Feedback>()
  return results ?? []
}

/** 取單筆濫用回報（含 JOIN 欄位）；管理端審核前先確認 report 存在且 pending。 */
export async function getAbuseReport(db: D1Database, id: number): Promise<AbuseReport | null> {
  return db
    .prepare(
      `SELECT r.id, r.reporter_id, r.reporter_name, r.reporter_email,
              r.reason, r.description,
              r.issue_id, r.material_id, r.briefing_id, r.opinion_id,
              r.review_status, r.created_at, r.source, r.policy_code,
              r.submission_type, r.content_snapshot, r.target_user_id,
              COALESCE(r.issue_id, m.issue_id, b.issue_id, o.issue_id) AS target_issue_id,
              COALESCE(r.target_user_id, m.author_id, b.author_id, o.author_id) AS target_author_id
       FROM ct_abuse_reports r
       LEFT JOIN ct_materials m ON r.material_id = m.id
       LEFT JOIN ct_briefings b ON r.briefing_id = b.id
       LEFT JOIN ct_opinions  o ON r.opinion_id  = o.id
       WHERE r.id = ?`
    )
    .bind(id)
    .first<AbuseReport>()
}

/** 取指定使用者自己的 AI 回報，避免把別人的申訴目標暴露給前端。 */
export async function getAiAbuseReportForUser(db: D1Database, reportId: number, userId: string): Promise<AbuseReport | null> {
  const report = await getAbuseReport(db, reportId)
  return report?.source === 'ai' && report.target_user_id === userId ? report : null
}
/** 只列出登入者自己的待複核 AI 回報；不回傳 reporter 或 target_user 欄位。 */
export async function listPendingAiModerationReportsForUser(db: D1Database, userId: string): Promise<MyModerationReport[]> {
  const { results } = await db
    .prepare(
      `SELECT id, policy_code, submission_type, content_snapshot, description, review_status, created_at
       FROM ct_abuse_reports
       WHERE source = 'ai' AND target_user_id = ? AND review_status = 'pending'
       ORDER BY created_at DESC`
    )
    .bind(userId)
    .all<MyModerationReport>()
  return results ?? []
}

/**
 * 列出登入者目前仍可提出申訴的 AI 回報。
 * 已經有 pending 申訴的回報不再顯示表單，避免使用者重複送件後才看到 409。
 */
export async function listAppealableAiModerationReportsForUser(db: D1Database, userId: string): Promise<MyModerationReport[]> {
  const { results } = await db
    .prepare(
      `SELECT r.id, r.policy_code, r.submission_type, r.content_snapshot,
              r.description, r.review_status, r.created_at
       FROM ct_abuse_reports r
       WHERE r.source = 'ai'
         AND r.target_user_id = ?
         AND r.review_status = 'pending'
         AND NOT EXISTS (
           SELECT 1
           FROM ct_moderation_appeals a
           WHERE a.user_id = ?
             AND a.abuse_report_id = r.id
             AND a.status = 'pending'
         )
       ORDER BY r.created_at DESC`
    )
    .bind(userId, userId)
    .all<MyModerationReport>()
  return results ?? []
}

/** 建立一筆自動審查申訴；呼叫端必須先驗證 report 所屬使用者。 */
export async function createModerationAppeal(db: D1Database, input: CreateModerationAppealInput): Promise<number> {
  const { meta } = await db
    .prepare('INSERT INTO ct_moderation_appeals (user_id, user_name, user_email, abuse_report_id, appeal_type, content_snapshot, message) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(input.user_id, input.user_name, input.user_email, input.abuse_report_id, input.appeal_type, input.content_snapshot ?? null, input.message)
    .run()
  return meta.last_row_id
}

/** 同一回報／帳號不可重複建立待處理申訴。 */
export async function findPendingModerationAppeal(db: D1Database, userId: string, reportId: number | null, appealType: ModerationAppealType): Promise<boolean> {
  const row =
    reportId !== null
      ? await db.prepare("SELECT COUNT(*) AS cnt FROM ct_moderation_appeals WHERE user_id = ? AND abuse_report_id = ? AND status = 'pending'").bind(userId, reportId).first<{ cnt: number }>()
      : await db.prepare("SELECT COUNT(*) AS cnt FROM ct_moderation_appeals WHERE user_id = ? AND appeal_type = ? AND status = 'pending'").bind(userId, appealType).first<{ cnt: number }>()
  return (row?.cnt ?? 0) > 0
}

/** 管理端列出申訴（包含被拒內容快照；僅供管理員 API 使用）。 */
export async function listModerationAppeals(db: D1Database): Promise<ModerationAppeal[]> {
  const { results } = await db
    .prepare(
      `SELECT id, user_id, user_name, user_email, abuse_report_id, appeal_type,
              content_snapshot, message, status, admin_id, admin_name,
              review_note, created_at, reviewed_at
       FROM ct_moderation_appeals
       ORDER BY created_at DESC`
    )
    .all<ModerationAppeal>()
  return results ?? []
}

/** 管理端取單筆申訴，供處理前確認狀態與停權目標。 */
export async function getModerationAppeal(db: D1Database, id: number): Promise<ModerationAppeal | null> {
  return db
    .prepare(
      `SELECT id, user_id, user_name, user_email, abuse_report_id, appeal_type,
              content_snapshot, message, status, admin_id, admin_name,
              review_note, created_at, reviewed_at
       FROM ct_moderation_appeals
       WHERE id = ?`
    )
    .bind(id)
    .first<ModerationAppeal>()
}

/** 更新申訴結果；呼叫端需先完成必要的 Better Auth ban/unban。 */
export async function resolveModerationAppeal(
  db: D1Database,
  id: number,
  status: Exclude<ModerationAppealStatus, 'pending'>,
  admin: { id: string; name: string | null },
  reviewNote: string | null
): Promise<void> {
  await db
    .prepare('UPDATE ct_moderation_appeals SET status = ?, admin_id = ?, admin_name = ?, review_note = ?, reviewed_at = CURRENT_TIMESTAMP WHERE id = ?')
    .bind(status, admin.id, admin.name, reviewNote, id)
    .run()
}

/** 更新濫用回報審核狀態。 */
export async function resolveAbuseReport(db: D1Database, id: number, status: Exclude<AbuseReviewStatus, 'pending'>): Promise<void> {
  await db.prepare('UPDATE ct_abuse_reports SET review_status = ?, pending_target_key = NULL WHERE id = ?').bind(status, id).run()
}

/** 誤報時將目標內容的 abuse_flagged 清回 0。
 * source='user' 誤報只清 1（使用者待審），不降低 AI 遮蔽（3）或管理員確認（2）。
 * source='ai'  誤報只清 3（AI 遮蔽），不干擾使用者待審（1）或確認（2）。*/
export async function unflagContent(db: D1Database, report: Pick<AbuseReport, 'issue_id' | 'material_id' | 'briefing_id' | 'opinion_id' | 'source'>): Promise<void> {
  const flag = report.source === 'ai' ? 3 : 1
  if (report.issue_id != null) await db.prepare('UPDATE ct_issues    SET abuse_flagged = 0 WHERE id = ? AND abuse_flagged = ?').bind(report.issue_id, flag).run()
  if (report.material_id != null) await db.prepare('UPDATE ct_materials SET abuse_flagged = 0 WHERE id = ? AND abuse_flagged = ?').bind(report.material_id, flag).run()
  if (report.briefing_id != null) await db.prepare('UPDATE ct_briefings SET abuse_flagged = 0 WHERE id = ? AND abuse_flagged = ?').bind(report.briefing_id, flag).run()
  if (report.opinion_id != null) await db.prepare('UPDATE ct_opinions  SET abuse_flagged = 0 WHERE id = ? AND abuse_flagged = ?').bind(report.opinion_id, flag).run()
}

/** 確認濫用時將目標內容的 abuse_flagged 設為 2（完全隱藏，不可展開）。 */
export async function confirmFlagContent(db: D1Database, report: Pick<AbuseReport, 'issue_id' | 'material_id' | 'briefing_id' | 'opinion_id'>): Promise<void> {
  if (report.issue_id != null) {
    await db.prepare('UPDATE ct_issues SET abuse_flagged = 2 WHERE id = ?').bind(report.issue_id).run()
  } else if (report.material_id != null) {
    await db.prepare('UPDATE ct_materials SET abuse_flagged = 2 WHERE id = ?').bind(report.material_id).run()
  } else if (report.briefing_id != null) {
    await db.prepare('UPDATE ct_briefings SET abuse_flagged = 2 WHERE id = ?').bind(report.briefing_id).run()
  } else if (report.opinion_id != null) {
    await db.prepare('UPDATE ct_opinions SET abuse_flagged = 2 WHERE id = ?').bind(report.opinion_id).run()
  }
}
