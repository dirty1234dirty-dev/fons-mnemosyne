<p align="center">
  <img src="assets/hero.jpg" alt="Fons-Mnemosyne's — 事件溯源本地記憶" width="100%">
</p>

<p align="center">
  <a href="https://github.com/dirty1234dirty-dev/fons-mnemosyne"><img alt="GitHub" src="https://img.shields.io/badge/GitHub-fons--mnemosyne-0D1117?style=flat-square&logo=github&logoColor=white"></a>
  <a href="https://olithm.com/?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne"><img alt="OLITHM" src="https://img.shields.io/badge/OLITHM-olithm.com-C084FC?style=flat-square&logo=googlechrome&logoColor=white"></a>
  <img alt="AGPL-3.0-only" src="https://img.shields.io/badge/license-AGPL--3.0--only-22C55E?style=flat-square">
  <img alt="Node.js >= 22.5" src="https://img.shields.io/badge/node-%3E%3D22.5-339933?style=flat-square&logo=nodedotjs&logoColor=white">
  <img alt="317 個自動化測試" src="https://img.shields.io/badge/tests-317-4C9AFF?style=flat-square">
  <img alt="TypeScript strict" src="https://img.shields.io/badge/TypeScript-strict-3178C6?style=flat-square&logo=typescript&logoColor=white">
  <img alt="Local-first" src="https://img.shields.io/badge/local--first-offline%20core-14B8A6?style=flat-square">
</p>

<p align="center"><a href="README.md">English</a> · <b>繁體中文</b> · <a href="README.ru.md">Русский</a></p>

# Fons-Mnemosyne's · 事件溯源長期記憶

**給 coding agent 與一般應用程式使用的本地優先記憶平台。** 不可變、hash-chained 的事件帳本是唯一真相；Markdown、pages、recovery view、文件索引、profile 與 context bundle 全部是衍生視圖，都能重建。不需要資料庫、不需要雲端帳號、核心不需要 LLM key。

> Fons — 泉源。Mnemosyne — 記憶。一口在自己的機器上運作、可驗證的記憶之泉。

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

<p>
  <a href="https://olithm.com/?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne"><img alt="官網" src="https://img.shields.io/badge/%E5%AE%98%E7%B6%B2-olithm.com-4F9DFF?style=flat-square&logo=googlechrome&logoColor=white"></a>
  <a href="https://olithm.com/models?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne"><img alt="模型廣場" src="https://img.shields.io/badge/%E6%A8%A1%E5%9E%8B%E5%BB%A3%E5%A0%B4-%E5%8D%B3%E6%99%82%E5%83%B9%E6%A0%BC-2EA043?style=flat-square"></a>
  <a href="https://olithm.com/docs?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne"><img alt="API 文檔" src="https://img.shields.io/badge/API%20%E6%96%87%E6%AA%94-%E5%BF%AB%E9%80%9F%E9%96%8B%E5%A7%8B-0A84FF?style=flat-square"></a>
  <a href="https://github.com/dirty1234dirty-dev/OLAPIConnect"><img alt="Windows 客戶端" src="https://img.shields.io/badge/Windows%20%E5%AE%A2%E6%88%B6%E7%AB%AF-%E4%B8%80%E9%8D%B5%E9%85%8D%E7%BD%AE-0078D4?style=flat-square&logo=windows&logoColor=white"></a>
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

### 9. Profile 與 provenance

- `profile` 組合 core memory、最近決策、open loops、檔案與文件統計，附 page/document/event 來源。
- `graph` 只陳述來源關係：哪個 session 碰過哪個檔、產生哪個決策、ingest 哪份文件。
- forget/delete 的可見性一路貫穿。

### 10. 本機平台，不只是 library demo

- CLI：init、doctor、session、record、search、context、memory、evidence、page、documents、profile、graph、forget/restore、code history、adaptation、export、serve。
- Loopback-only HTTP API：Bearer、timing-safe 比較、body limit、結構化錯誤、session lifecycle、dedupe。
- Token-gated 唯讀 dashboard：HttpOnly cookie、CSP、HTML escaping。
- 型別化 TypeScript client：`AbortSignal` 與結構化 API error。
- MCP stdio server 36 個工具；`createMcpServer(getConfig?)` 可嵌入既有 Node 程序。
- Subpath exports：core、types、mcp、plugin、recorder、adapters、memory、opencode types、server、client。

### 11. 問題觸發適配

多數記憶系統不是一開始問卷，就是每則訊息都掃描。這一個平常保持 idle。

