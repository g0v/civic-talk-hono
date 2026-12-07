# issue-261-embed-mode - Work Plan

## TL;DR (For humans)
<!-- Fill this LAST, after the detailed plan below is written, so it summarizes the REAL plan. -->
<!-- Plain English for a non-engineer: NO file paths, NO todo numbers, NO wave/agent/tool names. -->

**Who this is for and what changes for them:** 外部公民科技平台可嵌入指定公開議題。讀者在框內閱讀，登入與參與時前往 Civic Talk 主站。

**What you'll get:** 議題、公開 briefing、已完成且有效的公民意見綜整，以及公民意見的唯讀列表；有五語、淺深色、窄框與無腳本閱讀設計。本次提交的是實作計畫，產品尚未施工。

**Why this approach:** 專用閱讀入口固定採匿名公開資料，不承接帳號權限，也不讓讀取觸發生成。一般主站頁面禁止嵌入。

**What it will NOT do:** 不開放框內登入、寫入或管理，不公開私人證據，不排程 AI，不新增整合 SDK。

**Effort:** Large
<!-- Effort is exactly ONE band, never hours/days. Quick = single edit, minutes of agent work; Short = one focused change, a few files; Medium = multi-file feature in one session; Large = several waves, one long session; XL = multi-session or architectural work. A written duration is rewritten to a band. -->
**Risk:** High - 須排除個人化投影與讀取隱性付費副作用，並保護一般頁面的 framing。
**Decisions to sanity-check:** 已確認所有 HTTPS 網站可嵌入專用頁、匿名唯讀、兩類綜整只讀不生成，以及意見只用列表。

Your next move: 先檢閱 draft PR；實作須另行啟動。本輪不 merge。

---

> TL;DR (machine): Large / High；3 個唯讀 view、匿名純讀契約、無腳本 SSR、一般 HTML 防嵌入、回歸與瀏覽器驗收；本輪僅計畫。

## Scope
### Affected user and ideal state
<!-- From the draft ledger: who this touches and how they use the result, then one IS row per property with its reason, then one GAP row per difference with its reason. Every todo below closes a GAP row; ## Success criteria proves every IS row. -->
**Affected user:** 外部公民科技平台維護者以 iframe 整合指定議題；讀者在合作平台閱讀，到 Civic Talk 主站參與；本站營運者維持原有登入、授權、審查及費用邊界。

| Row | Statement | Reason |
| --- | --- | --- |
| IS-1 | 任一 HTTPS 平台可嵌入指定公開議題 | 使用者已選擇開放接入，不維護合作站白名單 |
| IS-2 | 讀者看議題、公開 briefing、有效已完成的意見綜整、公民意見唯讀列表 | 符合使用者明定的完整內容範圍 |
| IS-3 | 所有帳號取得相同公開結果，不附 email、內部帳號、個人投票或私人 evidence | 嵌入頁不承接主站權限 |
| IS-4 | 重複讀取不生成、不排程、不預留、不寫入，撤下後不再交付舊正文 | 唯讀包括 GET 的隱性副作用 |
| IS-5 | 一般主站文件不可被嵌入；參與、登入、管理均在主站操作 | 保留 CSRF 與授權並降低點擊劫持風險 |
| IS-6 | 五語介面、桌機與窄框、淺深色、鍵盤及無 JavaScript 閱讀皆可用 | 外部 iframe 不保證可用儲存或腳本 |
| IS-7 | 主站既有路由、SSR/hydration、投稿、投票與授權入口不退化 | 專用入口只是增加閱讀用途 |
| GAP-1 | 目前無 embed 路由、解析契約或 frame 回應政策 | 需要明確隔離一般頁與可嵌入 HTML |
| GAP-2 | 現有意見 API 依 session 回個人化／管理投影 | 不可直接用於匿名嵌入 |
| GAP-3 | 現有意見綜整同源 GET 可排程 | 需要固定 read 的伺服器讀取入口 |
| GAP-4 | IssueView 包含登入、寫入、輪播及 mounted session 查詢 | 需要共用 View 的純 SSR 閱讀模式 |
| GAP-5 | 現有 SSR 殼包含 inline script、字型及可選 hydration | 無 hydration 不代表無腳本殼 |
| GAP-6 | 缺嵌入專用安全、列表、錯誤與跨來源瀏覽器驗收 | 編譯無法證明瀏覽器 frame 政策 |

