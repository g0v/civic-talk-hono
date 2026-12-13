# 五語介面指引

## 概覽
靜態目錄、SSR 預設、插值與使用者偏好的語言邊界；評分 8，和使用各翻譯的畫面分開驗證。

## 導覽
| 工作 | 來源 |
| --- | --- |
| 基準鍵與型別 | `zh-TW.ts` 的 `messages`、`MessageKey` |
| 其餘四份同構表 | `en.ts`、`ja.ts`、`de.ts`、`fr.ts` |
| 語言碼、注入、偏好、日期 | `index.ts` 的 `supportedLocales`、`provideI18n`、`useI18n`、`formatDate` |
| SSR 語言及 hydration | `../ssr/render.ts`、`../client/civic-entry.ts` |
| 切換器與依語言選取的產物 | `../components/layout/AppLanguageSwitcher.vue`、`../components/issue/IssueEvidenceSummary.vue`、`../components/issue/IssueOpinionSynthesis.vue` |
| 鍵與插值驗收 | `../tests/l10n.test.ts` |

## 契約
- UI 使用 `useI18n()` 與 `MessageKey`，zh-TW 定型，其餘各表核對對等 key；每項 `{placeholder}` 名稱與集合也一致，不能只依靠值型別。
- `index.ts` 靜態匯入五表，渲染不等待遠端語言資源。插值以具名物件傳參，不按單一語言語序硬拆文句。
- 五份語系字典各自維持單檔。文字與圖解 FAQ 皆使用 `../data/faq.ts` 的解答鍵；只有圖解的導言與圖例使用額外鍵。
- 保存偏好時保留舊 `civic_lang=zh`；讀取時有明確支援的手動值先使用，再比對瀏覽器語言順序，無匹配才回 zh-TW。
- zh-TW 的頁面 `lang` 使用 `zh-Hant`；其餘使用對應代碼。使用語言注入時保持每個 app 各自的狀態。
- 介面日期、`OPINION.md` 和對應的介面狀態使用當前語言；切換不翻譯既有投稿或改寫來源。
- 素材彙整與公民意見綜整各按語言讀保存結果：介面切換不應把舊語言的私有摘要／公開群組資料呈現成新語言結果；不要把前端目錄支援當成 schema 已上線。
- 預覽、告知、ARIA 名稱、失敗／空／等待及部分完成都核五語；空與失敗不用同一語意，無證才沒有結論。

## 禁止模式
- 不以硬寫單語、翻譯 fallback 或字串拼裝掩蓋缺 key／插值。
- 不把未受信任的插值當 HTML；Markdown 經共享安全 renderer。
- 不在 SSR 讀瀏覽器偏好、不用共享可變語系狀態。切換語言不能造成 hydration mismatch。
- 不以測到 key、合成輸出正確或遷移可執行，替代翻譯、語義品質或正式發佈檢查。
- 改條款文字仍須同步 `../legal/terms.ts` 的版本；五語手動核對不能由 snapshot 取代。
