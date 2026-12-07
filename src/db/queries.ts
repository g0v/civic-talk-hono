import { normalizeIssueTags } from '../lib/issueTags'
import { getPublicIssueVoteCounts } from './issueVoteCountCache'
import type { Contribution } from '../lib/contributors'

/** D1 查詢與資料型別 — 所有 SQL 只碰 ct_* 表 */

export type IssueStatus = 'collecting' | 'summarizing' | 'published'
export type Stance = 'pro' | 'con' | 'neutral' | 'unknown'
export type AuthorVisibility = 0 | 1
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

export interface AuthorSnapshotInput {
  author_id: string
  author_name: string | null
  author_email: string
  show_email: boolean
}

export interface SubmissionConsentInput {
  terms_version: string
}

export interface Issue {
  author_public_id?: string | null
  id: number
  title: string | null
  description: string | null
  status: IssueStatus
  polis_id: string | null
  created_at: string
  tags: string[]
  is_closed: 0 | 1
  discussion_end_date: string | null
  closure_reason: string | null
  closure_changed_at: string | null
  abuse_flagged: 0 | 1 | 2 | 3
  /** 建立者的 OAuth 顯示名稱；#9 之前的舊資料或系統建立為 null */
  author_name: string | null
  /** 建立者投稿當下的 email 快照；公開查詢只在 show_email = 1 時回傳 */
  author_email: string | null
}

export interface IssueListItem extends Issue {
  material_count: number
  opinion_count: number
  vote_count: number
  /** 最新活動時間：由寫入路徑維護的 ct_issues 欄位；NULL 表示尚無子內容活動，讀取層 fallback 到 created_at（#77） */
  last_activity_at: string | null
}

/** 議題 + 完整作者快照（僅供管理端；author_id／show_email 不進公開回應） */
export interface IssueWithAuthor extends Issue {
  author_id: string | null
  show_email: AuthorVisibility
  terms_version: string | null
  terms_accepted_at: string | null
}

export interface IssueListItemWithAuthor extends IssueListItem {
  author_id: string | null
  show_email: AuthorVisibility
  terms_version: string | null
  terms_accepted_at: string | null
}

/**
 * 素材的**公開**形狀——含 author_name 供前台顯示（#27），但 author_id 不公開。
 * 查詢一律列舉欄位、不用 SELECT *（防止 SSR state 洩漏 author_id）。
 */
export interface Material {
  author_public_id?: string | null
  id: number
  issue_id: number
  source_name: string | null
  source_url: string | null
  stance: Stance
  content: string | null
  verified_count: number
  created_at: string
  /** 投稿者的 OAuth 顯示名稱；#9 之前的舊資料為 null */
  author_name: string | null
  /** 投稿者投稿當下的 email 快照；公開查詢只在 show_email = 1 時回傳 */
  author_email: string | null
  /** 0 正常、1 使用者回報待審、2 確認濫用、3 AI 違規待複核；公開查詢只回傳必要的顯示狀態 */
  abuse_flagged: 0 | 1 | 2 | 3
}

/** 素材 + 完整作者快照（僅供管理端） */
export interface MaterialWithAuthor extends Material {
  author_id: string | null
  show_email: AuthorVisibility
  terms_version: string | null
  terms_accepted_at: string | null
}

/**
 * 說明頁的**公開**形狀——含 author_name（#27），email 僅在 show_email = 1 時投影。
 * author_id／show_email 不進公開回應或 SSR state。
 */
export interface Briefing {
  author_public_id?: string | null
  id: number
  issue_id: number
  consensus: string | null
  disputes: string | null
  positions: string | null
  narrative: string | null
  opinion_prompt: string | null
  version: number
  created_at: string
  author_name: string | null
  author_email: string | null
  /** 0 正常、1 使用者回報待審、2 確認濫用、3 AI 違規待複核 */
  abuse_flagged: 0 | 1 | 2 | 3
}

/** briefing + 完整作者快照（僅供管理端） */
export interface BriefingWithAuthor extends Briefing {
  author_id: string | null
  show_email: AuthorVisibility
}

/**
 * 意見的**公開**形狀——含 author_name 供前台顯示（#27），但 author_id 不公開。
 * 查詢一律列舉欄位、不用 SELECT *。
 */
export interface Opinion {
  author_public_id?: string | null
  id: number
  issue_id: number
  summary: string | null
  created_at: string
  /** 投稿者的 OAuth 顯示名稱；#9 之前的舊資料為 null */
  author_name: string | null
  /** 投稿者投稿當下的 email 快照；公開查詢只在 show_email = 1 時回傳 */
  author_email: string | null
  /** 0 正常、1 使用者回報待審、2 確認濫用、3 AI 違規待複核 */
  abuse_flagged: 0 | 1 | 2 | 3
}

export type OpinionVoteValue = -1 | 0 | 1

export interface OpinionVoteState {
  /** 公開總回應數，包含作者預設同意票；隱藏意見為 null。 */
  response_count: number | null
  vote_agree: number | null
  vote_disagree: number | null
  vote_pass: number | null
  my_vote: OpinionVoteValue | null
  can_view_vote_distribution: boolean
  can_vote: boolean
  is_author: boolean
}

export interface OpinionWithVote extends Opinion, OpinionVoteState {}

/** 意見 + 完整作者快照（僅供管理端） */
export interface OpinionWithAuthor extends Opinion {
  author_id: string | null
  show_email: AuthorVisibility
  terms_version: string | null
  terms_accepted_at: string | null
}

export interface OpinionWithAuthorAndVote extends OpinionWithAuthor, OpinionVoteState {}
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

export interface AdminStats {
  issues: number
  materials: number
  opinions: number
  briefings: number
}

const PUBLIC_AUTHOR_COLUMNS = 'author_name, CASE WHEN show_email = 1 THEN author_email ELSE NULL END AS author_email'
function contributorColumn(table: string): string {
  return `, CASE WHEN ${table}.abuse_flagged = 0 THEN (SELECT public_id FROM ct_contributors WHERE user_id = ${table}.author_id) ELSE NULL END AS author_public_id`
}
const PRIVATE_AUTHOR_COLUMNS = 'author_id, author_name, author_email, show_email'
const SUBMISSION_CONSENT_COLUMNS = 'terms_version, terms_accepted_at'
const ISSUE_BASE_COLUMNS = 'id, title, description, status, polis_id, created_at, tags, discussion_end_date'
const ISSUE_PUBLIC_COLUMNS = `${ISSUE_BASE_COLUMNS.replace('title', 'CASE WHEN abuse_flagged = 3 THEN NULL ELSE title END AS title').replace('description', 'CASE WHEN abuse_flagged = 3 THEN NULL ELSE description END AS description').replace('tags', "CASE WHEN abuse_flagged = 3 THEN '[]' ELSE COALESCE(tags, '[]') END AS tags")}, is_closed, CASE WHEN abuse_flagged = 3 THEN NULL ELSE closure_reason END AS closure_reason, closure_changed_at, abuse_flagged, ${PUBLIC_AUTHOR_COLUMNS}${contributorColumn('ct_issues')}`
const ISSUE_ADMIN_COLUMNS = `${ISSUE_BASE_COLUMNS}, is_closed, closure_reason, closure_changed_at, ${PRIVATE_AUTHOR_COLUMNS}, ${SUBMISSION_CONSENT_COLUMNS}, abuse_flagged${contributorColumn('ct_issues')}`
const ISSUE_COUNT_SUBQUERIES = `
  (SELECT COUNT(*) FROM ct_materials WHERE issue_id = ct_issues.id AND abuse_flagged IN (0, 1)) AS material_count,
  (SELECT COUNT(*) FROM ct_opinions  WHERE issue_id = ct_issues.id AND abuse_flagged IN (0, 1)) AS opinion_count`

