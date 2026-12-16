<p align="center">
  <img src="assets/hero.jpg" alt="Fons-Mnemosyne's — 事件溯源本地記憶" width="100%">
</p>

<p align="center">
  <a href="https://github.com/dirty1234dirty-dev/fons-mnemosyne"><img alt="GitHub — fons-mnemosyne" src="assets/badges/github.svg" width="156" height="20"></a>
  <a href="https://olithm.com/?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne"><img alt="OLITHM — olithm.com" src="assets/badges/olithm.svg" width="129" height="20"></a>
  <a href="https://www.olithm.com/me"><img alt="Sponsor OLITHM" src="https://img.shields.io/badge/sponsor-OLITHM-8B5CF6?style=flat-square"></a>
  <img alt="授權 — AGPL-3.0-only" src="assets/badges/license.svg" width="156" height="20">
  <img alt="Node.js — &gt;= 22.5" src="assets/badges/node.svg" width="101" height="20">
  <img alt="測試 — 363 個測試" src="assets/badges/tests.svg" width="129" height="20">
  <img alt="TypeScript — strict" src="assets/badges/typescript.svg" width="129" height="20">
  <img alt="Local-first — offline core" src="assets/badges/local-first.svg" width="177" height="20">
</p>

<p align="center"><sub>AGPL-3.0-only · Node.js ≥ 22.5 · 363 個自動化測試 · TypeScript strict · local-first 離線核心</sub></p>

<p align="center"><a href="README.md">English</a> · <b>繁體中文</b> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.ru.md">Русский</a></p>

# Fons-Mnemosyne's · AI Agent 記憶與事件溯源長期記憶

**給 coding agent 與一般應用程式使用的本地優先 AI agent 記憶平台。** 以不可變、hash-chained 事件帳本承載事件溯源的 LLM 長期記憶，帳本是唯一真相；Markdown、pages、recovery view、文件索引、profile 與 context bundle 全部是衍生視圖，都能重建。不需要資料庫、不需要雲端帳號、核心不需要 LLM key。

**為時間與工作類型檢索而設計。** 每個 page 與事件都帶有確定性中英雙語工作類型標籤（`coding`、`debugging`、`planning`、`research`、`writing`、`product`、`operations`、`data`，並以 `general` 作為後備），因此「上週改了哪些程式？」、「這個月有哪些商品決策？」不需要向量資料庫就能回答。當對話切換到不同類型的工作，前一段會在 context 中以確定性、可逆的摘要取代——token 用量維持可控，原始逐字稿仍完整留在 ledger。

> **實測節省（2026-12-13）：** 以 context 檢索取代重讀完整歷史，在真實 61 KB 工作區 session 上**節省 89.2% token**（15,333 → 1,659），在 96 事件的 natural 夾具上**節省 96.4%**（每查詢 377 token）；recall@20 1.00 · precision@20 0.90 · 精度不變。[方法與原始數據](docs/TOKEN-SAVINGS.md)。

