# Fons-Mnemosyne's Roadmap

> 原則：先做可驗證的本地核心，再做可選的語意層。任何外部整合都必須能從 ledger 重建，不能成為新的真相來源。

## 目前狀態（v0.2）

已完成：

- [x] Append-only JSONL ledger，hash chain、seq、去重、跨程序鎖、UTF-8 byte-safe torn-write 修復、stale-meta 與 meta 寫入失敗恢復。
- [x] 系統 UTC 時間戳與事件 ID；Markdown 為衍生視圖。
- [x] Session lifecycle、external ID 映射、current session。
- [x] 自動記錄：訊息、推理、tool call/result/error、file diff、checkpoint、compaction。
- [x] 確定性分頁：turn、token、時間、主題轉移。
- [x] 規則式 key points：decision、TODO、error、file、command、question、fact。
- [x] BM25 page/event 檢索與 context bundle；page cache 以 ledger seq/hash revision 判斷 freshness。
- [x] Evidence-gated 檢索：唯讀 ledger/blob 驗證、bounded excerpt、current/historical conflict timeline、claim verification、final-file-state intent。
- [x] 完整 `session.md`、open-session `recovery/<session-id>.md` 與 aggregate recovery views；idle/dispose/startup 重建，close 依狀態清理或更新。
- [x] 中斷恢復：plugin/MCP 啟動、`startSession()` 與 external-ID resume 先重建 open sessions 的完整 Markdown。
- [x] 時間範圍 forget/restore：dry-run、impact report、tombstone，Markdown/recovery/export/stats/CLI 統一可見性並保留可還原 summary。
- [x] 陰影 Git snapshot、精確 as-of restore（含 rename 兩側與移除後新增檔案、失敗 rollback）、range undo、安全快照；沒有可回復的安全狀態、safety tree 不可讀或含 links 時拒絕動檔；預設排除 `READMe` 匯出檔、OpenCode 設定與 `.env*`。還原前拒絕含 symlink/junction 的 tree、拒絕目錄佔用 tracked file 路徑、以 NUL 分隔 diff 取得精確檔名（含前導空白）、`:(literal)` pathspec 避免 glob 擴張且拒絕空字串／非字串 path scope、`--no-renames` 處理 rename 兩側、只逐檔刪除不遞迴目錄；`YYYY-MM-DD` 視為本地當日結束，ISO 形狀的不可能日期／超範圍時間與 `from > to` 直接拒絕。還原直接使用 shadow Git blob bytes 與固定 cwd 子程序，不使用 `checkout`／`git apply`／`--3way`，不會碰真實 Git index；preflight 驗證 safety blob 一致性，失敗時以 safety blob 回滾 affected files。
- [x] `code.snapshot` ledger 事件與 `meta.git_head` 連結。
- [x] CLI、MCP stdio server（50 工具）與可嵌入 `createMcpServer(getConfig?)` factory；所有工具顯式標示 `readOnlyHint`、`destructiveHint`、`idempotentHint`、`openWorldHint`（本機工具 `openWorldHint` 固定 false），OpenCode V1 plugin/skill/installer 為可選薄 adapter，不依賴外部 OpenCode SDK。
- [x] `fons-mnemosyne doctor` 通用核心健康檢查；ledger 驗證走唯讀路徑，不修復 torn tail、不改寫 meta；OpenCode 安裝檢查需明確 `--opencode`。
- [x] 文件庫：`document.ingest`/`document.delete` ledger 事件、content-addressed blob、確定性 chunk、space、version/rev、delete/revive、未設 10k 上限、離線無 LLM/embedding key；衍生索引以 session tips + tombstones revision 重建，tamper/壞鏈 fail-closed；`document.*` 為保留型別，一般 record 不能偽造。
- [x] Profile bundle 與 provenance graph（session ↔ file/decision/document，尊重 forget/delete，附來源 event IDs）。
- [x] 本機平台：預設 loopback-only HTTP API（Bearer、timingSafeEqual、body limit、415/413/400/404 映射、結構化錯誤、session lifecycle、record dedupe）、token-gated 唯讀 dashboard（HttpOnly cookie、CSP、escaping）、型別化 TS client（`AbortSignal`、API status/code/body）、CLI `ingest`/`documents`/`profile`/`graph`/`serve`；非 loopback 綁定需 `--allow-remote`。
- [x] 通用封裝：core/type/client/server/mcp/plugin/opencode subpath exports、declaration exports、npm `files` allowlist 與 `prepack`；production-only packed-install 與跨 adapter 測試。
- [x] 問題觸發適配：idle 零 materialization／零空白注入，visible `user.message` provenance、每問題單一候選、明確 confirm、緊縮 core rendering、tombstone-aware forget/restore、CLI/HTTP/SDK/MCP 一致介面與跨程序鎖回歸。
- [x] 時間 × 工作類型檢索與段落壓縮：確定性中英雙語分類、page work_type metadata、hour/day/week/month catalog、search/context/memory/consolidate 的 work_type 過濾，以及可逆 segment compaction（來源 event IDs、token 前後、原文保留）。`compactSegmentOnTurn()` 支援 `work_type_switch` 與主動大小 `proactive_size`（預設 8000 tokens／40 events，於 `user.message` 前與 recorder idle 檢查；工作類型切換優先；`0` 停用單一門檻）；recorder、CLI `record`、HTTP `POST /v1/records` 共用同一 helper，CJK 段落會確定性縮減字元預算，摘要 token 未下降則不寫入，dedupe 重播不重複觸發；buildContext、hybrid memory、session.md、pages 與 catalog 均辨識兩種觸發。
- [x] 126 → 363 個自動化測試（新增 generic doctor、CLI 通用／結構錯誤、SDK error/cancel、HTTP session/dedupe/range、MCP in-memory factory、public exports、停用寫入邊界、損壞 page/snapshot schema 偵測、跨程序鎖初始化競爭、short-write／reaper 序列化、session metadata 驗證、孤立 recovery 清理、唯讀 CLI/HTTP/MCP 零快取副作用、通用 recorder、hybrid memory／consolidation、storage/recovery race、問題觸發適配生命週期、session/workspace time-range 可見性、managed-core 繞過、損壞狀態／來源 fail-closed、lock/rollback、同 kind forget/restore 替換、API 正規化、CLI/HTTP/MCP 啟動恢復與安裝契約、workspace forget race、state/manifest/core 發佈回滾、benchmark 程式碼身份與逐查詢證據、shadow-blob 還原／二進位 undo／真實 Git index 不變、linked/private path 與遞迴 credential redaction regressions、ledger 遺失歷史 fail-closed、terminal interrupted recovery view、原子還原與暫存檔清理、staged session 建立與未驗證 Markdown 拒絕回歸、工作類型分類／catalog／切換與主動段落壓縮回歸、CLI／HTTP 寫入路徑切換壓縮與 dedupe 重播、CJK 摘要非擴張、Skill/AGENTS 觸發與主動壓縮指引）。
- [x] CodeLedgerBench exact（28/32 selector prompts、22/22 answerable selector-assisted、TAU 4.24×）與 natural fixture（0 selector，但 24/32 session refs、22/32 event-role refs、TAU 2.46×）；fixture SHA-256 見報告、semantic hashes 在相同長度 workspace 路徑可重現、top-20 temporal clipping、rendered-citation/forget/rebuild/ablation 評估、supported-accuracy −0.05 non-inferiority gate（baseline 索引 `file.changed` 內容後 delta 0；舊 +0.05 gate 與 snippet artifact 已公開修正）；付費 side-by-side 仍為 `not_run`。
- [x] Fons-Mnemosyne's 品牌、`fons-mnemosyne` 套件／CLI、`FONS_MNEMOSYNE_*` 環境變數與 `.fons-mnemosyne/` 資料根；舊品牌識別已移除。
- [x] AGPL-3.0-only、OLITHM 版權宣告與商用／支援聯絡說明（https://olithm.com/）。
- [x] README、ARCHITECTURE、prompts。