/** #77：last_activity_at 由寫入路徑維護；NULL（尚無子內容活動）在 SQL 層 fallback 到 created_at */
const ISSUE_LAST_ACTIVITY_COLUMN = 'COALESCE(last_activity_at, created_at) AS last_activity_at'
const TAIPEI_TODAY = "date('now', '+8 hours')"
// 台北日期含截止當天；放在寫入陳述式內可防跨午夜或管理員改期競態。
export const DISCUSSION_OPEN = `(i.discussion_end_date IS NULL OR i.discussion_end_date >= ${TAIPEI_TODAY})`

export async function isIssueDiscussionOpen(db: D1Database, issueId: number): Promise<boolean | null> {
  const row = await db.prepare(`SELECT ${DISCUSSION_OPEN} AS is_open FROM ct_issues i WHERE i.id = ?`).bind(issueId).first<{ is_open: number }>()
  return row ? row.is_open === 1 : null
}

type IssueRow<T extends { tags: string[] }> = Omit<T, 'tags'> & { tags: string | null }

function parseIssueTagsColumn(tags: string | null): string[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(tags ?? '[]')
  } catch {
    return []
  }

  if (!Array.isArray(parsed) || !parsed.every(tag => typeof tag === 'string')) return []
  return normalizeIssueTags(parsed)
}

function issueFromRow<T extends { tags: string | null }>(row: T): Omit<T, 'tags'> & { tags: string[] } {
  const { tags, ...fields } = row
  return { ...fields, tags: parseIssueTagsColumn(tags) }
}

export async function listIssues(db: D1Database, requestUrl?: string | URL): Promise<IssueListItem[]> {
  const { results } = await db
    .prepare(`SELECT ${ISSUE_PUBLIC_COLUMNS}, ${ISSUE_COUNT_SUBQUERIES}, ${ISSUE_LAST_ACTIVITY_COLUMN} FROM ct_issues WHERE abuse_flagged IN (0, 1, 3) ORDER BY created_at DESC`)
    .all<IssueRow<Omit<IssueListItem, 'vote_count'>>>()
  if (!results?.length) return []
  const voteCounts = await getPublicIssueVoteCounts(db, requestUrl)
  return (results ?? []).map(row => ({ ...issueFromRow(row), vote_count: voteCounts.get(row.id) ?? 0 }))
}

/** 管理端專用：回傳完整作者快照。呼叫端必須先確認請求者是管理員。 */
export async function listIssuesWithAuthor(db: D1Database, requestUrl?: string | URL): Promise<IssueListItemWithAuthor[]> {
  const { results } = await db
    .prepare(`SELECT ${ISSUE_ADMIN_COLUMNS}, ${ISSUE_COUNT_SUBQUERIES}, ${ISSUE_LAST_ACTIVITY_COLUMN} FROM ct_issues ORDER BY created_at DESC`)
    .all<IssueRow<Omit<IssueListItemWithAuthor, 'vote_count'>>>()
  if (!results?.length) return []
  const voteCounts = await getPublicIssueVoteCounts(db, requestUrl)
  return (results ?? []).map(row => ({ ...issueFromRow(row), vote_count: voteCounts.get(row.id) ?? 0 }))
}

/**
 * 🚫 不要改回 `SELECT *`：這支的結果會經 getIssueDetail() 流進 SSR 注入的
 * window.__SSR_STATE__。author_name 已在公開欄位（#27），但 author_id 仍不得洩漏。
 */
export async function getIssue(db: D1Database, id: number): Promise<Issue | null> {
  const row = await db.prepare(`SELECT ${ISSUE_PUBLIC_COLUMNS} FROM ct_issues WHERE id = ? AND abuse_flagged IN (0, 1, 3)`).bind(id).first<IssueRow<Issue>>()
  return row ? issueFromRow(row) : null
}

/**
 * #77：議題有非隱藏的子內容活動（素材／意見／說明頁的新增或更新）時更新
 * ct_issues.last_activity_at。moderation-hidden（abuse_flagged = 3）的投稿
 * 不算活動——與 migration 0011 回填（IN (0, 1)）及公開查詢
 * material_count／opinion_count 的口徑一致。呼叫端負責 gating。
 */
async function touchIssueActivity(db: D1Database, issueId: number): Promise<void> {
  await db.prepare('UPDATE ct_issues SET last_activity_at = CURRENT_TIMESTAMP WHERE id = ?').bind(issueId).run()
}

export async function createIssue(
  db: D1Database,
  input: {
    title: string
    description?: string
    polis_id?: string | null
    tags?: string[]
    discussion_end_date?: string | null
  } & AuthorSnapshotInput &
    SubmissionConsentInput,
  options: { moderationHidden?: boolean } = {}
): Promise<number | null> {
  const { meta } = await db
    .prepare(
      `WITH deadline(discussion_end_date) AS (VALUES (?))
       INSERT INTO ct_issues (title, description, polis_id, tags, discussion_end_date, author_id, author_name, author_email, show_email, terms_version, terms_accepted_at, abuse_flagged)
       SELECT ?, ?, ?, ?, discussion_end_date, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, ?
       FROM deadline WHERE discussion_end_date IS NULL OR discussion_end_date >= ${TAIPEI_TODAY}`
    )
    .bind(
      input.discussion_end_date ?? null,
      input.title,
      input.description ?? '',
      input.polis_id ?? null,
      JSON.stringify(normalizeIssueTags(input.tags ?? [])),
      input.author_id,
      input.author_name,
      input.author_email,
      input.show_email ? 1 : 0,
      input.terms_version,
      options.moderationHidden ? 3 : 0
    )
    .run()
  if (meta.changes === 0) return null
  await registerContributor(db, input.author_id)
  return meta.last_row_id
}

export async function updateIssue(
  db: D1Database,
  id: number,
  input: {
    title: string
    description?: string
    status?: IssueStatus
    polis_id?: string | null
    tags?: string[]
  }
): Promise<void> {
  if (input.tags === undefined) {
    await db
      .prepare('UPDATE ct_issues SET title = ?, description = ?, status = ?, polis_id = ? WHERE id = ?')
      .bind(input.title, input.description ?? '', input.status ?? 'collecting', input.polis_id ?? null, id)
      .run()
    return
  }

  await db
    .prepare('UPDATE ct_issues SET title = ?, description = ?, status = ?, polis_id = ?, tags = ? WHERE id = ?')
    .bind(input.title, input.description ?? '', input.status ?? 'collecting', input.polis_id ?? null, JSON.stringify(normalizeIssueTags(input.tags)), id)
    .run()
}

export async function updateIssueDeadline(db: D1Database, id: number, date: string | null): Promise<'updated' | 'missing' | 'past'> {
  const [result, existing] = await db.batch<{ id: number }>([
    db.prepare(`UPDATE ct_issues SET discussion_end_date = ? WHERE id = ? AND (? IS NULL OR ? >= ${TAIPEI_TODAY})`).bind(date, id, date, date),
    db.prepare('SELECT id FROM ct_issues WHERE id = ?').bind(id),
  ])
  if (result.meta.changes > 0) return 'updated'
  return existing.results.length ? 'past' : 'missing'
}

