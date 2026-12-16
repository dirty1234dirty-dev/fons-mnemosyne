# Fons-Mnemosyne's 架構

> 這份文件描述目前實作的資料流與不變量。Markdown、page、summary 都是衍生視圖；`events.jsonl` 才是真相。

## 1. 目標與非目標

### 目標

- 讓 coding agent 在跨 session 工作時，能找回**過去說過什麼、改過什麼、為什麼這樣決定**。
- 所有時間戳、事件 ID、檔案變更由系統記錄，不依賴模型自行敘述。
- 中斷後能從帳本產生完整 Markdown 與 recovery view。
- 能依時間範圍軟刪除記憶，也能還原。
- 能輸出先驗證 ledger/blob、再附 citation 的 bounded evidence bundle，並區分目前與歷史決策。
- 能在同一個工作區內保存程式碼歷史，支援 as-of restore 與範圍 undo，並可依 session／turn／檔案跨會話取回每次改動的 before/after 與 diff。
- 能以框架中立的 recorder 記錄使用者訊息、助理輸出／推理、工具輸入輸出、檔案實際內容與 diff，並以系統時間建立完整 session Markdown。
- 能以 BM25、provenance graph、evidence 與可選 runtime cosine rerank 組成本地 hybrid memory，並以優先式抽取壓縮上下文。
- 能在明確問題／糾正時做低 token 的問題觸發適配；未核准偏好不寫入 core，idle 不注入空的 adaptation 區塊。
- 能離線 ingest 文字文件（無 LLM/embedding key、無 10k 文件上限），提供 profile、provenance graph、本機 API 與唯讀 dashboard。
- 以本地檔案為基礎，容易備份、檢查、移植。

### 非目標

- 不是 hosted memory service，不做跨機器同步。
- 沒有內建持久化 embedding 索引；`buildHybridMemoryAsync()` 只接受呼叫端 provider 做 runtime cosine rerank，向量不寫入 ledger 或磁碟。
- 尚未接入 Zep/Graphiti/Letta。`EmbeddingProvider`、`TemporalGraphAdapter`、`MemoryBlockAdapter` 是 provider-neutral contracts，不是假後端；provenance graph 也不是 semantic/temporal knowledge graph。
- 不保證語意抽取百分之百正確；規則抽取的結果會標明來源 event，讓 agent 回頭查證。

## 2. 高層架構

```text
┌─────────────── 通用入口（可獨立使用） ───────────────┐
│ CLI          HTTP API + TS SDK       MCP stdio/factory │
│ src/cli.ts   src/server.ts/client.ts  src/mcp.ts        │
│ RecorderManager / SessionRecorder（source-neutral）   │
└───────────────┬─────────────────┬─────────────────────┘
                ▼                 ▼
        src/core/*（純本地核心）
   ledger / sessions / pages / search / evidence /
   memory / adaptation / adapters / tombstones /
   documents / profile / graph / code
                │
                ▼
     <workspace>/.fons-mnemosyne/

┌────────────── 可選 OpenCode adapter ──────────────┐
│ src/plugin.ts → src/recorder.ts                     │
│ src/adapters/opencode-types.ts（套件自有結構型別）  │
└──────────────────────┬─────────────────────────────┘
                       ▼
                 同一個 core
```

通用入口共用同一套 core API：

| 入口 | 用途 |
| --- | --- |
| Core package `fons-mnemosyne` | 嵌入式應用、自訂 agent/adapter、session/record/search/evidence/hybrid memory API |
| Recorder package `fons-mnemosyne/recorder` | 框架中立的 `RecorderManager`／`SessionRecorder` 與完整 recording input contracts |
| CLI `src/cli.ts` | 人手操作、腳本、診斷、文件 ingest、serve、memory hybrid/consolidate、問題觸發 adaptation |
| MCP `src/mcp.ts` | stdio server 或 `createMcpServer(getConfig?)` 嵌入 |
| HTTP API `src/server.ts` + client `src/client.ts` | Node HTTP service、TS SDK、唯讀 dashboard |
| Plugin `src/plugin.ts`（可選） | 將 OpenCode hooks 映射到通用 recorder，注入 contract 與 hybrid compaction context |

OpenCode adapter 不 import 外部 OpenCode SDK；`src/adapters/opencode-types.ts` 只描述 runtime hook 形狀，避免單一 agent 套件進入核心或一般使用者的依賴圖。`npm pack` 散布 `dist`（排除測試）、授權、README/docs、`prompts/`、三份 benchmark JSON 與對應的 query/event-map JSONL audit artifacts；core、`./types`、`./recorder`、`./adapters`、`./memory`、`./client`、`./server`、`./mcp`、`./plugin`、`./opencode` 都有型別 export conditions。

新工作區預設使用 `<workspace>/.fons-mnemosyne/`；可用 `FONS_MNEMOSYNE_HOME` 指向其他資料目錄。

HTTP API 與 CLI/MCP 一樣只呼叫 core；它不持有獨立真相，也不繞過 ledger 驗證。HTTP session lifecycle（list/start/get/checkpoint/close/recover）與 CLI/MCP 共用 `startSession`、`checkpointSession`、`closeSession`；record dedupe 直接使用 ledger 的 `dedupeKey`。SDK 的 transport-only `signal` 不會進入 JSON body。

`runDoctor(config)` 預設只檢查通用核心；只有 `integration: "opencode"`（CLI `--opencode` 或 MCP `opencode: true`）才要求 plugin/skill/MCP 安裝。MCP 模組只在直接執行時啟動 stdio；嵌入時使用 factory 並自行選擇 transport。

## 3. 事件帳本

### 3.1 檔案與欄位

每個 session 一個目錄：

```text
sessions/<session-id>/
  meta.json
  events.jsonl
```

事件欄位（`src/core/types.ts`）：

```json
{
  "schema": 1,
  "event_id": "evt_...",
  "session_id": "ses_...",
  "seq": 12,
  "ts_utc": "2026-11-27T12:00:00.000Z",
  "ts_source": "optional-source-label",
  "type": "user.message",
  "payload": { "text": "..." },
  "dedupe_key": "custom-agent:user:msg_...",
  "prev_hash": "...",
  "hash": "..."
}
```

- `ts_utc` 由 `nowIso()` 在寫入時產生，呼叫端不能指定。`ts_source` 只是來源標註。
- `seq` 從 1 開始，必須連續。
- `prev_hash` 指向同 session 前一筆事件的 `hash`；第一筆為空字串。
- `hash = sha256(canonicalJson(event without hash))`。`canonicalJson` 會遞迴排序物件鍵，確保跨程序一致。
- `dedupe_key` 讓 plugin 重送事件時不會重複寫入。

### 3.2 寫入流程

`SessionLedger.append()`：

1. 若 `config.disabled`，在取得鎖或接觸檔案系統前丟出 `RecordingDisabledError`；dedupe key 已存在才回傳 `null`。
2. `document.ingest`／`document.delete` 與 `session.start`／`session.end` 是保留型別，只接受 `internal: true`；一般 record 路徑不能偽造文件或 lifecycle 事件。`seq` 與 `event_id` 一律由 ledger 配置，呼叫端不能覆寫。
3. 若載入時發現 hash chain 壞掉，拒絕寫入（避免把損壞延續下去）。
4. payload 先經過 `maybeBlob()`；單一 payload 超過 `maxEventBytes` 時，序列化內容存到 `blobs/`，事件只保留 `BlobRef`。
5. 取得 `sessions/<id>/.ledger.lock`。
6. 在鎖內重新讀取 `meta.json` 與最後 seq/hash，避免 plugin、MCP、CLI 同時寫入時互相覆蓋。
7. 建立事件、計算 hash、append 一行 JSONL（可選 fsync）。
8. 原子更新 `meta.json`（event_count、last_seq、last_hash、last_event_at、checkpoints）。
9. 釋放鎖。

### 3.3 損壞與修復

- `reload()` 會檢查 seq 連續、prev_hash 鏈結、每筆 hash 與 event ID 唯一性；既有 session 的 `events.jsonl` 遺失或零事件視為歷史損失，verification、recovery 與 append 一律 fail closed，且不會把 metadata 改寫成零計數。
- 只有剛建立、尚未寫入第一筆事件的 in-memory ledger 可允許空歷史；重新開啟的 ledger 不享有此例外。
- `repairEventsFile()` 處理兩種結尾：
  - 最後一行是合法 JSON 但沒有換行：補上換行。
  - 最後一行是 crash 造成的半截 JSON：截斷到最後一個完整換行。
- 修復後才進入嚴格 JSONL 解析；內層壞行不是 torn tail，寫入路徑必須拒絕，不能跳過或截斷後繼續 append。唯讀驗證不會修復任何檔案。
- `verify()` 回傳 `{ ok, events, issues }`；寫入/修復路徑仍使用它。
- `verifyReadOnly()` 供 `fons-mnemosyne doctor` 使用：只讀 meta 與 `events.jsonl`，驗證 chain、非法 JSON 行與遺失結尾換行，不取得寫鎖、不修復 torn tail、不改寫 meta。`fons-mnemosyne doctor` 不再有修改證據的副作用。
- 若 chain 已壞，append 會丟出錯誤，提示先跑 `fons-mnemosyne doctor`，不會默默寫入。

