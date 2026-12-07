# 嵌入公開議題（#261）

公民科技平台可使用專用網址 `/embed/issues/:id` 嵌入 Civic Talk。讀者在框內閱讀，要登入、投票、投稿或檢舉時再前往主站。一般主站頁面（包括議題、投稿及管理頁）不能放入 iframe。

## 整合方式

在公開議題頁標題下方，按「嵌入本議題」（桌機在 RSS 按鈕右邊，手機在下方），即可取得本議題的 iframe 程式碼。範例使用目前介面語言，預設開啟淺色的議題彙整。

將以下範例的站址與議題 ID 換成實際環境的值。父頁及任何外層 iframe 都必須是 HTTPS；如父頁有 CSP，其 `frame-src` 也須允許 Civic Talk 來源。

```html
<iframe
  src="https://civic.vtaiwan.tw/embed/issues/1?view=briefing&amp;language=zh-TW&amp;theme=light"
  title="Civic Talk 議題說明"
  width="640"
  height="640"
  referrerpolicy="no-referrer"
  sandbox="allow-same-origin allow-top-navigation-by-user-activation"
></iframe>
<p><a href="https://civic.vtaiwan.tw/issues/1">在 Civic Talk 開啟完整議題</a></p>
```

寬、高可依版面調整；不用載入 SDK 或開啟腳本、表單權限。保留 iframe 外的連結，讓嵌入被擋或父頁採更嚴格 sandbox 時仍可跳回主站。框內的主站連結在使用者點擊時離框，並非自動導頁。

| 參數 | 可用值 | 預設 |
| --- | --- | --- |
| `view` | `briefing`（議題說明與共識／爭點／立場）、`synthesis`（已完成的公民意見綜整）、`opinions`（公民意見唯讀列表，最新在前） | `briefing` |
| `language` | `zh-TW`、`en`、`ja`、`de`、`fr`；只切換介面與既有綜整的語言，不翻譯投稿正文 | `zh-TW` |
| `theme` | `light`、`dark` | `light` |

每個參數最多一次；未知、空白或不合法的參數回 `400`。`:id` 須為無前導零的正十進位安全整數；不合法、找不到或不可展示的議題回 `404`。`HEAD` 與 `GET` 具有相同狀態與標頭，但不含正文；其他方法回 `405`。讀取業務庫失敗時回 `503`，不回舊正文或資料庫錯誤細節。

## 資料與權限

- 不承接登入身分、不提供寫入或管理、不讀取私人 evidence、也不公開作者 email 或個人投票欄位。公開署名及公開投稿者連結仍保留；投稿正文仍可能包含作者自行提到的個資。
- 兩類綜整都只讀取。公民意見綜整限指定語言、已就緒且與當前公開來源相符的報告；未完成、無足夠資料、來源撤下或功能關閉時顯示狀態，不生成、不輪詢、不排程或預留費用。不顯示個人群別或投票分布。
- 新版公開說明若待審，不退回舊版；意見列表不含待審／隱藏項目。結案或逾期不視為下架。
- 回應 `private, no-store`，不建立共用快取。撤下會影響後續讀取，不能收回已顯示或複製的資料。瀏覽器的 framing 限制不是公開資料的存取權限。

## 本機測試與驗收

```bash
vp check --no-fmt --no-lint
vp test src/tests/issueEmbedData.test.ts src/tests/issueEmbedSsr.test.ts src/tests/issueEmbedRoutes.test.ts src/tests/opinionSynthesisRoutes.test.ts src/tests/apiCsrf.test.ts
vp test
vp run build
```

只用本機業務 D1 與合成資料。若要使用新建的隔離 D1，選一個空的本機目錄，套入現有 migrations 後以該目錄啟動本機 Vite：

```bash
QA_DB="$(mktemp -d)"
vp exec wrangler d1 migrations apply vtaiwan-civic-talks --local --config wrangler.jsonc --persist-to "$QA_DB"
CIVIC_LOCAL_D1_PATH="$QA_DB" CIVIC_LOCAL_OPINION_SYNTHESIS=1 vp dev
```

在本機開啟 `/embed/issues/1`，切換三個視角、五語、淺深色。應正常讀取初始 migration 的示範議題與說明；無合成的已完成意見綜整時應顯示對應狀態，而不是啟動生成。在 HTTPS 本機測試父頁嵌入後，檢查桌機和 375px 窄框、鍵盤與長文展開、停用 JS 時的閱讀、主站連結離框。再用 HTTP 父頁、含 HTTP 外層的巢狀框，以及在 HTTPS 父頁直接嵌入 `/issues/1` 或 `/admin` 作反例；這些不應載入 Civic Talk 內容。

在瀏覽器 Network 面板確認框內不打 `/api/me`、意見／綜整／evidence API，也不載入腳本或外部字型。可用 `curl -i`／`curl -I` 比對嵌入頁和主站頁標頭，並用 `curl -i -X POST` 驗證嵌入頁回 `405`。不要使用正式 cookie、`dev:remote`、遠端 migration 或真實模型進行上述驗收。