/** 原子更新最近一次結案／重開理由，不改變內容處理狀態或活動時間。 */
export async function transitionIssueClosure(db: D1Database, id: number, closed: boolean, reason: string): Promise<'updated' | 'missing' | 'conflict'> {
  const result = await db
    .prepare('UPDATE ct_issues SET is_closed = ?, closure_reason = ?, closure_changed_at = CURRENT_TIMESTAMP WHERE id = ? AND is_closed = ?')
    .bind(closed ? 1 : 0, reason, id, closed ? 0 : 1)
    .run()
  if (result.meta.changes > 0) return 'updated'

  const existing = await db.prepare('SELECT id FROM ct_issues WHERE id = ?').bind(id).first<{ id: number }>()
  return existing ? 'conflict' : 'missing'
}

export async function deleteIssueCascade(db: D1Database, id: number): Promise<void> {
  await db.prepare('DELETE FROM ct_opinion_votes WHERE opinion_id IN (SELECT id FROM ct_opinions WHERE issue_id = ?)').bind(id).run()
  await db.prepare('DELETE FROM ct_opinions WHERE issue_id = ?').bind(id).run()
  await db.prepare('DELETE FROM ct_briefings WHERE issue_id = ?').bind(id).run()
  await db.prepare('DELETE FROM ct_materials WHERE issue_id = ?').bind(id).run()
  await db.prepare('DELETE FROM ct_issues WHERE id = ?').bind(id).run()
}

const MATERIAL_BASE_COLUMNS = 'id, issue_id, source_name, source_url, stance, content, verified_count, created_at, abuse_flagged'
const MATERIAL_PUBLIC_COLUMNS =
  'id, issue_id, source_name, source_url, stance, CASE WHEN abuse_flagged = 3 THEN NULL ELSE content END AS content, verified_count, created_at, abuse_flagged, ' +
  PUBLIC_AUTHOR_COLUMNS +
  contributorColumn('ct_materials')
const MATERIAL_ADMIN_COLUMNS = `${MATERIAL_BASE_COLUMNS}, ${PRIVATE_AUTHOR_COLUMNS}, ${SUBMISSION_CONSENT_COLUMNS}${contributorColumn('ct_materials')}`

export async function listMaterials(db: D1Database, issueId: number): Promise<Material[]> {
  const { results } = await db
    .prepare(`SELECT ${MATERIAL_PUBLIC_COLUMNS} FROM ct_materials WHERE issue_id = ? AND abuse_flagged IN (0, 1, 3) ORDER BY created_at DESC, id DESC`)
    .bind(issueId)
    .all<Material>()
  return results ?? []
}

/** 管理端專用：回傳完整作者快照。呼叫端必須先過 requireAdmin()。 */
export async function listMaterialsWithAuthor(db: D1Database, issueId: number): Promise<MaterialWithAuthor[]> {
  const { results } = await db.prepare(`SELECT ${MATERIAL_ADMIN_COLUMNS} FROM ct_materials WHERE issue_id = ? ORDER BY created_at DESC, id DESC`).bind(issueId).all<MaterialWithAuthor>()
  return results ?? []
}

export async function createMaterial(
  db: D1Database,
  issueId: number,
  input: {
    source_name?: string
    source_url?: string
    stance?: Stance
    content: string
  } & AuthorSnapshotInput &
    SubmissionConsentInput,
  options: { moderationHidden?: boolean; skipStatusTransition?: boolean } = {}
): Promise<number | null> {
  const { meta } = await db
    .prepare(
      `INSERT INTO ct_materials (issue_id, source_name, source_url, stance, content, author_id, author_name, author_email, show_email, terms_version, terms_accepted_at, abuse_flagged)
       SELECT i.id, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, ? FROM ct_issues i WHERE i.id = ? AND ${DISCUSSION_OPEN}`
    )
    .bind(
      input.source_name ?? '',
      input.source_url ?? '',
      input.stance ?? 'unknown',
      input.content,
      input.author_id,
      input.author_name,
      input.author_email,
      input.show_email ? 1 : 0,
      input.terms_version,
      options.moderationHidden ? 3 : 0,
      issueId
    )
    .run()
  if (meta.changes === 0) return null
  // 隱藏投稿不算活動（#77）：只有非隱藏投稿才更新 last_activity_at，
  // 與 migration 0011 回填（abuse_flagged IN (0, 1)）的口徑一致。
  // skipStatusTransition 只影響狀態轉換，不影響此判斷。
  if (!options.moderationHidden) {
    await touchIssueActivity(db, issueId)
  }
  if (!options.skipStatusTransition) {
    await db.prepare("UPDATE ct_issues SET status = 'summarizing' WHERE id = ? AND status = 'collecting'").bind(issueId).run()
  }
  await registerContributor(db, input.author_id)
  return meta.last_row_id
}

export async function deleteMaterial(db: D1Database, id: number): Promise<void> {
  await db.prepare('DELETE FROM ct_materials WHERE id = ?').bind(id).run()
}

const BRIEFING_BASE_COLUMNS = 'id, issue_id, consensus, disputes, positions, narrative, opinion_prompt, version, created_at, abuse_flagged'
const BRIEFING_PUBLIC_COLUMNS = `${BRIEFING_BASE_COLUMNS}, ${PUBLIC_AUTHOR_COLUMNS}${contributorColumn('ct_briefings')}`
const BRIEFING_ADMIN_COLUMNS = `${BRIEFING_BASE_COLUMNS}, ${PRIVATE_AUTHOR_COLUMNS}${contributorColumn('ct_briefings')}`
const PUBLIC_BRIEFING_ORDER = 'abuse_flagged IN (0, 1) ORDER BY version DESC LIMIT 1'

export async function getLatestBriefing(db: D1Database, issueId: number): Promise<Briefing | null> {
  return db.prepare(`SELECT ${BRIEFING_PUBLIC_COLUMNS} FROM ct_briefings WHERE issue_id = ? AND ${PUBLIC_BRIEFING_ORDER}`).bind(issueId).first<Briefing>()
}

export async function getLatestBriefingWithAuthor(db: D1Database, issueId: number): Promise<BriefingWithAuthor | null> {
  return db.prepare(`SELECT ${BRIEFING_ADMIN_COLUMNS} FROM ct_briefings WHERE issue_id = ? ORDER BY version DESC LIMIT 1`).bind(issueId).first<BriefingWithAuthor>()
}

type EmbedByline = {
  readonly author_name: string | null
  readonly author_public_id: string | null
}

export type EmbedIssue = Readonly<Pick<Issue, 'id' | 'title' | 'description' | 'status' | 'is_closed' | 'closure_reason' | 'closure_changed_at' | 'discussion_end_date'>> & EmbedByline
export type EmbedBriefing = Readonly<Pick<Briefing, 'version' | 'created_at' | 'narrative' | 'consensus' | 'disputes' | 'positions'>> & EmbedByline
export type EmbedOpinion = Readonly<Pick<Opinion, 'id' | 'summary' | 'created_at'>> & EmbedByline

