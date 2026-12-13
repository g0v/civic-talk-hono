# 私有素材證據指引

## 概覽
私有素材證據的模型、成本、工作生命週期與 HTTP 契約；不等於投稿審查、BYO 生成或公民投票綜整。評分 9，屬獨立資料與模型邊界。

## 導覽
| 工作 | 來源 |
| --- | --- |
| 路由／執行／恢復 | `routes.ts`、`endpoints.ts`、`runner.ts`、`workflow.ts`、`workflowPolicy.ts` |
| 來源／範圍／擷取 | `env.ts`、`source.ts`、`extraction.ts`、`comparison.ts`、`evidenceCandidates.ts`、`evidenceCoordinates.ts` |
| 分項請求與解析 | `generation.ts`、`generationRequest.ts`、`generationProtocol.ts`、`generationSections.ts`、`generationCitations.ts`、`generationEvidenceIds.ts` |
| 補完與導讀 | `generationCompletionPlan.ts`、`generationCompletion.ts`、`introduction.ts`、`nativeCompletion.ts` |
| 保存／清除／費用 | `store.ts`、`storeValidation.ts`、`lifecycle.ts`、`human.ts`、`pricing.ts`、`modelPolicy.ts`、`models.ts` |
| 品質與操作 | `overviewStatus.ts`、`manualReviewGuide.ts`、`p1Acceptance.ts`、`../../docs/evidence-api-review.md`、`../../Insight.md` |

## HTTP 與資料邊界
- `SOURCE_DB ?? DB` 只做固定參數化來源查詢，不交寫入 repository；證據只寫業務 DB。正式保留 AI／EVIDENCE_WORKFLOW／EVIDENCE_API_ENABLED=1；只有字串 `1` 開啟，否則 404（CSRF 可能先 403）、缺 binding 503、匿名 401、停權 403；證據 API 私有且不開 CORS，不進公開 SSR。
- 有效建立／GET／修訂可對帳、恢復 queued、發現 deleted 清 payload，不是唯讀試打；正式登入呼叫、新付費、queued 恢復、有效 maintenance 皆須核對來源／帳號／角色及取得個別授權。退場 profiles／CLI／cookie helper／舊 fixtures 不恢復，不重跑成功的付費實驗。
- `POST /api/issues/:id/evidence-jobs` 精確 `{consent:true,language?,material_ids?}`；語言預設 zh-TW，另有 en／ja／de／fr。不收正文／hash／作者；缺／false／字串同意在對帳／讀來源前 400 `invalid_request`。存告知版本／時間，cache 命中不覆寫原同意，不能當成已取得所有權利人同意。
- 省略 material_ids 全選合格並回 exclusions；指定須非空不重複正安全整數、同議題且可見。單份在 claim／費用預留前 422 `insufficient_materials`／minimum:2／count:1／exclusions，零份 `no_available_materials`，明選空陣列 400 `invalid_material_ids`；既有 GET／修訂／生命週期不套此建立門檻。
- 建立回 job_id／status／cache／input_coverage(selection,material_ids,exclusions)：新建 202/miss、進行中 202/joined、完成 200/hit、已保存 failed 可 200/joined。`GET /api/evidence-jobs/:jobId` owner／admin，其他 404；回 usage／error_code／generation_progress／provenance，有草稿才有 data／citation_map。
- queued／extracting／comparing／generating 可輪詢，ai_draft／partial_draft／failed／withdrawn／erased 停止；partial 非完整，failed 不等於 no_findings、HTTP 200 不等於成功；看分區診斷／進度。網路不確定或版本衝突不自動重送建立。
- `GET /api/evidence-jobs/:jobId/revisions` owner／admin，需 ai_draft／partial_draft 否則 422；回 job_id／ai_base(id:'ai',verification:'ai_unverified',data,citation_map)／revisions。POST 僅 owner（admin 不代改、404），精確 `{parent_revision_id:string,data}`，201 回 revision_id／parent_revision_id／human_unverified，舊 parent 409 `revision_conflict`。
- 人改先 GET；無人改 parent='ai'，否則最新 revision.id。複製 ai_base.data／最新 payload 的完整 data：引言若存在須非空，保留三分項、三段 Overview、群 Core_concern 與真實 Sources。舊稿可無引言；revision 用 id／parentId／payload／diff，保留原稿／差異，人改仍未驗。
- `POST /api/evidence-maintenance/reconcile` 管理限定，精確 `{}`，回 `{ok,checked,withdrawn,erased}`，可恢復 queued；`POST /api/evidence-maintenance/erase` 管理限定，精確 `{kind:'issue'|'material',id:正安全整數}`，回 `{ok:true}`，按來源清跨依賴申請者內容而非刪業務來源。
- `GET /api/issues/:id/evidence-summary` 必填 language（上述五語）、登入，回 `{version,has_summary,job,summary}`；job／summary 各限該次 owner／admin，其他登入者各自 null。POST 精確 `{consent:true,language,expected_version}`，全選合格，沿用建立守門並增 version；舊版 409 `summary_conflict`，不自動重送。

