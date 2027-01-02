# 共用元件指引

## 概覽
評分 9；安全編輯、長文授權顯示與共用導覽組成獨立 UI 邊界。全站版面元件放在 `layout/`，採 `App` 前綴。共用元件放在 `ui/`，採 `Ui` 前綴。功能專屬元件依前綴放入對應的小寫目錄，例如 `admin/AdminOpinionsTab.vue`。

## 導覽
| 工作 | 來源 |
|---|---|
| 導覽／登入／偏好 | `layout/AppHeader.vue`、`ui/UiSignInButtons.vue`、`layout/AppViewerRoleSwitch.vue`、`layout/AppLanguageSwitcher.vue` |
| 關於／圖解 FAQ | `about/AboutFlowIllustration.vue`、`faq/FaqIllustratedDiagram.vue`、`../lib/faqIllustrations.ts`：SVG 座標固定，畫面外暫停，尊重減少動態效果 |
| 來源與 notices | `layout/AppFooter.vue`、`ui/UiSourceLicenseLinks.vue` |
| 編輯／長文 | `ui/UiMarkdownEditor.vue`、`issue/IssueLongTextContent.vue` |
| 有外框的下拉選單 | `ui/UiSelect.vue` |
| 作者／卡片 | `ui/UiAuthorEmailLink.vue`、`home/HomeIssueCard.vue`、`home/HomeIssuePreviewCard.vue` |
| 首頁插圖 | `home/HomeGrowthIllustration.vue` |
| 意見投票 | `ui/UiOpinionVote.vue` |
| 議題閱讀／志願者 | `issue/IssueBriefingCarousel.vue`、`issue/IssueMaterials.vue`、`issue/IssueVolunteerTools.vue` |
| 討論截止 | `ui/UiIssueDeadlineInput.vue`、`ui/UiIssueDeadlineBadge.vue` |
| 意見流與綜整 | `issue/IssueOpinionBrowser.vue`、`issue/IssueOpinionDeck.vue`、`issue/IssueOpinionSynthesis.vue` |
| 嵌入／列印 | `issue/IssueEmbedPage.vue`、`issue/IssueEmbedReading.vue`、`issue/IssueReadingMarkdown.vue`、`issue/IssueEmbedHelp.vue`、`issue/IssueBooklet.vue` |
| 管理／申訴 | `admin/AdminIssuesTab.vue`、`admin/AdminMaterialsTab.vue`、`admin/AdminOpinionsTab.vue`、`admin/AdminReportsTab.vue`、`admin/AdminFeedbackTab.vue`、`admin/AdminModerationTab.vue`、`admin/AdminModerationSnapshot.vue`、`appeals/AppealsModerationAppealForm.vue` |
| 私有摘要 UI | `issue/IssueEvidenceSummary.vue`、`../client/evidenceSummary.ts`、`../views/Issue.vue` |
| 設計來源 | `../styles/app.css`、`../../../vtaiwan-design-system/project/colors_and_type.css` |

## 介面契約
- 以現有 vt-*／Tailwind utilities 與 app.css token 組合，不硬寫顏色、字級、間距；新 token 先定義。
- 不加 SFC `<style>`：目前正式 HTML 不載入抽出 CSS，dev 有效不是 production 證據；接入 CSS 為另需確認的結構改動。
- `app.css` 掃 `components` 與 `views`；`appFoundation.css` 放 token／base，`appComponents.css` 放元件，`appOverrides.css` 放覆寫與列印。保留 dark token／reduced-motion，不順手重畫。
- IssueLongTextContent 超過門檻時完全不輸出原文，只留字數／展開；素材詳情／管理審閱保留全文。
- UiMarkdownEditor 沿用 renderSafeMarkdown，不另開 parser、raw HTML 或圖片。
- textarea 用 writable computed 的原生 v-model；組字期間只保留 textarea 暫存，不更新投稿 model／計數／預覽，compositionend 才提交。
- Markdown 預覽 trim 後 render，與送出一致，但不改草稿、計數、內文縮排；純文字預覽不 trim。
- 保留編輯／預覽切換、鍵盤 focus、延後 aria-live 播報；字數以 Unicode code points 計。
- 簡介超過 300 停用送出，縮短後恢復；全文保留且不設 maxlength；事實查核中／完成後維持 readonly。
- 議題簡介／首頁預覽／總覽的 Markdown 安全呈現沿用同一 renderer；巢狀連結位置用 `links:'text'`，不得犧牲完整原始字串。
- 公開 opt-in email 用 UiAuthorEmailLink 信封 mailto，不明碼顯示，無障礙名稱不放地址。
- 地址仍在 href／SSR state，這不是防爬措施；卡片不可巢狀 `<a>`，避免 hydration mismatch。
- 麥穗黃一鍵彙整、同意與進度／結果元件只在 import.meta.env.DEV 掛載（含 dev:remote）。
- production 不掛整個新元件、不查狀態／輪詢／debug log；不能只 CSS 隱藏，不能用 MODE 名稱判斷。
- 此 UI 閘門不改後端開關，舊 BYO 保留；新版報告排版不可混為自動發布。
- 完整成功且確認已保存，或 partial_draft 有可交付 data，暫在操作者瀏覽器 console.log data；partial 只可經 GET 確認同一最新 job、status、review_required 後稱已保存，未知只重查 GET。
- 此特定 log 不送伺服器／公開驗收，不擴大到其他私人內容。
- 舊完整結果已保存且進度明示 no_findings 時用 `saved_no_findings`；不冒稱內容完整或尚未保存、不回寫歷史工件。

## 禁止模式
- 不截短預覽或摘要 CC BY-NC-ND 素材；折疊不能只 CSS 蓋住正文。
- 不用裸 :value/@input 取代原生 v-model，不在 IME 中途送出半成品計數／預覽。
- 不把 UI disabled／checkbox 當後端授權或投稿同意檢查。
- 不刪 footer 的原始碼與 notices 入口，不把移動中的分支 URL 當固定建置來源。