const EMBED_ISSUE_COLUMNS = `ct_issues.id, title, description, status, is_closed, closure_reason, closure_changed_at, discussion_end_date, ct_issues.author_name${contributorColumn('ct_issues')}`
const LATEST_PUBLIC_BRIEFING = `SELECT id FROM ct_briefings WHERE issue_id = ct_issues.id AND ${PUBLIC_BRIEFING_ORDER}`

export function getEmbedIssue(db: D1Database, id: number) {
  return db.prepare(`SELECT ${EMBED_ISSUE_COLUMNS} FROM ct_issues WHERE id = ? AND abuse_flagged = 0`).bind(id).first<EmbedIssue>()
}

export async function getEmbedBriefing(db: D1Database, id: number): Promise<{ issue: EmbedIssue; briefing: EmbedBriefing | null } | null> {
  type Row = EmbedIssue &
    Omit<EmbedBriefing, 'version' | 'created_at' | keyof EmbedByline> & {
      readonly briefing_version: number | null
      readonly briefing_created_at: string | null
      readonly briefing_author_name: string | null
      readonly briefing_author_public_id: string | null
    }
  const row = await db
    .prepare(`SELECT ${EMBED_ISSUE_COLUMNS}, b.version AS briefing_version, b.created_at AS briefing_created_at,
       b.narrative, b.consensus, b.disputes, b.positions, b.author_name AS briefing_author_name,
       (SELECT public_id FROM ct_contributors WHERE user_id = b.author_id) AS briefing_author_public_id
      FROM ct_issues
      LEFT JOIN ct_briefings b ON b.id = (${LATEST_PUBLIC_BRIEFING}) AND b.abuse_flagged = 0
      WHERE ct_issues.id = ? AND ct_issues.abuse_flagged = 0`)
    .bind(id)
    .first<Row>()
  if (!row) return null
  const { briefing_version, briefing_created_at, briefing_author_name, briefing_author_public_id, narrative, consensus, disputes, positions, ...issue } = row
  const briefing =
    briefing_version === null || briefing_created_at === null
      ? null
      : { version: briefing_version, created_at: briefing_created_at, narrative, consensus, disputes, positions, author_name: briefing_author_name, author_public_id: briefing_author_public_id }
  return { issue, briefing }
}

/** 留白（未提供或只有空白字元）代表沿用上一版，不是清空——見 issue #71。 */
function blankToNull(value: string | undefined): string | null {
  const trimmed = value?.trim()
  return trimmed ? trimmed : null
}

export async function createBriefing(
  db: D1Database,
  issueId: number,
  author: AuthorSnapshotInput,
  input: {
    consensus?: string
    disputes?: string
    positions?: string
    narrative?: string
    opinion_prompt?: string
  },
  options: { moderationHidden?: boolean; skipStatusTransition?: boolean } = {}
): Promise<number | null> {
  // 版本計算與 INSERT 必須是同一個 SQL statement；拆成 MAX(version) + INSERT 時，
  // 兩個同時投稿可能選到同一版號。
  //
  // 留白欄位沿用上一個乾淨版本（#71）：志願者只更新部分區塊時，
  // 其餘區塊不得被空字串覆蓋。prev 限定 abuse_flagged = 0，避免把待審（1）、
  // 已確認違規（2）或 AI 遮蔽（3）的文字複製成新的未標記版本——繼承的內容
  // 不會再經過投稿審查，所以來源必須是已通過所有現有審查的版本。
  //
  // ⚠️ 版號與繼承來源必須分開查：版號一律取「全部版本」的 MAX，若跟著 prev
  // 的 abuse_flagged 過濾走，最新版被遮蔽時會算出重複版號，撞上 0010 的
  // UNIQUE (issue_id, version) 而讓整個議題的 briefing POST 壞掉。
  const inserted = await db
    .prepare(
      `INSERT INTO ct_briefings (
         issue_id, consensus, disputes, positions, narrative, opinion_prompt, version,
         author_id, author_name, author_email, show_email, abuse_flagged
       )
       SELECT i.id,
              COALESCE(?, prev.consensus, ''),
              COALESCE(?, prev.disputes, ''),
              COALESCE(?, prev.positions, ''),
              COALESCE(?, prev.narrative, ''),
              COALESCE(?, prev.opinion_prompt, ''),
              COALESCE((SELECT MAX(version) FROM ct_briefings WHERE issue_id = i.id), 0) + 1,
              ?, ?, ?, ?, ?
       FROM ct_issues i
       LEFT JOIN (
         SELECT consensus, disputes, positions, narrative, opinion_prompt
         FROM ct_briefings
         WHERE issue_id = ? AND abuse_flagged = 0
         ORDER BY version DESC
         LIMIT 1
       ) AS prev ON 1 = 1
       WHERE i.id = ? AND ${DISCUSSION_OPEN}
       RETURNING version`
    )
    .bind(
      blankToNull(input.consensus),
      blankToNull(input.disputes),
      blankToNull(input.positions),
      blankToNull(input.narrative),
      blankToNull(input.opinion_prompt),
      author.author_id,
      author.author_name,
      author.author_email,
      author.show_email ? 1 : 0,
      options.moderationHidden ? 3 : 0,
      issueId,
      issueId
    )
    .first<{ version: number }>()
  if (!inserted) return null
  // 隱藏投稿不算活動（#77）：只有非隱藏投稿才更新 last_activity_at，
  // 與 migration 0011 回填（abuse_flagged IN (0, 1)）的口徑一致。
  if (!options.moderationHidden) {
    await touchIssueActivity(db, issueId)
  }
  if (!options.skipStatusTransition) {
    await db.prepare("UPDATE ct_issues SET status = 'published' WHERE id = ? AND status IN ('collecting', 'summarizing')").bind(issueId).run()
  }
  await registerContributor(db, author.author_id)
  return inserted.version
}

export async function getBriefingIdByVersion(db: D1Database, issueId: number, version: number): Promise<number | null> {
  const row = await db.prepare('SELECT id FROM ct_briefings WHERE issue_id = ? AND version = ?').bind(issueId, version).first<{ id: number }>()
  return row?.id ?? null
}

export async function updateLatestBriefing(
  db: D1Database,
  issueId: number,
  input: {
    consensus?: string
    disputes?: string
    positions?: string
    narrative?: string
  }
): Promise<boolean> {
  const existing = await getLatestBriefing(db, issueId)
  if (!existing) return false
  // 留白欄位保留原值（#71）；管理端沒有「清空某區塊」的 UI，
  // 全部送空字串等於誤刪已發布內容。opinion_prompt 不在 SET 內，本來就不受影響。
  await db
    .prepare(
      `UPDATE ct_briefings SET
         consensus = COALESCE(?, consensus),
         disputes  = COALESCE(?, disputes),
         positions = COALESCE(?, positions),
         narrative = COALESCE(?, narrative)
       WHERE id = ?`
    )
    .bind(blankToNull(input.consensus), blankToNull(input.disputes), blankToNull(input.positions), blankToNull(input.narrative), existing.id)
    .run()
  // 這裡無條件 touch：getLatestBriefing() 已過濾 abuse_flagged IN (0, 1)，
  // UPDATE 只會觸及非隱藏列，本來就符合「隱藏投稿不算活動」的口徑（#77）。
  await touchIssueActivity(db, issueId)
  return true
}

