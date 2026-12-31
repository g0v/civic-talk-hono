# 專案知識庫

- **更新日期：** 2026-12-13
- **分支：** `one-click-summarize`
- **分析基準：** `main`（`5658268`，已合入 PR #276），包含部分摘要保存相容性修正 `71904d2`；此為程式分析，非部署或遷移證據。

## 概覽
Civic Talk 使用 Hono、Vue 3 SSR／hydration、Tailwind 與 Cloudflare Workers；正式站 `civic.vtaiwan.tw`、Worker `civic-talk`。程式任務先讀全站規則與應用指引，再讀所涉子領域指引。

## 結構
- `src/index.ts`：Hono 入口，掛 `/api/*` CSRF，處理 SSR、API、公開嵌入、相容路由與 `ASSETS` fallback；Node 可直接匯入。
- `src/worker.ts`：匯出 `EvidenceWorkflow` 與 `OpinionSynthesisWorkflow`，不讓 `src/index.ts` 直接依賴 `cloudflare:workers`。
- `src/ssr/`、`src/client/`、`src/embed/`：安全狀態注入與單一 hydration 註冊表；專用公開嵌入 SSR 不做 hydration。
- `src/views/`、`src/components/`、`src/composables/`：頁面、共用 UI、登入／導覽。元件依功能分到 `about/`、`admin/`、`appeals/`、`faq/`、`home/`、`issue/`；全站版面放 `layout/`（`App`），跨功能元件放 `ui/`（`Ui`）。
- `src/api/`、`src/db/`、`migrations/`：業務契約、集中 SQL／型別、ct_* schema。
- `src/auth/`、`src/moderation/`、`src/ai/`、`src/opinions/`：認證、審查申訴、私有證據與獨立的公民意見綜整。
- `src/l10n/`、`src/styles/app.css`：五語字典與偏好；共用 Tailwind token、Foundation／Components／Overrides。

## 導覽
| 任務 | 來源 | 注意 |
| --- | --- | --- |
| 應用與業務 | [應用程式指引](./src/AGENTS.md) | Auth、公開投影、CSRF／私有快取、公開 iframe 契約、條款／投票／截止 |
| 私有證據 | [私有證據指引](./src/ai/AGENTS.md) | 八個 API、同意／授權、模型協定、帳務、遷移與來源清除 |
| 一鍵彙整 | `src/components/issue/IssueEvidenceSummary.vue`、`src/client/evidenceSummary.ts` | 介面僅 DEV 掛載；五語各自保存，部分稿受相容性守門 |
| 共用介面 | [共用元件指引](./src/components/AGENTS.md) | CSS（不加 SFC style）、IME／ND、DEV 私有摘要 |
| 語系與偏好 | [在地化指引](./src/l10n/AGENTS.md) | zh-TW／en／ja／de／fr；以 `zh-TW.ts` 為鍵型別來源 |
| 回歸與驗收 | [測試與驗收指引](./src/tests/AGENTS.md) | 安全回歸、隔離測試、真人與瀏覽器驗收 |
| SSR／head／hydration | `src/ssr/render.ts`、`src/ssr/heads.ts`、`src/client/civic-entry.ts` | `renderPage`／`PageName`／`pages` 同步，不另開 client entry |
| 條款／模型／費率 | `src/legal/terms.ts`、`src/ai/` | 精確版本讀來源；綜整另見 `src/opinions/synthesis*.ts` |
| 工具／binding | `package.json`、lockfile、`wrangler.jsonc`、Vite configs | 不猜版本或指令 |
| 開發／發布 | [README](./README.md)、[部署說明](./deploy_notes.md) | push 非 deploy |
| 證據操作／品質 | [證據 API 手冊](./docs/evidence-api-review.md)、`Insight.md` | 範例不構成付費／維護授權 |
| 依賴／授權 | [依賴安全](./docs/dependency-security.md)、[授權檢閱](./docs/licensing-review.md) | 保留 attribution |

## 程式地圖
`src/` 工作樹盤點：280 個 `.ts`／`.vue`／`.css` 程式檔、27 個後代目錄（排除指引、依賴與衍生目錄）。引用數與中心性未量測。
| 符號 | 類型 | 位置 | 引用數 | 角色 |
| --- | --- | --- | --- | --- |
| `renderPage` | 函式 | `src/ssr/render.ts` | 未測 | 每請求安全 SSR |
| `registerApiRoutes` | 函式 | `src/api/routes.ts` | 未測 | 業務 API 註冊 |
| `registerEmbedRoutes` | 函式 | `src/embed/routes.ts` | 未測 | 專用公開嵌入路由 |
| `DISCUSSION_OPEN` | 常數 | `src/db/queries.ts` | 未測 | 討論開放條件 |
| `WORKFLOW_CONTROL_POLICY` | 常數 | `src/ai/workflowPolicy.ts` | 未測 | 私有證據工作流程控制 |
| `registerOpinionSynthesisRoute` | 函式 | `src/opinions/synthesis.ts` | 未測 | 公民意見綜整路由 |

