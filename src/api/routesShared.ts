// 提供業務路由共用的管理員與申訴守衛、輸入解析及錯誤回應。
import type { Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { isAdminRole, tryGetAuthContext, type AuthContext } from '../auth/authorization'

export function error(c: Context, msg: string, status: ContentfulStatusCode = 400): Response {
  return c.json({ error: msg }, status)
}

export function codePointLength(value: string): number {
  let length = 0
  for (let index = 0; index < value.length; index++) {
    if (value.codePointAt(index)! > 0xffff) index++
    length++
  }
  return length
}

/**
 * 管理權限守衛：通過回 null，否則回該擋下的 Response。
 *
 * 角色來自共用 auth DB 的 `user.role`（見 src/auth/authorization.ts），本站只讀不寫——
 * 升降權一律在 vTaiwan-hono 後台做。
 *
 * 401 與 403 要分清楚：未登入是 401（前端該引導登入），已登入但權限不足是 403
 * （前端該說「這個帳號沒有權限」，引導再登入一次只會繞圈）。
 */
export async function requireAdmin(c: Context): Promise<Response | null> {
  const context = await tryGetAuthContext(c.env, c.req.raw.headers)
  if (!context) return error(c, 'Unauthorized', 401)
  // 停權帳號即使有 admin 角色也不得操作：先判 banned，再判角色
  if (context.banned) return error(c, 'Forbidden: account is banned', 403)
  if (!isAdminRole(context.role)) return error(c, 'Forbidden', 403)
  return null
}

/**
 * 申訴守衛只要求仍有有效 session，不檢查 banned；
 * 被停權的人仍可送出申訴。這支只用在申訴端點，不可拿來寫投稿。
 */
export async function requireAppealUser(c: Context): Promise<{ context: AuthContext } | { denied: Response }> {
  const context = await tryGetAuthContext(c.env, c.req.raw.headers)
  if (!context) return { denied: error(c, 'Unauthorized', 401) }
  return { context }
}

export function parseId(raw: string): number | null {
  const n = Number.parseInt(raw, 10)
  return Number.isFinite(n) && n > 0 ? n : null
}
