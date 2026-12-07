---
slug: issue-261-embed-mode
status: ready-for-draft-pr
intent: clear
review_required: true
plan_path: .omo/plans/issue-261-embed-mode.md
plan_sha256: null
review_round_id: null
review_round_limit: 5
pending-action: validate plan, commit, push, create draft PR
review:
  plan_reviewer:
    status: unavailable
    workspace_root: null
    runtime_home: null
    target: .omo/plans/issue-261-embed-mode.md
    round_id: null
    plan_sha256: null
    launch_id: null
    session: null
    result: plan-consultant gate refused this session; obeyed instruction to continue with self-review, no independent approval claimed
approach: /embed/issues/:id 重用 IssueView 的無腳本 SSR 閱讀分支；匿名唯讀，所有 HTTPS 可嵌專用頁，一般主站禁嵌；議題、兩類既有綜整、公民意見列表。
---

# Draft: issue-261-embed-mode

## Affected user and ideal state
| ID | 使用者與理想狀態 | 原因 |
| --- | --- | --- |
| IS-1 | 外部公民科技平台能用穩定 iframe URL 展示指定議題與公開成果 | 不必搬運或另存內容 |
| IS-2 | 讀者在窄版、桌機、五語、淺深色皆可閱讀與導覽，公民意見固定唯讀列表 | 嵌入容器不同於整頁 |
| IS-3 | 讀者登入主站與否，嵌入結果都不含私人資料、管理操作或個人投票分布 | 嵌入不可承接主站權限 |
| IS-4 | 主站登入、投稿、投票、管理持續受現有授權與 CSRF 防護 | 不能為 iframe 放寬全站安全 |
| IS-5 | 嵌入讀取不排程 AI、不預留費用、不寫入資料 | 公開意見綜整 GET 現有同源排程是隱性副作用 |
| IS-6 | 後續實作者可直接依計畫完成，這次 PR 只提交計畫 | 使用者明定先不施工 |

| 差距 | 現況與原因 |
| --- | --- |
| GAP-1 | 無嵌入契約或路由；一般議題頁包含登入、投稿、志願者工具 |
| GAP-2 | Issue.vue mounted 主動查 session 和個人化 opinions |
| GAP-3 | 未在 src/public/wrangler.jsonc 搜到 frame-ancestors 或 X-Frame-Options |
| GAP-4 | 意見綜整同源 GET 可排程付費，不能直接重用當唯讀嵌入 API |
| GAP-5 | 公開 briefing、公開意見綜整、私有 evidence 是三種不同契約，成果範圍待確認 |
| GAP-6 | 尚缺跨來源 iframe、Cookie 存在、錯誤頁、導航逃逸與多語的專用驗收 |
<!-- Who this output touches (a customer, another programmer, a program or agent consuming it - often more than one) and how each uses it today and will use it after. -->
<!-- IS-n | property of the ideal state: nothing snags, feels odd, regresses, or degrades for them | reason -->
<!-- GAP-n | difference between IS-n and today | reason | closed by todo(s) -->

## Components (topology ledger)
| ID | 結果 | 狀態 | 證據 |
| --- | --- | --- | --- |
| C1 | HTML 嵌入入口與 frame 安全政策 | active | src/index.ts、src/ssr/render.ts |
| C2 | 公開匿名投影與無副作用讀取 | active | src/db/queries.ts、src/opinions/synthesis.ts |
| C3 | Issue View 閱讀模式、導覽及主站連結 | active | src/views/Issue.vue |
| C4 | 回歸、跨來源瀏覽器 QA 與整合文件 | active | src/tests/、README.md、docs/embed-mode.md（規劃新增） |
<!-- Lock the SHAPE before depth. One row per top-level component that can succeed or fail independently. -->
<!-- id | outcome (one line) | status: active|deferred | evidence path -->

