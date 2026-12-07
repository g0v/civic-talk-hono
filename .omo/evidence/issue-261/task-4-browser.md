# #261 本機驗收

被測範圍：`dc541a8` 的已建置 Worker，加上 `.issue-embed` 限定的對比／焦點修正。受控 HTTPS app、兩個不同 HTTPS 父來源、一個 HTTP 父來源，均為 loopback 且使用測試專用憑證與 Miniflare 全隔離業務 D1，沒有掛遠端 Auth、AI 或 Workflow。

| 驗收 | 結果 | 證據 |
| --- | --- | --- |
| `vp check --no-fmt --no-lint` | PASS，233 個檔案 | `types-after-contrast.txt` |
| `vp test` | PASS，82 檔／1197 測試 | `tests-after-contrast.txt` |
| `vp run build` | PASS，本機產物，未部署 | `build-after-contrast.txt` |
| GET/HEAD、400/404/405、主站禁止 framing、Cookie 不影響結果 | PASS，對真實建置以 `curl -i`／`curl -I` 及合成 Cookie 發送 | `task-3-built-http.json`；503 另見 `target-http.txt` |
| Chromium、WebKit SSR iframe | PASS，兩引擎各 60 個三視角 × 五語 × 兩主題 × 375/1280 寬度；停用腳本 | `task-4-network.json`，附每案的文件/CSS 回應 |
| Framing 正反例 | PASS，兩個 HTTPS 父來源與 HTTPS 巢狀框允許；HTTP 直接及外祖先拒絕，HTTPS 父頁也不能嵌一般議題或管理頁 | `task-4-network.json` |
| 無腳本切換與鍵盤 | PASS，按 Opinion synthesis 並等待該連結 `aria-current=page`，保留語言／主題；Enter 展開原生 `details`；主站參與連結令 top-level URL 成為 `/issues/1` | `task-4-network.json`、手機及桌機截圖 |
| 320px reflow、對比、可見焦點 | PASS，雙主題皆無橫溢；測量導覽、狀態與主要 CTA 的最小文字對比 5.35:1；主要導覽及長文控制高度至少 44px，行內署名連結例外 | `task-4-network.json`；不是全站 WCAG 認證 |
| 無寫入及撤下 | PASS，真瀏覽器讀取後合成綜整帳本仍為 0、不送 cookie；測試送出本機撤下後再讀由 200 → 404 且正文消失，無付費呼叫 | `task-4-network.json`、`task-1-withdrawal-race.txt` |
| Firefox | 未驗：Playwright Firefox 146.0.1 在本機以拋棄式 profile 啟動時，macOS 回 `sandbox_extension_issue_file_to_process … Operation not permitted`；未更動 sandbox 或使用者設定 | 實際限制；請在正常可啟動的 Firefox 重跑 `docs/embed-mode.md` |
| 複審補測：語言、主題、notices、全來源網路 | PASS，實際點 `Français` → `Sombre` → Worker notices；網址與回應確認先在框內切換，後離框到 `text/plain` notices。全來源 snoop 只見本機父頁、嵌入文件、CSS、瀏覽器自動 favicon 與主動點開的 notices，無第三方流量 | `task-4-browser-followup.txt` |
| 複審補測：匿名快照及撤票 | PASS，不讀取原始帳號／投票者識別碼；同一資料快照的暫時序號僅用於重算既有門檻，不會出現在嵌入回應。取報告後票數失去資格或引用撤下時，不交付剛讀到的報告 | `review-data-tests.txt` |

實際瀏覽器：Chromium 由 Playwright 使用安裝的 Chrome 架構補測，另以 omowright `connectPipe`、`newTab(httpsParent + '/?view=opinions&language=fr&theme=dark')`、`emulate(page, 'iphone-14')` 及 `snapshotWithFrames` 人工核對深色法文手機版。WebKit 使用隔離測試引擎 26.0。跨來源 Playwright 驗收以 `page.goto(httpsParent)`、`frameLocator('iframe')` 定位標題與當前狀態；矩陣中的版本及行為結果見 JSON。截圖以合成作者與示範議題拍攝。

本機真瀏覽器的綜整 view 驗到「參與不足」；已完成報告的五語讀取、來源引用與 SSR 成功呈現使用合成報告測試，見 `task-1-data.txt`、`task-1-withdrawal-race.txt`、`target-ssr.txt`。未驗正式 CDN、真人登入或正式模型品質，也未套任何遠端 migration。

最終修正版完整檢查見 `review-full-checks.txt`：型別 233 檔、82 測試檔／1,199 項測試及本機建置均通過。獨立複審判定 **APPROVE**，並另外重跑匿名快照、意見綜整、HTTP 路由的 65 項測試，全部通過。