### 3.4 併發

- `acquireLock()` 先寫入完整的 owner metadata 到唯一候選檔，並確認沒有 short write，再以 hard-link 原子發布為 `.lock`；其他 process 不會看到尚未初始化完成的鎖。Windows 的 transient `EPERM` 會在鎖消失後重試發布。超過 stale 時間（15 秒）會先以有期限的 `.reap` guard 協調清除，移除前後都核對 device/inode，避免刪掉已換主的鎖；guard 遞迴深度有上限。正常 release 也必須與 `.reap` guard 序列化。owner liveness 只有明確 `ESRCH` 才可判定死亡；未知或不可讀的 owner 保守保留。release 只移除自己核准的 inode，若 hard-link 已發布但後續 acknowledgement 失敗，也只清理仍匹配該 inode 的 public lock。
- JSONL append 使用 write-all，零位元組或未完整寫入會拋錯，不推進 acknowledged metadata tip。atomic metadata replacement 以 hard-link backup 保留舊目標連續存在，失敗時不留下 missing/invalid meta 窗口。
- 鎖只保護單一 session 的 ledger append 與 meta 更新；不同 session 可平行。
- 讀取 page/search 時不持有寫鎖。CLI、HTTP、MCP 的唯讀檢索與 export 使用既有衍生快照（`ensure: false`／`persist: false`），不修復 ledger，也不建立 page、Markdown 或 document index；需要刷新 cache 時應明確呼叫 build/rebuild。
- `listSessions()` 只接受 `ses_*` 目錄，並驗證 meta 的 schema、目錄 ID、必要字串、可解析時間、狀態與非負計數；單一壞 metadata 不會中斷其他 session 的 page 讀取。`verifyAllSessions()` 則會把 `ses_*` 非目錄與無法驗證的 session 列入 doctor 失敗。

## 4. Session 生命週期

`src/core/sessions.ts`：

```text
startSession()
  -> 先 recoverOpenSessions(force=true)：重建所有 open/interrupted session 的完整 session.md + recovery
  -> 建 meta.json
  -> append session.start
  -> state/current.json
  -> 若 externalId，寫 state/external/<hash>.json

ensureSessionForExternal()
  -> 找 external map
  -> 找 open session
  -> 更新 title/agent/model
  -> 否則 startSession({ externalId })

closeSession()
  -> append session.end
  -> meta.status = closed/interrupted
  -> 寫 summary.md（若有）
  -> 重建 session.md
  -> closed 時移除 recovery/<id>.md；interrupted 時更新該 recovery view
  -> 刷新 aggregate recovery views
  -> 僅當 current.json 指向被關閉的 session 時才清除

關閉流程（CLI / MCP / recorder.deleted）會先做一次 final code snapshot，
讓 code.snapshot 事件排在 session.end 之前；closeSession 之後再重建 pages
與 session.md，確保最終視圖包含最後的程式碼 commit。
```

`recoverOpenSessions()` 持有 workspace 級 `state/.recovery.lock`，依 session ID 排序並取得所有相關 ledger 鎖；在鎖內以唯讀方式重新驗證鏈與 durable `session.end` 狀態，完成 snapshot、orphan 清理與 aggregate publication。任一後續鎖取得失敗時，反向釋放所有先前已取得的鎖。完整 `session.md`、per-session recovery、aggregate `latest.md`／`index.json` 都在鎖內寫入。open 與 terminal interrupted session 都保留並可重建 recovery view；closed session 不會從 stale meta 復活 recovery view，recovery 目錄中已不存在或已關閉的 `ses_*.md` 孤兒檔會直接清理。close 重試以 durable terminal event 冪等 finalize，不重複追加 `session.end`；current session 清理使用 compare-and-swap，只有 `current.json` 仍指向被關閉 session 且 metadata 仍為該 open session 時才移除。

通用 recorder 的 external ID 格式是 `<source>:<sourceSessionID>`；OpenCode adapter 使用 `opencode:<sessionID>`。Plugin 重新載入時會用同一個 external ID 接回原本的 ledger，而不是每次開新 session。

## 5. 通用 Recorder 與可選 Adapter

`src/recorder.ts` 不 import OpenCode SDK，也不知道特定 agent 的 hook 名稱。`RecorderManager.get(source, sourceSessionID)` 以 source scope 建立 `SessionRecorder`，`record(input)` 接受完整且可型別檢查的輸入：

| 通用輸入 | Ledger event / 內容 |
| --- | --- |
| `user_message` | `user.message`，保留文字、attachments、agent/model 與 source label |
| `assistant_output` | `assistant.message`，保留完整文字、message/part ID、mode、tokens、cost、finish |
| `assistant_reasoning` | `assistant.reasoning`，保留推理文字與來源 ID |
| `tool_call` / `tool_result` / `tool_error` | `tool.call` / `tool.result` / `tool.error`，保留 input、output、metadata 與呼叫 ID |
| `file_add` / `file_modify` / `file_delete` | `file.edit`，保留實際 before/after 內容、SHA-256、bytes、新增/刪除統計與 unified diff；add 以空字串為 before，delete 以空字串為 after |
| `command` / `todo` | command 名稱、引數、輸出、exit code、cwd；或完整 todo 狀態 |
| `checkpoint` / `compaction` / `session_error` | checkpoint note/summary、壓縮原因與 context、session 錯誤 |

`src/plugin.ts` 才是可選 OpenCode adapter：它把 hooks 映射成上述輸入，並保留 tool-before 先記 intent、tool-after 立即記結果、message completion flush pending 的生命週期。

重點行為：

- **來源中立身份**：external ID 為 `<source>:<sourceSessionID>`，dedupe key 為 `<source>:<kind>:<identity>`；不同 adapter 不會互相碰撞。
- **系統時間所有權**：`ts_utc`、event ID、seq、hash 一律由 ledger 產生。provider 的 created/completed time 只能存入 `source_created_at`／`source_completed_at` 標註，不能覆寫系統時間。
- **完整內容**：通用 recorder 直接接受 provider 的實際輸出與檔案內容，不是只記時間戳或路徑；大型 payload 仍由 ledger content-addressed blob 保存。
- **OpenCode diff 輔助**：adapter 可在 tool-before 先讀 before、after 再讀一次；watcher 的 `file.changed` 另存最多 256 KiB 內容快照、hash 與 bytes。通用 caller 也可直接提供 before/after/diff。
- **Checkpoint**：助理回合結束後，若新事件足夠且距上次 checkpoint >= 30 秒，會自動 checkpoint；plugin 也會在 dispose 時補 checkpoint。idle 即使因 throttle 沒 checkpoint，仍會重建 `session.md`。
- **Code snapshot**：`snapshot()` 成功後會連結到 open session 的 `code.snapshot` 事件，並更新 `meta.git_head`；關閉 session 前先 snapshot，讓 commit 進入最終 Markdown。
- **System contract**：OpenCode adapter 在 `experimental.chat.system.transform` 注入一次 `MEMORY_CONTRACT`（指令契約與 ledger 指標，不含 core memory 或 transcript dump）；`experimental.session.compacting` hook 以最後一則使用者訊息檢索相關 context（800 token 預算）。contract 明定系統時間、完整內容記錄、pull-only 觸發條件、主動 checkpoint 與中斷恢復規則；通用 caller 可自行注入 `prompts/system-contract.md`，不依賴 OpenCode。
- **恢復邊界**：公開的 `startHttpServer()` 與 `createMcpServer()` 在監聽／連線前恢復開放會話，ledger 損壞時直接失敗；可選 OpenCode adapter 則 fail-open、記錄錯誤並稍後重試，但不宣稱恢復成功。
- **Compaction**：OpenCode adapter 以 `buildHybridMemory(..., { budget: 1800, ensurePages: false })` 產生 context，append 一筆 `compaction` 事件，並把 context 放進 compaction output。
- **段落壓縮（segment compaction）**：共用的 `compactSegmentOnTurn(config, ledger, nextText?)`（`src/core/segment.ts`）由 `SessionRecorder`、CLI `record` 與 HTTP `POST /v1/records` 在寫入 `user.message` 前呼叫，`SessionRecorder.idle()` 也在回合閒置時呼叫。它從最後一個 segment compaction 的 `to_seq + 1` 與 `to_work_type`／`work_type`、再加上其後的使用者訊息，無狀態重建目前段。兩種觸發：`work_type_switch`（新訊息分類信心 ≥ `segmentMinConfidence`、類型不同，且前段事件數／tokens 達 `segmentMinEvents`／`segmentMinTokens`）與 `proactive_size`（目前段達到 `segmentProactiveTokens` 預設 8000 或 `segmentProactiveEvents` 預設 40；可設 `0` 停用單一門檻）。兩者同時成立時工作類型切換優先。觸發後以 `summarizeWorkSegment()` 產生摘要並 append `compaction`（`trigger`／`reason`、`proactive_reason`、from/to、from_seq/to_seq/trigger_seq、event_ids、event_count、tokens before/after、ratio、summary、key_points、requests、files、commands、errors、`reversible: true`）。字元預算會依 CJK 逐字成本確定性縮減，若摘要 token 未少於原文就不寫入，避免「壓縮反而變大」；compaction 本身有 deterministic dedupe key，重播的訊息（CLI `--dedupe`／HTTP `dedupe_key`）不會重複觸發。原始事件不刪除；`FONS_MNEMOSYNE_SEGMENT_COMPACTION=0` 可停用全部。`buildContext`、hybrid memory、`session.md`、pages 與 catalog 都辨識兩種觸發，並以摘要鏈取代壓縮前事件。
- **錯誤隔離**：OpenCode hooks 都包在 `safe()`；記憶失敗只寫 `.fons-mnemosyne/logs/recorder.log`，不讓 OpenCode 崩潰。通用 recorder 本身不吞掉核心錯誤。
- **停用模式**：recorder manager 在建立工作區、Git snapshot 或 ledger 之前檢查 disabled 狀態，不回報虛假 dedupe 成功。