const OPINION_BASE_COLUMNS = 'id, issue_id, summary, created_at, abuse_flagged'
const OPINION_PUBLIC_COLUMNS = 'id, issue_id, CASE WHEN abuse_flagged = 3 THEN NULL ELSE summary END AS summary, created_at, abuse_flagged, ' + PUBLIC_AUTHOR_COLUMNS + contributorColumn('ct_opinions')
const OPINION_ADMIN_COLUMNS = `${OPINION_BASE_COLUMNS}, ${PRIVATE_AUTHOR_COLUMNS}, ${SUBMISSION_CONSENT_COLUMNS}${contributorColumn('ct_opinions')}`

export interface OpinionExportRow {
  id: number
  summary: string | null
  created_at: string
  author_id: string | null
  agrees: number
  disagrees: number
}

interface OpinionVoteRow {
  author_public_id?: string | null
  id: number
  issue_id: number
  summary: string | null
  created_at: string
  author_name: string | null
  author_email: string | null
  abuse_flagged: 0 | 1 | 2 | 3
  author_id?: string | null
  show_email?: AuthorVisibility
  terms_version?: string | null
  terms_accepted_at?: string | null
  response_count: number | null
  vote_agree: number | null
  vote_disagree: number | null
  vote_pass: number | null
  my_vote: number | null
  can_view_vote_distribution: number
  can_vote: number
  is_author: number
}

function opinionVoteCte(voteScope: 'issue' | 'opinion'): string {
  const voteScopePredicate = voteScope === 'issue' ? 'opinion_id IN (SELECT id FROM ct_opinions WHERE issue_id = ?)' : 'opinion_id = ?'
  return `
  WITH params AS (SELECT ? AS viewer_id),
  viewer_vote AS (
    SELECT opinion_id, value FROM ct_opinion_votes
    WHERE voter_id = (SELECT viewer_id FROM params)
  ),
  vote_counts AS (
    SELECT opinion_id,
      SUM(CASE WHEN value = 1 THEN 1 ELSE 0 END) AS agree_count,
      SUM(CASE WHEN value = -1 THEN 1 ELSE 0 END) AS disagree_count,
      SUM(CASE WHEN value = 0 THEN 1 ELSE 0 END) AS pass_count
    FROM ct_opinion_votes
    WHERE ${voteScopePredicate}
    GROUP BY opinion_id
  )`
}

const OPINION_RESPONSE_COUNT = 'COALESCE(vc.agree_count, 0) + COALESCE(vc.disagree_count, 0) + COALESCE(vc.pass_count, 0) + CASE WHEN o.author_id IS NOT NULL THEN 1 ELSE 0 END'

const OPINION_VOTE_FIELDS = `
  CASE WHEN o.abuse_flagged IN (0, 1) THEN ${OPINION_RESPONSE_COUNT} ELSE NULL END AS response_count,
  CASE WHEN params.viewer_id IS NOT NULL AND o.abuse_flagged IN (0, 1)
      AND (o.author_id = params.viewer_id OR vv.opinion_id IS NOT NULL)
    THEN COALESCE(vc.agree_count, 0) + CASE WHEN o.author_id IS NOT NULL THEN 1 ELSE 0 END ELSE NULL END AS vote_agree,
  CASE WHEN params.viewer_id IS NOT NULL AND o.abuse_flagged IN (0, 1)
      AND (o.author_id = params.viewer_id OR vv.opinion_id IS NOT NULL)
    THEN COALESCE(vc.disagree_count, 0) ELSE NULL END AS vote_disagree,
  CASE WHEN params.viewer_id IS NOT NULL AND o.abuse_flagged IN (0, 1)
      AND (o.author_id = params.viewer_id OR vv.opinion_id IS NOT NULL)
    THEN COALESCE(vc.pass_count, 0) ELSE NULL END AS vote_pass,
  CASE WHEN o.author_id = params.viewer_id THEN NULL ELSE vv.value END AS my_vote,
  CASE WHEN params.viewer_id IS NOT NULL AND o.abuse_flagged IN (0, 1)
      AND (o.author_id = params.viewer_id OR vv.opinion_id IS NOT NULL) THEN 1 ELSE 0 END AS can_view_vote_distribution,
  CASE WHEN o.abuse_flagged IN (0, 1) AND ${DISCUSSION_OPEN}
      AND (params.viewer_id IS NULL OR o.author_id IS NULL OR o.author_id <> params.viewer_id) THEN 1 ELSE 0 END AS can_vote,
  CASE WHEN params.viewer_id IS NOT NULL AND o.author_id = params.viewer_id THEN 1 ELSE 0 END AS is_author`

function normalizeOpinionVoteState(row: OpinionVoteRow): OpinionVoteState {
  return {
    response_count: typeof row.response_count === 'number' ? row.response_count : null,
    vote_agree: typeof row.vote_agree === 'number' ? row.vote_agree : null,
    vote_disagree: typeof row.vote_disagree === 'number' ? row.vote_disagree : null,
    vote_pass: typeof row.vote_pass === 'number' ? row.vote_pass : null,
    my_vote: row.my_vote === -1 || row.my_vote === 0 || row.my_vote === 1 ? row.my_vote : null,
    can_view_vote_distribution: row.can_view_vote_distribution === 1,
    can_vote: row.can_vote === 1,
    is_author: row.is_author === 1,
  }
}

function normalizeOpinionVote(row: OpinionVoteRow): OpinionWithVote {
  return {
    id: row.id,
    issue_id: row.issue_id,
    summary: row.summary,
    created_at: row.created_at,
    author_name: row.author_name,
    author_email: row.author_email,
    author_public_id: row.author_public_id ?? null,
    abuse_flagged: row.abuse_flagged,
    ...normalizeOpinionVoteState(row),
  }
}

function normalizeOpinionAuthorVote(row: OpinionVoteRow): OpinionWithAuthorAndVote {
  return {
    ...normalizeOpinionVote(row),
    author_id: row.author_id ?? null,
    show_email: row.show_email ?? 0,
    terms_version: row.terms_version ?? null,
    terms_accepted_at: row.terms_accepted_at ?? null,
  }
}

function opinionVoteOrder(sort: 'recent' | 'responses'): string {
  return sort === 'responses' ? `${OPINION_RESPONSE_COUNT} DESC, o.created_at DESC, o.id DESC` : 'o.created_at DESC, o.id DESC'
}

export async function listOpinionsForViewer(db: D1Database, issueId: number, viewerId: string | null, sort: 'recent' | 'responses' = 'recent'): Promise<OpinionWithVote[]> {
  const query = `${opinionVoteCte('issue')}
    SELECT o.id, o.issue_id, CASE WHEN o.abuse_flagged = 3 THEN NULL ELSE o.summary END AS summary,
      o.created_at, o.abuse_flagged, o.author_name,
      CASE WHEN o.show_email = 1 THEN o.author_email ELSE NULL END AS author_email${contributorColumn('o')},
      ${OPINION_VOTE_FIELDS}
    FROM ct_opinions o JOIN ct_issues i ON i.id = o.issue_id CROSS JOIN params
    LEFT JOIN viewer_vote vv ON vv.opinion_id = o.id
    LEFT JOIN vote_counts vc ON vc.opinion_id = o.id
    WHERE o.issue_id = ? AND o.abuse_flagged IN (0, 1, 3)
    ORDER BY ${opinionVoteOrder(sort)}`
  const { results } = await db.prepare(query).bind(viewerId, issueId, issueId).all<OpinionVoteRow>()
  return (results ?? []).map(normalizeOpinionVote)
}