## 模型與原子保存
- 以實作及真實設定核對固定 Clairic／Clef／Gemma 4 26B A4B、版本、協定及費率。共識、爭點、立場各用相同已驗證證據及必要比較，不以摘要串接；個別驗證／記帳／保存，checkpoint 只放識別與狀態。有需要才補完，無付費自動重試、修格式、模型／Responses fallback；手建 instance 不繞開關、binding、payload，bounded handoff 不等於重試。
- 模型 selector 不等於不變權重版本；供應方沒有回報 revision 就不補造。政策、協定與閘門先讀 `modelPolicy.ts`／`workflowPolicy.ts`，不從檔名或歷史品質結果猜版本。
- Gemma Chat Completions 要求字串 model、唯一 index 0、finish_reason stop、assistant 字串與完整 JSON（容許完整單一 plain/json fence）；拒收缺原因／截斷／refusal／tool／非字串；忽略 reasoning，不猜修。Schema／協定通過非語義驗收。
- 三分項及補完僅用 request-local `e1`／`e2`，全體 canonical ID 字典序編號，補完子集不重編；關係、互斥、候選、引用同步映射並以 schema 列舉。`GenerationRequest.evidence_id_map` 為 plan sidecar，不送模型；解析精確解碼，未知／舊 namespace 拒收，原來源／UTF-16 引用範圍／互斥／覆蓋照驗。API／citation map／來源仍 canonical，raw 不改；改版須真指紋隔離，不改文句／分類／群組或補造引用。
- 共識不限筆數；shared_fact／shared_position 各來源須明示同命題；只有 shared_challenge 可由正面相關證據綜整較窄共同挑戰，不從沉默／同題推論。風險建議須回應同挑戰、保留條件／轉述歸屬，不升格為共同贊同解法。
- 共識限跨素材 direct-agree 候選／有效子集（至少兩素材），每候選交代採用或拒絕、每參與素材在 description 有正文引用，Title 不能補足。canonical ID／candidate_map／動態 enum；空候選兩清單空。拒未知／舊 ID／漏交代／重複拒絕／同時採拒／完全重複項；不同命題可共用證據。只收 candidate_id／kind／Title／description，不收項目 evidence_ids 或修剪舊 raw；成員由句子引用聯集固定。第一階段 Overview 為 null，只由已採用引用補出概述，不用背景或未採用證據擴張。
- 爭點按問題整合，question 引用留診斷；拒正規化相同問題，不模糊刪／自動合併。v19 空 direct-disagree seeds 不封鎖有正面證據的 tension，尺度差異／相關不等於取捨或反對；引用／來源不放寬。P1 v2 目標遍讀全文不同實質命題。
- 立場先收 group_id／opinions／Overview／exclusions，不收群名／核心關注；成員及 Sources 由 opinions Title／description 引用推導。補完依已定群白名單才產群名／Core_concern，引用必屬該群，維持 direct-disagree 互斥與完整覆蓋／排除，不猜動機；人工驗背景越界與語義近似重複。
- 三分項後最多一輪白名單補完：成功共識必補 Overview、成功立場補程式設 null 的 name／Core_concern，和其他必填 null 欄位一起生成；不改已有值／來源／順序／引用。獨立預留／結算，無缺值不付費；必要補完失敗不交缺值草稿。空／失敗／未啟動分區走五語狀態，不偽造結論、引用或宣稱無爭點。
- 最多第五輪 Gemma introduction，用 native Markdown/text：只讀議題公開 title／description、三分項 JSON 與真 section_status。`nativeCompletion.ts` 同樣守停點／角色／拒答／工具／截斷；8192／.2／48KiB 與真 policy／request 進指紋。獨立 introduction:draft 帳／raw／來源守門。保存同層 Markdown 字串，不改三分項／citation map、不聲稱逐句驗證，沿用安全 Markdown。僅尾端 intro 失敗且必要補完有效才交原分項 partial，無假 intro、不打第二次；來源／帳戶／erase／config 失敗不得交 data；舊資料可無 intro。
- 任何核心分項 items 空亦為 partial_draft；no_findings 是有效空結果，不標 failed、不強補；保留覆蓋／失敗／intro 缺口判定，同一 partial 判定供診斷、人工指南與持久狀態。精確的持久化 gate 與部署前置見下。
- `0018_evidence_summaries.sql` 建 ct_issues.ai_summaries／ct_ai_summary_slots；`0022_partial_evidence_summaries.sql` 起僅 `manifest.settings.config.summary_persistence='partial-aware-v1'` 可保存 partial，該值進 pipeline 配置及指紋；舊工作完成及快取只存完整稿。`0023_evidence_summaries_german.sql` 擴德語，`0026_evidence_summaries_french.sql` 擴法語，保留原槽位／版本／job／gate 與撤下清除。先 schema 後部署；PR merge 前不得套遠端，合併也不是遠端授權。
- 按語言原子寫入；最新註冊的 partial 只補空槽、不覆蓋既有完整／部分，完整 ai_draft 可依確認更新；舊完成不蓋新請求，來源撤下／erase 清依賴副本，副本不繞 fence。partial 的 status／review_required:true 明示人工校對、仍 ai_unverified 私有；舊完整 JSON 相容。不自動發布或改 briefing／status。

