# src 操作指引

## 概覽
評分 13；應用程式入口、授權、公開資料投影與 SSR 邊界。深入修改前先讀下列領域指引。

## 結構
`api/`／`auth/` 守門；`db/` SQL；`ssr/`／`client/` 渲染；`views/`／`components/` UI；`embed/` 唯讀外部嵌入；`opinions/` 投票綜整；`ai/` 私有工作。

## 導覽
| 工作 | 來源 | 注意 |
|---|---|---|
| 入口／RSS | `index.ts`、`worker.ts`、`rss.ts` | wrapper 才匯出 `EvidenceWorkflow`／`OpinionSynthesisWorkflow`；Node 可直接匯入 index |
| HTML／hydration | `ssr/render.ts`、`ssr/heads.ts`、`ssr/serialize.ts`、`client/civic-entry.ts` | `renderPage` 每請求建立 app，單一靜態頁面註冊表 |
| 文字與圖解 FAQ | `views/Faq.vue`、`views/FaqIllustrated.vue`、`data/faq.ts` | 共用完整五語解答；圖解頁以 `open`／`#qN` 同步展開狀態 |
| API／資料 | `api/routes.ts`、`api/routesCommunity.ts`、`api/routesShared.ts`、`api/contributors.ts`；`db/queries.ts`、`db/queriesTypes.ts`、`db/queriesCommunity.ts`、`db/issueVoteCountCache.ts` | 公開與管理投影分離 |
| 登入／改名 | `auth/createAuth.ts`、`auth/authorization.ts`、`auth/environment.ts`、`api/auth.ts`、`api/requireUser.ts` | Better Auth 對齊 sibling，角色只讀 |
| 證據／模型／費用／維護 | [ai 指引](./ai/AGENTS.md) | 八個 API、來源、保存遷移與授權 |
| UI／CSS／五語／回歸 | [元件](./components/AGENTS.md)、[五語](./l10n/AGENTS.md)、[驗收](./tests/AGENTS.md) | layout／IME／ND、翻譯契約與 smoke |
| 投稿／申訴 | `moderation/service.ts`、`legal/terms.ts`、`views/Admin.vue`、`views/Appeals.vue` | 安全審查不等於內容生成 |
| 嵌入 ABI | `embed/routes.ts`、`embed/headers.ts`、`lib/issueEmbed.ts`、`../docs/embed-mode.md` | 不走一般互動路由或 hydration |
| 意見投票／綜整 | `opinions/export.ts`、`opinions/synthesis.ts`、`opinions/synthesisMath.ts`、`opinions/synthesisWorkflow.ts` | 分群不共用素材證據管線 |

## SSR／導覽與嵌入
- 新頁面同步 View、`ssr/heads.ts`、`index.ts` 路由；需 hydration 再同步 `PageName` 與 `client/civic-entry.ts` 的靜態 import／pages，沿用 `renderPage` 選項與安全 escaping。
- `/faq-illustrated/` 與 `/faq-illustrated/index.html` 以 301 導向 `/faq-illustrated` 並保留 query；文字 FAQ 仍在 `/faq`。
- 首屏 Worker 查 D1，互動 hydration 後打本站 API；SSR／client 固定 zh-TW、Issue citizen、Markdown 編輯分頁。語言／志願者／主題偏好 hydration 後處理；保持靜態殼可用。
- Issue 無 step 顯示 briefing carousel；comments／materials／volunteer 切換與 popstate 保留其他 query／登入 callback；citizen 四張，volunteer hydration 後第五張。輪播在視窗內、長文卡內捲動、compact 授權 footer；其他分頁自然捲動與完整 footer，保留原始碼／notices 入口。
- `/embed/issues/:id` 只接受 GET／HEAD（HEAD 同狀態／標頭、無正文；其他方法 405 並列 Allow）；字面專用路徑與無前導零的正十進位安全整數 ID。query 僅 `view=briefing|synthesis|opinions`、`language=zh-TW|en|ja|de|fr`、`theme=light|dark`（預設 briefing／zh-TW／light）；未知／重複／空值或不合法回 400。無法展示與不存在共用 404；DB 出錯 503，無過期正文／原始錯誤。
- 嵌入 SSR 無 hydration、腳本、表單、登入、AI、背景作業或私有請求資料；`getEmbedIssue`／`getEmbedBriefing`／`getEmbedIssueOpinions` 與 `readEmbedOpinionSynthesis` 只讀最小公開投影。公開署名／個人頁連結可保留，不輸出 email、Auth 身分、個人投票／群別或投票分布。最新說明待審不退回舊版；隱藏意見不列出，已結案／逾期不是下架。
- 嵌入式公民意見綜整限指定語言、已就緒且匹配當前公開來源；關閉／不足／未完成／撤下僅顯示狀態，不讀私有 evidence、不輪詢／排程／預留費用。完整操作用主站連結，無自動跳離 iframe。
- 僅專用嵌入回應允許 HTTPS ancestors，CSP sandbox 保留 allow-same-origin／由使用者啟動的最上層導覽；private/no-store、no-referrer、nosniff。一般 HTML 及沒有 MIME 的導向不允許 framing（CSP/XFO）；保留其他 CSP 政策，不直接突變不可變標頭。