export async function listOpinionsWithAuthorForViewer(db: D1Database, issueId: number, viewerId: string | null, sort: 'recent' | 'responses' = 'recent'): Promise<OpinionWithAuthorAndVote[]> {
  const query = `${opinionVoteCte('issue')}
    SELECT o.id, o.issue_id, o.summary, o.created_at, o.abuse_flagged,
      o.author_id, o.author_name, o.author_email, o.show_email, o.terms_version, o.terms_accepted_at${contributorColumn('o')},
      ${OPINION_VOTE_FIELDS}
    FROM ct_opinions o JOIN ct_issues i ON i.id = o.issue_id CROSS JOIN params
    LEFT JOIN viewer_vote vv ON vv.opinion_id = o.id
    LEFT JOIN vote_counts vc ON vc.opinion_id = o.id
    WHERE o.issue_id = ?
    ORDER BY ${opinionVoteOrder(sort)}`
  const { results } = await db.prepare(query).bind(viewerId, issueId, issueId).all<OpinionVoteRow>()
  return (results ?? []).map(normalizeOpinionAuthorVote)
}

export async function getOpinionVoteState(db: D1Database, opinionId: number, viewerId: string): Promise<OpinionVoteState | null> {
  const query = `${opinionVoteCte('opinion')}
    SELECT ${OPINION_VOTE_FIELDS}
    FROM ct_opinions o JOIN ct_issues i ON i.id = o.issue_id CROSS JOIN params
    LEFT JOIN viewer_vote vv ON vv.opinion_id = o.id
    LEFT JOIN vote_counts vc ON vc.opinion_id = o.id
    WHERE o.id = ?`
  const row = await db.prepare(query).bind(viewerId, opinionId, opinionId).first<OpinionVoteRow>()
  return row ? normalizeOpinionVoteState(row) : null
}

export type OpinionVoteMutationError = 'not_found' | 'author' | 'not_voteable' | 'no_vote' | 'discussion_ended'

export async function upsertOpinionVote(
  db: D1Database,
  opinionId: number,
  voterId: string,
  value: OpinionVoteValue
): Promise<{ state: OpinionVoteState } | { error: Exclude<OpinionVoteMutationError, 'no_vote'> }> {
  const opinion = await db.prepare('SELECT author_id, abuse_flagged FROM ct_opinions WHERE id = ?').bind(opinionId).first<{ author_id: string | null; abuse_flagged: number }>()
  if (!opinion) return { error: 'not_found' }
  if (opinion.author_id !== null && opinion.author_id === voterId) return { error: 'author' }
  if (opinion.abuse_flagged !== 0 && opinion.abuse_flagged !== 1) return { error: 'not_voteable' }
  const result = await db
    .prepare(
      `INSERT INTO ct_opinion_votes (opinion_id, voter_id, value, created_at, updated_at)
       SELECT o.id, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
       FROM ct_opinions o JOIN ct_issues i ON i.id = o.issue_id WHERE o.id = ? AND ${DISCUSSION_OPEN}
       ON CONFLICT(opinion_id, voter_id) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`
    )
    .bind(voterId, value, opinionId)
    .run()
  const state = await getOpinionVoteState(db, opinionId, voterId)
  if (!state) return { error: 'not_found' }
  if (result.meta.changes === 0) return { error: 'discussion_ended' }
  return { state }
}

export async function deleteOpinionVote(db: D1Database, opinionId: number, voterId: string): Promise<{ state: OpinionVoteState } | { error: OpinionVoteMutationError }> {
  const [result, eligibility] = await db.batch<{ discussion_open: number }>([
    db.prepare(`DELETE FROM ct_opinion_votes WHERE opinion_id = ? AND voter_id = ? AND opinion_id IN (
      SELECT o.id FROM ct_opinions o JOIN ct_issues i ON i.id = o.issue_id WHERE o.id = ? AND ${DISCUSSION_OPEN}
    )`).bind(opinionId, voterId, opinionId),
    db.prepare(`SELECT ${DISCUSSION_OPEN} AS discussion_open FROM ct_opinions o JOIN ct_issues i ON i.id = o.issue_id WHERE o.id = ?`).bind(opinionId),
  ])
  if (result.meta.changes === 0) {
    const opinion = eligibility.results[0]
    if (!opinion) return { error: 'not_found' }
    return { error: opinion.discussion_open ? 'no_vote' : 'discussion_ended' }
  }
  const state = await getOpinionVoteState(db, opinionId, voterId)
  return state ? { state } : { error: 'not_found' }
}

export async function listOpinionsForExport(db: D1Database, issueId: number): Promise<OpinionExportRow[]> {
  const query = `${opinionVoteCte('issue')}
    SELECT o.id, o.summary, o.created_at, o.author_id,
      COALESCE(vc.agree_count, 0) + CASE WHEN o.author_id IS NOT NULL THEN 1 ELSE 0 END AS agrees,
      COALESCE(vc.disagree_count, 0) AS disagrees
    FROM ct_opinions o CROSS JOIN params
    LEFT JOIN vote_counts vc ON vc.opinion_id = o.id
    WHERE o.issue_id = ? AND o.abuse_flagged IN (0, 1)
    ORDER BY o.created_at ASC, o.id ASC`
  const { results } = await db.prepare(query).bind(null, issueId, issueId).all<OpinionExportRow>()
  return results ?? []
}

export async function getOpinionSynthesisSnapshot(db: D1Database, issueId: number, opinionLimit: number, voteLimit: number) {
  // D1 batch 讓議題、陳述與投票以同一資料庫快照讀取；超過上限時不可用截斷資料推論分群。
  const [issue, opinions, votes] = await db.batch<Record<string, unknown>>([
    db.prepare(`SELECT COALESCE(s.version, 0) AS version FROM ct_issues i
      LEFT JOIN ct_opinion_synthesis_sources s ON s.issue_id = i.id WHERE i.id = ? AND i.abuse_flagged = 0`).bind(issueId),
    db.prepare(`SELECT id, CASE WHEN length(summary) <= 12000 THEN summary ELSE '' END AS body, author_id AS authorId FROM ct_opinions
      WHERE issue_id = ? AND abuse_flagged = 0 AND length(summary) > 0 ORDER BY id LIMIT ?`).bind(issueId, opinionLimit + 1),
    db.prepare(`SELECT v.opinion_id AS opinionId, v.voter_id AS voterId, v.value
      FROM ct_opinions o JOIN ct_opinion_votes v ON v.opinion_id = o.id
      WHERE o.issue_id = ? AND o.abuse_flagged = 0 AND length(o.summary) > 0
      ORDER BY v.opinion_id, v.voter_id LIMIT ?`).bind(issueId, voteLimit + 1),
  ])
  return synthesisSnapshot(issue, opinions, votes)
}

function synthesisSnapshot(
  issue: D1Result<Record<string, unknown>> | undefined,
  opinions: D1Result<Record<string, unknown>> | undefined,
  votes: D1Result<Record<string, unknown>> | undefined
) {
  const sourceVersion = issue?.results[0]?.version
  if (typeof sourceVersion !== 'number') return null
  return {
    sourceVersion,
    opinions: (opinions?.results ?? []).flatMap(row =>
      typeof row.id === 'number' && typeof row.body === 'string' && (typeof row.authorId === 'string' || row.authorId === null)
        ? [{ id: row.id, body: row.body, authorId: row.authorId }]
        : []
    ),
    votes: (votes?.results ?? []).flatMap<{ opinionId: number; voterId: string; value: OpinionVoteValue }>(row =>
      typeof row.opinionId === 'number' && typeof row.voterId === 'string' && (row.value === -1 || row.value === 0 || row.value === 1)
        ? [{ opinionId: row.opinionId, voterId: row.voterId, value: row.value }]
        : []
    ),
  }
}