## 6. 分頁（Pages）

`src/core/pages.ts`：

1. 將事件切成 **turns**：`user.message` 開始新 turn；assistant、tool、file、checkpoint 等附屬在目前 turn。
2. 忽略 `session.start`、`session.end`、`heartbeat`。
3. 依序將 turn 放入 page，遇到以下情況 flush：
   - 目前 page 加上新 turn 超過 `maxPageTokens`（預設 1400）。
   - 與上一個 turn 的時間差超過 `timeGapMs`（預設 15 分鐘）。
   - 已有至少兩個 turn，且關鍵詞 cosine similarity < `topicShiftThreshold`（預設 0.08）。
4. `buildPage()` 產生：
   - `title`：第一個非空行，最長 90 字。
   - `summary`：決策 / open loops / errors / files 的規則式摘要。
   - `key_points`：decision、todo、error、file、command、question、fact，附來源 event ID。
   - `files`、`commands`、`errors`、`entities`。
   - `tokens`（CJK 以字計，其他以 4 字元約 1 token）。
   - `importance`：決策、TODO、錯誤、檔案數量與文字長度的加權分數。
   - `work_type`／`work_types`／`work_type_confidence`：由 user turns 的分類投票產生（見 7.7），供時間 × 工作類型檢索。

### 為什麼不是固定 token 切塊

固定切塊會把一個決策和它的理由拆開，也會讓 page 標題沒有意義。目前的切法先保留 turn 邊界，再用 token/時間/主題三個訊號分段；這是確定性的，不需要模型呼叫，且可重跑得到相同結果（除了 `created_at`）。

### 遺忘後的分頁與快照一致性

`ensurePagesForSession()` 先用 `visibility.filterEvents()` 過濾 tombstone 事件，再從當時的 ledger snapshot 重建 pages。cache freshness 不比較時間戳，而是要求 meta 同時滿足：

```text
pages_built_seq === last_seq
pages_built_hash === last_hash
```

core 的 `getPage()`／`listPagesForSession()` 預設仍會確保 cache 最新；CLI、MCP、HTTP 與 export 的唯讀路徑明確傳入 `ensure: false`，只讀既有快照。Markdown 的 decisions/open loops 直接由 visible events 即時推導，不依賴 page cache。Page schema 變更只會在明確 rebuild 時使舊 cache 失效並重建。

## 7. 檢索與 Context

`src/core/search.ts`：

### 7.1 BM25

- page 文件 = title + summary + text + key points。
- event 文件 = type + dedupe key + text/note/error/path/tool/output/diff/summary + input。
- 分數 = BM25(k1=1.5, b=0.75) + title/summary/file 命中加成 + 完整字串加成 + recency boost + importance × 0.5。
- 沒有 query 時，按時間與 importance 排序。

### 7.2 Context bundle

`buildContext(config, query, { budget })` 將預算分成：

- core memory：25%（存在 directed memories 時降為 20%）
- directed memories：0%；存在符合查詢或可見的 memory 時為 15%
- 相關 pages：50%（存在 directed memories 時降為 45%）
- 最近 transcript：剩餘（至少 200 tokens）

輸出包含 `Core memory`、`Relevant pages`、`Open loops`、`Decisions`、`Recent transcript`；只有存在 memory 時才插入 `Directed memories` 區段與 append-only 提醒，並回傳實際渲染的 `memory_ids`。沒有任何 memory 時輸出與舊版逐字相同。每個 page 都附 page ID 與 source event IDs。超過預算時以 block 為單位跳過，不切斷單一頁面。帶 `work_type` 時，recent pages/events 先過濾；若最近有 segment compaction（`work_type_switch` 或 `proactive_size`），Recent transcript 以該摘要加上後續事件取代壓縮前逐字稿，摘要區塊保留 trigger、來源 event IDs 與 token 前後。

### 7.3 可見性

`search`、`searchEvents`、`recentPages` 都會套用 tombstone 過濾；page 只要包含任何被遺忘的 event 就不顯示（避免拼湊出部分真相）。帶 upper-bound 的 page retrieval（含 as-of context）只接受 `page.end_ts <= cutoff` 的 page，因此跨過 cutoff 的 page 不會把未來的 summary、key points 或 event IDs 帶進結果。

### 7.4 Evidence-gated 檢索

`src/core/evidence.ts` 提供 `buildEvidenceBundle()`、`verifyEvidenceClaims()` 與 `expandQuery()`。CLI `fons-mnemosyne evidence` 與 MCP `fons_mnemosyne_evidence` 使用 `buildEvidenceBundle()`；`verifyEvidenceClaims()` 目前由 core API 提供，CLI/MCP 尚未接受 claims 輸入。

1. **唯讀原始驗證**：不取得或寫入 ledger lock，直接讀 meta 與原始 `events.jsonl`，檢查 seq 連續、prev/hash chain、event/dedupe 唯一性，以及 metadata event count/last seq/last hash 是否對上 tip。先讀 meta 再讀 ledger；併發追加造成的 tip 不一致會 fail closed。無法治驗的 session 整體跳過並列入 warnings；此路徑不呼叫會修復檔案的 `SessionLedger.open()`。
2. **Blob 完整性**：blob ref 必須是 64 位小寫 hex、`sha256 == id`、非負整數 byte length 與字串 preview；所有引用 blob 都重新讀 bytes，核對 SHA-256 與 byte length。非法 ref、路徑穿越、缺檔或內容不符都會丟錯並拒絕整個 session，不再回退到 preview。
3. **可見性與排名**：套用 tombstone，再用本地 BM25-like 排名；dedupe key 只在 ranking 時作為穩定 selector，不會併入 evidence 事實文字，因此能找回事件但不能替 claim 提供支持。session title 與事件序號可作為結構化參照。保守 query expansion 只補 candidate，不能把 primary hits 擠掉。與 query 相關且受 session scope 限制的 explicit update 會額外召回，不受 top-30 conflict candidate 視窗限制。
4. **衝突時間線**：一般查詢也會偵測相關 explicit update；跨 session 的 switch/replace（含英語 no longer、no longer used/supported/maintained）會列出 current 與 historical events。否定語句（`do not switch/replace`、`never`、中文「不要/不切換」等）不建立退休關係，也不產生 before/after terms。query 明確指定 session 時，衝突候選限於該 session。時間戳相同時，ledger seq 維持單一 session 順序，跨 session 則以 explicit old-value 關係決定取代方向，不靠隨機 event/session ID。chained update 採歷史優先，避免中間版本同時被當成 current。衝突分析使用完整長度的 decision/fact claims，不受 page insight 的 20/30 筆上限與渲染 excerpt 長度限制；同一 event 中位於舊 claim 之後的明確更新也可依 old-value 與檔案 scope 退役舊 claim。絕對路徑與相對路徑（含根層檔案）以 canonical suffix 等價比對，正規化時一併移除 `.`/`..` path segments；平行更新中的引號路徑及同一行多組 from/to 依文字出現順序配對；單一 event 可分別產生多個檔案衝突，不被 event 去重掩蓋。
5. **Final file state intent**：問最新/最終檔案內容時，忽略通用 intent 詞，只保留目標檔案事件；path 先正規化分隔符、大小寫與 `.`/`..` path segments，再每個檔案取最新 snapshot，避免決策文字或舊 session 的內容蓋過最終內容。
6. **Bounded rendering**：evidence text 是 excerpt；header、separator 與 conflict 都計入 token budget。selector 存在時只渲染選定事件；citation 只包含實際渲染的 evidence/conflict IDs。conflict block 保留完整 claim 的 bounded 版本，不改用事件前綴，因此位於長事件後段的更新句仍可被引用與驗證。未渲染的衝突仍透過 `retired_values` 與 `retired_value_scopes` 保留退休資訊。驗證用文字保留 clause 換行，渲染用 excerpt 仍合併空白，避免為了 claim 邊界增加 token 成本。
7. **Claim verification**：依 clause 比對 salient terms、順序、否定、mood 與 update relation；hypothetical/question 不支援，historical evidence 只在 claim 明說歷史時可用，且 current source 不能僅因 claim 加入 used to/previously 等措辭就變成歷史證據。`is used to ...` 等不定式用法不被視為歷史證據。退役狀態以 claim 為單位：同一 event 只退休被替換的 clause，其他仍有效的 claim 不會因 event ID 出現在 historical 清單而被整體封鎖。退休值以 current claim 的檔案範圍為 scope；平行多值替換依值與檔案的並列順序配對，無法安全配對時保守採 global retirement，不做笛卡爾積。current 未指定檔案時視為 global retirement，不繼承 historical 範圍。非權威 file/tool 與非更新句文本只有在 claim 與 source 都明確位於無交集檔案時，才不會被其他檔案的退休值阻擋；更新句本身仍可驗證新值，不會被自己的 retired scope 封鎖。缺少檔案 scope 仍保守 fail closed，即使沒有 decision cue 也不能驗證現行 claim；回傳只含真正 supporting 的 event IDs。