## Auth、資料投影與請求邊界
- `requireUser` 未登入 401、停權 403、不限角色；`requireAdmin` 僅 admin／super-admin，無權限 403；停權者仍可申訴。前端 `useAuth` 共用查詢，不把個資存 localStorage；SSR loading 骨架，Admin client 分 anonymous／forbidden／admin；若 SSR 個人化不可邊緣快取。
- 共用 DB_AUTH、Google／GitHub OAuth 與 BETTER_AUTH_SECRET；版本核對 sibling package／lock，BETTER_AUTH_URL 用各環境 origin，換網域／建環境核對兩 provider callback。trusted 同 email linking 已由使用者確認，但不代表跨域 SSO；不擅改 cookie domain。
- `/api/auth/admin/*` HTTP 整段一律 404，不改黑名單；其餘 Auth 交 handler。本站無 email／密碼登入或通用會員後台。update-user UI 只送 name；含 name 正規化、同名確認、30 天冷卻，handler 仍可能接受 Better Auth 其他原生欄位，不能說 API name-only。
- `/api/me` 回 user／role／banned／nameChangeCooldownDays／hasDuplicateDisplayName，不搬 permissions。一般 dev 僅 DEV && MODE==='development' 停 Auth：session 200/null、me 401、登入／callback／更新 503、受保護寫入 401；不初始化本機 auth 表、不關 schema 檢查、不造 fake user／匿名寫入。dev:with-auth 使用本機業務庫及遠端 Auth，須授權才可真人登入；檢舉若會停權或申訴屬帳號停權類型則回 403，不結案。dev:remote／正式環境保留原 Auth 及管理行為。
- 四種投稿存 author_id／author_name／author_email／show_email 快照，不隨改名／刪帳變更；舊 NULL 不回填，缺名稱不退回 email。email 始終保存供追溯，公開只按該筆 show_email=1。
- 議題／素材／意見建立要求嚴格 boolean show_email、terms_accepted===true；server 存 TERMS_VERSION／時間，不信 client 版本／時間，改條款同步 `legal/terms.ts`。
- 公開 SQL（含 getIssueDetail、獨立詳情及 SSR）列舉欄位，禁 SELECT *；email 用 CASE WHEN show_email = 1 THEN author_email ELSE NULL END，不輸出 author_id／show_email；管理 *WithAuthor 才完整快照，回應 Vary: Cookie。
- 投稿 401 用獨立 sessionExpired 提示登入／先複製，不改 authState 成 anonymous 卸載草稿；前端控制不是 server 防線。公開 email 顯示見元件指引。
- `index.ts` 全域 `/api/*` CSRF 在所有 API 前，不改逐端點 Origin；SameSite=Lax 不擋 sibling 簡單跨站寫入。管理／寫入禁 Access-Control-Allow-* 與 Allow-Credentials；公開唯讀可 Allow-Origin:*，保留 private,no-store／nosniff／Vary:Cookie。

