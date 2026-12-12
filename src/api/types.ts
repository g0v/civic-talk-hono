// 定義應用程式的 Worker bindings 與路由環境型別。
import type { Hono } from 'hono'
import type { OpinionSynthesisJob } from '../opinions/synthesis'

export type AppBindings = {
  /** 業務資料庫 vtaiwan-civic-talks——所有資料表一律 ct_ 前綴 */
  DB: D1Database
  /**
   * 共用認證資料庫 vtaiwan-auth（Better Auth 的 user／session／account／verification）。
   * schema 由 ../vTaiwan-hono 維護，本站只是消費端：不建表、不改表、不寫 user.role。
   */
  DB_AUTH: D1Database
  /** Better Auth 對外網址，逐環境不同（本機 http://localhost:5173） */
  BETTER_AUTH_URL: string
  /** 簽章密鑰，與 vTaiwan-hono 共用同一個值 */
  BETTER_AUTH_SECRET: string
  /** Google OAuth 憑證，與 vTaiwan-hono 共用同一組應用程式 */
  GOOGLE_CLIENT_ID: string
  GOOGLE_CLIENT_SECRET: string
  /** GitHub OAuth 憑證，與 vTaiwan-hono 共用同一組應用程式 */
  GITHUB_CLIENT_ID: string
  GITHUB_CLIENT_SECRET: string
  /** OpenRouter API key；只供 投稿安全審查使用，內容生成不得呼叫模型。 */
  OPEN_ROUTER_API_KEY?: string
  /** 私有事實查核核心；只透過 Cloudflare Service Binding 呼叫，不經公開網址。 */
  FACT_CHECK_CORE: Fetcher
  /** 證據 API 預設關閉；只有明確設為 "1" 才可使用。 */
  EVIDENCE_API_ENABLED?: string
  OPINION_SYNTHESIS_ENABLED?: string
  OPINION_SYNTHESIS_AI_POLICY?: string
  OPINION_SYNTHESIS_WORKFLOW?: Workflow<OpinionSynthesisJob>
  /** 可選的獨立來源；未指定時讀取 DB，來源 repository 僅提供讀取。 */
  SOURCE_DB?: D1Database
  AI?: Ai
  EVIDENCE_WORKFLOW?: Workflow<{ jobId: string }>
  /** 用於執行時讀取 public/rules/community-guidelines.md */
  ASSETS?: {
    fetch: (request: RequestInfo | URL, init?: RequestInit) => Promise<Response>
  }
}

/** 認證與證據管線共用的最小 Better Auth 綁定。 */
export type AuthBindings = Pick<AppBindings, 'DB_AUTH' | 'BETTER_AUTH_URL' | 'BETTER_AUTH_SECRET' | 'GOOGLE_CLIENT_ID' | 'GOOGLE_CLIENT_SECRET' | 'GITHUB_CLIENT_ID' | 'GITHUB_CLIENT_SECRET'>

export type App = Hono<{ Bindings: AppBindings }>