Evidence gating 是「可驗證性」層，不是語意向量搜尋，也不保證模型推理正確；它讓 agent 能檢查每個引用並拒絕無證據的 claim。

### 7.5 本地 Hybrid Memory

`src/core/memory.ts` 的 `buildHybridMemory()` 是同步、確定性的本地 baseline；`buildHybridMemoryAsync()` 可選擇接入 `EmbeddingProvider`。兩者都回傳 `HybridMemoryBundle`，`source_of_truth` 固定為 `ledger`，不把外部索引提升為真相。

Bundle 含六個 section：

1. **Working**：core memory、active/latest session、最近 pages 的 decisions 與 open loops。
2. **Episodic**：相關 page 的 priority-extractive 版本，保留 page/session ID、key points、files、source event IDs 與 omitted key-point 計數。
3. **Archival**：page、event、document 三類 candidates；分數為 `BM25 + graph×0.75 + evidence×0.75 + cosine×2`。
4. **Graph**：由目前 session、相關 page/event/document 與 evidence citation 形成 seeds，只展開 incident provenance edges；這是來源擴散，不是 semantic graph traversal。
5. **Evidence**：bounded evidence、current/historical conflicts、retired values/scopes/claims 與 warnings。
6. **Recent transcript**：active session 的 bounded 近期事件，附系統 UTC 時間與 event ID。

總預算先扣除 header/footer，再以 24%／34%／16%／10%／11%／5% 分配給六段；每段以 block 為單位放入，最後整體再以估計 token 上限裁剪。頁內 priority 為 decision 100、todo/question 90、error 80、file 70、有 citation 的 fact 65、command 50；不是按時間硬切。

Cosine rerank 是 optional runtime adapter：provider 必須通過 health check，回傳與 inputs 等量的非空有限向量，且維度一致；normalize/cosine 失敗、provider 不健康或丟錯都會回退到 `bm25+graph+evidence`，只附 warning。向量不持久化，因此沒有可重建的本地向量索引。

直接 core 使用預設 `ensurePages: true`，可建立最新 page cache；CLI、HTTP、MCP 的唯讀 hybrid/consolidate 路徑明確傳 `ensurePages: false`，不修 ledger、不 materialize pages 或 document index。

### 7.6 確定性 Consolidation

`consolidateMemory()` 是本機「dreaming」等價層：正規化 key-point 文字後合併重複點，保留所有 page/event sources，並用 evidence conflict 回報 explicit update candidates。它只回傳 `ConsolidationReport`（`writes_ledger: false`、`rebuildable: true`），不把合併結果、embedding 或 adapter 內容寫回 ledger；真正的事實更新仍須由一般事件進入帳本。

CLI：`memory hybrid`／`memory consolidate`；HTTP：`POST /v1/memory`／`POST /v1/memory/consolidate`；MCP：`fons_mnemosyne_memory`／`fons_mnemosyne_consolidate`；SDK：`client.memory()`／`client.consolidateMemory()`。

### 7.7 工作類型與時間 catalog

`src/core/worktypes.ts` 是確定性雙語分類器：NFKC + lowercase；CJK 用子字串計數，英語以 `\p{L}` 邊界比對，權重 1–4。結構訊號（code fence、`src/`/`lib/` 路徑、原始檔副檔名、stack trace、`npm`/`pytest`/`cargo`、`docker`/`kubectl`）額外加分。空字串、compact 長度 <8、長度 <16 且分數 <6、最高分 <3、或前兩名差距 <1 且最高分 <6，都會回 `general`；confidence = top / (top + second + 1.5)，並附 `reason`（empty/short/mixed/scored/fallback）與 signals。

Page 建置時把 user turns 的分類依估算 tokens 加權投票，保留 ≥ 最高分 40% 的類型（最多 3 個），寫入 `work_type`／`work_types`／`work_type_confidence`；page cache validator 會檢查值域。沒有 page cache 時，`inferPageWorkTypes()` 以 title + summary + text 推斷，因此 catalog 與 search 不需要先 materialize 也能過濾。

`src/core/catalog.ts` 的 `buildCatalog()` 依本地時區把 visible pages 分到 hour/day/week/month 桶（week 從週一開始），支援 from/to、session、work_type、關鍵字與 limit；limit 由最新桶開始分配，並回報 `returned_pages` 與 `truncated`。`listSegmentCompactions()` 掃描 ledger 的 segment compaction（`work_type_switch` 與 `proactive_size`），回傳 trigger、proactive_reason、from/to、事件數、tokens 與 summary。這些路徑都只讀既有狀態；`ensure: true` 才會重建 page cache。CLI `catalog`、HTTP `GET /v1/catalog`、SDK `catalog()`、MCP `fons_mnemosyne_catalog` 共用同一 core。

### 7.8 Directed memories

`src/core/memories.ts` 提供 append-only 的 directed memory 家族。`memory.upsert` / `memory.archive` 是保留事件類型，`assertValidEventType()` 會拒絕一般 record API 寫入，避免繞過驗證與 revision 規則。

- **Record**：`mem_` ID、category（`preference`／`project`／`rules`／`lesson`／`decision`／`skill`）、title、text、tags、source、`version`、`rev`、status、建立 event ID 與 session ID；archive 另帶 `archived_at`、`archived_event_id`、`archived_reason`。
- **Validation**：title ≤200、text ≤4,000、tags ≤16 且每個 ≤64、source ≤200、reason ≤500 字元；欄位在寫入前正規化與去重。
- **Folding**：逐 session 先做 fail-closed 驗證，套用 tombstone 可見性，再依 `rev` 取每個 ID 的最新版本；同一 ID 重複 `rev` 直接報錯。`supersedes` 指向較舊且 active 的記錄時，該記錄在折疊結果中標為 `superseded`，帳本事件不變。
- **Writes**：`createMemory()` 以 content fingerprint（category/title/text/tags/source/supersedes）去重，重複時回傳 `unchanged`；未指定 session 且沒有 open session 時，建立短命 helper session 並在寫入後關閉。`updateMemory()` 要求至少一個欄位，沿用 ID 並遞增版本；`archiveMemory()` 是 soft delete，對非 active 記錄為 no-op。
- **Reads**：`latestMemories()`／`searchMemories()` 支援 category、status 與關鍵字，預設只回 active；三個詞以上的查詢至少需命中兩個詞，排序依命中詞數、加權欄位分數、時間。`skill` 類別存放可重用的程序性記憶（tags 當觸發詞，text 放步驟與驗證），不是可執行資產。`memoryStats()` 回報總數、狀態分布、category 分布與可見 memory 事件數；`memoryRevision()` 供快取失效判斷。`npm run bench:memories` 以 43 筆確定性夾具量測 recall@5、top-1、MRR、supersede、封存排除、類別過濾與上下文零額外開銷。
- **併發**：寫入在 `config.paths.state/memories.lock` 下序列化；讀取不取鎖，但逐 session 驗證，遇到壞帳本 fail closed。
- **介面**：CLI `memories`、HTTP `/v1/memories`（含 `POST` action 與 `DELETE` archive）、SDK 五個方法、MCP 四個工具與 `fons_mnemosyne_memory_contract` prompt。

`memory.upsert` / `memory.archive` 與商品事件一樣屬於原始帳本層，不是衍生索引；forget/restore 只改變可見性，不改寫既有事件。

## 8. Markdown 與恢復視圖

`src/core/markdown.ts`：

- `renderSessionMarkdown()`：完整 session 視圖。
  - metadata 表：session ID、status、workspace、external ID、agent/model、started/ended、events、checkpoints、git HEAD。
  - Summary（來自 meta.summary）。
  - Timeline：每個事件一個 `###`，附 UTC 時間、local 時間、`<!-- fm:event=... -->` 錨點。
  - Code changes：從 `file.edit` 聚合。
  - Decisions / open loops：從 visible events 即時推導，不依賴 stale page cache。
  - Checkpoints。
- `renderRecoveryMarkdown()`：給中斷 session 的較短視圖，強調最後事件、未完成工作、最近 transcript、檔案變更，並連結完整 `session.md`。