## 專案慣例與全域不變量
- 現行程式決定實作，使用者最新裁示決定需求與授權；文件衝突或破壞契約先釐清，不以分支、commit、合併或歷史驗收推定已部署或已獲授權。
- 識別字／技術詞英文，註解／文件／commit／溝通繁中；先讀模式，大型架構／新工具鏈先確認，不加入無關功能。
- 業務 DDL／SQL／型別一律 `ct_*`；`DB` 指向共用命名空間 `vtaiwan-civic-talks`，禁裸 `issues` 等撞名表；migration 後查 `sqlite_master`。
- migration 預設 `--local`，僅 `DB`；遠端 migration、建刪庫、正式寫入各須明確授權。`DB_AUTH` 缺 `migrations_dir` 仍會套本站 `./migrations`，禁止對 `vtaiwan-auth` 執行 `migrations apply`。
- `DB_AUTH` 只能由 Better Auth 寫：正常認證生命週期（含 OAuth image）外，僅已授權的 ban/unban（admin plugin API＋管理員 session headers）與登入者的 update-user handler。只准參數化 `SELECT` 作授權／同名／冷卻判斷；禁原始 SQL 寫入、Auth DDL、本站 `migrations/auth/`。schema／改名 triggers 唯一來源為 `../vTaiwan-hono`，會員管理留在該站。
- API 路徑、方法、成功 JSON 與語意只相容擴充，破壞性變更須先同意。歷史已核准的例外：管理密碼／token 改角色授權、四種投稿與志願者 prompt 改需登入；禁恢復 `ADMIN_PASSWORD`、`X-Admin-Token`、`checkAdmin()`、`POST /api/admin/login`。
- 生成與審查分離：一般生成維持 BYO token／prompt，伺服器不代打；私有證據與公民意見綜整的 API、工作流程與遷移不可互換。
- `FACT_CHECK_CORE` 經登入守門後以 Service Binding 轉送私有核心，不是生成；禁前端 key／HMAC 或轉送 session cookie。證據來源 `SOURCE_DB ?? DB` 僅讀，結果保存至業務 `DB`。
- SSR setup／模組／工廠不得碰未守衛瀏覽器 API 或共享可變請求狀態；每請求新 app，瀏覽器操作 client-only／onMounted。從 Cookie 解析 session 合法。
- 憑證／機密／cookie／私人正文禁進 Git、commit 訊息或 log；`.dev.vars` 留本機，新設定以假值同步 `.dev.vars.example`。獲授權的 DEV 私有瀏覽器排查不送伺服器 log／公開紀錄，也不是保存證明。
- 不手改 `dist/`、`public/js/*.js`、`public/styles.css`、notices／manifest、`worker-configuration.d.ts`；改來源再生成。
- commit、push、deploy 各自授權；僅明確授權無人看管的長程任務，才可在 feature branch 為已驗子步驟作 checkpoint commit，仍不得直接 commit `main`、push 或 deploy。
- 新貢獻採 `AGPL-3.0-only`，不是 `or-later`；保留 `LICENSE-MIT`、`NOTICE`、歷史 attribution、第三方原授權與公開發布歷史。不得杜撰許可、移動 MIT baseline tag／SHA。歷史版本 `v0.2.0` 指合併後的 merge commit，不代表 tag 已建。

## 禁止模式與相容網址
- `../civic-talk` 僅作功能／內容相容來源；不呼叫舊 Pages Functions，不搬舊部署腳本或大段 CSS。
- Better Auth 對齊 `../vTaiwan-hono` 的 `src/server/lib/createAuth.ts`、`src/server/lib/authorization.ts` 與 `migrations/auth/`；不引入 LemmaScript／Dafny、會員管理或 step-up 工具鏈。
- 舊網址只增不刪，維持 301／302：`/index.html` → `/`；`/issue.html?id=<n>` → `/issues/<n>`；`/contribute.html?id=<n>` → `/contribute/<n>`；`/about.html` → `/about`；`/admin.html` → `/admin`。

## 特有行為
- 無 vue-router／vue-i18n；全站 router 改動須先確認。同資料同 View；`role`／`tab`／`step`／`action` 與 query 雙向同步，重整／前進／返回還原。首頁 `?action=click_issue_card&issue=<id>` 還原 Home 預覽，不觸發倒數；自動進入預設開啟、可在議題列表關閉，僅主動點開議題卡時開始 5 秒倒數，操作即取消，不影響手動「進入議題」。
- SSR／client 初始為 `zh-TW`、`citizen`、Markdown 編輯分頁，偏好在 hydration 後載入。正式版不掛 `src/components/issue/IssueEvidenceSummary.vue`，不能以 CSS 隱藏替代，也不能把 DEV 開關當作遠端操作授權。
- 部分證據摘要只由具 `summary_persistence='partial-aware-v1'` 的工作保存，且只補空槽；既有完整／部分稿不被部分稿覆蓋。德／法語槽位與遷移前置見私有證據指引；分支包含遷移不代表遠端已套用。
- 私有證據的建立、GET、修訂可能對帳或恢復 `queued`，`deleted` 可清 payload，不能當作純唯讀。正式登入呼叫、新付費、恢復 `queued`、有效維護各須核對來源／帳號角色並取得個別授權。不得付費重跑成功實驗，亦不得恢復退場的 profiles／CLI／cookie 匯出工具／fixtures；帳務與清除的守門規則見私有證據指引。