### 已確認裁示與證據
- 原始需求：issue #261，https://github.com/g0v/civic-talk-hono/issues/261 ，2026-12-07 讀取，當時 open、無留言。
- 使用者在本次決策工具選「匿名唯讀」及「所有 HTTPS＋主站禁嵌」，並補充原文：「議題 + 兩類綜整(只讀取不生成) + 公民意見(唯讀, 列表模式)」。
- 本輪只交付計畫；使用者已授權計畫完成後 commit、push、建立 draft PR，未授權施工、merge 或 deploy。
- 基準：main `a0d3d63de201ae2526f9e87ae4d10486cd2f8f58`；起始工作樹乾淨，分支 `plan/261-embed-mode`。後續實作開始前以當時分支內容重新確認差異，不回退其他人的修改。
- 直接核對：`src/index.ts:153-176`、`src/views/Issue.vue:458-497`、`src/db/queries.ts:285-292,528-538,991-1005`、`src/opinions/synthesis.ts:196-230,248-267`。
- 一手依據：MDN https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/frame-ancestors 、OWASP https://cheatsheetseries.owasp.org/cheatsheets/Clickjacking_Defense_Cheat_Sheet.html ，本輪直接讀取 HTTP 200。frame-ancestors 必須是回應標頭，不能依賴 meta 或 Cookie 的 SameSite。
- 安全顧問有回報基線 HTTP/SQL 探針，主代理未重跑；本計畫不將顧問探針列為嵌入功能已通過的驗收。
- 獨立審查限制：plan-consultant 工具拒絕啟動，稱本輪未啟用其要求的 ulw-plan gate。遵守工具明示限制，改由主代理自行缺口及結構審查，不宣稱取得 plan-reviewer 核准。

### Must have
- 穩定 `GET|HEAD /embed/issues/:id`，只回公開匿名 HTML。無 iframe 登入、投票、投稿、檢舉或管理。
- 內容與參數依以下固定契約；主站一般 API 的成功形狀、權限與行為不改。
- 同資料同 View：仍以 `src/views/Issue.vue` 作議題入口；加入型別明確的 embed 呈現分支，必要時只抽出兩模式都使用的唯讀文字片段。禁止整頁複製或新增平行議題 View。
- 專用無腳本 SSR 殼、HTTP framing 防護、公開署名與來源／授權／notices 入口。
- 本輪只改 `.omo/` 計畫文件，後續每項產品變更連同測試在另一輪實作。