## Phase 2 · 檢索與記憶品質

目標：讓「找得到」與「摘要得準」從關鍵詞層級提升到混合檢索，但不引入不可重建的黑盒。

- [x] `EmbeddingProvider` 介面（呼叫端實作 local / OpenAI-compatible / 自訂 HTTP），預設關閉；目前只做 async runtime cosine rerank，向量不持久化。
- [ ] `page.embedding` 與 `event.embedding` 欄位落地；索引檔可重建。
- [x] Hybrid score：BM25 + provenance graph + evidence，可加 cosine；無 provider 或 provider 失敗時自動退回本地 baseline。
- [x] 查詢改寫（保守 code aliases），保留原始 query 且不能 displace primary hits。
- [x] Page consolidation：確定性合併重複 key points、彙整 page/event sources，並回報 explicit update candidates；不寫回 ledger，尚未做相鄰低重要性 page 的實體合併。
- [ ] 層級摘要：session summary → project summary → core memory 建議，全部可追溯。
- [x] 決策/矛盾偵測：明確更新同時顯示新舊決策、時間與 historical/current 狀態。
- [x] Context 壓縮：六段 token 預算，以「決策、未完成工作、變更檔案、錯誤」為優先，而不是按時間硬切。
- [x] 檢索評估集：固定 synthetic fixture，量測 R@20、rendered evidence precision、TAU、forget leakage 與 rebuild fidelity。
- [x] Hybrid/consolidation acceptance gate：benchmark report 對每個 repository 驗證 hybrid bundle 的 1200-token 預算、六段結構、graph edge 端點、citation 存在於 ledger、整份 bundle forget 不洩漏，並用會拋錯的 synthetic provider 驗證本地 fallback；consolidation 驗證兩次輸出一致、`pages_scanned > 0`、ledger events/meta 位元組不變、`writes_ledger: false`、`rebuildable: true`。