## Open assumptions (announced defaults)
| 項目 | 建議 | 理由 | 可逆 |
| --- | --- | --- | --- |
| 結構 | /embed/issues/:id 專用路由，重用 Issue.vue 與既有 entry | 允許精確隔離 HTML frame 政策，不新增 router | 是 |
| 語言與主題 | embed 無 hydration，明示 language/theme 由每請求 SSR 處理，省略仍 zh-TW/light；一般頁維持原偏好機制 | 不依賴 Cookie/localStorage，不改主站 hydration | 是 |
| 高度 | 固定可設定 iframe 高度、框內捲動，不新增 postMessage SDK | 避免不必要通訊協定與驗證面 | 是 |
| 測試策略 | 安全與狀態採 TDD，UI 用瀏覽器驗收 | 先鎖定私有投影及讀取副作用 | 是，待使用者確認 |
| 外部限制 | 沿用目前技術棧、無新付費服務、無 DB migration | 既有公開投影已可供讀取 | 是 |
<!-- Record any default you adopt instead of asking, so the user can veto it at the gate. -->
<!-- assumption | adopted default | rationale | reversible? -->

## Findings (cited - path:lines)
- Issue #261，2026-12-07 查得 open、無留言：公開議題及綜整可嵌入；絕不能管理；登入與寫入可採唯讀。來源 https://github.com/g0v/civic-talk-hono/issues/261
- 基準 main a0d3d63de201ae2526f9e87ae4d10486cd2f8f58，起始工作樹乾淨；已建 plan/261-embed-mode，未改產品程式。
- src/index.ts:153-176 一般議題頁使用 getIssueDetail、IssueView 與 page:'issue' hydration；全域 CSRF 位於 :63。
- src/views/Issue.vue:155 呼叫 useAuth；:491-497 mounted 呼叫 refreshViewerOpinions，後者讀 session 與個人化意見。
- src/db/queries.ts:285 公開作者 email 依 show_email 投影；:991-1005 getIssueDetail 沿用審查遮蔽，abuse_flagged >=2 不輸出子內容。
- src/opinions/synthesis.ts:248-267 GET 會查 Cookie 並在 Sec-Fetch-Site same-origin 使用 schedule；即使外層 iframe 跨來源，框內 fetch 對本站仍可能同源，不能假設無副作用。
- src/ssr/render.ts:8-31 已有單一 PageName/hydration 入口，重用現有 page:'issue' 可避免新增 entry。
- src/components/AGENTS.md 要求保留來源及 notices；src/AGENTS.md 明定相同資料相同 View、私有 evidence 不公開、五語 keys 一致。
- 一手文件：MDN frame-ancestors https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/frame-ancestors 與 OWASP https://cheatsheetseries.owasp.org/cheatsheets/Clickjacking_Defense_Cheat_Sheet.html 已於 2026-12-07 HTTP 200 讀取。frame-ancestors 用 HTTP header；SameSite 不能代替 framing 政策。
- 顧問狀態：explore 已回覆，但其行號與本工作樹不一致，僅採直接核對後的證據。architect 無可用 provider，未啟動；主代理承接架構分析。
- 安全顧問 st_01a25215 已完成：建議獨立匿名唯讀入口、主站參與、精確來源白名單、一般 HTML 禁止 framing。其基線探針為顧問回報，本代理未執行，不能當作 embed 已驗證。其獨立全新 View 建議不直接採納，需符合 src/AGENTS.md 的同資料同 View，計畫應重用讀取呈現且隔離登入及寫入生命週期。
- 已決策：所有 HTTPS 可嵌入專用頁、一般主站 HTML 禁止 framing；不得靠 Referer/Origin 反射充當權限。
- 建議附帶規則已告知使用者：署名但無 email、待審不展示、私人 evidence 不公開、安全/資料 TDD 加 UI 瀏覽器驗收。