`session.md` 在每次 idle（即使 checkpoint throttle 跳過）、checkpoint、close、dispose 時重生；plugin 啟動、MCP server 啟動、`startSession()` 會先為所有 open session 重建完整 `session.md`，再寫 `recovery/<id>.md` 與 aggregate recovery views。scoped recovery 只回傳指定 session，但 aggregate 仍包含其他 open sessions，並在每個 scoped result 上附帶 aggregate `latest_file`／`latest_full_markdown_file`，因此 CLI/MCP 的 `latest=true` 不會把較舊的指定 session 誤當成全體最新恢復。closed session 即使 meta 殘留 `status: "open"`，仍會先由 durable `session.end` 重建 closed 狀態，不寫入或復活 recovery view。這些檔案都可以刪除，下一次 ensure 會重建。

時間戳與事件 ID 只由 ledger 寫入；Markdown 內的 `<!-- fm:event=... -->` 錨點可用來回查原始事件。大型欄位可能截斷，完整 payload 在 `events.jsonl` 與 `blobs/`。

## 9. 時間範圍遺忘與還原

`src/core/tombstones.ts` + `src/core/visibility.ts`：

### 9.1 Impact report

`computeImpact(from, to)`：

- 找出與時間範圍重疊的 session。
- 收集範圍內 event IDs。
- 找出與事件或時間重疊的 page IDs。
- 收集 `file.edit` 的檔案路徑。
- 計算範圍內的 code snapshots。
- 加入 warnings：
  - page 混合範圍內外事件，重建後可能改變。
  - core memory 沒有逐行時間戳，需人工檢查。
  - 陰影 Git 讀取失敗時，code impact 未知。

### 9.2 套用

`applyForget()`：

1. 建 `Tombstone` manifest（`status: "applied"`、`hard`、impact）。
2. 以 atomic write 寫 `tombstones/<id>.json`；讀取時驗證 schema、檔名/ID、嚴格 round-trip ISO 時間（`created_at`、`from`、`to`）、`from <= to`、狀態與 ID arrays。選填的 `reason`、`restored_at` 與 `impact` 若存在也必須符合型別；`applied` manifest 必須帶 impact，且 impact 的日期、session/event/page ID arrays、各計數必須與 manifest 完全一致；restored manifest 必須有合法 `restored_at`。tombstone 目錄中的 `index.json` 與大小寫變體不再被靜默略過；任何損壞、內部矛盾或名稱不符的 manifest 都 fail closed，不會因 event IDs 被清空但 impact 仍顯示有事件而重新暴露已遺忘內容。
3. `rebuildPages(session_ids)`：
   - 用 `filterEvents` 排除 tombstone 事件。
   - 重建 `pages.jsonl`。
   - 重建 `session.md` 與 open/interrupted session 的 recovery view，並刷新 aggregate `recovery/latest.md`／`index.json`（無 open/interrupted session 時移除）。
   - 重新計算 derived summary：最後一個可見 checkpoint 或 session.end 的 summary；若沒有且此 session 有事件被刪則清空，只有未刪事件時才回退到 `meta.summary`。
   - 更新 meta 的 `pages_built_seq` 與 `pages_built_hash`；summary 不持久化回 meta，讀取時由可見事件推導。

`applyForget()` 預設 `dryRun: true`，只回傳 manifest 與 impact，不寫檔；只有明確傳入 `dryRun: false` 才套用。disabled 模式仍允許 dry-run，但實際套用、restore 與 rebuild 都必須在任何 tombstone、page 或 Markdown 寫入前拒絕。

### 9.3 還原

`restoreForget(manifestId)`：

- 將 manifest 標記 `restored`，寫 `restored_at`。
- 再次 `rebuildPages`；此時 `activeTombstones` 不再包含它，事件與 page 回來。
- summary 由可見 checkpoint／session.end 重新推導。

### 9.4 設計取捨

- **軟刪除**：保留 ledger 與 hash chain；`--hard` 只記錄意圖，不做物理抹除。真正的合規刪除需要 compaction/rewrite，這是未來工作。
- **Page 粒度**：page 只要碰到被刪事件就整頁隱藏，避免用剩餘片段拼出被刪內容。
- **Core memory**：沒有時間戳，無法自動判斷；impact report 會提醒人工檢查。

## 10. 程式碼歷史

`src/core/code.ts`：

```text
.fons-mnemosyne/snapshots/
  git/            # 陰影 Git repository
  index.jsonl     # snapshot metadata
  excludes        # git excludes
  .lock           # snapshot 鎖
```

- `ensureShadowGit()`：`git init --bare`，設定 `core.bare=false`、work-tree 指向 workspace、`core.excludesFile`。
- `snapshot()`：
  - 若 `snapshotEnabled=false` 或距上次快照小於 `minSnapshotIntervalMs`，跳過。
  - 先找出工作區內的 symlink/junction 路徑並排除；若 stage 後仍有 linked path 進入 index，直接中止，不產生 snapshot。
  - `git add -A`；沒有 staged diff 就跳過。
  - commit，讀取變更檔名與 numstat，寫入 `index.jsonl` 與 `state/last-snapshot.json`。
  - 若有 `sessionId` 且該 session 仍 open，追加 `code.snapshot` ledger 事件（snapshot id、commit、files、numstat），並更新 `meta.git_head`。
- `restoreAsOf(at)`：
  - 時間端點優先以嚴格 ISO 形狀驗證；`YYYY-MM-DD` 視為**本地時區當日結束**，ISO 形狀的不可能日期（含帶時間與時區的變體、小寫 `t`/`z`）與超範圍時分秒直接拒絕。非 ISO 的自由格式仍交由 `new Date()` 解析（可能寬鬆正規化），嚴格保證只涵蓋 ISO 形狀。
  - 找 `ts_utc <= at` 的最後 snapshot。
  - 先做 safety snapshot；若 snapshots 停用、safety 建立失敗、worktree 有無法安全處理的 linked path，或 target/safety tree 無法讀取，直接拒絕且不動任何檔案。
  - 範圍參數一律轉成 `:(literal)` pathspec，`*`、`[]` 等字元不會展開；空字串或非字串 path 直接拒絕（避免 `:(literal)` 匹配全部而擴大範圍）；diff 使用 `--no-renames`，因此 rename 的來源與目的兩側都會列入 affected files，不會留下過期檔案。
  - target/safety tree 若含 symlink/junction 一律拒絕；worktree 中被目錄佔用的 tracked file path、linked path 也會在清除前被偵測並拒絕（不會遞迴刪除目錄）。
  - 以 NUL 分隔的 `git diff` 輸出取得精確 affected paths，再從 shadow Git `ls-tree`／`cat-file` 讀取目標與 safety blob bytes（含 file mode）。preflight 逐檔確認工作樹內容與 safety blob 完全一致；不一致即拒絕，不覆蓋未記錄變更。
  - 工作樹由固定 `cwd=workspaceRoot` 的 Node 子程序更新；子程序驗證 root dev/ino、拒絕 linked/escape/不安全 Windows path、逐層建立父目錄、以同目錄暫存檔 + atomic rename 替換目標，不在 rename 前刪除既有檔案；write/fchmod/rename 失敗都會清理暫存檔。必要時只刪除單一檔案。父程序不使用 `process.chdir()`，也不對真實 repo 執行 `checkout` 或 `git apply`。
  - 任何一步失敗都以 safety blob 對所有 affected paths 執行 rollback；rollback 會嘗試每個檔案並收集錯誤，失敗時明確回報，要求人工從 safety commit 恢復。
  - 全部成功後才做 post-restore snapshot。
- `undoRange(from, to)`：
  - 兩端時間端點同樣驗證；`from > to` 直接拒絕。
  - 找兩端 snapshot；若相同 commit，回報沒有變更。
  - 先做 safety snapshot（worktree 無變更時重用 HEAD）；若 safety snapshot 不可用，或其 tree 不可讀、含 linked paths，直接拒絕且不動檔案。
  - 讀取 after/before/safety tree，拒絕 linked tree；先用 `--no-renames`、NUL 分隔的 diff 算出精確 affected files（含 rename 兩側），preflight worktree 的 linked path、目錄佔用與 safety-blob 內容一致性。
  - 直接把 before-tree 的 blob bytes 寫入工作樹；不做 reverse textual patch、`git apply`、`--3way` 或 `git checkout`，因此二進位檔保留原 bytes，真實 repository index 不變。
  - 中途失敗時以 safety blob 對 affected files rollback，不影響其他路徑；成功後做 post-undo snapshot。

排除清單包含 `.fons-mnemosyne/`、`.git/`、`node_modules/`、`dist/`、build/cache、log/tmp、SQLite 檔等；可用 `FONS_MNEMOSYNE_SNAPSHOT_EXCLUDES` 追加。

### 10.1 跨會話檔案改動帳本

`src/core/changes.ts` 是唯讀查詢層，不新增事件類型：