export async function getEmbedSynthesisSnapshot(db: D1Database, issueId: number, opinionLimit: number, voteLimit: number) {
  // 暫時序號只在這次議題快照中對齊作者與選票；原始帳號識別碼不離開 SQL。
  const participants = `WITH eligible AS (
    SELECT id, summary, author_id FROM ct_opinions
    WHERE issue_id = ? AND abuse_flagged = 0 AND length(summary) > 0 ORDER BY id LIMIT ?
  ), ballots AS (
    SELECT v.opinion_id, v.voter_id, v.value FROM eligible o JOIN ct_opinion_votes v ON v.opinion_id = o.id
    ORDER BY v.opinion_id, v.voter_id LIMIT ?
  ), accounts AS (
    SELECT author_id AS account FROM eligible WHERE author_id IS NOT NULL
    UNION SELECT voter_id FROM ballots
  ), ordinals AS (
    SELECT account, printf('%012d', row_number() OVER (ORDER BY account COLLATE BINARY)) AS ordinal FROM accounts
  )`
  const [issue, opinions, votes] = await db.batch<Record<string, unknown>>([
    db.prepare(`SELECT COALESCE(s.version, 0) AS version FROM ct_issues i
      LEFT JOIN ct_opinion_synthesis_sources s ON s.issue_id = i.id WHERE i.id = ? AND i.abuse_flagged = 0`).bind(issueId),
    db.prepare(`${participants}
      SELECT o.id, CASE WHEN length(o.summary) <= 12000 THEN o.summary ELSE '' END AS body, a.ordinal AS authorId
      FROM eligible o LEFT JOIN ordinals a ON a.account = o.author_id ORDER BY o.id`).bind(issueId, opinionLimit + 1, voteLimit + 1),
    db.prepare(`${participants}
      SELECT v.opinion_id AS opinionId, a.ordinal AS voterId, v.value
      FROM ballots v JOIN ordinals a ON a.account = v.voter_id ORDER BY v.opinion_id, a.ordinal`).bind(issueId, opinionLimit + 1, voteLimit + 1),
  ])
  return synthesisSnapshot(issue, opinions, votes)
}

export async function getOpinionSynthesisIssueId(db: D1Database, opinionId: number): Promise<number | null> {
  const row = await db.prepare('SELECT issue_id FROM ct_opinions WHERE id = ? AND abuse_flagged = 0').bind(opinionId).first<{ issue_id: number }>()
  return row?.issue_id ?? null
}

export async function getEmbedIssueOpinions(db: D1Database, issueId: number): Promise<{ issue: EmbedIssue; opinions: readonly EmbedOpinion[] } | null> {
  const [issue, opinions] = await db.batch<EmbedIssue | EmbedOpinion>([
    db.prepare(`SELECT ${EMBED_ISSUE_COLUMNS} FROM ct_issues WHERE id = ? AND abuse_flagged = 0`).bind(issueId),
    db.prepare(`SELECT id, summary, created_at, author_name${contributorColumn('ct_opinions')}
      FROM ct_opinions WHERE issue_id = ? AND abuse_flagged = 0 ORDER BY created_at DESC, id DESC`).bind(issueId),
  ])
  const parent = issue?.results[0]
  if (!parent || !('title' in parent)) return null
  return { issue: parent, opinions: (opinions?.results ?? []).filter((row): row is EmbedOpinion => 'summary' in row) }
}

export async function listOpinions(db: D1Database, issueId: number): Promise<Opinion[]> {
  const { results } = await db
    .prepare(`SELECT ${OPINION_PUBLIC_COLUMNS} FROM ct_opinions WHERE issue_id = ? AND abuse_flagged IN (0, 1, 3) ORDER BY created_at DESC, id DESC`)
    .bind(issueId)
    .all<Opinion>()
  return results ?? []
}

/** 管理端專用：回傳完整作者快照。呼叫端必須先過 requireAdmin()。 */
export async function listOpinionsWithAuthor(db: D1Database, issueId: number): Promise<OpinionWithAuthor[]> {
  const { results } = await db.prepare(`SELECT ${OPINION_ADMIN_COLUMNS} FROM ct_opinions WHERE issue_id = ? ORDER BY created_at DESC, id DESC`).bind(issueId).all<OpinionWithAuthor>()
  return results ?? []
}

export async function createOpinion(
  db: D1Database,
  issueId: number,
  input: {
    summary: string
  } & AuthorSnapshotInput &
    SubmissionConsentInput,
  options: { moderationHidden?: boolean } = {}
): Promise<number | null> {
  const { meta } = await db
    .prepare(
      `INSERT INTO ct_opinions (issue_id, summary, author_id, author_name, author_email, show_email, terms_version, terms_accepted_at, abuse_flagged)
       SELECT i.id, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, ?
       FROM ct_issues i WHERE i.id = ? AND ${DISCUSSION_OPEN}`
    )
    .bind(input.summary, input.author_id, input.author_name, input.author_email, input.show_email ? 1 : 0, input.terms_version, options.moderationHidden ? 3 : 0, issueId)
    .run()
  if (meta.changes === 0) return null
  await registerContributor(db, input.author_id)
  // 隱藏投稿不算活動（#77）：只有非隱藏投稿才更新 last_activity_at，
  // 與 migration 0011 回填（abuse_flagged IN (0, 1)）的口徑一致。
  if (!options.moderationHidden) {
    await touchIssueActivity(db, issueId)
  }
  return meta.last_row_id
}

export async function deleteOpinion(db: D1Database, id: number): Promise<void> {
  await db.prepare('DELETE FROM ct_opinion_votes WHERE opinion_id = ?').bind(id).run()
  await db.prepare('DELETE FROM ct_opinions WHERE id = ?').bind(id).run()
}

/** 同帳號的併發請求不會換掉既有公開網址。 */
export async function registerContributor(db: D1Database, userId: string): Promise<void> {
  await db.prepare('INSERT INTO ct_contributors (user_id, public_id) VALUES (?, lower(hex(randomblob(16)))) ON CONFLICT(user_id) DO NOTHING').bind(userId).run()
}

export async function getContributorPublicId(db: D1Database, userId: string): Promise<string | null> {
  const row = await db.prepare('SELECT public_id FROM ct_contributors WHERE user_id = ?').bind(userId).first<{ public_id: string }>()
  return row?.public_id ?? null
}

export async function getContributorUserId(db: D1Database, publicId: string): Promise<string | null> {
  const row = await db.prepare('SELECT user_id FROM ct_contributors WHERE public_id = ?').bind(publicId).first<{ user_id: string }>()
  return row?.user_id ?? null
}