驗收：

- 沒有 embedding 時，所有測試與 CLI 行為不變。
- 目前 embedding 只做 runtime rerank，不持久化向量；未來若加入索引，必須能從 ledger 全量重建，且刪除/還原仍以 tombstone 為準。
- 任何摘要都附來源 page/event IDs。
- Hybrid/consolidation 必須在 benchmark report 有 acceptance gate；provider 失敗時回退結果仍須通過本地正確性與 token budget 檢查。

VMA 後續優先：取得代表性真實 coding corpus 與獨立 judge；在授權環境跑付費商業基準 side-by-side；報告 paid cost、latency、證據精確度與 abstention，而非只比較功能。自然語言 synthetic fixture 已通過，但仍不能替代真實付費評測。

## Phase 3 · 程式碼歷史

- [ ] Snapshot 改為增量索引，避免大型 repo 每次 `git add -A` 過慢。
- [x] 二進位檔以 shadow Git blob 原樣還原，並加入 byte-level undo regression；大型檔仍需依 Git 與 event/blob 上限制定 retention 策略。
- [ ] 單檔/目錄層級的 as-of restore 與 undo（CLI 已有 `--paths`，補更多測試）。
- [ ] 衝突時的互動式提示：列出衝突檔、建議保留/還原，不自動猜。
- [x] 與 ledger 的 `file.edit` 對齊：snapshot 產生 `code.snapshot` 事件與 `meta.git_head`。
- [ ] 從 `file.edit` 事件直接跳到對應 snapshot/commit 的 UI 連結。
- [ ] Snapshot retention policy：保留最近 N 天/每次 checkpoint，可設定。

## Phase 4 · Zep / Graphiti adapter（可選）

定位：把 ledger 當成 episode 來源，將實體與 temporal edges 放進 Graphiti；查詢時用 graph 補足 BM25。