## 業務狀態與相容契約
- 業務 API 契約見 `api/routes.ts`／`db/queries.ts`，錯誤通常 `{error:string}`；議題 GET/POST、詳情 GET/PUT/DELETE（管理級聯）、素材 GET/POST 與管理 DELETE、briefing GET/POST/PUT（新增版本遞增）、意見 GET/POST 與管理 DELETE、prompt 登入取得 summarize／narrative／synthesis（預設 summarize）均維持原權限。
- `POST /api/issues` 議題簡介選填，按原字串最多 300 個 Unicode code points；超長在模型審查／寫入前 400，不截斷、不 trim 後再計數。
- 素材投稿前端先完成同源 fact-check 且允許，server 仍審查；POST /api/fact-check 登入後以 FACT_CHECK_CORE Service Binding 串流轉送私有核心，不是生成，不加前端 key／HMAC、不轉送 session cookie。
- 正常素材 collecting→summarizing，正常 briefing collecting/summarizing→published；四種投稿 OpenRouter openai/gpt-oss-safeguard-20b 審查，基礎設施故障 fail-open、結構化記錯，不記 key／正文／完整模型回應或誤判濫用。
- 審查違規仍保存成功形狀附 moderation，INSERT abuse_flagged=3 並建 source='ai' 回報，公開 placeholder；素材／briefing 不推進狀態，解除誤報也不補推，無自動停權／隱藏門檻。admin stats／投稿者現況／診斷／申訴列表及 resolve 限管理；preview 不寫 D1 仍呼叫模型，帳號處置經 Better Auth。
- 舊 summarize／synthesis prompt 與非空 consensus／disputes／positions 的 briefing POST 只計同議題 abuse_flagged=0 素材，至少兩份；不足在審查／寫入前回 422 insufficient_materials／minimum:2／count。UI 停用生成／複製／送出，各介面語言顯示提示並保留可編輯草稿；單獨 narrative／opinion_prompt、管理 PUT 不加此限制。
- closure 與 status 獨立，只影響首頁分類，不阻投稿／投票／匯出，公開理由／日期保留，一般編輯不清除；PATCH /api/issues/:id/closure 管理限定，{closed:boolean,reason:string} trim 後 1–1000 code points，同狀態／競態 409，成功 {ok:true}。
- 意見 sort=recent|responses 預設 recent；vote_agree/disagree/pass、my_vote、can_view_vote_distribution、can_vote、is_author 由 server 決定；匿名／未投票分布 null，投票後或作者可見。作者為虛擬同意票、不寫 votes、不自投；POST vote 1/-1/0，DELETE 撤回後再隱藏。
- abuse_flagged=1 展開內容後才提供控制，2/3 不可投；comments.csv 登入、private/no-store、pol.is 相容，只匯公開意見／匿名作者序號，不輸出 Auth id／email／voter identity。舊 polis.tw embed／後台開關已移除，保留 polis_id／API，不擅接 Pocket Polis；證據立場分組不是公民投票分群成果。
- `0024_issue_discussion_end_date.sql` 引入獨立可空討論截止；台北日期當天仍開放。管理 `PATCH /api/issues/:id/deadline` 用 `{discussion_end_date: YYYY-MM-DD|null}` 清除或設定，非法／過去 400、缺議題 404；SQL 二次守門防跨午夜競態。
- 截止後素材／briefing／意見建立與投票／撤回回 409 `discussion_ended`；讀取、既有內容及管理編輯保留。截止與管理 closure 分開；前端使用 `lib/discussionDeadline.ts`、`composables/useIssueDiscussionDeadline.ts`、`composables/useDiscussionToday.ts`，不能取代寫入層閘門。
- 內容路由保留 /、/issues/:id、/issues/:id/source/:materialId、/issues/:id/comment/:opinionId、/contribute/:id、/about、/profile、/appeals、/privacy、/terms、/admin、/rss.xml；獨立素材／意見不屬議題回 404。POST /api/appeals 登入且允許停權者，型別 rejected_submission／account_ban。
- 公民投票分群四位達標才計算：資格計作者預設票但各需一張真實票；只計未標記公開意見，不下發參與者帳號／個人點，群體小或證據不足抑制群立場。本人群別僅用當下 session，private/no-store；公開 report 與 embed 不推導本人群別。
- `GET /api/issues/:id/opinions/synthesis` 只收一個 `language`，需 `Sec-Fetch-Site: same-origin` 才可補排；跨站 GET 只讀。手冊 `GET /api/issues/:id/opinions/synthesis/report` 只讀，可選 `include=statistics`，以匿名統計／現成報告重驗來源，不因同源而排程，也不帶個人群別。
- 公民意見綜整只在 `OPINION_SYNTHESIS_ENABLED === '1'` 時啟用；版本庫的 `wrangler.jsonc` 已設為 `'1'` 並設定 `OPINION_SYNTHESIS_AI_POLICY=opinion-synthesis-v1`，不代表正式站已部署。生成另須符合 AI policy 且具備 AI／Workflow bindings；普通 dev 不打模型。保留 Workflow 去重預留／24h 刷新及來源撤下守門。`0020_opinion_synthesis.sql` 建 schema，`0021_opinion_synthesis_german.sql`／`0025_opinion_synthesis_french.sql` 擴語保舊資料；PR merge 前不套遠端，合併後仍須另授權，先 schema 再部署。

## 禁止模式
- 不加每頁 client entry／Rollup input；全站 router、CSS 載入等結構變動先確認。共用認證 schema、遠端 migration、發布禁止事項遵循根指引，不因前端顯示或歷史紀錄解除。
- 不把發布/封存/截止/審查欄位混成同一狀態；不把隱藏內容、證據立場或個人投票視為可公開分群資料。
