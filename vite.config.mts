import { defineConfig, lazyPlugins } from 'vite-plus'
import type { ConfigEnv, ResolvedConfig } from 'vite-plus'
import { cloudflare } from '@cloudflare/vite-plugin'
import vue from '@vitejs/plugin-vue'
import * as vueCompiler from '@vue/compiler-sfc'
import { sourceDefines, projectRoot } from './scripts/source-metadata.mjs'
import { bundleNotices } from './scripts/bundle-notices.mjs'
import { devPublicText } from './scripts/dev-public-text'

function isDevWithAuth({ command, mode, isPreview }: ConfigEnv) {
  return command === 'serve' && !isPreview && mode === 'dev-with-auth'
}

function createCloudflarePlugin(env: ConfigEnv) {
  const { command, mode, isPreview } = env
  const isLocalDev = command === 'serve' && !isPreview && mode === 'development'
  const withAuth = isDevWithAuth(env)
  const localD1Path = process.env.CIVIC_LOCAL_D1_PATH
  const options: NonNullable<Parameters<typeof cloudflare>[0]> = {
    remoteBindings: mode === 'remote' || withAuth,
  }

  if ((isLocalDev || withAuth) && localD1Path) {
    options.persistState = { path: localD1Path }
  }

  if (withAuth) {
    options.config = config => {
      // 直接更新開發設定。Vite plugin 會把回傳的陣列與原設定合併。
      config.d1_databases = config.d1_databases.map(database => ({ ...database, remote: database.binding === 'DB_AUTH' }))
      config.services = config.services?.filter(service => !service.remote)
      config.ai = undefined
    }
  } else if (isLocalDev && process.env.CIVIC_LOCAL_OPINION_SYNTHESIS === '1') {
    options.config = config => ({
      vars: { ...config.vars, OPINION_SYNTHESIS_ENABLED: '1', OPINION_SYNTHESIS_AI_POLICY: '' },
    })
  }

  return cloudflare(options)
}

export default defineConfig(env => ({
  define: sourceDefines(),
  server: {
    // 不讓 dev server 代替 Worker 回 CORS，確保本機與正式路由行為一致。
    cors: false,
    // 自訂的 D1 儲存路徑也不可透過 Vite 提供 SQLite 本體或 journal。
    fs: { deny: ['**/*.sqlite', '**/*.sqlite-{wal,shm,journal}'] },
    ...(isDevWithAuth(env) ? { host: 'localhost', strictPort: true } : {}),
  },
  optimizeDeps: {
    // 一起預載 Vue 與輪播，避免首次發現輪播時重建依賴，短暫混用不同 Vue runtime。
    include: ['vue', 'vue3-carousel'],
  },
  fmt: {
    semi: false,
    singleQuote: true,
    trailingComma: 'es5',
    printWidth: 200,
    bracketSpacing: true,
    arrowParens: 'avoid',
    ignorePatterns: ['public/**', 'dist/**', '.claude/**', '.vscode/**', '.wrangler/**'],
  },
  lint: {
    // typeCheck: true 讓 `vp check --no-fmt --no-lint`（即 npm run typecheck）
    // 仍然執行 tsc 型別檢查，不受 --no-lint 停用 oxlint 的影響。
    // ignorePatterns 讓 oxlint 跳過建置產物（minified bundle 無法分析）。
    ignorePatterns: ['public/**', 'dist/**', '.wrangler/**'],
    options: { typeAware: true, typeCheck: true },
  },
  test: {
    // Vitest v4 compatibility: preserve mock call history.
    // Remove after tests no longer rely on calls from setup or earlier tests.
    // https://viteplus.dev/guide/vitest-v5#remove-unneeded-compatibility-settings
    // https://vitest.dev/guide/migration/#clearmocks-is-enabled-by-default
    clearMocks: false,
    // SSR 煙霧測試與 l10n key 同步：`npm run test` 執行，不依賴瀏覽器
    include: ['src/tests/**/*.test.ts'],
    environment: 'node',
  },
  publicDir: 'public',
  plugins: lazyPlugins(() => [
    devPublicText(),
    ...(isDevWithAuth(env)
      ? [
          {
            name: 'civic-dev-auth-loopback',
            configResolved({ server, isProduction }: ResolvedConfig) {
              // 停權守衛以 import.meta.env.DEV 為前提；不能在 production 語意下連上共用認證庫。
              if (isProduction) throw new Error('dev:with-auth 不可在 NODE_ENV=production 下啟動；請取消該設定。')
              if (![undefined, false, 'localhost', '127.0.0.1', '::1'].some(host => host === server.host)) {
                throw new Error('dev:with-auth 只能在 loopback 啟動，不可對外提供共用認證服務。')
              }
            },
          },
        ]
      : []),
    // Cloudflare plugin 與 Vitest 不相容；測試時略過，由 vue plugin 單獨處理 .vue
    ...(process.env['VITEST'] ? [] : [createCloudflarePlugin(env)]),
    vue({
      compiler: vueCompiler,
      template: { transformAssetUrls: false },
    }),
    bundleNotices({ target: 'worker', root: projectRoot }),
  ]),
}))