## 費用、安全與驗證
- 每帳號／UTC 日 20 新付費工作、議題五分鐘冷卻、環境模型 USD5／日僅估算準入（非全帳單硬上限／整 job 報價，不含 Workers／Workflows／D1）。缺失／異常 usage 保留 unknown；預留不退款、不跨日釋放，不保證隔日恢復、不重建 quota。
- 來源 fence、停權、去重、最後快照及狀態再查不可移除；不覆寫歷史 raw／分項／unknown／tombstone。Clef 校準僅核准資料，不證 labels／hash 出處；真實實驗不等於獨立 gold labels 或新語言語義驗收。
- 無自動 TTL；hidden／changed 撤下留 payload，失聯 fail-closed；發現 deleted 或管理按來源 erase 才清跨依賴私有 payload／diff，非單 job 自助刪除。留帳號 ID／hash／告知版本時間／usage／unknown／永久 tombstone，來源 ID 不重入。
- 不保證即時發現刪除、撤回在途呼叫或即時清 D1 Time Travel。保留原始 `0017_evidence_pipeline.sql`／ledger、私有 .wrangler 與核准公開結果；清理不重設帳本。
- 業務 DB 保存來源快照、完整模型 request/response、引用、人改／diff；模型不收作者快照欄但正文／名稱／URL 可能含個資，非匿名化；推論政策非 D1 零留存。備份／營運／安全／法律例外及 info@vtaiwan.tw 權利請求見手冊與五語告知。
- 品質實驗、正式匿名拒絕／跨站拒絕與 admin 先前回報不可冒充當次驗收；正式登入 consent:false、建立／快取／輪詢／修訂／衝突、一般使用者／non-owner／non-admin、有效 reconcile／erase 各依授權核對。隔離本機的 partial／德法語 schema 合成測試不證正式部署或真實語義。