### 固定 HTTP 與內容契約
1. `:id` 為無前導零的正十進位安全整數；非法、超界、缺失及不可展示議題回相同無正文資料的 404，不轉址首頁。
2. 允許且每項至多一次的 query：`view=briefing|synthesis|opinions`、`language=zh-TW|en|ja|de|fr`、`theme=light|dark`。預設依序 `briefing`、`zh-TW`、`light`。未知／重複／空值／非法值回 400，包括 role、callback、origin、step、action。不從父頁或 header 接受權限指示。
3. 各 view 都顯示議題標題、簡介、狀態、結案／截止日提示、公開署名、主站參與連結、三個閱讀分頁及五語／淺深色連結。只切換 iframe 內的唯讀 URL，保留其餘合法 query；不讀 localStorage、不持久化偏好、不修改主站 query 契約。
4. `briefing` 顯示 narrative、consensus、disputes、positions 與版次／日期；無成果時保留議題及空狀態。候選版沿用主站公開最新版（flag 0 或 1），再要求該版 flag=0；候選待審時不退到舊版，也不顯示正文；原本不公開的 2/3 新版不蓋掉主站公開乾淨候選。
5. `synthesis` 只讀已完成且仍符合語言、來源版本、引用與現行門檻的公開意見綜整，含各段及同議題公開引用。沿用 `OPINION_SYNTHESIS_ENABLED`，關閉顯示功能未提供，不查綜整資料；不因該功能關閉而阻擋另兩個 view。pending/failed/unavailable/capacity/來源失效均顯示對應空狀態，不交付舊正文、不輪詢、不提供生成按鈕。
6. `opinions` 是普通列表，使用現有 `listOpinions` 的公開正文／署名／日期，保留其 recent 排序（created_at DESC、id DESC），再排除非 flag=0 的意見。完整正文安全呈現；長文用原生 details/summary 展開，不用 JavaScript、不截短 ND 內容。不顯示票數、比例、個人票、作者預設票或分群資訊，不提供卡片／deck／投票模式。沒有意見時顯示空狀態。素材列表不在本次範圍。
7. 父議題限 flag=0；flag 1/2/3 均不展示。結案、逾期或 collecting/summarizing/published 不是下架。來源在下一次讀取被撤下時必須停止交付；不保證收回已載入的 iframe 內容。
8. 公開署名保留現有名稱與 public contributor 連結；不取／不輸出任何作者 email（包含 opt-in）、author_id、show_email、個人票／群、管理快照、私人 evidence/job/revision/ai_summaries。正文可能含作者自行提供的個資，不能宣稱匿名化正文。
9. 成功 `text/html; charset=utf-8`；HEAD 與 GET 狀態及標頭相同、無 body。其他方法 405 並帶 `Allow: GET, HEAD`；D1 失敗回無資料 503。400/404/405/503 使用同一安全無腳本殼，不能掉回一般有腳本的 NotFound。
10. 專用 handler 實際產出的 HTML 才可用 `frame-ancestors https:`，包含該 handler 的錯誤頁；未命中路由或其他 HTML 不得按 `/embed` 前綴豁免。不反射 Origin/Referer，不新增 CORS，不以 frame 白名單宣稱保密公開文字。
11. 專用頁另送 `default-src 'none'; style-src 'self'; base-uri 'none'; form-action 'none'; sandbox allow-same-origin allow-top-navigation-by-user-activation`，以及 `Cache-Control: private, no-store`、`Referrer-Policy: no-referrer`、`X-Content-Type-Options: nosniff`。不發 Set-Cookie 或矛盾 X-Frame-Options。`allow-same-origin` 僅保留文件來源以載入同源外部 CSS，沒有 allow-scripts，不能取得腳本執行能力；瀏覽器 QA 必須驗證 CSS 成功載入。
12. 一般 Worker HTML 與 HTML redirect 回應預設 `frame-ancestors 'none'`、`X-Frame-Options: DENY`，錯誤與 ASSETS HTML fallback 也覆蓋；保留既有 CSP 非 framing directives。登入 handler 的 HTML／redirect 同樣保護；JSON／RSS／CSS／JS／notices 不加會破壞其用途的 HTML 殼或 MIME。防護在 response middleware 實作，不能依賴 public/_headers 覆蓋動態 SSR。
13. 外部參與／署名／引用／授權連結以真實點擊離框 `_top`，加適合的 rel；URL 僅由固定路由／建置來源產生，不允許任意 callback。使用者 Markdown 連結保留文字並停用框內導航，沿用安全 Markdown 解析器，以輸出 token 的文字呈現連結，不用正規式清 HTML、不另開 parser。
14. 純 SSR embed 不注入 civic bundle、hydration state、inline scripts、Google Fonts、manifest 或追蹤；只載本站既有 CSS。每請求 provideI18n 使用已驗證的明示 language；省略仍 zh-TW，一般頁 SSR/hydration 仍 zh-TW，瀏覽器偏好規則不改。embed 明示 theme 只加既有 dark class，lang 使用現有 zh-Hant/語言代碼對應。

### Must NOT have (guardrails, anti-slop, scope boundaries)
- 私人 evidence 發布、iframe session/token/OAuth、跨來源寫入代理、管理模式、放寬 CSRF/CORS/Cookie、假帳號或 DB_AUTH 讀寫。
- 新依賴、vue-router/vue-i18n、新 client entry、postMessage／自動高度 SDK、遠端 migration、AI 呼叫或費用重試。
- 複製完整 IssueView、安全 Markdown parser 或 synthesis 檢查流程；禁止用既有 HTTP GET handler 假裝純讀。
- 回填或改寫舊綜整、快取跨撤下版本、跳過現有群體隱私門檻、用任意 origin query 控制 CSP。
- 本計畫 PR 不代表產品已實作；不使用 Fixes/Closes #261、不 merge、不 deploy。

