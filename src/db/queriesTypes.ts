// 定義議題、素材、簡介、公民意見與作者快照的業務資料型別。
export type IssueStatus = 'collecting' | 'summarizing' | 'published'
export type Stance = 'pro' | 'con' | 'neutral' | 'unknown'
export type AuthorVisibility = 0 | 1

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
  /** 最新活動時間：由寫入路徑維護的 ct_issues 欄位；NULL 表示尚無子內容活動，讀取層 fallback 到 created_at */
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
  tutorial: 0 | 1 | null
  author_id: string | null
  show_email: AuthorVisibility
  terms_version: string | null
  terms_accepted_at: string | null
}

/**
 * 素材的**公開**形狀——含 author_name 供前台顯示，但 author_id 不公開。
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
 * 說明頁的**公開**形狀——含 author_name，email 僅在 show_email = 1 時投影。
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
 * 意見的**公開**形狀——含 author_name 供前台顯示，但 author_id 不公開。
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

export interface AdminStats {
  issues: number
  materials: number
  opinions: number
  briefings: number
}