> **0.6.3 新增** — [發行說明](https://github.com/dirty1234dirty-dev/fons-mnemosyne/releases/tag/v0.6.3) · [變更記錄](CHANGELOG.md)
>
> - **主動段落壓縮：** 當作用中段落達到 8,000 token 或 40 個事件，會在下一次 `user.message` 前與 recorder idle 時寫入同類型的 `proactive_size` 壓縮（設為 `0` 可停用單一門檻），且僅次於工作類型切換；context、混合記憶、`session.md`、page 與 catalog 都會呈現可逆摘要鏈。
> - **精準優先檢索：** 英文詞形正規化、邊界安全 token 集合、查詢詞覆蓋門檻，以及複合識別字精確比對，消除子字串誤命中；沒有可索引詞彙的查詢不再回傳任何命中。
> - **更明確的觸發指引：** skill、AGENTS 區塊、MCP 工具描述與內附提示詞說明續接／恢復／既有工作檔案的召回時機、中英關鍵詞、小幅預算，以及主動 checkpoint／壓縮規則。
> - **承襲 0.6.2 / 0.6.0 / 0.5.0：** pull-only 相關性記憶、DSML 清除、可執行 `fons-mnemosyne-mcp` bin、六類 directed memory 與覆蓋率感知檢索、時間 × 工作類型目錄、可逆切換壓縮。

> Fons — 泉源。Mnemosyne — 記憶。一口在自己的機器上運作、可驗證的記憶之泉。

---

<details>
<summary><b>目錄</b></summary>

- [一眼看懂](#一眼看懂)
- [這是什麼](#這是什麼)
- [為什麼需要它](#為什麼需要它)
- [功能總覽](#功能總覽)
- [架構](#架構)
- [Token 與快取效率](#token-與快取效率)
- [實測結果](#實測結果)
- [快速開始](#快速開始)
- [CLI 導覽](#cli-導覽)
- [資料目錄](#資料目錄)
- [安全與隱私](#安全與隱私)
- [本地能力對照（不含雲端）](#本地能力對照不含雲端)
- [Roadmap](#roadmap)
- [目錄結構](#目錄結構)
- [開發](#開發)
- [常見問題](#常見問題)
- [搜尋關鍵字](#搜尋關鍵字)
- [更多文件](#更多文件)
- [貢獻者](#貢獻者)
- [社群](#社群)
- [致謝](#致謝)
- [授權與商用](#授權與商用)

</details>

## 一眼看懂

| 項目 | 內容 |
| --- | --- |
| 套件 | `fons-mnemosyne` 0.6.3，ESM，TypeScript strict |
| 授權 | AGPL-3.0-only（商用授權請洽 [olithm.com](https://olithm.com/?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne)） |
| 執行環境 | Node.js ≥ 22.5；不需要資料庫、雲端帳號、模型或 embedding key |
| 唯一真相 | 只追加、hash-chained 的 JSONL 帳本，加上 content-addressed blob 儲存 |
| 衍生視圖 | `session.md`、recovery Markdown、pages、summary、文件索引、context bundle |
| 主打能力 | 六類別 directed memories 與 supersede／archive；時間 × 工作類型 catalog；可逆切換壓縮；證據把關的混合檢索；時間範圍 forget/restore；shadow Git 程式碼歷史 |
| 驗證狀態 | 363 個自動化測試 · 362 通過 · 1 個平台略過（Windows symlink）· 0 失敗 |
| 基準測試 | CodeLedgerBench exact / natural · 10,001 份文件 ingest · 43 筆 directed-memory 夾具 · 付費對照 `not_run` |
| 實測 token 節省 | 真實 session 89.2% · natural 夾具 96.4%（recall@20 1.00、precision@20 0.90、精度不變） |
| 介面 | CLI、本地 HTTP API 與 dashboard、TypeScript SDK、MCP server、OpenCode recorder |
| 狀態 | v0.6.3 本地優先預覽版；設計上為單使用者 |

---

## OlithmRouter · 一個 API 接通所有模型

<div align="center">
  <a href="https://olithm.com/?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="assets/router-banner-dark.png">
      <img src="assets/router-banner-light.png" alt="OlithmRouter — 統一 LLM API 中轉站：一個 Key 接入 GPT、Claude、Gemini" width="100%">
    </picture>
  </a>
</div>

本專案由 **OLITHM** 製作與維護。Agent 要穩定跑起來，還需要一個可靠的模型入口。[**OlithmRouter**](https://olithm.com/?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne) 是 OLITHM 自營的 **統一 LLM API 中轉站**：**一個 API Key、一個 Base URL**，同一個域名原生支援 **OpenAI、Anthropic、Gemini** 三種協議，接入 GPT、Claude、Gemini、Grok、DeepSeek、GLM、Kimi 等模型。Codex、Claude Code、Gemini CLI、OpenCode 只改一行 Base URL 即可使用；穩定分組、按量計費、逐條可查。

<p align="center">
  <a href="https://olithm.com/?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne"><b>官方網站</b></a> ·
  <a href="https://olithm.com/models?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne">模型廣場與即時價格</a> ·
  <a href="https://olithm.com/docs?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne">API 文檔</a> ·
  <a href="https://github.com/dirty1234dirty-dev/OLAPIConnect">Windows 客戶端</a>
</p>

---

## 這是什麼

多數「agent memory」把摘要、向量索引或託管資料庫放在關鍵路徑上。摘要一旦失真、索引一旦過期、服務一旦不可用，記憶就會悄悄變成小說。

Fons-Mnemosyne's 反過來做：

1. **每個事件都追加到 hash-chained JSONL 帳本。** 序號、時間戳、event ID 與 hash 全部由系統產生，模型只能提供內容。
2. **其他一切都是視圖。** `session.md`、recovery、pages、summary、文件索引與 context bundle 都從已驗證的 ledger 事件衍生，任何時候都能重建。
3. **回答必須有證據。** Evidence bundle 先驗證 hash chain、metadata tip 與 blob hash，再輸出有 citation 的 bounded excerpt。鏈壞掉就跳過並回報，不會「修」成更好聽的故事。
4. **刪除預設可逆。** 時間範圍 forget 先出影響報告，再寫 tombstone、重建全部衍生視圖，之後可以 restore。
5. **核心完全離線。** 沒有遙測、沒有雲端同步、沒有隱藏 outbound。可選的語意 rerank 由呼叫端注入，失敗時確定性回退。

### 不是什麼

- 不是 hosted SaaS、不是多租戶伺服器、不是跨裝置同步產品。
- 不是語意知識圖譜：provenance graph 只陳述哪個 session 碰過哪個檔案、決策或文件。
- 不是文件 AI 管線：只處理 UTF-8 文字，沒有 PDF/OCR、圖片、音訊或雲端 connector。
- 不宣稱超越付費服務。付費 side-by-side 仍是 **`not_run`**；以下每個數字都是本機、可重現的。

### 適合誰

- 想要 coding-agent 記憶能跨重啟存活，但不想把完整對話交給託管服務的開發者。
- 需要「agent 改了什麼」的可驗證紀錄，而不只是聽起來合理的摘要的團隊。
- 想用同一套記憶核心，架在自己 CLI、HTTP 服務、SDK 或 MCP client 後面的工具開發者。
- 需要可重現、離線、固定 ledger 格式之基準測試的研究者。

如果你需要多租戶隔離、跨裝置同步、PDF/OCR 管線或託管服務，這個 repo 刻意不是那樣的產品。

---

## 為什麼需要它

Coding agent 有一種特定失憶：它可以寫出兩千行正確的程式，卻忘記 40 分鐘前才做過的架構決策。聊天紀錄不是記憶，摘要會漂移，所謂「恢復」常常只是聽起來合理的腦補。

設計不變量故意訂得很硬：

| 不變量 | 後果 |
| --- | --- |
| 帳本是唯一真相 | 任何衍生檔都不能變成第二個真相來源。 |
| 時間與 ID 由系統產生 | 模型不能回填時間或偽造事件。 |
| 先驗證再渲染 | 壞鏈 fail closed；不會從未驗證事件重寫 Markdown。 |
| 先證據再回答 | claim 要帶 event ID；沒有來源的主張會被拒絕或標記。 |
| 刪除附收據 | forget 先 dry-run，再寫 tombstone；可還原。 |
| 索引可重建 | pages、文件索引與 graph 都可以丟掉重算。 |
| 核心離線 | 核心不需要 key、不需要網路、不需要廠商帳號。 |

---

## 功能總覽

### 1. 可驗證事件帳本

- 每個 session 一個 append-only JSONL，包含 `seq`、`prev_hash`、`hash`。
- 系統產生 UTC 時間戳與 event ID；支援 dedupe key。
- 跨程序鎖、hard-link reaper guard、torn-write 尾端修復、stale metadata 恢復。
- Session 建立採 staging 目錄：初始 `session.start` 與 metadata 都耐久後才原子發布；失敗不留半成品。
- 大型 payload 超過門檻會轉 content-addressed blob。
- `doctor` 走唯讀路徑檢查通用核心，不修歷史。

<p align="center">
  <img src="assets/concept-ledger.jpg" alt="Append-only ledger：玻璃事件方塊由一道連續光鏈串起" width="100%">
</p>

### 2. 框架中立記錄

- 同一個 recorder 接受 user message、assistant output、reasoning、tool call/result/error、file add/modify/delete、command、TODO、checkpoint、compaction 與 session error。
- OpenCode 只是可選薄 adapter，不是依賴；核心、CLI、HTTP、SDK 與 MCP 都能單獨運作。
- 敏感內容進 ledger 前先 redaction：常見 token 格式、`Authorization`/`Bearer`、API key、password 指派、URL credentials、PEM private key、workspace symlink，以及 `.env*`、`opencode.json*`、無副檔名 `READMe` 等 private path。
- private tool call 在 call、result、error 三種事件中一致抑制，程序重啟後仍成立。

### 3. 完整 Markdown 與中斷恢復

- 每個 session 產生 `session.md` 時間軸，包含決策、open loops、檔案變更、code snapshot、checkpoint 與 event anchor。
- idle、close、dispose、下次啟動都會重建 `recovery/<session-id>.md` 與 `recovery/latest.md`。
- 啟動時先驗證 ledger 再重寫 Markdown；驗證失敗就保留原檔並回報，不覆蓋。
- 核心 CLI／HTTP／MCP 會在接下新工作前恢復中斷 session；可選 OpenCode adapter 失敗時回報並重試，不阻斷 host。

### 4. 確定性分頁與重點抽取

- 依 turn、token 預算、主題轉移與時間間隔分頁。
- 規則抽取 decision、TODO、file、command、error、question、fact。
- Page cache 以 ledger sequence/hash revision 判斷 freshness；沒變的 page 直接重用。
- Consolidation 合併重複重點並回報 explicit update candidate，不寫回 ledger。

### 5. 混合檢索與證據閘門

- Page、event、document BM25。
- Provenance graph 展開：session ↔ file / decision / document。
- Evidence bundle 提供 current/historical 衝突時間線、被取代的舊決策、bounded excerpt 與 claim-level citation。
- 可選 provider-neutral cosine rerank 只在 runtime 執行；向量不落地，provider 失敗時回退本地 baseline。
- 六段 context 預算：working、episodic、archival、graph、evidence、recent transcript。

### 6. 時間範圍遺忘與還原

```bash
fons-mnemosyne forget --from 2026-11-20 --to 2026-11-24        # dry-run 影響報告
fons-mnemosyne forget --from 2026-11-20 --to 2026-11-24 --apply # 寫 tombstone + 重建
fons-mnemosyne restore --latest
```

- 涵蓋 session、event、page、檔案、code snapshot、core memory、adaptation state、Markdown、recovery、export 與統計。
- 影響快照之後才並行 append 的事件，仍會被同一張 tombstone 隱藏。
- restore 移除 tombstone 並重建全部視圖。
- `--hard` 目前只記錄意圖，不會物理改寫帳本。這是刻意的：在獨立 compaction 設計被驗證前，保留 hash chain 與可恢復性。

<p align="center">
  <img src="assets/concept-forget-restore.jpg" alt="時間範圍遺忘與還原：時間線上的一段記憶被封存在琥珀玻璃中" width="100%">
</p>

### 7. 陰影 Git 程式碼歷史

- 獨立 shadow repository 追蹤工作區檔案內容，不碰真實 Git index。
- `as-of` 還原處理新增、修改、刪除與 rename 兩側。
- `undo` 以 shadow blob bytes 還原區間，支援二進位檔。
- 動檔前先做 safety snapshot；任一檔案失敗，受影響檔案由 safety blob 回滾。
- 拒絕 symlink/junction、路徑穿越、目錄佔用檔案路徑、空路徑與不可能日期。
- 不使用 `git checkout`、`git apply` 或 `--3way`，真實 repository index 不會被改寫。

### 8. 文件庫

- `document.ingest`、`document.delete` 都是 ledger 事件。
- Content-addressed blob、確定性 chunk、space、version、delete/revive。
- 索引由 session tips + tombstones 重建；tamper 或壞鏈 fail closed。
- 沒有 10,000 份文件上限；不需要 LLM/embedding key；完全離線。
- 只處理文字：md、txt、json、csv 與常見程式碼副檔名。

### 9. 商品規格儲藏庫（客服機器人）

- 同一 ledger 內的獨立邏輯儲存庫，不與文件或 page 混用：SKU、名稱、分類、品牌、價格、規格 key/value、別名、標籤、摘要與詳情。
- `product.upsert`、`product.archive` 事件；`prd_` ID 由 space + SKU 穩定產生；支援 space、version/rev 與 archive 軟刪除。
- 自然語言判定完全在本地規則執行（無 LLM/embedding key）：SKU/名稱/別名比對、價格與幣別推斷、規格變更、新增商品與停產語句，附信心與 confirm 標記。
- 判定預設唯讀。要寫入必須用 CLI `product apply`、`POST /v1/products/detect` 的 `apply: true`，或 MCP `product_apply` 的 `confirm: true`。
- 欄位級 BM25 搜尋與 SKU/名稱 exact 加成；被 forget 的商品事件和其他記憶一樣從 list/search 消失。

### 10. Profile 與 provenance

- `profile` 組合 core memory、最近決策、open loops、檔案與文件統計，附 page/document/event 來源。
- `graph` 只陳述來源關係：哪個 session 碰過哪個檔、產生哪個決策、ingest 哪份文件。
- forget/delete 的可見性一路貫穿。

### 11. 本機平台，不只是 library demo

- 跨會話檔案改動帳本：依 session、path、message、tool call 或關鍵字列出、檢視並追蹤每次已記錄的改動，含 before/after、unified diff、hunk 行號、superseded 狀態與磁碟漂移。
- CLI：init、doctor、session、record、search、context、memory、evidence、page、documents、products、profile、graph、forget/restore、code history、adaptation、export、serve。
- Loopback-only HTTP API：Bearer、timing-safe 比較、body limit、結構化錯誤、session lifecycle、dedupe。
- Token-gated 唯讀 dashboard：HttpOnly cookie、CSP、HTML escaping。
- 型別化 TypeScript client：`AbortSignal` 與結構化 API error。
- MCP stdio server 50 個工具；`createMcpServer(getConfig?)` 可嵌入既有 Node 程序。
- Subpath exports：core、types、mcp、plugin、recorder、adapters、memory、opencode types、server、client。

### 12. 問題觸發適配

多數記憶系統不是一開始問卷，就是每則訊息都掃描。這一個平常保持 idle。

- 只有明確問題或糾正才觸發候選。
- 每個可見 `user.message` 最多一個候選。
- 候選必須引用已記錄的來源 event；使用者必須明確確認。
- 確認前不進入常態 context。
- 已確認偏好寫入緊湊、受管理的 `adaptation.md`，並遵守 forget/restore。

### 13. 時間 × 工作類型 catalog 與段落壓縮

<p align="center">
  <img src="assets/work-type-catalog.svg" alt="工作類型流程：分類每則使用者訊息，只在 token 真的變少時寫入可逆切換壓縮，再把已驗證 page 依時間與工作類型分桶；context 使用摘要加上切換後事件" width="100%">
</p>

- 每一頁與事件都會由確定性雙語分類器標上工作類型（`coding`、`debugging`、`planning`、`research`、`writing`、`product`、`operations`、`data`、`general`）：加權關鍵字加上 code fence、原始檔路徑、stack trace 與 build/infra 指令等結構訊號。不需要 LLM 或 embedding key。
- `catalog` 把可見 page 分到 hour/day/week/month 桶，可依時間範圍、session、工作類型與關鍵字過濾；同一組 `work_type` 也可用於 CLI、HTTP API、SDK 與 MCP 的 `search`、`context`、hybrid `memory` 與 `consolidate`。
- 段落壓縮有兩種觸發條件。當使用者開始不同類型的工作，所有 `user.message` 寫入路徑（recorder、CLI `record`、HTTP `POST /v1/records`）都會在新訊息前寫入可逆的 `work_type_switch` compaction；當目前片段達到主動預算（預設 8,000 tokens 或 40 events，於 `user.message` 前與 recorder idle 檢查），則寫入同類型的 `proactive_size` compaction，讓長時間單一主題對話也保持有界。兩者都對前一段對話做確定性 extractive 摘要（requests、decisions、TODOs、files、commands、errors、tokens 前後），並附來源 event IDs。之後的 context 與 hybrid memory 只帶摘要加上後續事件，不再重播舊逐字稿。
- 摘要保證比被取代的段落使用更少 token（CJK 文字會確定性縮減字元預算）；若無法縮小就不寫入，dedupe 重播也不會重複觸發；兩種條件同時成立時，工作類型切換優先。
- 原文永不刪除。摘要是指標：每個細節都能透過 event ID 回到 hash-chained ledger。可用 `FONS_MNEMOSYNE_SEGMENT_PROACTIVE_TOKENS`、`FONS_MNEMOSYNE_SEGMENT_PROACTIVE_EVENTS` 調整（設 `0` 停用單一門檻）；設 `FONS_MNEMOSYNE_SEGMENT_COMPACTION=0` 停用全部。
- 方向參考 [Headroom](https://github.com/headroomlabs-ai/headroom) 的本地可逆壓縮；未複製其程式碼，另加入工作類型分段與逐事件錨點。

### 14. Directed memories 與 agent memory contract

- `memory.upsert` / `memory.archive` 是一級帳本事件，具備穩定的 `mem_` ID、六種類別（`preference`、`project`、`rules`、`lesson`、`decision`、`skill`）、tags、source、revision 與 soft archive。
- 修正沿用同一個 ID；矛盾時傳入 `supersedes`，舊記錄仍可稽核並標記為 `superseded`，不會被靜默覆寫。
- 內容指紋讓重試具備冪等性；每筆記錄都帶著建立它的 event ID。
- 可透過 CLI `memories`、HTTP `/v1/memories`、SDK 與四個 MCP 工具操作，另有 MCP prompt 說明何時 capture、recall、revise、supersede 與 archive。
- Context 注入只在存在符合查詢的 active memory 時加入受預算限制的 `## Directed memories` 區段，因此空 workspace 的 token 足跡完全不變。
- 方向參考公開 agent system prompts 中的 create/update/delete 與 contradiction 模式（[x1xhlol/system-prompts-and-models-of-ai-tools](https://github.com/x1xhlol/system-prompts-and-models-of-ai-tools)）；未複製任何 prompt 文字或程式碼。

<p align="center">
  <img src="assets/agent-memory-loop.svg" alt="Directed memory 循環：capture 進入帳本、依 revision 折疊、受預算注入、以 ID 修正、supersede 矛盾、附理由 archive" width="100%">
</p>

---

## 架構

<p align="center">
  <img src="assets/architecture.svg" alt="四層記憶架構：不可變事件帳本、含工作類型目錄的確定性抽取、含可逆壓縮的 session memory、檢索與注入" width="100%">
</p>

```text
Layer 3  檢索與注入     BM25 + provenance + evidence + 可選 cosine
Layer 2  Session 記憶   core memory · pages · adaptation · compression
Layer 1  記憶抽取       確定性分頁、重點、partitioning
Layer 0  不可變事件帳本 hash-chained JSONL · shadow Git · transcript
```

唯一重要的基礎規則：

> 每個衍生視圖都能從已驗證的 Layer 0 事件重建。Markdown、pages、索引、recovery 與 context bundle 永遠不是唯一副本。

<p align="center">
  <img src="assets/crash-recovery.png" alt="中斷恢復：系統耐久性 vs 模型重建" width="100%">
</p>

本節描述程式實際執行的行為；每一項都能對應到 `src/core/` 的模組，不依賴任何託管元件。

### 資料流

```mermaid
flowchart LR
  H["Agent host<br/>OpenCode · CLI · HTTP · SDK · MCP"] -->|"append(event)"| L0["Layer 0<br/>hash-chained JSONL"]
  L0 --> V{"驗證<br/>hash chain · meta tip · blobs"}
  V -->|"通過"| X["已驗證事件流"]
  V -->|"失敗"| S["跳過該 session<br/>並回報"]
  X --> T["Layer 1<br/>turns → pages → 重點"]
  T --> M["Layer 2<br/>core memory · compaction · adaptation"]
  X --> G["Provenance graph"]
  X --> E["Evidence claims · conflicts"]
  T --> R["Layer 3<br/>BM25 + graph + evidence + cosine"]
  G --> R
  E --> R
  R --> B["六段式 bundle<br/>token 上限 · citations"]
  B --> H
  X --> D["衍生視圖<br/>session.md · recovery · indexes"]
```

| 產物 | 由什麼產生 | 何時重建 |
| --- | --- | --- |
| `session.md` | 單一 session 的已驗證事件 | 每輪結束、checkpoint、明確 rebuild、recovery |
| Recovery Markdown | 中斷 session 的已驗證事件 | 下次啟動、任何新 session 工作之前 |
| Pages | 事件分組成的 turns | session tip 改變、tombstone 改變、checkpoint |
| 搜尋索引 | Pages、events、documents | revision 不符、損壞、`rebuild` |
| 文件索引 | `document.ingest` / `document.delete` 事件 | 文件 revision 改變、forget |
| Context bundle | Pages、graph、evidence、transcript | 每次檢索即時產生；永不持久化成真相 |

### Layer 0 — 不可變帳本

每次狀態變更都是一個固定 envelope 的事件：

| 欄位 | 型別 | 意義 |
| --- | --- | --- |
| `schema` | `1` | Envelope schema 版本 |
| `event_id` | string | `evt_` + base36 時間 + 12 個隨機 hex，在 append 時產生 |
| `session_id` | string | 所屬 session；出現外來 ID 即驗證失敗 |
| `seq` | integer | 每個 session 從 1 開始嚴格遞增，不得跳號 |
| `ts_utc` | ISO-8601 UTC | 由系統在 append 時產生，絕不採用模型輸出的值 |
| `ts_source` | string? | 可選的時鐘來源標記，與系統時間戳一併記錄 |
| `type` | string | 下表的事件類型 |
| `payload` | JSON | 事件內容；過長字串會換成 blob reference |
| `dedupe_key` | string? | Host 重試時的冪等鍵 |
| `prev_hash` | string | 前一事件的 hash；第一個事件為 `""` |
| `hash` | string | 除 `hash` 自身外，所有欄位 canonical JSON 的 SHA-256 |

Canonical JSON 會排序 key，因此同一個邏輯事件在任何平台都得到相同 hash。`seq` 跳號、重複 ID、`prev_hash` 錯誤、重算 `hash` 不符、外來 `session_id`、JSON 無效、檔尾缺少換行，全部視為驗證失敗。

| 類別 | 事件類型 |
| --- | --- |
| Session 生命週期 | `session.start`、`session.status`、`session.end`、`checkpoint`、`heartbeat`、`error` |
| 對話 | `user.message`、`assistant.message`、`assistant.reasoning`、`note`、`compaction` |
| 工具與檔案 | `tool.call`、`tool.result`、`tool.error`、`file.edit`、`file.changed`、`code.snapshot` |
| 文件 | `document.ingest`、`document.delete` |

超過 `BLOB_THRESHOLD_BYTES`（預設 64 KiB）的字串只寫入一次 `blobs/<sha256>.txt`，payload 內改存 `{ "kind": "blob", "id", "bytes", "sha256", "preview" }`。Blob 以內容定址、原子寫入；每次讀取都重驗長度與 SHA-256。這讓 JSONL 保持精簡，又不遺失完整工具輸出、diff 或檔案內容。

### 寫入路徑：唯一的變更入口

1. 取得該 session 的 `.ledger.lock`（hard-link 實作，跨行程生效）。
2. 將過大的 payload 字串溢寫到 blob store。
3. 以 `seq = last_seq + 1`、`prev_hash = last_hash` 與系統時間戳建立事件。
4. 對不含 `hash` 欄位的 canonical JSON 計算 `hash`。
5. 追加一行 JSONL；`fsync` 可設定，預設開啟。
6. 以原子替換更新 `meta.json` 的新 tip（count、sequence、hash）。
7. 釋放鎖。

事件沒有 update 或 delete。寫錯的事件由後續事件取代，不會被就地改寫。

| 崩潰點 | 磁碟上的結果 | 恢復行為 |
| --- | --- | --- |
| JSONL append 之前 | 帳本與 meta 未變 | 無事可做 |
| JSONL 寫入途中 | 最後一行撕裂或缺少換行 | 驗證回報 torn tail；不會被悄悄「修好」 |
| JSONL 之後、`meta.json` 之前 | 多一個有效事件，meta 仍是舊的 | meta count/tip 檢查 fail closed，不會悄悄對帳 |
| `meta.json` 替換途中 | 舊檔或新檔，不會是半個檔 | 原子 rename 保證只剩完整版本 |
| Session 建立途中 | 不完整的 `.staging-*` 目錄 | 驗證後 rename，或整個刪除；永不暴露成 session |

### 讀取路徑：先驗證再渲染

`verifyReadOnly` 以唯讀方式重走整條鏈：envelope 形狀、session 身分、重複 `event_id`、`seq` 連續性、`prev_hash`、重算 `hash`、逐行 JSON 解析、檔尾換行，並可選擇檢查 `meta.json` tip。檢索與 Markdown 產生只使用通過驗證的 session；壞掉的 session 會被跳過並回報，不會被修成更好聽的故事。驗證成本與事件數呈線性，page cache 則避免正常檢索每次重新分頁。

### Session 生命週期與記錄

新 session 先在隨機 `.staging-*` 目錄中建立帳本、第一個 `session.start` 與 meta，通過驗證後再 rename 到正式位置；任何一步失敗就刪除 staging。新 session 開始之前，所有 open 或 interrupted session 都會先以系統產生的 Markdown 與 recovery view 恢復，否則 fail closed。

Recorder 將 host 活動映射成 ledger 事件：

| Host 活動 | Ledger 事件 |
| --- | --- |
| 使用者訊息 | `user.message`，帶 message/part identity 供去重 |
| Assistant 文字 | `assistant.message` |
| Reasoning block | `assistant.reasoning` |
| 工具呼叫 | `tool.call`，input 經 redaction |
| 工具結果／失敗 | `tool.result` / `tool.error` |
| 檔案編輯 | `file.edit`，含實際 before/after、patch 或 diff |
| 定期 checkpoint | `checkpoint`，並嘗試 snapshot |

Host 重試以 message、part、call identity 去重。敏感工具 input 與結果在儲存前 redaction；private 路徑以 alias 記錄，內容不進 ledger。`READMe`、`opencode.json`、`.env*` 排除於 shadow Git。模型不能寫時間戳或 event ID：recorder 忽略模型提供的值，一律在 append 時蓋章。

### Layer 1 — turns、pages 與重點

事件先組成 turns：一個 turn 從 `user.message` 開始，吸收後續 assistant、reasoning、tool、file、snapshot、checkpoint 事件，直到下一個使用者訊息。Turns 再以確定性規則分頁：

| 分頁條件 | 門檻 |
| --- | --- |
| Token 大小 | 加入下一個 turn 會超過 1,400 estimated tokens |
| 時間間隔 | 相鄰 turns 相隔超過 15 分鐘 |
| 主題轉移 | 頁內至少兩個 turns，且 keyword token 的 cosine similarity < 0.08 |

每個 page 儲存 `title`、`summary`、`text`、起訖時間、event 與 turn ID、重點、決策、open loops、entities、files、commands、errors、token 估計、importance 與狀態（`active`、`stale`、`forgotten`）。重點分為 `decision`、`todo`、`error`、`file`、`command`、`fact`、`question`、`other`，每頁上限 80 個。

Page cache 以 session tip 的 sequence 與 hash、加上 pages checksum 為鍵；只有 schema、checksum 與可見性狀態都相符時才重用。`ensurePagesForSession` 不會讓被 tombstone 隱藏的事件復活；過期 cache 會從可見事件重建，或在唯讀檢索中被排除。

### Layer 2 — session 記憶與壓縮

Core memory 是一組受管理的小型 Markdown 檔案，以固定順序渲染，讓 prompt prefix 保持穩定：

| 順序 | 檔案 | 用途 |
| --- | --- | --- |
| 1 | `adaptation.md` | 經使用者確認的偏好 |
| 2 | `active.md` | 目前工作狀態與 open loops |
| 3 | `project.md` | 長期專案事實 |
| 4 | `profile.md` | 長期使用者／agent profile |

整包上限 1,200 estimated tokens；空檔案與模板檔案會跳過，剩餘額度確定性截斷，最後附上一行 ledger/session 指標。Memory contract 每個 recorder 只在 system prompt 陣列尾端注入一次，不會逐訊息重複注入。

問題觸發式適配是一個三態狀態機：預設 `idle`；在 `user.message` 中出現明確問題或糾正後進入 `pending`；經明確批准後才 `active`。最多同時 8 個 pending candidate，每個都指向來源事件；新確認的偏好會 supersede 被取代者；來源事件被 forget 的偏好會從渲染的 core 中消失。未經明確確認，不會寫入 managed memory。

Compaction 使用同一個 hybrid builder，budget 800 tokens 並關閉 page generation，因此是壓縮既有的已驗證材料，而不是發明新材料。

### Directed memories 與 agent memory contract

Directed memories 是 agent 或使用者刻意保留的穩定事實，不是自動挖出的逐字稿。每次寫入都是 helper session 或呼叫端指定 session 中的一般事件：

| 屬性 | 行為 |
| --- | --- |
| 事件類型 | `memory.upsert`、`memory.archive`；保留類型，通用 record API 無法偽造 |
| 身分 | 由帳本指派 `mem_` ID；修訂沿用 ID 並遞增 `version` 與 `rev` |
| 類別 | `preference`、`project`、`rules`、`lesson`、`decision`、`skill`；`user_preference`、`workflow` 等別名會正規化 |
| 修正 | 以 `memory_id` 更新；矛盾時傳 `supersedes`，較舊的 active 記錄會呈現為 `superseded` |
| Archive | 附理由的 soft delete；記錄仍可稽核，只有新的寫入能讓它復活 |
| 重複寫入 | 對 category、title、text、tags、source、supersedes 取內容指紋，重複時回傳 `unchanged` |
| 折疊 | 每個 session 先驗證；同一 ID 取最新可見 revision；active tombstone 會隱藏符合的事件 |
| 讀取 | 依類別、狀態與關鍵字 list/search；預設排除 archived 與 superseded |
| Context | 獨立且受預算限制的區段與 `memory_ids`；只在存在符合請求的 memory 時注入 |
| Agent 契約 | `fons_mnemosyne_memory_contract` prompt 要求刻意 capture、先 recall 再假設、以修正取代重複、並驗證每次寫入 |

寫入會在 state 目錄取得 `memories.lock`，且只在沒有 open session 時建立短命的 helper session。舊資料列永不修改：帳本維持 append-only，每個衍生視圖都從已驗證事件重建。

### Layer 3 — 檢索與注入

檢索預設為確定性，候選來源有三：pages、events、document chunks。

| 階段 | 行為 |
| --- | --- |
| BM25 | `k1 = 1.5`、`b = 0.75`，對 page、event、document 文本 token 計分 |
| 欄位加權 | 標題 +1.2、summary +0.4、檔名命中 +0.8、完整片語 +2.0，再加 recency 與 importance |
| Provenance graph | 從命中節點擴展到 session、檔案、決策、文件；graph evidence 增加權重，但不能取代文本命中 |
| Evidence gate | 抽取 claims、偵測 current 與 historical 衝突、retire 被取代的 claim、附上 event citation、標記無支撐 claim |
| 可選 cosine | 呼叫端注入 embedding provider 時重排候選；任何失敗都警告並回退本地分數 |
| Hybrid 分數 | `bm25 + graphScore × 0.75 + evidenceScore × 0.75 + cosine × 2` |

最終 context bundle 分成六段，扣除少量 overhead 後依固定比例分配：

| 區段 | 比例 | 優先保留 |
| --- | --- | --- |
| Working memory | 24% | 決策、open loops、active session 指標 |
| Episodic memory | 34% | 高分 pages、決策、errors |
| Archival memory | 16% | Event 與 document 命中 |
| Graph provenance | 10% | 相連節點；剩餘額度留給 edges |
| Evidence | 11% | 衝突、retired claims、citations |
| Recent transcript | 5% | 最近被引用的事件 |

每個輸出的 claim 都保留 event ID。若鏈無法驗證，該 session 的檢索 fail closed，而不是回傳沒有 citation 的文字。Bundle 是已驗證狀態的渲染，不是新的儲存層。

### Forget 與 restore：附收據的刪除

1. Dry run 先計算影響報告：範圍內的 sessions、events、pages、files、code snapshots，可限定單一 session。
2. 實際套用時，在 adaptation lock 內重新計算影響，避免並行變更讓 manifest 過期。
3. 以原子寫入 tombstone manifest，記錄精確的 event、page、session ID。
4. 從可見事件重建 pages、adaptation core 與文件索引。
5. 任一步失敗，manifest 與衍生視圖一併回滾。
6. Restore 將 manifest 標為 `restored`，並重建受影響視圖。

可見性是在讀取時依 active manifest 判定，而不是改寫帳本。同一組 hidden ID 會過濾 pages、event 檢索、evidence、transcript 與 adaptation 來源。Forget 期間才 append、但落在 tombstone 範圍內的事件，仍會被排除。整個過程帳本保持 append-only 且可驗證。

### Shadow Git 程式歷史

Snapshot 存在 Fons 資料目錄下獨立的 Git repo，絕不寫入使用者自己的 repo。每次 snapshot 會 stage workspace、排除 private 檔案（`READMe`、`opencode.json`、`.env*`）與 linked path、以產生的訊息 commit，並在 `snapshots/index.jsonl` 追加一筆記錄。Snapshot 以鎖序列化，並受最小間隔限制。即使 snapshot 無法連結到 session ledger，snapshot 本身仍有效，bookkeeping 失敗不會破壞安全網。`as-of` 與 `undo` restore 會先做 safety snapshot，拒絕 linked 或衝突路徑；無法證明安全時不改動任何檔案。

### 跨會話檔案改動帳本

除了整棵工作區的 snapshot，recorder 會把每次檔案改動寫成獨立事件：

- `file.edit`：可從工具參數與執行前後檔案內容取得真實 `before_content`／`after_content`，並計算 unified diff、增刪行數與 `@@` hunk 行號；大型內容由 ledger 轉為 content-addressed blob，事件只留引用。
- `file.changed`：watcher 觀察到的變更或刪除；能取得前後內容時同樣附 diff。
- 事件會連結 `session_id`、`message_id`（該 turn 的 assistant message）與 `call_id`；若檔案改動事件本身沒有 message，查詢層會用同一個 `call_id` 的 `tool.call` 補上 turn 錨點。
- `changes` 查詢會標示 `superseded`（同一路徑已有更晚改動）與 `superseded_by`；每條路徑最新的一筆改動再與磁碟現況比對，給出 `current_state: matches_after | differs | missing | unknown`。
- `differs` 代表紀錄之後檔案又被改過（含未經 recorder 的 shell 修改）；`missing` 代表檔案不存在；`unknown` 代表當時沒有 `after_hash`。因為內容在寫帳前會先做敏感資料遮蔽，含密鑰的檔案可能出現假性漂移，應以事件內的 diff 與實際內容交叉核對。
- 這層只讀取既有 ledger，不會重建或修寫歷史；找不到 session、事件或無法驗證 chain 時會跳過該 session，不會為了查詢而放寬驗證。

### 文件

文件只接受 UTF-8 文字。Ingest 以 1,200 字元切塊、重疊 150 字元，超過 5,000 塊即拒絕 ingest，並將每個 revision 記錄成 `document.ingest` 事件；刪除記錄 `document.delete`。索引帶有由文件事件推導的 revision 與 integrity hash；revision 不符、事件檔缺失或記錄無法解析時，索引 fail closed 並重建，而不是回傳部分結果。

### 商品規格儲藏庫

商品 catalog 是同一 ledger 內的獨立邏輯儲存庫。`product.upsert` 寫入 SKU、名稱、分類、品牌、摘要、詳情、規格、別名、標籤與價格的完整 snapshot；`product.archive` 標記 archived 但不刪除歷史。`product_id` 由 space + 小寫 SKU 推導，同一 SKU 在不同 space 是不同商品。專用 `products.lock` 序列化 fold+append；forget/restore 與其他記憶一樣過濾商品事件並重新 fold 可見性。

自然語言判定是確定性規則：切句、以 SKU/名稱/別名比對既有商品、抽取價格（含幣別推斷）、規格指定與變更、新增商品與停產語句，回傳 classification、逐項 candidates、confidence、`should_store` 與 `requires_confirmation`。判定本身不寫入；只有 CLI `product apply`、`POST /v1/products/detect` 的 `apply: true`、MCP `product_apply` 的 `confirm: true` 是寫入路徑。

### 工作類型 catalog 與段落壓縮

`src/core/worktypes.ts` 以加權雙語關鍵字加上結構訊號（code fence、原始檔副檔名、stack trace、build/test/infra 指令）分類文字；NFKC + lowercase、CJK 子字串計數、英語詞邊界比對。低於 3 分、compact 長度 <8、前兩名分數接近，或短且低分，都回 `general`。信心為 `top / (top + second + 1.5)`，結果附 `reason` 與 `signals` 方便除錯。

Page 依估算 tokens 加權投票 user turn 的分類，保留最高分 40% 以上的類型（最多三個），寫入 `work_type`、`work_types`、`work_type_confidence`；page cache 驗證會檢查值域。沒有 cache 時，`inferPageWorkTypes` 直接分類 title + summary + text，因此 catalog 與 search 不必先 materialize page。

`catalog.ts` 依本地時間把可見 page 分到 hour/day/week/month 桶（週從週一開始），套用時間範圍、session、工作類型與關鍵字過濾，回傳工作類型統計與 `segment_compactions`。limit 由最新桶開始分配，`truncated` 明確標示。唯讀路徑不改寫 ledger；MCP catalog 工具嚴格唯讀，缺少新鮮 page cache 時會回報警告。CLI `catalog --ensure` 可補建缺少的衍生 page cache，仍可從 ledger 重建。

所有 `user.message` 寫入路徑（recorder、CLI `record`、HTTP `POST /v1/records`）與 recorder idle 共用 `compactSegmentOnTurn()` 無狀態重建目前段：當新訊息的分類不同、達到 `segmentMinConfidence`，且前段達到 `segmentMinEvents`／`segmentMinTokens` 時觸發 `work_type_switch`；或目前片段達到 `segmentProactiveTokens`（預設 8,000）／`segmentProactiveEvents`（預設 40）時觸發 `proactive_size`。兩者同時成立時工作類型切換優先；主動門檻設為 `0` 即停用該維度。每次 append `compaction`：`trigger`／`reason`、`proactive_reason`、from/to、`from_seq`／`to_seq`／`trigger_seq`、來源 event IDs、事件數、tokens 前後、ratio、summary、key points、files、commands 與 errors。CJK 段落的字元預算會確定性縮減，摘要 token 未下降就不寫入；dedupe 重播不重複觸發。`buildContext`、hybrid memory、session Markdown、pages 與 catalog 都識別這兩種觸發，以摘要鏈加上後續事件取代壓縮前事件；archived pages 與 search 仍能取回原始細節。

### 介面與共用核心

| 介面 | 入口 | 使用 |
| --- | --- | --- |
| TypeScript SDK | `fons-mnemosyne` package exports | Core ledger、pages、retrieval、forget/restore、code history |
| CLI | `dist/cli.js` | 同一核心，提供 `record`、`search`、`forget`、`restore`、`code` 等命令 |
| HTTP API + dashboard | `dist/server.js` | 同一核心，經本地 HTTP 暴露 |
| MCP server | `dist/mcp.js` | 同一核心，包成 agent host 的 MCP tools |
| Recorder | `dist/recorder.js` | 只負責事件擷取，儲存委派給核心 |
| OpenCode plugin | `dist/plugin.js` | Recorder 上的薄適配層，可選 |

任何介面背後都沒有第二套儲存實作。若 CLI、HTTP、SDK、MCP 行為不一致，那是 adapter 的 bug，不是另一個產品。

### 併發與失敗模型

| 資源 | 鎖 | 競爭時行為 |
| --- | --- | --- |
| Session ledger | 每個 session 的 `.ledger.lock` | Append 等待，逾時回報 lock error |
| Session 建立 | Staging 目錄 + rename | 失敗者看不到半成品 session |
| Recovery | `.recovery.lock` | 序列化重建 |
| Adaptation / forget | Adaptation lock | Forget 在鎖內重讀影響範圍 |
| Shadow Git | snapshots 內的 `.lock` | 第二次 snapshot 回報「another snapshot is in progress」 |
| Documents | Revision guard | 並行 revision 變更會中止建置 |

核心預設 fail closed（斷鏈、無效 meta、torn tail、manifest 回滾失敗）；只有可選的 OpenCode adapter 採 fail open，會記錄錯誤、稍後重試，且絕不宣稱恢復成功。

### 設計取捨與非目標

- **JSONL 而非資料庫。** Append 簡單、可 diff、無需伺服器即可驗證；代價是線性驗證，儲存層沒有索引查詢。
- **確定性抽取而非 LLM 摘要。** Pages 與重點可離線重現；代價是語意細節要靠檢索與可選 rerank，而不是生成式摘要。
- **軟刪除而非物理抹除。** 帳本保持可驗證、可恢復；代價是每個讀取端都必須查 tombstone。
- **單一 workspace、單一使用者。** 沒有租戶隔離、認證層或同步協議；這是刻意的非目標，不是漏掉的設定。
- **不宣稱超越付費服務。** 付費 baseline 為 `not_run`；本 repo 的唯一證據是本機測量。

---

## Token 與快取效率

目標不是「少給 context 所以知道得少」，而是**在 supported accuracy 不下降的前提下，用更少 token、更穩定的 prompt prefix 完成同一件事**。

### 已實作

| 機制 | 效果 |
| --- | --- |
| Idle 就是 idle | 不問卷、不逐訊息掃描、不產生候選、不寫 core。閒置 session 不注入 core memory 或 adaptation token；只保留固定記憶 contract 與一行 ledger/session 指標。 |
| Contract 只注入一次 | 記憶 contract 只追加在 system prompt 陣列尾端；host 原有 system prefix 不改寫。 |
| 穩定排序 | Core memory 永遠照 adaptation → active → project → profile 的順序渲染。穩定 prefix 天生對 prompt cache 友善。 |
| 硬預算 | Core memory 上限 1,200 估算 token，確定性裁切；hybrid bundle 預設 1,200（compaction 800）。 |
| Revision-keyed page cache | ledger sequence/hash 沒變就重用 page；只有 session tips 或 tombstones 變動才重建索引。 |
| 六段壓縮 | Working、episodic、archival、graph、evidence、recent transcript 各有上限；決策、open loop、錯誤與有 citation 的事實優先保留。 |
| 段落壓縮 | 使用者切換工作類型，或目前片段達到主動預算（預設 8,000 tokens／40 events）時，前一段在 context 中由有界的 extractive 摘要取代；原文仍可用 event ID 取回，節省不依賴丟棄證據。 |
| 沒有隱藏模型呼叫 | 核心不需要 LLM/embedding key。只有呼叫端注入 provider 才跑 cosine rerank；失敗回退本地。 |
| 用證據取代大量 context | Exact fixture 實測：evidence 7,075 tokens，BM25-event 24,336 tokens（少約 70%），兩邊 supported accuracy 都是 1.00。Natural fixture：12,079 vs 24,289（少約 50%），同樣 1.00 vs 1.00。 |

### 誠實界線

- Fons-Mnemosyne's 不控制模型供應商的 prompt cache。實際 cache 命中率取決於 host、模型與供應商。
- 本 repo 沒有專有「cache API」或持久化 KV cache。這裡的主張比較窄：**確定性預算、穩定 prefix 排序、idle 不注入 core memory、revision-keyed 重用，以及在 supported accuracy 不下降的前提下量到的 token 縮減**。
- 少給 context 永遠可能傷到某些查詢。所以 benchmark 有 non-inferiority gate 與 category-drop 檢查，而不是只報一個更小的 token 數。

---

## 實測結果

全部是本機、合成、可重現。原始報告在 [`benchmarks/`](benchmarks)。付費商業基準是 **`not_run`**。

### CodeLedgerBench · exact-selector fixture

| 指標 | Evidence bundle | 最強本地 baseline（BM25 events） |
| --- | ---: | ---: |
| TAU / 1k tokens | **0.1413** | 0.0333 |
| Supported-accuracy proxy | **1.00** | 1.00 |
| R@20 | **1.00** | 1.00 |
| 渲染證據精確度 @20 | **1.00** | 0.406 |
| 矛盾揭露 | **1.00** | 0.00 |
| 拒答準確率 | **1.00** | 1.00 |
| Evidence tokens | **7,075** | 24,336 |
| TAU ratio | **4.24×** | 1.00× |
| p50 / p95 latency | **5.84 / 8.43 ms** | 20.27 / 22.70 ms |

32 題中有 28 題內嵌 gold dedupe selector，22 題 answerable 全部 selector-assisted。**4.24× 是 oracle-assisted 上限，不是自然語言結果。**

### CodeLedgerBench · natural fixture

| 指標 | Evidence bundle | 最強本地 baseline（BM25 events） |
| --- | ---: | ---: |
| TAU / 1k tokens | **0.0816** | 0.0332 |
| Supported-accuracy proxy | **1.00** | 1.00 |
| R@20 | **1.00** | 1.00 |
| 渲染證據精確度 @20 | **0.903** | 0.372 |
| 矛盾揭露 | **1.00** | 0.00 |
| Evidence tokens | **12,079** | 24,289 |
| TAU ratio | **2.46×** | 1.00× |

Natural fixture 是 **0/32 selector**，但仍有 24/32 提到 session、22/32 提到 event role，所以它是「無 selector」而非完全自由。兩種 fixture 的 supported-accuracy delta 都是 0，因此 acceptance 用 **−0.05 non-inferiority**，不是宣稱原始準確率領先。

### 文件規模 · 10,001 份

| 指標 | 結果 |
| --- | ---: |
| 文件數 | **10,001** |
| Ingest 吞吐 | 112 docs/s（89.3 秒） |
| 索引重建 | 1,723 docs/s（5.81 秒） |
| Recall@20 | 1.00（100 題 marker 查詢） |
| 查詢延遲 | median 30.84 ms · p95 38.88 ms · max 195.96 ms |
| RSS | 350 MB |
| LLM / embedding key | **不需要** |
| 網路 | **不需要** |
| 付費 side-by-side | **`not_run`** |

100 題文件查詢使用唯一 `record kwN` marker，屬於 ingest/index 基礎設施 smoke test，不是語意檢索品質主張。牆鐘數字依機器而異。

### 定向記憶 · 43 筆記憶夾具

| 指標 | 結果 |
| --- | ---: |
| Recall@5 / top-1 / MRR | **1.00 / 1.00 / 1.00**（11 個查詢） |
| 矛盾取代正確性 | **3/3**（舊記錄為 superseded、新記錄為 active、舊記錄不再回傳） |
| 封存排除 | **2/2** |
| 類別過濾正確性 | **3/3**（rules、decision、skill） |
| 上下文命中率 / 零額外開銷查詢 | **11/11 / 2/2** |
| 搜尋延遲 | 中位數 5.35 ms · p95 6.31 ms |
| LLM / embedding key | **不需要** |
| 付費對照 | **`not_run`** |

三個詞以上的查詢現在至少需命中兩個詞，排序也優先命中更多查詢詞的記錄，避免單一偶然詞彙注入無關記憶。以 `npm run bench:memories` 重跑。夾具為合成且確定性；量測召回、矛盾處理、封存排除與上下文額外開銷，不代表 LLM 答案品質。

### 重跑

```bash
npm test
npm run bench
npm run bench:natural
npm run bench:docs
npm run bench:memories
```

---

## 快速開始

需求：Node.js **>= 22.5**。程式碼歷史需要 `git`；其餘功能沒有 git 也能用。

```bash
git clone https://github.com/dirty1234dirty-dev/fons-mnemosyne.git
cd fons-mnemosyne
npm install
npm run build

node dist/cli.js init
node dist/cli.js doctor
node dist/cli.js session start --title "First memory"
node dist/cli.js record note --content "The ledger is the source of truth."
node dist/cli.js search "source of truth"
node dist/cli.js status
```

直接使用 CLI：

```bash
npm link                 # 可選：把 fons-mnemosyne 放進 PATH
fons-mnemosyne doctor
```

沒有 link 時：

```bash
node dist/cli.js doctor
npm run fons-mnemosyne -- doctor
```

### 可選 OpenCode 整合

只有使用 OpenCode 才需要：

```bash
node dist/cli.js install
node dist/cli.js doctor --opencode
```

安裝器會建立：

```text
.opencode/plugins/fons-mnemosyne.js
.opencode/skills/fons-mnemosyne/SKILL.md
opencode.json                 # 合併 mcp["fons-mnemosyne"]，修改前備份
AGENTS.md                     # 加入 Fons-Mnemosyne's 區塊（非 global 安裝）
```

若沒有 `opencode.json`，會改寫 `fons-mnemosyne-mcp.json` 供手動合併。之後重新啟動 OpenCode。核心不 import、也不要求 `@opencode-ai/plugin` 或 `@opencode-ai/sdk`。

### 本機 API 與 Dashboard

```bash
export FONS_MNEMOSYNE_API_TOKEN="$(openssl rand -hex 24)"
node dist/cli.js serve --port 7437
```

開啟 `http://127.0.0.1:7437/ui?token=...` 一次，換取 HttpOnly、SameSite=Strict cookie。伺服器預設只綁 loopback；除非明確加 `--allow-remote`。沒有 TLS、RBAC 或多租戶；需要遠端時請放在反向代理後。

```bash
curl -s http://127.0.0.1:7437/v1/status \
  -H "Authorization: Bearer $FONS_MNEMOSYNE_API_TOKEN"

curl -s http://127.0.0.1:7437/v1/search \
  -H "Authorization: Bearer $FONS_MNEMOSYNE_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"query":"ledger","scope":"all","limit":5}'
```

### 檔案改動 API

```bash
curl -s "http://127.0.0.1:7437/v1/changes?path=src/server.ts&include_content=1" \
  -H "Authorization: Bearer $FONS_MNEMOSYNE_API_TOKEN"
```

### TypeScript SDK

```ts
import { FonsMnemosyneClient } from "fons-mnemosyne/client";

const client = new FonsMnemosyneClient({
  baseUrl: "http://127.0.0.1:7437",
  token: process.env.FONS_MNEMOSYNE_API_TOKEN!,
});

const controller = new AbortController();
const result = await client.search(
  { query: "current auth design", scope: "memory", limit: 5 },
  { signal: controller.signal },
);
console.log(result.memory);
```

### 檔案改動

```ts
const changes = await client.changes({ path: "src/server.ts", includeContent: true });
if (changes.changes[0]) {
  const exact = await client.change(changes.changes[0].event_id);
  console.log(exact.diff, exact.current_state);
}
```

### 工作類型 catalog

```ts
const week = await client.catalog({ work_type: "coding", granularity: "week", limit: 50 });
console.log(week.buckets, week.segment_compactions);
```

### Directed memories

```ts
const saved = await client.rememberMemory({
  category: "preference",
  title: "回覆語言",
  text: "使用者偏好繁體中文回覆。",
  tags: ["language"],
});
const revised = await client.updateMemoryRecord(saved.memory.memory_id, {
  text: "使用者偏好精簡的繁體中文回覆。",
});
const hits = await client.searchMemories("繁體中文");
await client.archiveMemoryRecord(revised.memory.memory_id, { reason: "已由團隊規範取代" });
```

### MCP server

```ts
import { createMcpServer } from "fons-mnemosyne/mcp";

const server = createMcpServer(() => config);
await server.connect(yourTransport);
```

匯入模組不會啟動 transport 或結束 process。獨立 server 提供 50 個工具，涵蓋 status、doctor、session、record、checkpoint、search、context、evidence、hybrid memory、consolidation、pages、Markdown、core memory、directed memories、forget/restore、recovery、code history、跨會話檔案改動、時間 × 工作類型 catalog、export、documents、products 與 adaptation。所有工具都顯式宣告四個 boolean MCP annotations：`readOnlyHint`、`destructiveHint`、`idempotentHint` 與 `openWorldHint`；`openWorldHint` 一律為 `false`，因為工具只存取本機 workspace。

---

## CLI 導覽

```bash
# Session 與記錄
fons-mnemosyne session start --title "Refactor auth" --agent build --model provider/model
fons-mnemosyne session list
fons-mnemosyne session checkpoint <session-id> --note "Use JSONL" --summary "..."
fons-mnemosyne session close <session-id> --summary-file summary.md
fons-mnemosyne session recover --latest

# 檢索
fons-mnemosyne search "jsonl ledger" --limit 5
fons-mnemosyne context "current task" --budget 3000
fons-mnemosyne memory hybrid "current task" --budget 3000 --limit 8
fons-mnemosyne evidence "current cache policy" --budget 1200 --limit 12
fons-mnemosyne page build --session <session-id> --force

# 時間 × 工作類型 catalog
fons-mnemosyne catalog --granularity day --from 2026-12-01 --to 2026-12-11
fons-mnemosyne catalog --work-type coding --granularity week
fons-mnemosyne catalog "耳機" --work-type product
fons-mnemosyne search "refactor" --work-type coding
fons-mnemosyne context "目前任務" --work-type planning --budget 3000

# Directed memories
fons-mnemosyne memories add --title "回覆語言" --text "繁體中文回覆" --category preference --tag language
fons-mnemosyne memories list --category preference
fons-mnemosyne memories update <memory-id> --text "精簡的繁體中文回覆"
fons-mnemosyne memories archive <memory-id> --reason "已由團隊規範取代"

# 文件
fons-mnemosyne ingest README.md docs/ --space project
cat notes.txt | fons-mnemosyne ingest --stdin --name notes.txt --space inbox
fons-mnemosyne documents list --space project --limit 20
fons-mnemosyne documents delete <doc-id>

# 平台
fons-mnemosyne profile
fons-mnemosyne graph --limit 200
fons-mnemosyne serve --port 7437

# 問題觸發適配
fons-mnemosyne adaptation status
fons-mnemosyne adaptation propose --kind response_style \
  --value "Keep replies concise." \
  --reason "The user reported overly long replies." \
  --source-event <user-message-event-id>
fons-mnemosyne adaptation confirm <candidate-id> --confirm

# 遺忘 / 還原
fons-mnemosyne forget --from 2026-11-20 --to 2026-11-24
fons-mnemosyne forget --from 2026-11-20 --to 2026-11-24 --apply
fons-mnemosyne restore --latest

# 程式碼歷史
fons-mnemosyne code snapshot --message "before refactor"
fons-mnemosyne code restore --mode as-of --at 2026-11-24T12:00:00Z
fons-mnemosyne code restore --mode undo --from 2026-11-24T12:00:00Z --to 2026-11-24T13:00:00Z

# 跨會話檔案改動
fons-mnemosyne changes list --path src/server.ts --query catalog --full
fons-mnemosyne changes show <event-id> --full
fons-mnemosyne changes file src/server.ts --from 2026-11-20 --to 2026-11-30

# 匯出
fons-mnemosyne export <session-id> --format md --out session.md
```

`--from`/`--to` 只給日期時，會展開為**本地時區**的整天；帶時間或 `Z` 的值依原值解析。Ledger 時間仍是 UTC ISO。

---

## 資料目錄

```text
.fons-mnemosyne/
  workspace.json
  core/
    profile.md          # 穩定使用者資訊
    project.md          # 架構、慣例、指令
    active.md           # 目前目標、決策、open loops
    rules.md            # 記憶規則
    adaptation.md       # 已確認的問題觸發偏好
  sessions/<session-id>/
    meta.json           # metadata 與最後 seq/hash
    events.jsonl        # append-only hash-chained ledger
    pages.jsonl         # 衍生分頁
    session.md          # 完整衍生視圖
    summary.md          # 可選衍生摘要
  tombstones/           # forget manifest
  recovery/             # per-session 與 latest recovery
  snapshots/            # shadow Git repository 與 snapshot index
  state/                # current session、external map、API token、adaptation state
  index/documents.json  # 可重建文件索引
  blobs/                # content-addressed 大型 payload 與文件
  logs/recorder.log
```

`FONS_MNEMOSYNE_HOME` 可把資料根移到工作區外；shadow Git 兩種情況都會排除它。

---

## 安全與隱私

- 預設本地。沒有遙測、雲端同步或內建 outbound。只有 loopback HTTP server/client，以及你明確注入的 embedding provider 可能產生網路流量。
- API 預設只綁 loopback；Bearer token 用 timing-safe 比較；非 loopback 必須明確 `--allow-remote`。
- Token 值不會被印出；從檔案載入時只顯示檔案路徑。
- Redaction 涵蓋常見 token 格式、Authorization/Bearer、API key、password/secret 指派、URL credentials、敏感 query、PEM private key、workspace symlink/junction 與 private path。
- CLI、HTTP、MCP 與 Markdown 重建都走唯讀驗證路徑；驗證不會修 torn tail、不會改 metadata。
- Shadow Git 會保存工作區檔案內容；敏感檔案請排除。曾曝露的憑證仍應輪換。
- 軟刪除不會物理抹除 ledger 或 content-addressed blob。真正合規刪除需要獨立 compaction/rewrite 流程，仍在 roadmap。
- API 沒有 TLS、RBAC、rate limiting 或多租戶。不要直接暴露到網際網路。

### 回報安全問題

請勿在公開 issue 貼出可用的 exploit 細節。請透過 [olithm.com](https://olithm.com/?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne) 的聯絡方式私下回報，附上受影響版本與最小重現步驟，並在修復前保留揭露時間。回報中絕不要包含真實憑證、token 或私人工作區內容。

---

## 本地能力對照（不含雲端）

本表只比較本地／自架能力。雲端限定功能（hosted connector、雲端 console、RBAC、PDF/OCR）不在範圍。付費 side-by-side 是 **`not_run`**。

| 能力 | 商業自架基準（公開資訊，2026-11） | 本專案 | 本地證據 |
| --- | --- | --- | --- |
| 引擎原始碼 | OSS repo 主要為 client/docs/visualization；自架引擎是閉源 binary | 全部 TypeScript 原始碼，隨 repo 建置 | `src/core/*`、`npm test` |
| 文件數上限 | 自架 10,000 份 | 未設 10,000 上限；以 10,001 份實測 | `npm run bench:docs` |
| LLM/embedding key | 至少需要一個 LLM key | 核心不需要；離線 BM25 + 確定性 chunk | `llm_key_required: false`、`network_required: false` |
| 文件 ingest | 引擎閉源；OSS 層不含 ingest | ledger 事件、content-addressed blob、space、version、delete/revive | `src/tests/documents.test.ts` |
| 商品／客服知識 | 需外部資料庫或雲端結構化儲存 | 同一 ledger 的獨立 product catalog：`product.upsert`/`product.archive`、穩定 SKU ID、specs、價格、BM25 搜尋、自然語言判定與 confirm-gated 寫入 | `src/tests/products.test.ts` |
| Namespace 隔離 | Namespaces | Spaces（1–64 字元，禁止控制字元與斜線） | 同上 |
| Profiles | 有 | `profile` CLI / `GET /v1/profile`，附來源 | `src/tests/profile.test.ts` |
| Temporal / 關聯 | 引擎內 temporal graph | Provenance graph + evidence 衝突時間線；不是語意 KG | `src/tests/graph.test.ts`、`memory.test.ts` |
| Context 壓縮 | 引擎內 | 六段 token 預算 + priority extraction + 確定性 consolidation + 可逆工作類型切換與主動大小段落壓縮 | `src/tests/memory.test.ts`、`segment-compaction.test.ts` |
| 時間 × 工作類型檢索 | 未公開 | 確定性雙語分類器、hour/day/week/month catalog、search/context/memory/consolidate 的 `work_type` 過濾 | `src/tests/catalog.test.ts`、`worktypes.test.ts` |
| API / SDK | 雲端 API/SDK；自架無 OSS dashboard | 本機 HTTP API、TypeScript client、MCP、CLI | `src/tests/server.test.ts` |
| Dashboard | 雲端 console；自架無 OSS dashboard | token-gated 唯讀 dashboard（HttpOnly cookie、CSP、escaping） | 同上 |
| 可稽核性 | 引擎內部不可驗 | hash-chained ledger、`doctor`、fail-closed 驗證、可重建索引 | `src/tests/ledger.test.ts`、`documents.test.ts` |
| 遙測 | 自架 binary 預設遙測 | 無內建遙測、無雲端同步 | `network_required: false` |

**差距要說清楚：** 本專案有本地 hybrid retrieval、evidence gating、provenance 與可選 runtime cosine rerank，但沒有持久化 embedding 索引、語意知識圖譜、實際 Zep/Graphiti/Letta 後端，也沒有 PDF/OCR 或雲端 connector。雲端功能與營運規模不在比較內，也不宣稱付費版勝負。

---

## Roadmap

- **Phase 2：** 持久化 embedding 欄位、層級摘要、跨頁 consolidation、真實語意評測。
- **Phase 3：** 增量 snapshot 索引、互動式衝突處理、snapshot retention、`file.edit` 到 snapshot 的 UI 連結。
- **Phase 4：** 可選 Zep/Graphiti episode adapter。
- **Phase 5：** 可選 Letta memory-block adapter，ledger-first 衝突處理。
- **Phase 6：** 真正 `forget --hard` compaction、at-rest 加密、欄位級排除、審計報告。
- **Phase 7：** 互動式 TUI、dashboard page/document 展開與 diff viewer、多 workspace 檢索、更完整的 `doctor --fix`。

詳細且以證據為導向的清單見 [`docs/ROADMAP.md`](docs/ROADMAP.md)。

---

## 目錄結構

```text
fons-mnemosyne/
├── src/
│   ├── core/            # ledger、sessions、pages、search、memory、evidence、documents、
│   │                    # tombstones、code history、profile、graph、adaptation、config、util
│   ├── adapters/        # 可選 OpenCode types
│   ├── tests/           # 363 個 node:test
│   ├── cli.ts           # CLI
│   ├── server.ts        # loopback HTTP API + dashboard
│   ├── client.ts        # 型別化 TypeScript client
│   ├── mcp.ts           # MCP stdio server + 可嵌入 factory
│   ├── recorder.ts      # 框架中立 recorder
│   └── plugin.ts        # 可選 OpenCode plugin
├── docs/
│   ├── ARCHITECTURE.md  # 資料模型、事件流、檢索、刪除、恢復
│   └── ROADMAP.md
├── benchmarks/          # 可重現報告與逐題證據
├── prompts/             # system contract、checkpoint、compaction prompts
├── scripts/             # demo、benchmark、fixture、package smoke test
├── assets/              # hero、概念圖、架構與恢復圖
├── package.json
├── tsconfig.json
├── LICENSE              # AGPL-3.0-only
└── NOTICE
```

---

## 開發

```bash
npm install
npm test                 # 363 個測試（362 pass、1 個 Windows symlink EPERM skip）
npm run test:package     # pack 後在乾淨 consumer 安裝並驗證 CLI/API/MCP/SDK
npm run demo             # 暫存工作區跑完整流程；-- --keep 保留
npm run bench            # exact fixture
npm run bench:natural    # natural fixture
npm run bench:docs       # 10,001 份文件 ingest/search
node dist/cli.js doctor
```

測試使用獨立暫存 workspace，不會碰你的專案資料。

### 參與貢獻

歡迎 issue 與 pull request。開 PR 之前：

- 執行 `npm test`、`npm run test:package`、`npm run demo`，並在 PR 中附上 exit code。
- 保持 ledger 格式相容，或明確提升 schema 版本；不要為了讓測試通過而改寫既有事件。
- 每個行為變更都要有回歸測試，尤其是 locking、torn tail 與 tombstone 可見性。
- 不要提交真實 workspace 資料、token、private path，或含有上述內容的 benchmark fixture。
- 使用者可見行為變更時，三份 README 要同步更新；文件漂移視為 bug。

專案由 OLITHM 維護。商用支援或授權請洽 [olithm.com](https://olithm.com/?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne)。

---

## 常見問題

**Fons-Mnemosyne's 會呼叫模型嗎？**
不會。核心不需要模型或 embedding key。只有你明確注入 embedding provider 時才會加入 cosine rerank，任何失敗都回退到確定性本地分數。

**一定要用 OpenCode 嗎？**
不用。CLI、本地 HTTP API、TypeScript SDK、MCP server、recorder 都共用同一個核心；OpenCode plugin 只是可選 adapter。

**資料存在哪裡？**
預設在工作區的 `.fons-mnemosyne/`；設定 `FONS_MNEMOSYNE_HOME` 時則放在該路徑下。帳本是 `sessions/<id>/events.jsonl`，其餘都是衍生檔案。

**為什麼說 363 個測試，卻只有 362 通過？**
有一個測試在 Windows 上被略過，因為建立 symlink 需要測試執行器不假設具備的權限。Skip 不是 pass，也不是 fail；數字照實呈現。

**寫入途中程式崩潰會怎樣？**
Append 有鎖、fsync 與原子 metadata 替換。最後一行撕裂或 meta tip 不一致都會被驗證偵測，session 不會被悄悄修復；中斷的 session 會在開始新工作前，從已驗證事件重新產生。

**可以永久抹除一段時間範圍嗎？**
Forget 是軟刪除：帳本維持 append-only，衍生視圖透過 tombstone manifest 隱藏該範圍。物理抹除尚未實作，列在 roadmap。

**可以上 production 嗎？**
目前是 v0.6.3 本地優先預覽版，針對單使用者工作區。沒有 TLS、認證、rate limiting 或多租戶；不要把 API 暴露到網際網路。

**可以放進閉源產品嗎？**
授權是 AGPL-3.0-only。閉源或託管商用需要另外授權，請透過 [olithm.com](https://olithm.com/?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne) 聯絡 OLITHM。

---

## 搜尋關鍵字

Fons-Mnemosyne's 也常被以下描述找到：**AI agent 記憶**、**LLM 長期記憶**、AI agent 持久記憶、chat 與 coding session 記憶、**MCP memory server**、明確的 MCP tool annotations、本地優先 RAG、BM25 混合檢索、事件溯源審計帳本、**context 壓縮**、**記憶壓縮**、省 token 記憶、對話摘要、**時間 × 工作類型記憶 catalog**、依時間檢索記憶、工作類型分類、工作類型切換與主動段落壓縮摘要、prompt cache 友善記憶、context window 管理、session 恢復、時間範圍 forget/restore、shadow Git 程式歷史、來源追溯與證據把關檢索，以及免向量資料庫（不需 SQLite、不需託管向量庫）的離線檢索。可透過 MCP server 或 CLI，用於 OpenCode、Claude Code、Codex、Cursor 等支援 MCP 的 host。

---

## 更多文件

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)：資料模型、事件流、檢索、刪除、恢復、外掛與 MCP。
- [`docs/ROADMAP.md`](docs/ROADMAP.md)：以證據為導向的 roadmap 與驗收條件。
- [`memory_architecture.html`](memory_architecture.html)：公開架構報告，含本地能力對照與 `not_run` 付費基準。
- [`prompts/`](prompts/)：system contract、checkpoint 與 compaction prompts。
- [`benchmarks/`](benchmarks/)：可重現報告與逐題證據。

---

## 貢獻者

<!-- contributors:start -->
<p align="center">
  <a href="https://github.com/dirty1234dirty-dev" title="dirty1234dirty-dev (23)"><img src="https://avatars.githubusercontent.com/u/317493478?v=4&s=96" width="56" height="56" alt="dirty1234dirty-dev"></a>
</p>
<!-- contributors:end -->

每位貢獻者與其貢獻次數都列在 [CONTRIBUTORS.md](CONTRIBUTORS.md)。貢獻牆由 GitHub contributors API 經 [`.github/workflows/contributors.yml`](.github/workflows/contributors.yml) 自動重建；送出帶 sign-off 的 pull request 即可加入。

## 社群

- [貢獻指南](CONTRIBUTING.md)
- [行為準則](CODE_OF_CONDUCT.md)
- [安全政策](SECURITY.md)
- [支援](SUPPORT.md)
- [貢獻者牆](CONTRIBUTORS.md)
- [更新紀錄](CHANGELOG.md)
- [分享你的整合案例](https://github.com/dirty1234dirty-dev/fons-mnemosyne/issues/new?template=use_case.yml)
- [GitHub Discussions](https://github.com/dirty1234dirty-dev/fons-mnemosyne/discussions)
- [贊助本專案](https://www.olithm.com/me)：充值額度可同時用於 OlithmRouter 中轉，充值本身也視為贊助
- [Buy Me a Coffee](https://buymeacoffee.com/dirty1234dj)：一次性小額支持

## 致謝

設計參考 [Zep](https://github.com/getzep/zep)、[Letta](https://github.com/letta-ai/letta) 與 [Graphiti](https://github.com/getzep/graphiti) 作為概念上的先行工作；未內嵌其程式碼，也不宣稱整合。感謝開源 agent-memory 社群的討論形塑了四層模型。

---

## 授權與商用

Copyright **OLITHM**。授權為 **GNU AGPL-3.0-only**；條款見 [`LICENSE`](LICENSE) 與 [`NOTICE`](NOTICE)。

AGPL 允許商用。若需商用授權、支援或整合服務，請聯絡 [OLITHM](https://olithm.com/?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne)。散布修改版或提供修改版網路服務時，仍須遵守 AGPL 的原始碼提供義務。

---

## 更多 OLITHM 專案

<p align="center">
  <a href="https://olithm.com/?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne"><b>OLITHM 官方網站</b></a> ·
  <a href="https://github.com/dirty1234dirty-dev?tab=repositories">更多 GitHub 專案</a>
</p>

若你需要 LLM API 中轉、Windows 客戶端、自動化或客製 agent 工具，歡迎從 [olithm.com](https://olithm.com/?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne) 開始。

---

**付費商業基準：`not_run`。** 以上效能數字全部是本機、合成、可重現的本機結果，不構成對任何付費服務的超越宣稱。