- 只有明確問題或糾正才觸發候選。
- 每個可見 `user.message` 最多一個候選。
- 候選必須引用已記錄的來源 event；使用者必須明確確認。
- 確認前不進入常態 context。
- 已確認偏好寫入緊湊、受管理的 `adaptation.md`，並遵守 forget/restore。

---

## 架構

<p align="center">
  <img src="assets/architecture.png" alt="四層記憶架構：不可變事件帳本、抽取、session memory、檢索與注入" width="100%">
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

---

## Token 與快取效率

目標不是「少給 context 所以知道得少」，而是**在 supported accuracy 不下降的前提下，用更少 token、更穩定的 prompt prefix 完成同一件事**。

### 已實作

| 機制 | 效果 |
| --- | --- |
| Idle 就是 idle | 不問卷、不逐訊息掃描、不產生候選、不寫 core。閒置 session 不注入 core memory 或 adaptation token；只保留固定記憶 contract 與一行 ledger/session 指標。 |
| Contract 只注入一次 | 記憶 contract 只追加在 system prompt 陣列尾端；host 原有 system prefix 不改寫。 |
| 穩定排序 | Core memory 永遠照 adaptation → active → project → profile 的順序渲染。穩定 prefix 天生對 prompt cache 友善。 |
| 硬預算 | Core memory 上限 1,200 估算 token，確定性裁切；hybrid bundle 預設 1,200（compaction 1,800）。 |
| Revision-keyed page cache | ledger sequence/hash 沒變就重用 page；只有 session tips 或 tombstones 變動才重建索引。 |
| 六段壓縮 | Working、episodic、archival、graph、evidence、recent transcript 各有上限；決策、open loop、錯誤與有 citation 的事實優先保留。 |
| 沒有隱藏模型呼叫 | 核心不需要 LLM/embedding key。只有呼叫端注入 provider 才跑 cosine rerank；失敗回退本地。 |
| 用證據取代大量 context | Exact fixture 實測：evidence 7,075 tokens，BM25-event 23,237 tokens（少約 70%），兩邊 supported accuracy 都是 1.00。Natural fixture：12,079 vs 23,298（少約 48%），同樣 1.00 vs 1.00。 |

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
| TAU / 1k tokens | **0.1413** | 0.0349 |
| Supported-accuracy proxy | **1.00** | 1.00 |
| R@20 | **1.00** | 1.00 |
| 渲染證據精確度 @20 | **1.00** | 0.410 |
| 矛盾揭露 | **1.00** | 0.00 |
| 拒答準確率 | **1.00** | 1.00 |
| Evidence tokens | **7,075** | 23,237 |
| TAU ratio | **4.05×** | 1.00× |
| p50 / p95 latency | **5.80 / 7.30 ms** | 10.55 / 12.09 ms |

32 題中有 28 題內嵌 gold dedupe selector，22 題 answerable 全部 selector-assisted。**4.05× 是 oracle-assisted 上限，不是自然語言結果。**

### CodeLedgerBench · natural fixture

| 指標 | Evidence bundle | 最強本地 baseline（BM25 events） |
| --- | ---: | ---: |
| TAU / 1k tokens | **0.0816** | 0.0346 |
| Supported-accuracy proxy | **1.00** | 1.00 |
| R@20 | **1.00** | 1.00 |
| 渲染證據精確度 @20 | **0.903** | 0.372 |
| 矛盾揭露 | **1.00** | 0.00 |
| Evidence tokens | **12,079** | 23,298 |
| TAU ratio | **2.36×** | 1.00× |

Natural fixture 是 **0/32 selector**，但仍有 24/32 提到 session、22/32 提到 event role，所以它是「無 selector」而非完全自由。兩種 fixture 的 supported-accuracy delta 都是 0，因此 acceptance 用 **−0.05 non-inferiority**，不是宣稱原始準確率領先。

### 文件規模 · 10,001 份

| 指標 | 結果 |
| --- | ---: |
| 文件數 | **10,001** |
| Ingest 吞吐 | 115 docs/s（86.7 秒） |
| 索引重建 | 2,196 docs/s（4.55 秒） |
| Recall@20 | 1.00（100 題 marker 查詢） |
| 查詢延遲 | median 21.75 ms · p95 25.59 ms · max 152.99 ms |
| RSS | 341 MB |
| LLM / embedding key | **不需要** |
| 網路 | **不需要** |
| 付費 side-by-side | **`not_run`** |

100 題文件查詢使用唯一 `record kwN` marker，屬於 ingest/index 基礎設施 smoke test，不是語意檢索品質主張。牆鐘數字依機器而異。

### 重跑