/** 來源現況即公開軌跡：不保留刪除或隱藏內容的名稱與計數，也不讀私有 AI 帳本。 */
export async function listContributions(db: D1Database, userId: string): Promise<Contribution[]> {
  const { results } = await db
    .prepare(`
    SELECT 'issue' AS kind, id, id AS issue_id, title, created_at, NULL AS version
    FROM ct_issues WHERE author_id = ? AND abuse_flagged = 0
    UNION ALL
    SELECT 'material', m.id, m.issue_id, m.source_name, m.created_at, NULL
    FROM ct_materials m JOIN ct_issues i ON i.id = m.issue_id
    WHERE m.author_id = ? AND m.abuse_flagged = 0 AND i.abuse_flagged = 0
    UNION ALL
    SELECT 'briefing', b.id, b.issue_id, i.title, b.created_at, b.version
    FROM ct_briefings b JOIN ct_issues i ON i.id = b.issue_id
    WHERE b.author_id = ? AND b.abuse_flagged = 0 AND i.abuse_flagged = 0
    UNION ALL
    SELECT 'opinion', o.id, o.issue_id, i.title, o.created_at, NULL
    FROM ct_opinions o JOIN ct_issues i ON i.id = o.issue_id
    WHERE o.author_id = ? AND o.abuse_flagged = 0 AND i.abuse_flagged = 0
    ORDER BY created_at DESC, kind ASC, id DESC
  `)
    .bind(userId, userId, userId, userId)
    .all<Contribution>()
  return results ?? []
}

export async function getIssueDetail(
  db: D1Database,
  id: number
): Promise<{
  issue: Issue
  materials: Material[]
  briefing: Briefing | null
  opinions: Opinion[]
} | null> {
  const issue = await getIssue(db, id)
  if (!issue) return null
  if (issue.abuse_flagged >= 2) return { issue, materials: [], briefing: null, opinions: [] }
  const [materials, briefing, opinions] = await Promise.all([listMaterials(db, id), getLatestBriefing(db, id), listOpinions(db, id)])
  return { issue, materials, briefing, opinions }
}

export async function getAdminStats(db: D1Database): Promise<AdminStats> {
  const [issues, materials, opinions, briefings] = await Promise.all([
    db.prepare('SELECT COUNT(*) as cnt FROM ct_issues').first<{ cnt: number }>(),
    db.prepare('SELECT COUNT(*) as cnt FROM ct_materials').first<{ cnt: number }>(),
    db.prepare('SELECT COUNT(*) as cnt FROM ct_opinions').first<{ cnt: number }>(),
    db.prepare('SELECT COUNT(*) as cnt FROM ct_briefings').first<{ cnt: number }>(),
  ])
  return {
    issues: issues?.cnt ?? 0,
    materials: materials?.cnt ?? 0,
    opinions: opinions?.cnt ?? 0,
    briefings: briefings?.cnt ?? 0,
  }
}

// 與 Prompt 素材清單共用同一口徑，避免計數納入其他議題或待審素材。
const PROMPT_MATERIAL_FILTER = 'issue_id = ? AND abuse_flagged = 0'

export async function countMaterialsForPrompt(db: D1Database, issueId: number): Promise<number> {
  const row = await db.prepare(`SELECT COUNT(*) AS count FROM ct_materials WHERE ${PROMPT_MATERIAL_FILTER}`).bind(issueId).first<{ count: number }>()
  return row?.count ?? 0
}

export async function listMaterialsForPrompt(db: D1Database, issueId: number): Promise<{ source_name: string | null; source_url: string | null; stance: Stance | null; content: string | null }[]> {
  const { results } = await db
    .prepare(`SELECT source_name, source_url, stance, content FROM ct_materials WHERE ${PROMPT_MATERIAL_FILTER} ORDER BY created_at ASC, id ASC`)
    .bind(issueId)
    .all<{ source_name: string | null; source_url: string | null; stance: Stance | null; content: string | null }>()
  return results ?? []
}

export async function listOpinionSummaries(db: D1Database, issueId: number, limit = 50): Promise<Pick<Opinion, 'summary'>[]> {
  const { results } = await db
    .prepare('SELECT summary FROM ct_opinions WHERE issue_id = ? AND abuse_flagged = 0 ORDER BY created_at DESC, id DESC LIMIT ?')
    .bind(issueId, limit)
    .all<Pick<Opinion, 'summary'>>()
  return results ?? []
}

/** 素材詳情頁用：取單筆素材（公開欄位）及其所屬議題，用於 /issues/:id/source/:materialId */
export async function getMaterialWithIssue(db: D1Database, materialId: number): Promise<{ material: Material; issue: Issue } | null> {
  const material = await db.prepare(`SELECT ${MATERIAL_PUBLIC_COLUMNS} FROM ct_materials WHERE id = ? AND abuse_flagged IN (0, 1, 3)`).bind(materialId).first<Material>()
  if (!material) return null
  const issue = await getIssue(db, material.issue_id)
  if (!issue) return null
  return { material, issue }
}

/** 意見詳情頁用：取單筆意見（公開欄位）及其所屬議題，用於 /issues/:id/comment/:opinionId */
export async function getOpinionWithIssue(db: D1Database, opinionId: number): Promise<{ opinion: Opinion; issue: Issue } | null> {
  const opinion = await db.prepare(`SELECT ${OPINION_PUBLIC_COLUMNS} FROM ct_opinions WHERE id = ? AND abuse_flagged IN (0, 1, 3)`).bind(opinionId).first<Opinion>()
  if (!opinion) return null
  const issue = await getIssue(db, opinion.issue_id)
  if (!issue) return null
  return { opinion, issue }
}

/** RSS feed 用：議題與素材的最新 N 筆（混合，按 created_at DESC） */
export interface RssFeedItem {
  type: 'issue' | 'material'
  id: number
  title: string | null
  /** 議題的 description 或素材的 content */
  description: string | null
  /** 素材所屬議題 ID；type === 'issue' 時為 NULL */
  issue_id: number | null
  created_at: string
}

/** 單一議題 RSS 的子內容；不包含議題本身，且 issue_id 必定存在。 */
export type IssueRssActivityItem = Omit<RssFeedItem, 'type' | 'issue_id'> & {
  type: 'material' | 'opinion'
  issue_id: number
}

/** RSS 用：取最新 `limit` 筆（議題＋素材混合，按 created_at DESC） */
export async function listForRss(db: D1Database, limit = 20): Promise<RssFeedItem[]> {
  return (
    await db
      .prepare(
        `SELECT 'issue' AS type, id, title, description, NULL AS issue_id, created_at
         FROM ct_issues
         WHERE abuse_flagged IN (0, 1)
         UNION ALL
         SELECT 'material' AS type, id, source_name AS title, content AS description, issue_id, created_at
         FROM ct_materials
         WHERE abuse_flagged IN (0, 1)
         ORDER BY created_at DESC
         LIMIT ?`
      )
      .bind(limit)
      .all<RssFeedItem>()
  ).results
}

/** 單一議題 RSS 用：取該議題所有公開可見的素材與公民意見，按建立時間排序。 */
export async function listIssueActivityForRss(db: D1Database, issueId: number): Promise<IssueRssActivityItem[]> {
  return (
    await db
      .prepare(
        `SELECT 'material' AS type, id, source_name AS title, content AS description, issue_id, created_at
         FROM ct_materials
         WHERE issue_id = ? AND abuse_flagged IN (0, 1)
         UNION ALL
         SELECT 'opinion' AS type, id, NULL AS title, summary AS description, issue_id, created_at
         FROM ct_opinions
         WHERE issue_id = ? AND abuse_flagged IN (0, 1)
         ORDER BY created_at DESC`
      )
      .bind(issueId, issueId)
      .all<IssueRssActivityItem>()
  ).results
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
