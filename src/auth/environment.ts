/** 僅停用 Vite 的本機 development server；remote 模式與任何正式建置均保留 Auth。 */
export function isLocalAuthDisabled(): boolean {
  return import.meta.env.DEV && import.meta.env.MODE === 'development'
}

/** 本機業務資料不可作為共用帳號停權或解停權的依據。 */
export function isDevWithAuth(): boolean {
  return import.meta.env.DEV && import.meta.env.MODE === 'dev-with-auth'
}
