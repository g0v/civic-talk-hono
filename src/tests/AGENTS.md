# 回歸與驗收指引

## 概覽
評分 9；以隔離測試驗證公開契約、安全邊界與執行順序，不把本機證據當正式環境驗收。

## 導覽
| 工作 | 代表測試／fixture |
| --- | --- |
| Auth／隱私／CSRF | `authIntegration.test.ts`、`authSession.test.ts`、`localAuth.test.ts`、`oauth-profile-sync.test.ts`、`authorPrivacy.test.ts`、`apiCsrf.test.ts` |
| 封存／截止／競態 | `issueClosure.test.ts`、`discussionDeadlineRefresh.test.ts`、`submissionConcurrency.test.ts`、`legacyPromptMinimum.test.ts` |
| SSR／URL／唯讀嵌入 | `sfcSsrSmoke.test.ts`、`issueNavigation.test.ts`、`issueEmbedData.test.ts`、`issueEmbedRoutes.test.ts`、`issueEmbedSsr.test.ts`、`issueBookletSsr.test.ts` |
| 圖解 FAQ | `faqIllustrated.test.ts`：公開 SSR、舊網址轉址、五語解答與連結 |
| 投稿／審查／事實查核 | `moderationSubmissionRoutes.test.ts`、`moderationAppeals.test.ts`、`factCheckRoute.test.ts`、`materialContentForm.test.ts` |
| 投票／綜整／資料遷移 | `opinionVoteRoutes.test.ts`、`opinionExport.test.ts`、`opinionSynthesisMath.test.ts`、`opinionSynthesisRoutes.test.ts`、`opinionSynthesisFrenchMigration.test.ts` |
| 私有證據 HTTP／來源 | `evidenceFormalApi.test.ts`、`evidenceSummaryVisibility.test.ts`、`evidencePipelineSourceLifecycle.test.ts`、`evidencePipelineRecovery.test.ts` |
| 模型協定／帳務與保存 | `evidenceGenerationIds.test.ts`、`evidenceGenerationSections.test.ts`、`evidencePipelineIntroduction.test.ts`、`evidencePipelineUsage.test.ts`、`evidenceFrenchMigration.test.ts` |
| pipeline fixtures | `evidencePipelineDatabaseFixture.ts`、`evidencePipelineFixture.ts`、`evidencePipelineModelFixture.ts`、`evidenceGenerationFixtures.ts` |
| 產物／i18n／互動 | `sourceFooter.test.ts`、`sourceMetadata.test.ts`、`bundleNotices.test.ts`、`l10n.test.ts`、`issueCarouselDrag.test.ts` |

## 測試契約
- bug 補可重現回歸；安全／隱私／狀態／排序／限制／併發放本目錄，從 `vite-plus/test` 匯入。純樣式／文案不鎖無關實作字串。
- API／DB 驗 CRUD、狀態、400／401／403／404、CSRF／隱私；適用時補 409 競態、422 資料門檻，以及拒絕時未碰下游服務／未寫入。新舊路由同驗。
- Route 測試可走實際 Hono `app.request` 與 `node:sqlite` 依序套用 migration；唯讀嵌入可設 SQLite query-only，禁止 Auth、AI、背景工作等 binding 呼叫以驗隔離。
- session 測試保留真 client 行為，只 stub HTTP；stub 全域後清理。證據跑合成模型與 SQLite，直接驗結果、來源撤下、帳務保留與快照；不把 synthetic 回應列為真實品質。
- 真瀏覽器驗五語、桌機／手機、淺／深、互動／hover／focus／disabled 與無 hydration mismatch；IME／trim／SSR 預設／URL 歷史各有回歸。嵌入另驗無 hydration、列印、標頭與正式 CSS，不能以 build 代替。
- 嵌入驗三視角、HTTPS 父頁／375px 窄框、鍵盤／長文、停用 JS、主站連結離框；反例為 HTTP 父頁或 HTTP 外層框、一般議題或管理頁。Network 不應有腳本、外部字型或登入／意見／綜整／證據 API；以本機合成資料驗證。
- Auth 有真人／遠端授權才驗 Google／GitHub、同 email linking、登出／me／401／403、admin HTTP 404；唯讀核對 auth sqlite_master 無新增表。

## 禁止模式
- 不刪或削弱失敗斷言，不用 source grep、固定文案或 mock 回聲取代結果。
- 不在一般本機測試啟用真遠端 Auth／模型／回復 queued；不重跑已確認或已付費結果作為新驗收證據。
- migration／模型版本／notices 是否可部署，與測試通過是不同檢查；正式驗收需當次授權和實際證據。