## Decisions (with rationale)
- 2026-12-07 決策工具回覆：互動權限選「匿名唯讀 (Recommended)」；接入政策選「所有 HTTPS＋主站禁嵌」。
- 使用者成果範圍原文：「議題 + 兩類綜整(只讀取不生成) + 公民意見(唯讀, 列表模式)」。
- 使用者回答已解決設計分歧並授權按該範圍完成計畫；不代表授權產品施工。
- 四個交付 component 全納入計畫；4 個實作 tasks、4 個最終驗收 tasks，7 個 IS rows 全映射。
- 採用無腳本純 SSR 以避免 iframe auth/session/個人化及同源 GET 排程；主站參與使用真實點擊離框。
- 顧問建議的 origin allowlist 未採用，依使用者改為 CSP `frame-ancestors https:`。
- 自審修正：明定三 view 與 query、candidate flag1 不退舊版、旗標保守顯示、來源版本競態、無腳本 CSS 的 sandbox allow-same-origin、一般主站 HTML／redirect／fallback、無 hydration embed 的明示語言、真五語/三引擎矩陣。
- 計畫顧問工具拒絕：`Agent "plan-consultant" is plan-gated ... no such request was made ... Continue without plan review (self-review instead)`。未重試、未自行解鎖；獨立 plan-reviewer 未執行，這是審查限制，不是核准。

## Scope IN
- 只提交 `.omo/plans/issue-261-embed-mode.md` 與此裁示／調查草稿；產品變更完整列於 plan，留待使用者另行啟動。

## Scope OUT (Must NOT have)
- 本輪不改產品程式、依賴、schema 或設定，不執行部署、遠端 migration、登入測試或付費模型操作。
- 實作計畫不公開私人 evidence、改寫既有 API 成功契約、放寬 Auth/CSRF、引入 vue-router/vue-i18n 或新增嵌入管理功能。
- draft PR 不使用 Fixes/Closes #261，避免只有計畫就關閉需求；不 merge。

## Open questions
- 無未解決產品決策。來源與 notices 仍保留；不附 email、待審不展示、私人 evidence 排除的附帶規則已隨一次問題告知，回答未提出不同指示。

## Approval gate
status: approved-by-design-answers
approach: 已依一次裁示完成計畫；獨立審查受工具 gate 阻擋，改由主代理自審並明示。
next: validate plan, commit, push, create draft PR

## Review ledger
| 項目 | 狀態 | 處理 |
| --- | --- | --- |
| 架構顧問 | unavailable | provider 未連線，主代理承接 |
| 安全細節顧問 | completed | st_01a25215，建議與裁示不一致處依裁示 |
| Plan consultant | unavailable | 工具 gate 拒絕，未重試 |
| Plan reviewer | not run | 遵守工具明示改自審，不宣稱獨立核准 |
| 自審 | completed | 已補 query/HTTP/隱私/副作用/來源競態/SSR/瀏覽器驗收及依賴矩陣 |

## 本輪文件驗證
- 結構檢查 PASS：8 個固定順序標題、4 個實作 task、4 個最終驗收 task；每個實作 task 有 executor、gap、依賴、references、acceptance、成功/失敗 QA 與 commit。
- 7 個 IS rows 均有交付 task 與證據映射；無未填 placeholder。
- 引用路徑檢查完成：不存在的 7 個路徑全是計畫明列新增檔案；現存來源引用皆存在。
- `git diff --check` 退出碼 0；提交前另對 staged 新檔執行相同 whitespace 檢查。
- 變更範圍只有本草稿與正式計畫，沒有產品實作。未跑 typecheck、產品測試、build 或瀏覽器；這些是未來實作驗收，不冒稱本輪通過。
- Python descriptor 檢查呼叫沒有回傳可見輸出，未用作驗證證據；後續 JS 結構檢查有明確 PASS 輸出。未取得獨立審查核准，不建立假 SHA/receipt。
<!-- When exploration is exhausted and unknowns are answered, set status: awaiting-approval. -->
<!-- That durable record is the loop guard: on a later turn read it and resume at the gate instead of re-running exploration. -->