## Verification strategy
> Zero human intervention - all verification is agent-executed.
- Test decision: TDD，從 `vite-plus/test` 匯入；HTTP/投影/讀取副作用先紅後綠，呈現改動附 SSR 測試與真瀏覽器驗收。
- 本輪計畫文件檢查：結構、task grammar、引用路徑、決策覆蓋、`git diff --check`；不以未執行的產品測試作本輪證據。
- 實作整體必跑：`vp check --no-fmt --no-lint`、`vp test`、`vp run build`。不得改用 bun test 或格式化他人改動。
- 證據根目錄 `E=.omo/evidence/issue-261/`；只存合成資料、命令、退出碼與截圖。HAR/HTML 不含真 session 或私人內容，不將測試機器 Cookie 加入 git。
- API/SQL 測試沿用記憶體 SQLiteD1 fixture；種入資料後 `PRAGMA query_only=ON`，禁止建立假 Auth schema。DB_AUTH／AI／Workflow／executionCtx.waitUntil 使用一被呼叫就失敗的 stub，驗零讀／零排程／零付費。
- 瀏覽器以受控兩來源測試：app 本機 preview，父站另開 loopback port；跨瀏覽器 HTTPS 測試使用本機受信任憑證與臨時 hosts，設定不入庫，不動正式 DNS。取得 Chromium、Firefox、WebKit 實際結果；缺引擎時安裝測試端必要資源或明確列為未驗，不以靜態 header 代替。
- 只有 HTTPS 父站屬允許範圍；HTTP 父站用作反例。瀏覽器資料全合成，無需真人登入或遠端付費授權。

## Execution strategy
### Parallel execution waves
> Two todos share a wave unless one reads what the other produces or both write the same file, generated artifact, schema, port or branch; shared setup (install, codegen, fixture, test server) is ONE todo the others depend on; every edge names its reason.

- Wave 1：1 公開純讀資料契約。
- Wave 2：2 共用 View 的無腳本閱讀呈現；3 獨立 HTTP 入口與標頭。同時進行，3 先用 SSR stub 鎖 HTTP 合約；只由 2 修改 render/Issue/locale，3 只修改 route/header/tests，避免同檔衝突。
- Wave 3：4 串接及整合文件、全站回歸與瀏覽器證據。使用唯一測試 server 與合成 DB。
- Wave 4：F1-F4 各自唯讀審查同一完成 HEAD；共用 Wave 3 的既有證據，不重跑已通過檢查。

### Dependency matrix
| Todo | Writes (files, shared state) | Depends on (reason) | Blocks |
| --- | --- | --- | --- |
| 1 | src/db/queries.ts、src/opinions/synthesis.ts、src/lib/issueEmbed.ts、新資料測試 | 無；定義匿名 DTO 與純讀契約 | 2、3 |
| 2 | src/views/Issue.vue、src/ssr/render.ts、src/markdown/renderSafeMarkdown.ts、src/components/唯讀共用片段、src/styles/app.css、五語、SSR 測試 | 1；需要窄 DTO 與 query 型別 | 4 |
| 3 | src/index.ts、src/ssr/heads.ts、src/embed/routes.ts、src/embed/headers.ts、HTTP 測試 | 1；需要資料 service；2 的 renderer 介面由下文固定，以測試 stub 取代 | 4 |
| 4 | src/embed/routes.ts 的實際串接、README.md、docs/embed-mode.md、必要整合測試與 QA 證據 | 2、3；需要真殼、標頭、route 與組件 | F1-F4 |
| F1-F4 | 只有各自驗收紀錄 | 4；審查同一最終 HEAD 與證據 | 實作交付 |

