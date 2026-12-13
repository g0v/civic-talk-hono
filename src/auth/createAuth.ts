// 建立本站的 Better Auth 設定與帳號生命週期處理。
import { betterAuth } from 'better-auth'
import { admin } from 'better-auth/plugins'
import { adminAc, userAc } from 'better-auth/plugins/admin/access'
import type { AuthBindings } from '../api/types'

/**
 * admin plugin 的角色存取控制表：
 * - `user`        → userAc（空：無任何 admin 操作權限）
 * - `admin`       → userAc（同上：可進管理後台、看資料，但無 ban 權限）
 * - `super-admin` → adminAc（完整存取，含 ban/unban）
 *
 * 對齊 vTaiwan-hono：ban 權限保留給 super-admin，admin 只有讀取能力。
 */
const adminRoleAccess = {
  user: userAc,
  admin: userAc,
  'super-admin': adminAc,
}

// 每次第三方登入仍同步最新頭像，但保留使用者自行設定的名稱與 email。
export const socialProviderProfileSync = { overrideUserInfoOnSignIn: true } as const

export function limitOAuthProfileSyncToAvatar(data: Record<string, unknown>, path?: string) {
  if (!path?.startsWith('/callback/') || !('image' in data)) return

  return {
    data: {
      name: undefined,
      email: undefined,
      emailVerified: undefined,
    },
  }
}

/**
 * 每請求新建一個 Better Auth 實例（Workers 不能跨請求共用可變狀態）。
 *
 * admin plugin 開放 ban/unban 供濫用回報審核使用。
 * 危險端點（set-role、remove-user、impersonate）在 src/api/auth.ts 以路由前攔截。
 */
export function createAuth(env: AuthBindings) {
  return betterAuth({
    appName: 'Civic Talk',
    database: env.DB_AUTH,
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    user: {
      additionalFields: {
        // input: false —— 不接受任何請求端直接寫入；寫入走 admin plugin API。
        role: { type: 'string', required: false, input: false },
        banned: { type: 'boolean', required: false, input: false },
        banReason: { type: 'string', required: false, input: false },
        banExpires: { type: 'date', required: false, input: false },
      },
    },
    account: {
      accountLinking: {
        trustedProviders: ['google', 'github'],
      },
    },
    socialProviders: {
      google: {
        clientId: env.GOOGLE_CLIENT_ID,
        clientSecret: env.GOOGLE_CLIENT_SECRET,
        ...socialProviderProfileSync,
      },
      github: {
        clientId: env.GITHUB_CLIENT_ID,
        clientSecret: env.GITHUB_CLIENT_SECRET,
        ...socialProviderProfileSync,
      },
    },
    databaseHooks: {
      user: {
        update: {
          before: async (data, context) => limitOAuthProfileSyncToAvatar(data, context?.path),
        },
      },
    },
    plugins: [
      admin({
        adminRoles: ['super-admin', 'admin'],
        roles: adminRoleAccess,
      }),
    ],
  })
}
