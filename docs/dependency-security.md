# 依賴安全修補

## 2026-12-31：WebSocket 安全修補

`npm audit` 回報 **9 個 high 受影響套件**，根因是 `ws@8.23.0` 的四份阻斷服務公告：[GHSA-rx28-c24h-x234](https://github.com/advisories/GHSA-rx28-c24h-x234)、[GHSA-w7p6-25gg-jppr](https://github.com/advisories/GHSA-w7p6-25gg-jppr)、[GHSA-8862-65x6-997w](https://github.com/advisories/GHSA-8862-65x6-997w) 與 [GHSA-25qv-j4h4-x525](https://github.com/advisories/GHSA-25qv-j4h4-x525)。其餘八筆是 Cloudflare 與 Vite+／Vitest 工具鏈的間接回報。

既有 `overrides.ws` 從 `8.23.0` 更新至同系列修補版 `8.23.4`。不採用 audit 建議的工具鏈降級，不修改應用程式或 UI。lockfile 只有 `ws` 變動；授權 TSV 已重產，仍為 354 筆，MIT 標記不變。`npm audit`（含開發依賴）與 `npm audit --omit=dev` 均回報 **0 vulnerabilities**。

## 2026-12-30：Better Auth／Hono／semver／Vite+ 安全修補

`npm audit` 原先列出 **4 個受影響套件**（2 high、1 moderate、1 low），更新後為 **0 vulnerabilities**。套件數不等於公告數。

| 套件 | 修補方式 |
| --- | --- |
| `better-auth` | [GHSA-q747-mqgr-4gh7](https://github.com/advisories/GHSA-q747-mqgr-4gh7) 修補電話驗證流程；`1.7.15` 更新至 `1.7.30`（首個修補版 `1.7.16`），主套件與 adapters 對齊 `../vTaiwan-hono` 的 `origin/main` lockfile。本站未啟用電話登入，不修改認證設定或共用 DB schema。 |
| `hono` | [GHSA-fchq-xxfc-3c5m](https://github.com/advisories/GHSA-fchq-xxfc-3c5m) 修補 AWS Lambda adapter 的請求路徑處理；`4.13.16` 更新至 `4.13.26`。本站使用 Cloudflare Workers，不改應用路由及 CSRF 設定。 |
| `semver` | [GHSA-rfgr-cjwv-66j6](https://github.com/advisories/GHSA-rfgr-cjwv-66j6) 修補版本範圍解析的 ReDoS；沿用 Sharp 宣告的 `^7.8.5`，僅將 lockfile 由 `7.8.5` 更新至 `7.8.6`，不另加 override。 |
| `vite-plus` | `1.5.1` 更新至 `1.12.0`，涵蓋 [GHSA-w3fr-4c3g-xhw3](https://github.com/advisories/GHSA-w3fr-4c3g-xhw3)、[GHSA-9hp4-wvx6-pwcw](https://github.com/advisories/GHSA-9hp4-wvx6-pwcw)、[GHSA-h9gv-f842-2hfx](https://github.com/advisories/GHSA-h9gv-f842-2hfx)、[GHSA-ff83-cvp9-h5h3](https://github.com/advisories/GHSA-ff83-cvp9-h5h3) 與 [GHSA-wjh6-3hx9-jchm](https://github.com/advisories/GHSA-wjh6-3hx9-jchm)。`vite` alias 與 override 同步採用該版指定的 `@voidzero-dev/vite-plus-core@8.4.5000`，沿用內建 Vitest `5.1.2`。 |

專案相依與全域 `vp` 分開安裝，既有全域 CLI 須另升至 `1.12.0` 以上。授權 TSV 依 lockfile 重產（354 筆）；Better Auth 與 Hono 的 MIT 授權原文不變，根目錄 notices 同步版本，client／Worker notices 由完整 build 重產。這是依賴清單的修補，不代表已部署至正式站。

## 2026-12-11：Vite+／WebSocket 安全修補

安裝警告涉及 **5 個 high 受影響套件**：`vite-plus`、`ws`，以及受 `ws` 間接影響的 `@cloudflare/vite-plugin`、`miniflare`、`wrangler`。根因是下列 3 份公告，不是 5 個獨立漏洞。

| 依賴 | 公告 | 修補方式 |
| --- | --- | --- |
| Vite+ | [GHSA-p79r-mf8q-r78h](https://github.com/advisories/GHSA-p79r-mf8q-r78h)：registry 版本字串可注入 shell 指令；[GHSA-5qr3-w62x-jmwx](https://github.com/advisories/GHSA-5qr3-w62x-jmwx)：下載內部套件管理器未驗證完整性 | `vite-plus`、`vite` alias 與對應 override 同步固定為首個修補版 `1.5.1`，使用該版內建的 Vitest 家族，不另行覆寫。 |
| ws | [GHSA-37g9-w4hg-h9qr](https://github.com/advisories/GHSA-37g9-w4hg-h9qr)：惡意端點持續送 Ping 且停止讀取，可使自動 Pong 緩衝耗盡記憶體 | 現有消費端皆使用 8.x，以 `overrides.ws: "8.23.0"` 統一為首個修補版，涵蓋 Cloudflare 與 Vitest browser 的依賴鏈。 |

保留既有 Wrangler／Miniflare／Cloudflare Vite plugin 版本及 Undici／workerd 修補，不使用 `audit fix --force`、停用自動 Pong 或修改應用程式的認證／CSRF 防護。上游不再固定受影響版本，且安裝、audit 與本機連線驗收通過後，才移除 `ws` override。全域 `vp` 與專案套件分開安裝；全域 CLI 亦須至少 `1.5.1`，只更新專案依賴不會代為升級全域 CLI。

以下為歷史修補紀錄，版本與驗收結果不代表本輪或正式站狀態。

2026-10-11（Asia/Taipei）安裝後的 npm audit 列出 13 個受影響套件（4 moderate、6 high、3 critical，包含間接影響），當時採同系列修補版本，保留 Vite+／Vite core 0.2.4 與既有應用架構。下表是當時的修補紀錄；2026-10-25 已遷移至 Vite+ 1.4.0，Vitest override 的移除見下節。

| 依賴                            | 修補方式                                      | 原因                                                                                                                                                                            |
| ------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Vue／SSR／SFC compiler          | 最低版本提高至 3.5.42，lockfile 同步為 3.5.43 | [SSR 屬性名稱的 XSS 公告](https://github.com/vuejs/core/security/advisories/GHSA-g2v6-rqmx-r4w6)；npm audit 將低於 3.5.42 判為受影響版本                                        |
| Vite+ 的 Vitest 家族            | scoped overrides 統一為 4.1.11                | Vite+ 0.2.4 固定 4.1.10；[Vitest 官方公告](https://github.com/vitest-dev/vitest/security/advisories/GHSA-82fw-gwwq-j7x9) 指定 4.1.11 為修補版；各內部套件維持相同版本           |
| oxfmt 的 tinypool               | override 為 2.1.2                             | 兩份 oxfmt 固定 2.1.0；[tinypool 官方公告](https://github.com/tinylibs/tinypool/security/advisories/GHSA-85c8-ppgw-ccpr) 指定 2.1.2 修復 prototype pollution 導致的程式執行風險 |
| Tailwind CLI 的 @parcel/watcher | scoped override 為 2.5.6                      | CLI 4.3.3 固定 2.5.1；新版改用 picomatch，移除 micromatch → braces 漏洞依賴鏈，維持 2.5 系列                                                                                    |

不要以 `npm audit fix --force` 取代這些修補：當時自動建議包括 Vite+ 1.1.0 與 Tailwind CLI 4.3.0，會超出目前宣告範圍或回退版本。日後上游工具內建安全版本時，再移除對應 override；須確認整個 lockfile 沒有殘留受影響版本，且 `npm audit`、`vp check --no-fmt --no-lint`、`vp test` 與 `vp run build` 均通過。

安裝後原有 lockfile 已更新 Hono 至 4.13.13。新版 [CSRF middleware 豁免 OPTIONS](https://github.com/honojs/hono/commit/eea9735)，讓未註冊的跨來源 preflight 從 403 變為 API fallback 的 JSON 404。使用者同意採用新版行為；測試確認回 `{ error: 'Not found' }`、沒有 CORS 放行標頭且不觸發核心 Worker。實際 POST 的登入／CSRF 防護維持原有流程；404 本身不能取代這些防護。

套件升級也更新 [`licensing-dependencies.tsv`](./licensing-dependencies.tsv)、[`licensing-review.md`](./licensing-review.md) 的數量與根目錄 [`THIRD-PARTY-NOTICES.md`](../THIRD-PARTY-NOTICES.md) 的直接依賴版本。直接 runtime 套件的 LICENSE 全文已逐字核對，內容未變；整體 AGPL-3.0-only、歷史 MIT attribution 與第三方授權維持原有範圍。實際 client／Worker notices 由完整 build 重新產生，不能手改生成物。

2026-10-21 的 lockfile 修訂（`1daeb33`）更新 `markdown-it` 15.0.2 → 15.0.3、`argparse` 3.0.0 → 3.0.3 與其下的 `entities` 8.0.0 → 8.1.0，但未同步授權盤點，導致 main CI 在 `Check dependency license inventory` 失敗，測試與 build 尚未執行。本次依同一份 lockfile 重產 TSV，將 `argparse` 的 license metadata 由 `Python-2.0` 同步為 `PSF-2.0`，並更新直接依賴 notices 版本；`markdown-it` 15.0.3 的 LICENSE 與原保存全文一致。套件總數不變，不移除或放寬 CI 查核。

## 2026-10-25：Vite+ 1.4.0 遷移後的 CI 修復

`vp migrate` 更新 lockfile 後，CI 在授權清單一致性檢查失敗，尚未執行測試與 build。重新產生 `licensing-dependencies.tsv`，並同步 `licensing-review.md` 的統計；維持原有 CI 查核，不略過授權盤點。

乾淨安裝另揭露舊的 `overrides.vite-plus` 仍將 Vitest 家族固定為 4.1.11，與 Vite+ 1.4.0 的 Vitest 5 整合不相容，`vp test` 啟動時出現 `Cannot read properties of undefined (reading 'cacheDir')`。移除這組舊安全修補 override，使用 Vite+ 內建的 Vitest 5.0.5；lockfile 中已無 Vitest 4.1.x。其餘 overrides 不變，不回退工具鏈或修改應用邏輯。

專案 `devEngines.packageManager` 現在要求 npm `^12.0.1`。本機若仍優先使用 npm 11，可用 `vp env exec --package-manager npm@12.0.1 npm install` 安裝，不需改系統預設或降低專案版本要求。

此次 `npm audit` 仍回報 5 個受影響套件（3 moderate、2 high），涉及 Wrangler／Miniflare 的 `undici` 依賴鏈及 `zod`；沒有 Vitest 項目。這不是原 CI 的失敗步驟，本次不以 `audit fix --force` 回退 Cloudflare 工具，也不擴大升級範圍；不能將本次 CI 修復視為 audit 零告警。

### 同日補修：setup action 在 frozen 安裝前改寫 lockfile

修復版本 `1db2836` 的 [CI run](https://github.com/g0v/civic-talk-hono/actions/runs/40138469273) 仍在授權清單檢查失敗。該版本的 lockfile 與 TSV 原本一致，但 `setup-vp` 的 `run-install` 預設為 `true`，會在明確的 `vp install --frozen-lockfile` 步驟前先執行一般 `vp install`；之後的 frozen 安裝不能還原已改寫的 lockfile。前次本機驗證只跑明確的 frozen 安裝，未包含 setup action 的這次隱含安裝。

以 npm 12.0.1、`CI=true`、Linux／x64 安裝目標，在沒有 `node_modules` 的隔離目錄執行一般 `vp install`，觀察到 78 個 lockfile entries 改變，包括 `devOptional`／`dev` 標記，並使原有 TSV 檢查失敗。這是 macOS 上指定 Linux 目標的安裝煙霧測試，不是 Linux runtime 或 GitHub Actions 已通過的證明。

`.github/workflows/ci.yml` 明確設定 `run-install: false`，只保留後續 frozen 安裝；不在 CI 重產 TSV，也不略過一致性檢查。另一個全新的隔離目錄只執行 frozen 安裝後，lockfile 的 bytes／SHA-256 完全不變，授權清單檢查通過。

另以僅含 tracked 來源與本次修正的全新目錄（無 `node_modules`、無 `.dev.vars`），在 `CI=true` 下依序執行 frozen 安裝、Cloudflare typegen、型別檢查、授權清單檢查、39 檔／344 項測試與完整 build，全部通過。此驗證仍在本機 macOS 執行；修正後的 GitHub Ubuntu workflow 尚須於發布本次變更後驗證。

## 2026-10-25：Zod／Undici 安全修補與應用相容性驗收

- Zod `4.4.3` → `4.6.7`，沿用 Better Auth 現有的 `^4.3.6` 相依範圍；Better Auth／core 保持 `1.6.25`，不更動共用認證 schema。
- 以 `overrides.miniflare.undici: "7.30.1"` 將 Miniflare 的 Undici `7.29.1` 更新至修補版。上游 Miniflare 原生採用安全版本且冷安裝、audit、測試及執行驗收通過後，才移除此 override。
- 執行驗收另發現既有 workerd 連線問題，因而加入 `overrides.miniflare.workerd: "1.20261014.1"`；Wrangler `4.149.0`、Vite plugin `1.63.1`、Miniflare `5.20261006.1-alpha` 保持不變，不以回退工具鏈或改寫登入守門處理。
- 保留使用者原有的 lockfile metadata 變更，同步重產授權 TSV。Miniflare 的 workerd 與 5 個平台 binary 以 scoped override 另行安裝，Wrangler 原有 workerd 相依不變；清單增加 6 個 Apache-2.0 entries，合計 357 筆。bundle notices 由 build 重新產生。

### 已通過

- npm 12.0.1 frozen 冷安裝、Cloudflare typegen、`vp check --no-fmt --no-lint`、授權清單一致性、40 檔／345 項測試、CSS／client／Worker 完整 build。
- `npm audit` 為 **0 vulnerabilities**。另於 macOS 的全新隔離目錄指定 Linux／x64 目標進行 frozen 安裝，lockfile bytes 不變、授權檢查與 audit 均通過；這不代表 GitHub Ubuntu runtime 已驗證。
- 小量安全 smoke：有 `.max(1)` 的 Zod 陣列在超限時提早拒絕；Better Auth 真實 social sign-in schema 接受正常 scopes、拒絕錯誤型別；Undici 拒絕小寫／大寫 SRI 的錯誤內容，以及過多 Content-Encoding 搭配提早斷線的回應，程序未崩潰。
- 本機 SSR 頁面、公開 API、RSS、兩份 notices、素材／意見詳情、404 與舊網址的 301／302 導向；匿名登入守門、錯誤登入輸入 400 與 CSRF 403。最終未加診斷載入器或 runtime 環境覆寫的 dev server 與 production preview 皆通過完整 smoke，包括每輪 5 個並行 POST、共 8 輪，全部回預期 401 JSON。
- 真實 Chromium 檢查首頁與議題頁、登入 provider 面板、投稿與管理端匿名登入牆、三語切換、carousel 與 URL 同步；桌機 1440×1000、手機 390×844 的淺色／深色畫面已檢查，該次瀏覽器驗證未見 hydration mismatch 或 JavaScript error。

### 驗收發現並修復：未讀 POST body 的連線重用錯誤

一般 keep-alive HTTP smoke 曾在匿名 POST 預期 401 時得到 500；Vite／Miniflare 診斷取得 `undici.fetch` 的 `ECONNRESET`。以每輪 5 個 POST、最多 8 輪的本機請求亦可重現；舊 runtime 的 production preview 路徑同樣觀察到此錯誤。

以暫時的 Node 診斷載入器將 Miniflare transport 導向隔離安裝的舊 Undici `7.29.1`，錯誤 stack 確實指向舊版本，相同請求仍失敗，排除僅在 `7.30.1` 新引入的解釋。進一步核對 [workers-sdk #16199](https://github.com/cloudflare/workers-sdk/issues/16199)：該回報包含相同 Miniflare／Vite plugin 版本、未讀串流 body 就回 401／403 的條件，以及 workerd `1.20261014.1` 起排除連線問題的版本對照。

先以隔離安裝的 workerd `1.20261014.1` 驗證實際應用 smoke 通過，再固定 Miniflare 的 workerd 相依。新增 `src/tests/miniflareTransport.test.ts`，使用真實本機 runtime 反覆檢查「拒絕未讀串流 POST 後，下一個 GET 仍成功」：舊 runtime 先以 `fetch failed`／`EPIPE` 失敗，修補後通過，完整測試也通過。沒有加 retry、忽略錯誤、預先讀取未授權 body 或改變 API 授權語意。

此 workerd override 只影響本機開發／測試 runtime，不會決定 Cloudflare 正式站所使用的 runtime 版本。上游 Miniflare 原生採用已修正 runtime 且本回歸測試與實際 dev／preview 驗收通過後，才移除此 override。

### 驗證界線

Zod 升級不會替 Better Auth 未限長的 `scopes` 加上長度限制，不能將 audit 歸零解讀為所有大型輸入資源耗盡風險皆消失。本次沒有做正式站 Google／GitHub OAuth、同 email account linking、已登入的投稿／投票／管理寫入或遠端 Service Binding 實測；未對 DB_AUTH 做 DDL、未套用遠端 migration、未部署。

## 2026-11-04：Better Auth 安全升級

安裝時回報的 **3 vulnerabilities（2 low、1 critical）** 都來自 Better Auth 相依樹。`npm audit` 的數字按受影響套件計算；主套件同時包含下列多份公告，不代表只有一個漏洞。

| 公告                                                                     | 風險與本站使用情況                                                                                                        | 修補版本                                    |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| [GHSA-965c-763c-88jm](https://github.com/advisories/GHSA-965c-763c-88jm) | Critical：OAuth state 可被當成 Magic Link token，造成帳號接管；本站只有 Google／GitHub 與 admin plugin，未啟用 Magic Link | Better Auth 1.7.7                           |
| [GHSA-44jh-23m7-hpcf](https://github.com/advisories/GHSA-44jh-23m7-hpcf) | Low：PostgreSQL 資料庫限流可被併發請求突破；本站使用 D1，未採用該 PostgreSQL 限流儲存組合                                 | Drizzle／主套件 1.7.7；Kysely adapter 1.7.0 |
| [GHSA-r4xp-prcw-77qf](https://github.com/advisories/GHSA-r4xp-prcw-77qf) | High：OAuth Proxy 在特定共用金鑰與 cookie state 組合下可遭帳號接管；本站未啟用 OAuth Proxy                                | Better Auth 1.7.7                           |
| [GHSA-q84f-53jg-9ppm](https://github.com/advisories/GHSA-q84f-53jg-9ppm) | High：裝置授權缺少 client／scope 資訊，使用者可能批准攻擊者的登入；本站未啟用 device authorization                        | Better Auth 1.7.0-rc.3，正式版 1.7.0        |

未滿足公告的利用條件不等於可以繼續保留已知漏洞版本。本次將 `better-auth` 最低版本提高至 `^1.7.15`，lockfile 的主套件、core、adapters 與 telemetry 一起更新至 **1.7.15**，對齊 `../vTaiwan-hono` 當時的 package.json 與 lockfile；不修改該 repo，也不使用 `audit fix --force`、新增 override 或停用安全檢查。其餘版本更新限於 Better Auth 的相依鏈，既有 Cloudflare 工具鏈修補維持不變。

### 共用認證庫與登入相容性

- 比較升級前後本站設定產生的 auth schema：四張表的欄位、型別與約束不變；新版僅在 user／session schema metadata 加上空的 indexes 陣列。沒有產生或套用 auth migration。
- 新版在初始化時檢查資料庫 schema。初次升級驗證時，本機空 DB_AUTH 使 `/api/auth/get-session` 回報 `SCHEMA_MISMATCH`／500；後續依使用者要求，改為僅在本機 development server 不啟動 Auth（見下節），不是關閉 Better Auth 的 schema 檢查。實測登入仍須使用 `vp run dev:remote`，不得在本 repo 建立 auth schema。
- 已先以 `wrangler whoami` 確認帳號，再唯讀查詢共用 `vtaiwan-auth.sqlite_master`；既有 user／session／account／verification、索引與改名 triggers 均存在，查詢回報 `rows_written: 0`。遠端綁定的匿名 `/api/auth/get-session` 實際回 200／null，沒有 schema mismatch。
- 上游修補隔離不同用途的 verification identifier；發布時進行中的舊 OAuth 登入必須重新發起，不保留舊 state 的相容 shim。本站沒有 Magic Link／OAuth Proxy 流程需要遷移。

### 授權與執行驗收

- 依 lockfile 重產授權 TSV，合計 356 筆；移除不再依賴的 `@opentelemetry/semantic-conventions`，Apache-2.0 entries 由 30 降至 29。Better Auth 1.7.15 的 LICENSE.md 與舊版逐字一致。
- `@better-auth/utils` 0.5.1 已附上游 LICENSE；移除舊 0.4.2 的建置 fallback 與對應過時測試。歷史補充條款、來源及 attribution 保留，不將舊例外延伸至其他套件。
- npm 12.0.1 隔離冷安裝通過，lockfile bytes 未變；授權盤點檢查及 `npm audit` 通過，**0 vulnerabilities**。
- 實際啟動 Worker，以遠端綁定驗證公開頁面／API、匿名 session、管理及四種投稿的 401、auth admin HTTP 路徑的 404、錯誤登入資料的 400、跨源簡單 POST 的 CSRF 403、RSS 與舊首頁 301。請求未帶 session、未發起有效 OAuth，不寫正式資料。
- 真實 Chromium 檢查首頁的 Google／GitHub 登入面板：桌機 1440×1000、手機 390×844，淺色與深色均可讀、沒有水平擠版；另確認手機素材投稿登入牆。該次 console 未見 hydration mismatch 或 JavaScript error。

- `vp check --no-fmt --no-lint` 通過；含本機停用 Auth 的完整測試 **46 檔／381 項**通過。`authIntegration.test.ts` 的 8 項真實記憶體 adapter 案例覆蓋 session／登出／竄改簽章、Google／GitHub 授權 URL、外部 callback 與缺少發起 cookie 的拒絕、server ban 權限、HTTP admin 封鎖，以及 remote／正式建置保留 Auth。測試在匯入 Better Auth 前還原非 test 環境，避免上游 test mode 預設略過 origin 檢查；不放寬安全斷言或修改 production 設定。

本次不代表正式站已升級或已完成真人 Google／GitHub OAuth、同 email account linking、已登入投稿及管理寫入驗收；沒有 commit、push、deploy 或遠端資料庫寫入。

### 同日調整：僅本機 development server 停用 Auth

`src/auth/environment.ts` 以 Vite 的 `import.meta.env.DEV && import.meta.env.MODE === 'development'` 判斷本機停用模式。使用既有建置模式，不新增可在正式環境誤開的環境變數、query 或 request header 開關。正式建置即使指定 `--mode development`，`DEV` 仍為 false，不會停用 Auth。

| 執行方式            | Auth 行為                                                                                                                                                      |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vp run dev`        | 不初始化 Better Auth，忽略既有登入 cookie；`GET /api/auth/get-session` 回 `200/null`、`GET /api/me` 回 401。其他 auth 操作回 503，auth admin HTTP 路徑仍回 404 |
| `vp run dev:remote` | 正常啟用 Auth，沿用共用認證庫與原有守衛                                                                                                                        |
| 正式建置／正式站    | 正常啟用 Auth，不依賴本機停用邏輯                                                                                                                              |

停用 Auth **不是放寬授權**：`getAuthContext()` 明確回匿名，投稿、志願者 prompt、投票、事實查核及管理 API 仍回 401，不提供假的登入者、不允許匿名寫入。`localAuth.test.ts` 的 3 項回歸涵蓋匿名 session、阻止 OAuth／個人資料更新及上述守門；新增前 session／登入請求回 500，套用後通過。

已實際啟動 `vp run dev` 驗證回應及 logs，未再出現 auth 初始化或缺表錯誤。真實 Chromium 在桌機 1440×1000 的首頁登入面板、手機 390×844 的素材登入牆均檢查淺／深色，沒有 auth 讀取失敗提示、JavaScript error 或 hydration mismatch。另實際啟動 `vp run dev:remote` 與 `vp preview --mode remote`（正式 bundle、遠端綁定），兩者的匿名 session 都回 `200/null`，錯誤格式的 social sign-in 回 Better Auth 的 400，而非本機停用的 503。遠端 `sqlite_master` 唯讀複查沒有新增資料表，回報 `rows_written: 0`。

## 2026-11-17：Hono 安全修補

安裝警告來自直接依賴 `hono@4.13.13`；npm audit 合計為 **1 個 moderate 受影響套件**，包含下列 5 份公告，不代表只有一個漏洞。[Hono 4.13.16](https://github.com/honojs/hono/releases/tag/v4.13.16) 已修補全部項目。

| 公告 | 風險與本站使用情況 |
| --- | --- |
| [GHSA-46wx-v44x-9hh2](https://github.com/advisories/GHSA-46wx-v44x-9hh2) | Moderate：`csrf()` 未檢查 Chromium hyperlink auditing 的 `text/ping` POST；本站使用此全域防護，同站不同 origin 可能帶 SameSite=Lax cookie，不可只依賴 CORS 或登入守衛。 |
| [GHSA-h7mg-cq63-vhpq](https://github.com/advisories/GHSA-h7mg-cq63-vhpq) | Moderate：預設 router 的 wildcard middleware 可被部分路由組合或編碼換行繞過；本站使用預設 router 與 `/api/*` CSRF。 |
| [GHSA-4m76-xfj5-7975](https://github.com/advisories/GHSA-4m76-xfj5-7975) | Moderate：Hono `mount()` 路徑處理可繞過外層子路徑 middleware；本站未使用 Hono mount。 |
| [GHSA-4h7h-rv7c-7m2v](https://github.com/advisories/GHSA-4h7h-rv7c-7m2v) | Moderate：額外 multipart 參數可使 form validator 漏驗欄位；本站未使用 `hono/validator`。 |
| [GHSA-3gg2-335m-rxc6](https://github.com/advisories/GHSA-3gg2-335m-rxc6) | Low：`hono/css` 跨插值的 closing tag 可造成 HTML injection；本站未使用此 helper。 |

將 `package.json` 的最低版本提高至 `^4.13.16`，lockfile 固定為 `4.13.16`。只變更 root 的依賴宣告與 Hono entry，不升級其他套件、不加 override、不使用 `audit fix --force`。沿用原有全域 CSRF 註冊順序與 JSON 403 形狀，沒有新增逐端點 workaround。

`src/tests/apiCsrf.test.ts` 新增跨站 `text/ping`（含 charset）、四種編碼換行及同源 ping 的登入守門回歸。舊版有 6 項失敗，其中跨站 ping 已進入核心轉送；修補後完整 **60 檔／706 項**測試通過。這是本機合成認證／核心回應的測試，不是正式登入或核心服務實測。

本輪 `npm audit` 為 **0 vulnerabilities**，168 檔型別檢查與授權盤點一致性通過。隔離冷目錄執行 `CI=true vp install --frozen-lockfile` 後，lockfile bytes 不變。實際本機 Worker 的 20 項無 Cookie HTTP smoke 通過，涵蓋頁面／公開 API／RSS、舊網址、匿名登入守門、跨站 ping、編碼換行及 OPTIONS；未發起有效認證寫入或付費模型呼叫。

授權 TSV 已重產，仍為 356 筆，授權統計不變；Hono MIT LICENSE 全文逐字一致，直接依賴 notices 同步版本，client／Worker notices 由完整 build 重產。未執行 push、deploy、遠端 migration 或遠端資料庫寫入；本機修補不代表正式站已更新。