## Todos
> Implementation + Test = ONE todo. Never separate.
<!-- APPEND TASK BATCHES BELOW THIS LINE WITH edit/apply_patch - never rewrite the headers above. -->
- [ ] 1. 建立匿名純讀資料投影與參數契約
  Recommended task executor category: deep-low
  What to do / Must NOT do:
  - `src/lib/issueEmbed.ts` 定義合法 view/language/theme 與 query 解析、`EmbedIssueData` 及讀取協調函式；SQL 留 `src/db/queries.ts`，綜整內部驗證留 `src/opinions/synthesis.ts`。資料讀取不傳入 Request、Cookie 或 viewerId。
  - 在 `src/db/queries.ts` 重用公開投影及排序，再明確挑選欄位；只查指定 view 所需資料，不查素材、email、Auth 或私有 evidence。議題與 briefing 以同次 SELECT/關聯結果驗證父可見性；意見列表查詢限制同議題且 flag=0。
  - `src/opinions/synthesis.ts` 提供窄型別純讀函式，重用 readAnalysis(env,id,null)、reportFor(...,'read') 及現有門檻／revision／引用驗證；不得 export 任意由外部選 schedule 的新函式。回傳只留狀態、完成日期、有效段落及同議題乾淨公開引用。
  - 在交付 DTO 前重查來源版本及父/引用可見性；來源在分析／取報告間改變則回 unavailable，不重試、不排程。不得把新讀取函式接回並改變原 API 成功契約。
  Closes: GAP-2、GAP-3。
  Parallelization: Wave 1 | Blocked by: 無 | Blocks: 2、3。
  References: `src/AGENTS.md`、`src/db/queries.ts:285-292,528-538,905-912,991-1005`、`src/opinions/synthesis.ts:95-108,196-230,248-267`、`src/opinions/synthesisMath.ts`、`src/tests/opinionSynthesisRoutes.test.ts`、`src/tests/authorPrivacy.test.ts`、`src/tests/issueVisibility.test.ts`。
  Acceptance criteria:
  - 新建 `src/tests/issueEmbedData.test.ts`；`vp test src/tests/issueEmbedData.test.ts` 在實作前可因缺契約失敗，實作後成功。
  - 種入獨特 email／author_id／私人正文／個人票哨兵，完整 DTO 與序列化結果均不含；Auth/AI/Workflow/waitUntil stub 零呼叫，唯讀 DB 上重複並行成功。
  - 覆蓋父 flag 0/1/2/3、無報告、候選 flag1 不退舊版、2/3 新版不擋乾淨候選、結案／逾期、跨議題引用、來源版本在最後一查改變、語言不符、容量與門檻不足。
  QA scenarios:
  - Happy: 上述命令跑五語已就緒報告與旗標正常資料，固定 clock；檢查精確公開欄位、意見排序與零副作用。Evidence `E/task-1-data.txt`。
  - Failure: 同一測試注入來源撤下、D1 throw、舊報告與惡意 query，斷言不交付舊正文、不寫入、不呼叫模型。Evidence 同檔，各 case 名清楚記錄。
  Commit: Y，整體檢查綠燈後 `feat(embed): 建立匿名純讀議題與綜整資料契約`。

- [ ] 2. 以共用議題 View 呈現無腳本閱讀模式
  Recommended task executor category: deep-low
  What to do / Must NOT do:
  - `Issue.vue` 新增明確 embed data prop／分支，SSR 僅讀窄 DTO，不偽造完整 Issue/Briefing 物件或以型別斷言掩蓋缺欄。保留一般模式原有流程。
  - 以少量兩模式真正重用的閱讀片段共用議題／briefing／正文呈現；不複製整頁、不為單一值新增抽象層。embed 分支不掛 AppHeader、OpinionVote、OpinionDeck、OpinionSynthesis、EvidenceSummary、表單或登入元件。
  - 固定 renderer 介面：`renderPage` 的 options 新增 `embed: { language: Locale; theme: 'light'|'dark' }`，與 hydrate 互斥；3 以此呼叫 IssueView，不另開 entry。embed 分支輸出乾淨 HTML 殼，normal 分支原樣保留。
  - no-script SSR 的 link 分頁、語言、theme 保留合法 query；公民意見固定列表，原生 details 展開，無投票控制或分布。
  - 沿用安全 Markdown，新增明確 link 呈現選項停用使用者連結導航，預設一般模式不變；不得處理 raw HTML。由程式產生的同議題引用與主站連結離框。
  - 保留公開署名、授權及固定建置來源／兩份 notices。既有 SourceLicenseLinks 可加明確 link target prop，預設不變；不使用整份 AppFooter 導致載入其他互動元件。
  - 新字串同步 zh-TW/en/ja/de/fr key／插值，人工核對；樣式只用 app.css/既有 tokens，必要 embed 樣式寫 app.css，不加 SFC style。
  Closes: GAP-4、GAP-5。
  Parallelization: Wave 2 | Blocked by: 1 | Blocks: 4。
  References: `src/components/AGENTS.md`、`src/views/Issue.vue:1-62,155,458-497,807-835`、`src/ssr/render.ts:8-64`、`src/l10n/index.ts:9-24,84-110`、`src/markdown/renderSafeMarkdown.ts`、`src/components/LongTextContent.vue`、`src/components/SourceLicenseLinks.vue`、`src/tests/issueSsr.test.ts`、`src/tests/renderSafeMarkdown.test.ts`。
  Acceptance criteria:
  - 新建 `src/tests/issueEmbedSsr.test.ts`；`vp test src/tests/issueEmbedSsr.test.ts src/tests/issueSsr.test.ts` 通過，既有一般 SSR 測試未放寬。
  - 對三 view ×五語 ×兩 theme 的 HTML 驗內容、lang、導航、空狀態與署名。沒有 script、hydration state、form、iframe、inline event、email、投票分布、auth controls、外部 fonts。
  - 長文無截短；惡意 Markdown 與 javascript URL 不可執行；外部使用者 URL 無可導航 href。正常主站的安全 Markdown 與連結行為不變。
  QA scenarios:
  - Happy: 上述測試 render 真實 IssueView 與 renderPage，檢查中文預設、法語明示及深色 class。Evidence `E/task-2-ssr.txt`。
  - Failure: 注入惡意正文、空報告與 404/503 安全殼，斷言無腳本/個資；並列 normal mode regression。Evidence 同檔。
  Commit: Y，整體檢查綠燈後 `feat(embed): 新增共用議題的純 SSR 閱讀模式`。