## 本機指令與驗證
套件管理用 npm、開發用 Vite+ `vp`；依 `package.json` 的 `devEngines` 與 lockfile 安裝，不換 pnpm／yarn／bun。
| 指令 | 行為與界線 |
| --- | --- |
| `vp run dev` | 完整 build 後 HMR；本機業務 DB、Auth 停用，受保護寫入仍需登入；不建 Auth 表或假使用者 |
| `vp run dev:with-auth` | 完整 build 後只在 loopback 啟動；本機業務庫、遠端 Auth，登入及個人資料可寫遠端，禁止處置帳號停權 |
| `vp run reset-local-db --yes` | 先停機並備份；清空 `wrangler.jsonc` 指定的本機業務庫並重套 migrations，未加 `--yes` 不刪除 |
| `vp run dev:remote` | 完整 build 後使用真實遠端 bindings／Auth／AI，可寫入、可付費，非 sandbox |
| `vp run css:watch` | 另開終端；一般 dev 不自動 watch CSS |
| `vp check --no-fmt --no-lint`、`vp test`、`vp run build` | 型別、完整測試、CSS → client → server ＋ notices；程式交付須全綠 |
| `vp preview`、`vp exec wrangler types` | 前者只預覽既有產物；binding 變更由後者生成型別 |
| `vp check`、`vp fmt` | 依任務授權全檢查／格式化，不重排他人改動 |
| `vp run deploy` | build、實際產物與匿名公開來源查核後部署，須另授權 |
- lockfile 改動以 `node scripts/licensing-dependencies.mjs` 重產授權 TSV，再加 `--check` 核對，同步檢閱統計／notices；遵循依賴安全文件，CI 不重產以掩蓋差異。
- 文件只核指令、引用與契約；程式另須行為驗收，新 bug 補可重現的回歸。UI 以真實瀏覽器驗五語、桌機／手機、淺／深色與受影響的互動；詳見測試指引。不以編譯取代行為驗收，不在檢查失敗時 commit，未驗明說。
- 真人 Auth 或遠端驗收先獲授權；舊登入、匿名 smoke、migration 或本機／專用環境結果不能替代本輪的隱私、角色與正式站驗收證據。

## 發布與產物注意事項
- 遠端操作先獲範圍授權，以 `wrangler whoami` 核帳號，明確指定 `--config wrangler.jsonc` 與業務 DB `vtaiwan-civic-talks`；不寫死 `account_id`，保留 `nodejs_compat`，不猜網域綁定或改 Worker 名稱。
- `wrangler d1 migrations list --remote` 可能初始化 ledger，不當作唯讀。先查 `sqlite_master` 確認 `d1_migrations`，再查 `id`／`name`／`applied_at` 比對本機檔名；缺表即停、不初始化。先套 schema，再部署依賴它的程式；不從本機推定遠端已套。
- 通過檢查且取得個別授權才 commit／push；採 Conventional Commits＋繁中。只用 `vp run deploy` 部署，不直接用 Wrangler 上傳；dry-run 僅預檢，dev/build 會改 redirected 目標，push 不等於 deploy。
- footer 固定實際建置 commit；`scripts/source-metadata.mjs` 自動產生 metadata，不手填 SHA、不連移動分支。HEAD 變更（含文件 commit）後從乾淨 checkout 重建，不沿用產物。
- dirty 或無 Git 時顯示未發布，不填舊 SHA；只有生成輸出可排除 dirty 判定，實際 CSS、補充授權與來源仍須提交。
- `scripts/check-published-source.mjs` 依 redirected config 核對實際 Worker／client／資產 metadata 與 hashes，再匿名驗證固定 SHA 屬於指定公開發布分支的歷史。
- fork 用自有公開 origin，必要時設 `CIVIC_SOURCE_REPOSITORY`／`CIVIC_SOURCE_BRANCH`；預設發布分支為 `main`，須能解析精確的 `refs/heads/<branch>`，不接受 SHA、純十六進位名、tag、完整 ref 或 `owner:ref`。
- 匿名固定 SHA compare 驗 base 與 `identical`／`ahead`；不靠分頁 commits 猜 head，也不以 fork-network 可讀替代。限流或失敗即停，不用 token 繞過。
- notices 是啟動前的 production build 快照，不隨 HMR 重算，imports／套件變更後須重啟。`scripts/bundle-notices.mjs` 管 bundle notices；`scripts/build.mjs` 等全數 Cloudflare environments 建完才補 Worker notices 至實際 `ASSETS`，避免被 fallback 蓋掉；保持 UTF-8 與 client／Worker／manifest hashes 一致。
- 部署後匿名確認 footer 的 archive／LICENSE 指向同一 SHA、Worker／client 一致、兩份 notices 可讀。`artifactSha256` 是目錄摘要（見 `scripts/build-artifacts.mjs`），不是單一 JS hash。