- [x] `TemporalGraphAdapter` provider-neutral 介面：`upsertEpisode`、`search`、`deleteRange`、`health`；尚未接入實際後端。
- [ ] Event → episode 映射：`event_id`、session、speaker、timestamp、payload text。
- [ ] Entity/edge 抽取：人物、專案、檔案、決策、時間關係；保留 `source_event_ids`。
- [ ] 時間範圍刪除：先 tombstone ledger，再通知 adapter 刪除對應 episode/edge；失敗時記錄待重試。
- [ ] 還原：以 ledger 為準重建 episode；graph 只是索引。
- [ ] 降級模式：adapter 不可用時，BM25 與 Markdown 仍完整可用。
- [ ] 設定：`FONS_MNEMOSYNE_GRAPH=zep|graphiti|off`，憑證只從環境變數讀取。

驗收：

- 關閉 adapter 時，功能與現在完全相同。
- 刪除/還原後，graph 查詢結果與 ledger 可見性一致。
- 不把 graph 產生的內容寫回 ledger 而不標記來源。

## Phase 5 · Letta adapter（可選）

定位：把 core memory 與 page 摘要映射到 Letta 的 memory blocks / archival memory，讓多 agent 共享長期狀態。

- [x] `MemoryBlockAdapter` provider-neutral 介面：`profile`、`project`、`active`、`rules` 的讀取與 archival search；實際雙向同步尚未實作。
- [ ] 雙向同步策略：ledger 為真相；Letta 變更需產生 `note`/`checkpoint` 事件才生效。
- [ ] Archival memory：page 摘要 + source IDs；避免把整份 transcript 直接塞入。
- [ ] 衝突處理：以 `updated_at` 與 event ID 為準，衝突時保留兩版並要求人工選擇。
- [ ] 多 agent：以 workspace + session 隔離，不共享未標記的 private memory。
- [ ] 健康檢查與同步日誌。

驗收：

- 沒有 Letta 時，core memory 仍可直接用 Markdown 編輯。
- 同步失敗不阻塞 coding session；錯誤進 log，下一次重試。
- 任何從 Letta 寫入的內容都有對應 ledger 事件。

## Phase 6 · 隱私、合規、硬刪除

- [ ] `forget --hard` 的真正 compaction：重寫受影響 session 的 ledger，保留刪除證明與新 hash chain。
- [ ] 加密 at rest（可選 passphrase / OS keychain）。
- [x] Secret redaction：記錄前偵測常見 token/private key 格式，替換為 `[REDACTED]`；含 quoted serialized key、space-separated CLI flag、private path 與 streamed patch  suppression。
- [ ] 可設定的欄位級排除（例如只記檔案路徑，不記 diff）。
- [ ] 審計報告：誰在什麼時間刪除了哪個範圍（只記 manifest，不記內容）。
- [ ] 匯出/匯入加密包。

## Phase 7 · 使用體驗

- [x] `fons-mnemosyne serve` 唯讀本地 dashboard：sessions、documents、跨記憶/文件搜尋；token-gated。
- [ ] `fons-mnemosyne tui` 或可互動的本地 timeline：瀏覽 session、page、決策、檔案變更。
- [ ] Dashboard 的 page/document 展開與 diff viewer。
- [ ] 多 workspace 切換與合併檢索。
- [x] OpenCode 之外的通用 core／CLI／HTTP／SDK／MCP factory 入口；自訂 recorder adapter 介面。
- [ ] 更完整的 `doctor --fix`：重建 pages、補 meta、清理殘留鎖。

## 非目標

- 不做 hosted SaaS、多人即時協作、跨裝置同步（至少 v1 不做）。
- 不把 Zep/Graphiti/Letta 當成必要依賴；它們是可選索引層。
- 不為了「語意」而犧牲可追溯性：每個 page/摘要都要能回到 event。
- 不自動把模型產生的推測寫成事實；需要明確 checkpoint 或 note。

## 優先順序建議

1. VMA 真實 corpus、獨立 judge 與授權付費 side-by-side（目前最大的證據缺口）。
2. Phase 2 的持久化向量索引、真實語意評測與跨頁實體 consolidation。
3. Phase 3 的 snapshot 效能與衝突處理。
4. Phase 6 的 DLP 強化、真正 compaction 與加密 at rest。
5. Phase 4/5 的 adapter（等核心穩定後再做）。
6. Phase 7 的 UI（最後）。