- 來源事件：`file.edit`（工具前後內容）與 `file.changed`（watcher）。兩者都可能帶 `before_content`／`after_content`（大型內容為 blob）、`diff`、`additions`／`deletions`、`before_hash`／`after_hash`、`tool`、`call_id` 與 `message_id`。
- 掃描：`listSessions()` → `maybeGetVerifiedSessionReadOnly(..., { checkMeta: false })` → `filterEvents()`。壞鏈或無法驗證的 session 直接跳過，不為查詢放寬驗證，也不改寫任何檔案。
- Turn 錨點：若檔案事件沒有 `message_id`，以同 session 的 `tool.call` 建立 `call_id → message_id` 映射後補上，因此可依「某個對話」過濾。
- 覆蓋判定：對每條路徑記錄全域最新的可見改動；較早者標 `superseded: true` 與 `superseded_by`（event ID）。
- 漂移判定：每條路徑的最新改動才與磁碟現況比對 `after_hash`，輸出 `matches_after`／`differs`／`missing`／`unknown`。內容寫帳前會遮蔽敏感資料，含密鑰的檔案可能假性 `differs`。
- 查詢：session、path（精確或 `dir/` 前綴）、message、call、時間範圍、path+diff 關鍵字；結果可附完整 before/after 與依 `maxDiffChars` 截斷的 diff。`@@` header 會解析成 hunk 行號。
- 介面：CLI `changes list|show|file`、`GET /v1/changes`、SDK `changes()`／`change()`／`fileChanges()`、MCP `fons_mnemosyne_change_log`／`change_show`／`change_history`。全部唯讀。

## 11. MCP Server

`src/mcp.ts`：

- 使用 `@modelcontextprotocol/sdk` 的 `McpServer` 與 `StdioServerTransport`。
- 以 `registerTool()` 註冊 50 個工具；商品工具：`fons_mnemosyne_product_detect`（唯讀）、`fons_mnemosyne_product_apply`（需 `confirm: true`）、`fons_mnemosyne_product_get`／`list`／`search`（唯讀）、`fons_mnemosyne_product_archive`。文件工具：`fons_mnemosyne_document_ingest`、`fons_mnemosyne_document_search`（唯讀、`persist: false`）、`fons_mnemosyne_document_list`（唯讀）。改動工具：`fons_mnemosyne_change_log`、`fons_mnemosyne_change_show`、`fons_mnemosyne_change_history`（皆唯讀）。hybrid 工具：`fons_mnemosyne_memory`、`fons_mnemosyne_consolidate`（唯讀、`ensurePages: false`）。分類工具：`fons_mnemosyne_catalog`（唯讀，回傳時間桶、工作類型統計與 `segment_compactions`）。Directed memory 工具：`fons_mnemosyne_remember`（create 或依 `memory_id` 修訂）、`fons_mnemosyne_memories`／`fons_mnemosyne_memory_get`（唯讀）、`fons_mnemosyne_forget_memory`（soft archive、destructive）。另有 `fons_mnemosyne_memory_contract` prompt 定義 capture／recall／revise／supersede／archive 契約。
- `fons_mnemosyne_evidence` 回傳含 bounded cited context 的 JSON bundle；它只讀 verified ledger/blob，因此是 read-only。`memory`、`consolidate`、`page`、`search`、`context`、`pages`、`session_markdown`、`export`、`memories`、`memory_get` 與文件搜尋也都是 read-only，annotations 與實際不 materialize cache 的行為一致。所有 50 個工具都顯式提供四個 boolean annotations（`readOnlyHint`、`destructiveHint`、`idempotentHint`、`openWorldHint`）；`openWorldHint` 固定 `false`，read-only 工具的 `destructiveHint` 固定 `false`，破壞性工具不會標成 read-only，避免 MCP/OpenAI directory scanner 因缺值或非 boolean 而拒絕。
- **stdout 只給 JSON-RPC**；所有診斷走 stderr 或 `.fons-mnemosyne/logs/`。fatal startup 錯誤輸出可讀訊息並以非零碼退出，不序列化成 `{}`。
- 啟動時只在資料根已存在時呼叫 `recoverOpenSessions({ force: true })`；不會因啟動 MCP 而建立 absent data root。既有資料根仍走嚴格 recovery，torn/broken ledger 會 fail closed。
- 工具回傳 JSON 或 Markdown 字串；錯誤以 `isError: true` 回傳，不讓 server 崩潰。
- `fons_mnemosyne_forget` 預設 dry-run；`fons_mnemosyne_code_restore` 的 mode 可省略，預設 `as-of`。

## 12. CLI

`src/cli.ts`：

- 自製極簡 argument parser，支援 `--flag`、`--key value`、`--key=value`、重複的 `--paths`。
- 子命令分成 core / session / record / memory / time ranges / code / export；`catalog` 提供時間 × 工作類型分桶與壓縮段列表，`search`／`context`／`memory` 支援 `--work-type`。
- 所有輸出以人類可讀為主，重要命令支援 `--json`。
- `fons-mnemosyne install` 由 `src/install.ts` 產生 plugin、skill、MCP config、AGENTS.md；修改既有 config 前先備份。

## 13. 失敗處理

| 失敗 | 行為 |
| --- | --- |
| Plugin 初始化失敗 | 寫 stderr，回傳空 hooks，不影響 OpenCode |
| 單一 hook 失敗 | 寫 `logs/recorder.log`，其他 hook 繼續 |
| Ledger hash chain 壞 | 拒絕 append；`doctor` 回報問題 |
| Torn write | `repairEventsFile()` 截斷半截行或補換行 |
| MCP 工具錯誤 | 回傳 `isError`，server 繼續 |
| Shadow Git 失敗 | `snapshot` 回傳 skipped/reason；restore 回報衝突 |
| 刪除後 page 空 | `pages_built_seq`/`pages_built_hash` 與 ledger tip 對齊，尊重空 cache 並避免復活 |
| page／snapshot index shape 損壞 | 嚴格 JSONL 與 runtime schema 驗證；doctor 回報失敗，不帶壞 record 繼續檢索 |
| session store 不可讀 | doctor 的 `session_store` 檢查失敗，不回報健康的 0 sessions |
| 停用模式發生寫入 | 在建立工作區、取得鎖、改 ledger/tombstone/page/Markdown 前拒絕；唯讀查詢仍可用 |
| 中斷 session | MCP/CLI 產生並保留 recovery view；closed session 不復活 recovery |

## 14. 安全與隱私

- 核心沒有內建外部 outbound、遙測或雲端同步；本機 loopback API/client 之外，只有呼叫端自行注入的 embedding provider 可能產生網路流量。資料預設只在本機檔案系統。
- Ledger 是明文 JSONL；任何能讀取工作區的人都能讀取記憶。
- Recorder 對敏感 key、Authorization/Bearer、API key、密碼／secret 指派（含 quoted serialized key 與 space-separated CLI flag）、URL credentials、敏感 query 與 PEM private key 做規則式 redaction，並拒絕常見 private paths、workspace 外部路徑與 workspace symlink/junction；private tool call 的 suppression 會從 ledger 恢復，streamed patch note 也不會列出 private 路徑。規則式 redaction 不是完整 DLP 保證，checkpoint/core memory 仍應遵守 secrets 規則。
- 陰影 Git 保存檔案內容；用 excludes 排除敏感路徑（預設含 `READMe`、`opencode.json*`、`.env*`）。
- 專案內的原始 `READMe` 匯出檔已從公開工作樹移除；不可變的 ledger／shadow history 仍保留其內容，請輪換曾曝露的憑證並限制舊歷史存取。
- 軟刪除不是物理刪除；`hard` 目前只是標記。
- 尚未實作加密、多使用者隔離。
- 本機 API 只綁 loopback；唯一驗證是 Bearer token（自動產生 POSIX 0600 檔案，Windows 權限依 NTFS ACL；或 `FONS_MNEMOSYNE_API_TOKEN`），SHA-256 + `timingSafeEqual` 比對。UI 以 `/ui?token=…` 換 HttpOnly、SameSite=Strict cookie。沒有 TLS、RBAC、rate limiting；`allowRemote` 需自行承擔反向代理與網路隔離。
- 專案採 AGPL-3.0-only，版權所有權人為 OLITHM；商用授權、支援或服務請透過 https://olithm.com/ 聯絡客服。AGPL 允許商用，但散布修改版或提供修改版網路服務時仍須遵守對應原始碼義務。
- API 回應固定加 `nosniff`、`no-referrer`、`DENY`、`no-store`；HTML 走 `default-src 'none'` CSP 與 escaping。請求 body 預設 8 MB，非 JSON 415、過大 413、非法 JSON 400。
- `document.*` 與 `product.*` 事件不能由 `/v1/records` 或一般 record 偽造；`/v1/ingest`、document delete、`/v1/products`、`/v1/products/detect` 與 product archive 是唯一寫入路徑。

## 15. 四層混合架構對照與外部 Adapter 邊界

本專案採用同一個中心規則：**AI 負責判斷力，系統負責持久性**。AI 可以提供內容與判斷，但時間、ID、順序、hash、分頁、Markdown、tombstone 與還原都由系統建立；Markdown 永遠不是真相來源。