- [ ] 3. 新增專用入口並保護一般主站 framing
  Recommended task executor category: deep-low
  What to do / Must NOT do:
  - `src/embed/routes.ts` 集中專用 route，`src/embed/headers.ts` 集中 framing response policy；`src/index.ts` 只註冊。保留全域 apiCsrf 在全部 API 前，保留現有舊 URL。
  - 先註冊預設 HTML framing middleware，再註冊 embed 專用例外；例外只由實際 handler 寫入安全 response policy，不根據 request pathname/query/Origin 決定豁免。
  - 依固定契約解析 GET/HEAD、400/404/405/503 與 CSP。catch 只包 D1/service 失敗以回安全 503，不捕捉全站所有錯誤並掩蓋問題。
  - 一般頁 HTML/redirect/錯誤/ASSETS fallback 與 Auth response 防護均覆蓋；不能依賴晚註冊 middleware 或 public/_headers。保持既有 CSP directives，替換 framing policy 的唯一來源。
  - metadata canonical 指向 `/issues/:id`，embed 加 noindex；head 不含私人資料。不要把 embed query 傳到一般主站作權限指示。
  Closes: GAP-1、GAP-6 的 HTTP 部分。
  Parallelization: Wave 2 | Blocked by: 1 | Blocks: 4。
  References: `src/index.ts:50-108,153-176,235-248,291-296`、`src/ssr/heads.ts:1-10,51-81`、`src/api/csrf.ts`、`src/api/auth.ts`、`src/tests/apiCsrf.test.ts`、`public/_headers`、本計畫一手 CSP 文件。
  Acceptance criteria:
  - 新建 `src/tests/issueEmbedRoutes.test.ts`；用真 Hono app/request 與 renderer stub 驗 route 契約：`vp test src/tests/issueEmbedRoutes.test.ts src/tests/apiCsrf.test.ts`。
  - GET/HEAD body 差異與一致標頭、非法/重複 query、超界 ID、POST/OPTIONS 405、D1 throw 503 均驗；先以本機 fixture 測試，不對正式環境請求。
  - `/embed/admin`、一般 `/issues/1?embed=1`、`/admin`、`/profile`、登入 HTML/redirect、舊網址最終頁、404 與 ASSETS HTML 都不取得 frame 例外；正常 CSS/JS/RSS/API JSON 不被改成 HTML。
  - Cookie/Authorization/Origin/Referer/Sec-Fetch-Site 的差異不影響匿名結果，不查 DB_AUTH。既有 API CSRF 與 /api/auth/admin/* 404 不變。
  QA scenarios:
  - Happy: 測試 HTTPS framing CSP、no-store、HEAD 無 body 及三 view 路由；Evidence `E/task-3-http.txt`。
  - Failure: 同一測試注入預設 404、HTML fallback、method/query 混淆與 D1 throw；驗無豁免或資料洩漏。Evidence 同檔。
  Commit: Y，整體檢查綠燈後 `feat(embed): 加入唯讀入口與主站防嵌入標頭`。

- [ ] 4. 串接真實呈現並完成整合文件與瀏覽器驗收
  Recommended task executor category: deep-low
  What to do / Must NOT do:
  - 以 2 的真 renderer 接入 3，所有 view 從 1 的純讀 service 取資料，移除 HTTP 測試用 stub 在產品路徑的任何殘留。
  - 新增 `docs/embed-mode.md` 並由 README 連入：完整 URL/query、三 view、五語、theme、空狀態、唯讀/不生成、無 email、主站禁嵌、no-store 與撤下限制。
  - 提供 iframe snippet：有 title、固定可調 width/height、referrerpolicy=no-referrer、sandbox="allow-same-origin allow-top-navigation-by-user-activation"；iframe 外附主站普通連結。不要出現 allow-scripts、allow-forms 或任意返回網址。明說父站自己的 frame-src 也須允許 Civic。
  - 共用唯一合成 DB、app server 與父站 server；先 `vp run build` 再 `vp preview`，準備受信任 HTTPS 父站、HTTP 反例與多層 HTTPS 父站。不使用 dev:remote，不造正式 session 或呼叫真模型。
  - 真瀏覽器自己看截圖：375px 與 1280px、三 view、五語、兩 theme；驗 keyboard focus、details、導航、主站離框、來源與 notices，無 JS 仍完整可讀，長文不溢出，無 hydration mismatch。
  - Network 證據只有 embed 文件及准許的同源 CSS；沒有 /api/me、opinions API、synthesis API、evidence API、輪詢、字型、腳本、Set-Cookie。已帶合成 Cookie 結果與無 Cookie 相同。
  - HTTPS 任意父站能看；HTTP 反例不可看；含 HTTP 外祖先的巢狀框不可看；一般主站頁即使由 HTTPS 父站也不可嵌入。Chromium、Firefox、WebKit 逐一記錄，不能以 CSP 字串測試代替。
  - 修正本範圍實際缺陷後才跑整體 checks；build 生成檔不手改或提交。此步不部署，正式邊緣標頭留待另授權發布時驗。
  Closes: GAP-6。
  Parallelization: Wave 3 | Blocked by: 2、3 | Blocks: F1-F4。
  References: `README.md`、`AGENTS.md` 驗證／發布界線、`src/client/civic-entry.ts`、`src/styles/app.css`、`package.json` scripts、`src/tests/issueEmbedData.test.ts`、`src/tests/issueEmbedSsr.test.ts`、`src/tests/issueEmbedRoutes.test.ts`、MDN frame-ancestors 與 HTML iframe 規格 https://html.spec.whatwg.org/multipage/iframe-embed-object.html 。
  Acceptance criteria:
  - `vp check --no-fmt --no-lint`、`vp test`、`vp run build` 退出碼皆 0，保留實際摘要。未跑或原有失敗明列，不刪／跳過／放寬測試。
  - 瀏覽器工具實際操作上述矩陣，結果保存 `E/task-4-browser.md`、`E/task-4-network.json`、`E/task-4-<browser>-<view>-<locale>-<theme>-<width>.png`。
  - 文件範例在真父站貼入後可工作；主站參與點擊後為 top-level，若父站採更嚴 sandbox，框外普通連結仍可到主站。
  QA scenarios:
  - Happy: agent 瀏覽器 `goto(httpsParentWithIframe)`，點三分頁、語言、theme、details，再點主站；查看 desktop/mobile screenshots。Evidence 上列檔案；完整工具 invocation 及版本寫入 browser.md。
  - Failure: `goto(httpParentWithIframe)` 及 `goto(httpsParentFramingMainSite)`，驗 frame 被阻擋；注入撤下後重新載入與合成 D1 failure，無舊正文。Evidence 同報告與截圖。
  Commit: Y，整體檢查綠燈後 `docs(embed): 補齊嵌入整合說明與驗收`，包含必要的本範圍整合修正。

## Final verification wave
> Runs in parallel after ALL todos. ALL must APPROVE. Surface results and wait for the user's explicit okay before declaring complete.
- [ ] F1. Plan compliance audit
  Recommended task executor category: unspecified-high
  對相同 HEAD 執行 `git diff --check` 與 diff scope 核對；逐項對固定契約、裁示與 Must NOT have，確認 1-4 證據完整，沒有未實作宣稱。Happy 為全覆蓋；failure 為漏項或假通過時列阻礙並交還修正。Evidence `E/F1-compliance.md`。
- [ ] F2. Code quality review
  Recommended task executor category: unspecified-high
  讀取 changed files，確認只重用一條 parser/View/純讀綜整、DB 無 Auth/管理投影、CSP 例外由 handler 持有、錯誤不洩露資料；查看既有測試輸出，不重跑已通過檢查。Happy 為無阻礙；failure 為具體可重現權限/副作用問題時阻擋。Evidence `E/F2-review.md`。
- [ ] F3. Real manual QA
  Recommended task executor category: unspecified-high
  讀取 Wave 3 的真瀏覽器截圖與 network 紀錄，核對實際三引擎、三 view、五語、兩 theme、兩寬度與成功/阻擋反例；缺證據即未通過，不把 grep/build 當瀏覽器。Evidence `E/F3-browser-audit.md`。
- [ ] F4. Ideal-state fidelity
  Recommended task executor category: unspecified-high
  依下表逐列驗 IS-1 至 IS-7，核對使用者裁示與最終證據；任何缺口成為具體新 task，不寫成「後續可做」掩蓋。Evidence `E/F4-fidelity.md`。以上為未來實作的驗收工作，本輪不執行。

## Commit strategy
- 本輪只將完成的計畫與裁示／自審紀錄提交，訊息 `docs(plan): 規劃議題唯讀嵌入模式（#261）`；只 stage 明列兩個 `.omo` 檔案，push `plan/261-embed-mode`。
- 建立 draft PR，以 `Refs #261` 關聯；標題及正文明說「只有計畫、尚未實作、待後續實作、先不 merge」，不關閉 issue。不得因建立 PR 就執行本計畫。
- 後續實作 1-4 各自是可回退且可建置綠燈增量，綠燈後才依當次授權提交；本次對計畫的 commit 授權不自動延伸成未來產品變更授權。
- 後續執行可由使用者另行啟動 `/ulw-execute issue-261-embed-mode`，選用 `--worktree <absolute-path>` 或 `--make-pr`；本輪及後續預設都不使用會自動 merge 的 `--ship`。

## Success criteria
> One row per IS row. The plan is complete only when every IS row has a delivering todo and a proving QA scenario; F4 checks the delivered behavior against these rows 1:1, and a shortfall becomes new `- [ ] N.` rows, never a note.
| IS | Delivering todo(s) | Proving QA scenario | Evidence |
| --- | --- | --- | --- |
| IS-1 | 3、4 | HTTPS 父站可嵌；HTTP/含 HTTP 祖先反例 | E/task-3-http.txt、E/task-4-browser.md |
| IS-2 | 1、2、4 | 三 view 內容、已完成有效綜整、唯讀意見列表 | E/task-1-data.txt、E/task-2-ssr.txt、E/task-4-browser.md |
| IS-3 | 1、2、3 | 完整 DTO/HTML 哨兵、角色無關、Auth 零讀 | E/task-1-data.txt、E/task-2-ssr.txt、E/task-3-http.txt |
| IS-4 | 1、3、4 | query_only 並行讀、AI/Workflow 零呼叫、撤下/來源版本競態 | E/task-1-data.txt、E/task-3-http.txt、E/task-4-network.json |
| IS-5 | 3、4 | 一般主站框阻擋、頂層參與、CSRF regression | E/task-3-http.txt、E/task-4-browser.md |
| IS-6 | 2、4 | 五語/兩主題/兩寬度/無腳本/鍵盤/長文 | E/task-2-ssr.txt、E/task-4-browser.md、截圖 |
| IS-7 | 2、3、4 | 原有 SSR/路由/API 測試及三個全套命令綠燈 | E/task-2-ssr.txt、E/task-3-http.txt、E/task-4-checks.txt |