```bash
npm test
npm run bench
npm run bench:natural
npm run bench:docs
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

### MCP server

```ts
import { createMcpServer } from "fons-mnemosyne/mcp";

const server = createMcpServer(() => config);
await server.connect(yourTransport);
```

匯入模組不會啟動 transport 或結束 process。獨立 server 提供 36 個工具，涵蓋 status、doctor、session、record、checkpoint、search、context、evidence、hybrid memory、consolidation、pages、Markdown、core memory、forget/restore、recovery、code history、export、documents 與 adaptation。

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

---

## 本地能力對照（不含雲端）

本表只比較本地／自架能力。雲端限定功能（hosted connector、雲端 console、RBAC、PDF/OCR）不在範圍。付費 side-by-side 是 **`not_run`**。

| 能力 | 商業自架基準（公開資訊，2026-11） | 本專案 | 本地證據 |
| --- | --- | --- | --- |
| 引擎原始碼 | OSS repo 主要為 client/docs/visualization；自架引擎是閉源 binary | 全部 TypeScript 原始碼，隨 repo 建置 | `src/core/*`、`npm test` |
| 文件數上限 | 自架 10,000 份 | 未設 10,000 上限；以 10,001 份實測 | `npm run bench:docs` |
| LLM/embedding key | 至少需要一個 LLM key | 核心不需要；離線 BM25 + 確定性 chunk | `llm_key_required: false`、`network_required: false` |
| 文件 ingest | 引擎閉源；OSS 層不含 ingest | ledger 事件、content-addressed blob、space、version、delete/revive | `src/tests/documents.test.ts` |
| Namespace 隔離 | Namespaces | Spaces（1–64 字元，禁止控制字元與斜線） | 同上 |
| Profiles | 有 | `profile` CLI / `GET /v1/profile`，附來源 | `src/tests/profile.test.ts` |
| Temporal / 關聯 | 引擎內 temporal graph | Provenance graph + evidence 衝突時間線；不是語意 KG | `src/tests/graph.test.ts`、`memory.test.ts` |
| Context 壓縮 | 引擎內 | 六段 token 預算 + priority extraction + 確定性 consolidation | `src/tests/memory.test.ts` |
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
│   ├── tests/           # 317 個 node:test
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
npm test                 # 317 個測試（316 pass、1 個 Windows symlink EPERM skip）
npm run test:package     # pack 後在乾淨 consumer 安裝並驗證 CLI/API/MCP/SDK
npm run demo             # 暫存工作區跑完整流程；-- --keep 保留
npm run bench            # exact fixture
npm run bench:natural    # natural fixture
npm run bench:docs       # 10,001 份文件 ingest/search
node dist/cli.js doctor
```

測試使用獨立暫存 workspace，不會碰你的專案資料。

---

## 更多文件

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)：資料模型、事件流、檢索、刪除、恢復、外掛與 MCP。
- [`docs/ROADMAP.md`](docs/ROADMAP.md)：以證據為導向的 roadmap 與驗收條件。
- [`memory_architecture.html`](memory_architecture.html)：公開架構報告，含本地能力對照與 `not_run` 付費基準。
- [`prompts/`](prompts/)：system contract、checkpoint 與 compaction prompts。
- [`benchmarks/`](benchmarks/)：可重現報告與逐題證據。

---

## 授權與商用

Copyright **OLITHM**。授權為 **GNU AGPL-3.0-only**；條款見 [`LICENSE`](LICENSE) 與 [`NOTICE`](NOTICE)。

AGPL 允許商用。若需商用授權、支援或整合服務，請聯絡 [OLITHM](https://olithm.com/?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne)。散布修改版或提供修改版網路服務時，仍須遵守 AGPL 的原始碼提供義務。

---

## 更多 OLITHM 專案

<p align="center">
  <a href="https://olithm.com/?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne"><img src="https://img.shields.io/badge/OLITHM-olithm.com-C084FC?style=for-the-badge&logo=googlechrome&logoColor=white" alt="OLITHM 官方網站"></a>
  <a href="https://github.com/dirty1234dirty-dev?tab=repositories"><img src="https://img.shields.io/badge/GitHub-%E6%9B%B4%E5%A4%9A%E5%B0%88%E6%A1%88-0D1117?style=for-the-badge&logo=github&logoColor=white" alt="更多專案"></a>
</p>

若你需要 LLM API 中轉、Windows 客戶端、自動化或客製 agent 工具，歡迎從 [olithm.com](https://olithm.com/?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne) 開始。

---

**付費商業基準：`not_run`。** 以上效能數字全部是本機、合成、可重現的本機結果，不構成對任何付費服務的超越宣稱。