| 架構層 | 需求 | 目前實作 | 狀態／缺口 |
| --- | --- | --- | --- |
| Layer 0 · 原始證據 | transcript、不可變事件索引、可重跑快照 | hash-chained JSONL ledger、content-addressed blobs、系統 UTC 時間、shadow Git、完整 `session.md` 衍生視圖 | **本地完成**；ledger 是 append-only 應用契約，未提供 OS 級不可變儲存或 WORM |
| Layer 1 · Temporal knowledge + dreaming | 實體／關係、validity window、失效而非刪除、episode provenance、增量整併 | provenance graph、evidence current/historical 衝突、`consolidateMemory()` 確定性 key-point merge | **部分等價**；沒有 Graphiti 後端、一般 entity/edge 抽取、temporal validity 資料模型或背景 dreaming worker |
| Layer 2 · Core / archival / compression | 穩定 memory blocks、archival memory、滾動上下文壓縮 | `core/*.md`、文件 blobs/chunks、pages、六段 hybrid bundle、priority-extractive、recorder compaction | **本地等價完成**；沒有 Letta block 同步、雙向外部編輯或自動 LLM 摘要 |
| Layer 3 · Hybrid retrieval + isolation | vector + graph traversal + BM25 + rerank、namespace isolation | BM25 page/event/document + provenance graph + evidence + optional runtime cosine rerank；spaces/session/time filters | **本地完成**；沒有持久化向量索引、外部 semantic graph traversal 或跨 workspace 查詢 |

時間範圍操作沿用同一真相來源：先計算 impact，再以 tombstone 過濾 event/page/document 與重建衍生視圖；restore 以 manifest 反轉可見性。程式碼修改另外由 shadow Git 的 as-of/undo 與 safety snapshot 精確還原。**真正硬刪除／ledger compaction 尚未實作**，所以合規銷毀不能只靠 `--hard`。

### 15.1 Provider-neutral contracts

`src/core/adapters.ts` 已定義：

- `EmbeddingProvider`：`health()`、`embed(inputs)`；目前只供 async hybrid runtime rerank，向量不落盤。
- `TemporalGraphAdapter`：`upsertEpisode()`、`search()`、`deleteRange()`；回傳 hit 必須附 `source_event_ids`。
- `MemoryBlockAdapter`：`getBlocks()`、`setBlock()`、`searchArchival()`；外部變更若要成為事實，仍須形成 ledger 事件。

這些是介面與安全邊界，不是已接入的 Zep/Graphiti/Letta client，也沒有內建憑證、背景同步或假後端。

### 15.2 上游參考定位

