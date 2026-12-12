// 延後建立瀏覽器認證客戶端並取得或更新工作階段。
import { createAuthClient } from 'better-auth/client'

/**
 * client 端的 Better Auth 入口，**延遲建立**。
 *
 * 🚫 不可以在模組頂層 `createAuthClient()`：這個模組會被 Admin.vue 匯入，而 Admin.vue
 * 又被 src/index.ts（SSR）匯入——模組頂層的程式碼會在 SSR 期間執行，而 client 建構
 * 過程可能讀 window.location 來推 baseURL。改成第一次真的要用
 * （使用者按下登入／登出）才建立，那時一定在瀏覽器裡。
 *
 * 刻意不掛 adminClient plugin：本站不提供前端成員管理動作。
 * baseURL 留白：同源部署時 better-auth 會自動用 window.location.origin。
 */
let client: ReturnType<typeof createAuthClient> | null = null

function getAuthClient() {
  if (!client) client = createAuthClient()
  return client
}

export type AppRole = 'user' | 'admin' | 'super-admin'

/** 與伺服器端 /api/me 的回應形狀一致（見 src/auth/authorization.ts 的 AuthContext） */
export interface AuthSession {
  user: {
    id: string
    name: string
    email: string
    image: string | null
  }
  role: AppRole
  /** 帳號是否已被停權（vTaiwan-hono admin 管理）。停權者伺服器端寫入一律 403。 */
  banned: boolean
  /** 名稱修改冷卻期剩餘天數；未在冷卻期時為 null。 */
  nameChangeCooldownDays: number | null
  /** 目前是否有其他帳號使用相同公開顯示名稱；為 true 時新投稿必須公開 email。 */
  hasDuplicateDisplayName: boolean
}

/**
 * 讀取目前登入者。未登入回 null；其他錯誤 throw——
 * 「未登入」與「系統壞掉」要分得開，後者被壓成 null 會讓故障看起來像登出。
 */
export async function loadAuthSession(): Promise<AuthSession | null> {
  const res = await fetch('/api/me')
  if (res.status === 401) return null
  if (!res.ok) throw new Error(`Failed to load auth session: ${res.status}`)
  return (await res.json()) as AuthSession
}

export function isAdminSession(session: AuthSession | null | undefined): boolean {
  return session?.role === 'admin' || session?.role === 'super-admin'
}

export async function signInWith(provider: 'google' | 'github', callbackURL: string): Promise<void> {
  // Better Auth 的相對 URL 驗證不接受 hash；完整同源網址可保留意見定位。
  const resolvedCallbackURL = new URL(callbackURL, window.location.origin).href
  const { error } = await getAuthClient().signIn.social({ provider, callbackURL: resolvedCallbackURL })
  // Better Auth 預設以 { error } 回傳 HTTP 錯誤，需轉成例外讓登入介面顯示失敗。
  if (error) throw new Error(error.message ?? `Sign-in failed: ${error.status}`)
}

export async function signOut(): Promise<void> {
  await getAuthClient().signOut()
}

export async function updateProfileName(name: string, confirmDuplicateName = false): Promise<{ error: unknown }> {
  const response = await fetch('/api/auth/update-user', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, confirm_duplicate_name: confirmDuplicateName }),
  })
  const payload = await response.json().catch(() => null)
  return { error: response.ok ? null : (payload ?? { status: response.status }) }
}