- [getzep/zep](https://github.com/getzep/zep) 主要包含 Zep Cloud 的 examples/integrations；[getzep/graphiti](https://github.com/getzep/graphiti) 才是 open-source temporal context graph framework。本專案參考的是 episode provenance、validity/invalidation 與 hybrid retrieval 原則，不依賴 Zep Cloud。
- [letta-ai/letta](https://github.com/letta-ai/letta) 的 active source 已移至 `letta-ai/letta-code`，原 repo 的 `archive` branch 保存退役 V1 server code。因此本專案不綁定不穩定的外部 server API，只保留 memory block／archival contract。
- 任何未來 adapter 都必須滿足：ledger 為真相、外部系統為可重建索引、所有 hit 有 source IDs、刪除/還原後結果與 ledger 可見性一致、adapter 失敗時本地功能仍完整可用。

詳見 [`ROADMAP.md`](ROADMAP.md)。

## 16. VMA 評估邊界

CodeLedgerBench 以固定 seed 產生 4 repos × 3 sessions × 7 keyed events，另加 12 個 `session.start`；32 queries 涵蓋 recall、temporal/current truth、contradiction、abstention、forget 與 rebuild。事件 ID 與 timestamp 全部由 ledger 產生，benchmark 不注入。

每次 memory benchmark 另寫 `latest.queries.jsonl`／`latest-natural.queries.jsonl` 與對應 `.events.jsonl` event map；文件 benchmark 寫 `latest-documents.queries.jsonl`。報告記錄逐題 query artifact 與 runtime event map 的 SHA-256；交付時另計算 JSON report 本身的 SHA-256。逐題記錄包含 query、fixture keys、answer、retrieved/cited IDs、scores 與 canary 檢查；event map 把 fixture dedupe key 對回實際 ledger event ID、timestamp、payload 與 payload hash。`src/tests/config.test.ts` 會重算這些 hash 與分數，而不是只信任 report 彙總值。

評估模式包含 BM25 events、page context、完整 evidence 與兩個 ablation。EP@20 的分母只算 top-20 retrieval boundary 內、且實際渲染的 citation；boundary 外的 citation 不計入 EP@20，完整 citation precision 另存為 `citation_precision`。若 citation 根本不在該次 retrieved candidate set 內（即引用未取回的事件），評估會直接中止，這才是 hard failure；top-20 外的已取回 citation 只被排除在 EP@20 之外。supported-correct 必須同時有 canary 與位於 top-20 boundary 內、承載該 canary 的 gold citation。As-of 查詢先把 gold/relevant keys 與 page context 裁到 `as_of_ts` 之前，BM25 與 page context 也套用同一 cutoff，避免未來事件或跨 cutoff page 的分數洩漏。Page-context 的 retrieval boundary 由 `buildContext()` 實際選取的 page source events 與 recent event IDs 重建，不另外猜一組 top-20。fixture 載入時拒絕同文但 gold 不相容的 contradiction。abstention 檢查 rendered text、retrieved/cited event payload 是否含 forbidden token；forget 同時檢查 event ID 與 canary 洩漏。TAU 的 answer utility 與 token denominator 都排除 rebuild 查詢，category diagnostics 也不再列入 rebuild；結構 rebuild fidelity 以 `BF` 單獨計分；forget 查詢 token 仍計入成本。rebuild 刪除衍生檔後比對 canonical pages 與實際 `session.md`，並重驗 hash chain。`semantic_sha256` 排除 latency 與 runtime event IDs，用來確認重複執行的語意結果一致。

Exact fixture（SHA-256 `fddb9147…83b1`，semantic `85b3839a…46349`）有 28/32 prompts 內嵌 gold dedupe selector，且 22/22 個 answerable prompt 全部 selector-assisted；其餘 4 題是 abstention。因此 exact 的 TAU ratio 4.24×（0.1413 vs 最強本地 baseline BM25-events 0.0333）是 oracle-assisted 上限。Natural fixture（SHA-256 `a66354ec…cc42`，semantic `97408770…517d7`）移除全部 selector，但 24/32 query 仍提到 session、22/32 提到事件角色（例如 file edit diff）；它是「無 selector」而非完全自由的自然語言負載，ratio 2.46×（0.0816 vs 0.0332）必須連同此線索一起判讀。兩者 supported-accuracy 為 1.00 vs 1.00（delta 0，22/22 相同）、EP@20 為 exact 1.00 vs 0.406、natural 0.903 vs 0.372、CE 為 1 vs 0、FL 為 0、BF 為 1；優勢來自 EP/CE 與 token 效率，不是原始準確率。早期版本的 supported-accuracy gate 是 +0.05 superiority；在把 baseline snippet 視窗調成與 evidence excerpt 相近後，又發現 baseline 的 `file.changed` 事件未索引 `content`，造成唯一 1 題 artifact。修正索引後 baseline 與 evidence 同為 1.00，舊 +0.05 gate 不可能通過，因此已改為 -0.05 non-inferiority gate，`supported_accuracy_delta_positive` 診斷現為 false，並在 README 公開這兩次方法修正。8 項固定數值 checks 加上 `hybrid_memory`（bundle 預算、token 可獨立重算、六段、graph node/edge 來源事件存在於 ledger、graph edge 兩端在節點集合內、citation 必須存在於 ledger、至少一個 bundle 有 provenance 且全體至少一條 graph edge、整份 bundle forget 不洩漏、synthetic failing provider 的 fallback）與 `consolidation`（兩次輸出一致、`pages_scanned > 0`、ledger events/meta 位元組不變、citation 在 ledger 內、`writes_ledger: false`、`rebuildable: true`）兩個結構 checks，共 10 項全數通過；bootstrap lower bound > 0 另列診斷，不計入 acceptance。`semantic_sha256` 只在相同長度的 workspace 路徑下可重現，因為 page-context 會嵌入 workspace 路徑。AA 只檢查 forbidden token 是否洩漏，而 fixture 的 forbidden token 不存在於 corpus，因此它不是 calibrated abstention 量測；`max_category_drop` 因 abstention 缺 gold 也無法 gate 它。page-context 使用 page/key-point 渲染與最長 1200 字元事件文字，未與 BM25 的 740 字元 snippet 對齊，其 TAU 不列入 headline ratio。付費商業基準沒有授權 side-by-side，報告保留 `status: not_run`；這些數字證明本機合成工作負載上的可重現差異，不證明真實世界或付費服務優越。

## 17. 本地平台（v0.2）

這一層對齊商業基準的非雲端能力，但全部以 ledger 為真相；核心沒有內建外部 outbound，未注入 provider 時可離線運作，付費服務 side-by-side 仍是 `not_run`。

### 17.1 文件庫

文件不是獨立資料庫，而是 ledger 事件：

```text
document.ingest { doc_id, external_id, name, space, media_type, sha256, bytes,
                  chunks, version, rev, content: BlobRef }
document.delete { doc_id, name, space, rev, previous_event_id }
```

- `doc_id = doc_ + sha256(space + NUL + external_id)`：同一 external ID、不同 space 是不同文件。
- 內容一律存 `blobs/<sha256>.txt`（content-addressed）；事件只帶 blob ref 與 digest。讀取時 `resolveBlob()` 重驗 bytes 與 SHA-256，tamper 直接 fail-closed。
- `foldDocumentState()` 依每個 `doc_id` 的 `rev` 由小到大套用，跨 session 交錯時 delete 仍能繼承被刪版本的欄位；rev/version 分配會納入 tombstone 之前的完整歷史，因此 forget → re-ingest → restore 不會產生重複 rev。同一可見 `doc_id` 的 rev 重複直接報錯。
- `version` 在內容 SHA-256 改變或刪除後 revive 時 +1；active 文件相同 SHA-256 的重送回傳 `unchanged: true` 且不寫事件。`rev` 在每次成功的 ingest/delete 都 +1。
- delete 是另一筆事件，不覆寫歷史；再次 ingest 同一 ID 會 revive 並遞增 version/rev。
- 沒有開啟中的 session 時，ingest/delete 會建立 `tags: ["documents","library"]` 的 library session，批次完成後關閉；文件事件仍受 forget/restore、doctor、export 管轄。
- chunk 以 1200 字元、150 overlap 切分，優先落在換行／空白；`>= 5,000` chunks 會被拒絕（實際 5 MB 單檔上限通常先觸發）。
- 檢索是 chunk 級 BM25（k1=1.5、b=0.75），名稱 token 加成、完整片語加成、每文件最多 2 個 chunk；輸出帶 `event_id`、`session_id`、chunk 位移。
- 衍生索引 `.fons-mnemosyne/index/documents.json` 可重建；只有明確 `persist: true` 才寫入，預設查詢使用程序內或暫時索引。revision 包含 session meta tips、`events.jsonl` 的 size/mtime 與 tombstone 內容 hash；持久化索引在信任前會以 `getVerifiedSessionReadOnly()` 重驗所有 session 並重新比對 revision，索引另帶 `integrity` checksum，形狀或 checksum 不符就重建。`forget`/`restore` 改動 tombstone 會使 revision 失效，因此不會從舊索引復活已遺忘內容。
- 持久化索引只在 `persist: true` 且 recording 未停用時配置；disabled 模式會在建立 index 目錄前拒絕。實際回傳的 chunk 會再對 content-addressed blob 驗證位移與文字，blob tamper 直接 fail-closed。
- `delete`、`forget`、`restore` 會直接移除持久化索引檔，避免已刪或已遺忘的 chunk 文字留在衍生檔；下一次明確持久化查詢從 ledger 重建。CLI/HTTP/MCP 的唯讀文件搜尋使用 `persist: false`，不會因查詢建立持久化索引。
- 任一 session hash chain 壞掉就整體 fail-closed，不以未驗證資料回答。

### 17.2 商品規格儲藏庫（product catalog）

商品 catalog 是同一 ledger 內的獨立邏輯儲存庫，不與文件或 page 混合檢索：

```text
product.upsert { product_id, sku, name, space, category?, brand?, summary?, details?,
                 specs, aliases, tags, price?, status, version, rev,
                 previous_event_id?, change_note? }
product.archive { ...same snapshot..., status: "archived", archived_at,
                  archived_event_id, archived_reason?, rev }
```

- `product_id = prd_ + sha256(space + NUL + lowercase(sku)).slice(0, 20)`：同一 SKU、不同 space 是不同商品；SKU 是使用者可見的穩定鍵。
- 事件保存完整 snapshot 而非 diff；`foldProductState()` 依 `rev` 由小到大套用，`version` 只在內容 fingerprint 改變時 +1，未改變的 upsert 回 `unchanged: true` 且不寫事件。
- 合併語意：未提供的欄位保留原值，明確 `null` 清除選填欄位；`specs` 以 key 為單位合併，`null` 清除單一 spec。
- 商品事件是保留型別，只能經 `upsertProduct()`／`archiveProduct()` 寫入；一般 `/v1/records` 或 CLI `record` 無法偽造。
- 專用 `state/products.lock` 序列化 fold+append；事件仍分佈在一般 session ledger，`forget`/`restore` 以 tombstone 過濾後重新 fold，因此商品可見性與其他記憶一致。沒有開啟中的 session 時會建立並關閉 `tags: ["products","catalog"]` 的 catalog session。
- 檢索是欄位級 BM25（sku、name、aliases、tags、category、brand、summary、details、spec values），SKU/名稱/別名 exact match 加成；archive 預設不出現在 list/search，`includeArchived` 才納入。
- 自然語言判定 `detectProductChanges()` 是確定性規則：切句、以 SKU/名稱/別名比對既有商品、抽取價格（含幣別推斷）、規格變更（`X 改成 Y`、`key: value`）、新增商品與停產語句；輸出 classification、candidates、confidence、`should_store`、`requires_confirmation`。單句價格可歸屬到同文唯一提及的商品；同一文字的新商品候選會吸收無主體的價格／規格候選。偵測本身不寫入，`apply`／`--confirm` 才落帳。
- 任一 session hash chain 壞掉就整體 fail-closed；商品 fold 不做未驗證讀取。

### 17.3 Profile 與 provenance graph

- `buildProfile()` 組合 core memory（profile/project/active/rules）、最近 pages 的 decision/todo/question、recent files、文件統計與 session 統計；回傳 `sources`（core files、page IDs、document IDs），不生成無來源摘要。
- `buildGraph()` 建立 `session`→`file|decision|document` 的 provenance edges，只使用 visible events/pages/documents；已刪除文件與被 forget 的檔案事件不會出現。決策節點以文字 hash 去重，節點/邊有上限並回報 `truncated`。這是來源圖，不是 semantic graph。

### 17.4 問題觸發適配（adaptation）

- 模式固定為 `problem_triggered`：平常保持 idle，不做首次問卷、逐條掃描或偏好推測；只有明確問題、糾正或摩擦才建立候選。
- 候選與偏好都必須引用已記錄且可見的 `user.message`；assistant 輸出、推測或隱藏事件不能作為來源。每個來源事件最多一個 pending 候選，可見 pending 候選最多 8 個。
- `state/adaptation.json` 保存候選生命週期與偏好 provenance；`core/adaptation.md` 只渲染已確認的 kind/value。propose/dismiss 不重寫 core，confirm/update/delete 才更新；通用 core set/append 不能繞過確認。
- confirm 是明確邊界：CLI 必須有 `--confirm`，HTTP body 與 MCP schema 都必須是 `confirm: true`。未確認候選不會進入常態上下文。
- idle 的 `_No confirmed preferences._` 會從 context、hybrid working memory 與 system contract 中過濾；active 時只注入短偏好，不注入 reason、event ID 或時間戳。
- `forget`/`restore` 會重建 adaptation core；可見性同時尊重 manifest event ID 清單與 session/time-range 隱藏，來源被遺忘後不能重新提案或確認。restore 後同 kind 有多筆歷史偏好時，只投影最新一筆；刪除目前偏好不會讓舊偏好復活。
- 所有 mutation 都經過 recording-enabled 邊界與 adaptation lock；讀取沒有狀態檔時不 materialize 檔案或建立 session。損壞候選／偏好來源、pending-backed 偏好、range-only tombstone 的損壞 ledger 與 core 發佈失敗都 fail-closed。

### 17.5 HTTP API 與 dashboard

- `startHttpServer()` 只允許 loopback host，除非 `allowRemote`；token 至少 16 字元，比對使用 SHA-256 + `timingSafeEqual`。
- 路由見 README；查詢都走同一套 core/search/evidence/documents，回應不含 workspace 外的檔案內容。
- `/v1/records` 拒絕 `document.*`；一般事件 type 以 `[a-zA-Z0-9._-]{1,64}` 限制。
- UI 是唯讀 HTML：登入 token 走一次 query 換 HttpOnly cookie；所有動態文字 escaping，CSP `default-src 'none'; form-action 'self'`，沒有 inline script。
- 403/404 類錯誤由 domain error 映射：`Invalid …` 400、`not found` 404、未知錯誤 500 且不洩漏內部訊息。

### 17.6 與商業基準的邊界

商業基準公開資料顯示：自架 binary 免費但閉源、10,000 份文件上限、需一個 LLM key、遙測預設開啟；開源 repo 主要是 client/docs/visualization，不含引擎或自架 dashboard。本專案因此在「無上限、無 key、可稽核、可重建、本機 API/UI」上提供可重跑證據；session memory 另有 BM25/graph/evidence hybrid bundle、可選 runtime cosine rerank 與優先式壓縮，但沒有持久化向量索引、semantic knowledge graph、PDF/OCR 或雲端 connector，也不宣稱付費服務整體較差。`scripts/benchmark-documents.mjs` 以 10,001 份文件（高於 10k 上限）量測 ingest、index、recall@20 與延遲，結果寫入 `benchmarks/latest-documents.json`；查詢是 `record kwN` 唯一標記，recall@20 屬 ingest/index smoke test 的上限，不代表語意召回；牆鐘數字依機器而異，文件不固化易過時的實測數字，最新吞吐、延遲、RSS、package version 與 `dist/core` tree hash 均以該報告為準（此工作區非 git repo，`git_commit` 為 null）。
