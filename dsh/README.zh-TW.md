# dsh-fons-mnemosyne

為 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（`dsh`）打造的法恩斯記憶（Fons-Mnemosyne's）事件溯源專案記憶，以 dsh bundle 形式封裝。它掛載 Fons-Mnemosyne 的 MCP 伺服器，並安裝工作階段指引，告訴模型如何使用。

[English](README.md) | 繁體中文

- **本地優先。** 帳本位於 `<workspace>/.fons-mnemosyne`，資料不離開本機。
- **事件溯源。** 僅追加的 JSONL 帳本，產生 Markdown 視圖、檢查點與影子 Git 程式碼快照。
- **僅 MCP 整合。** dsh 取得記憶工具與 AGENTS 指引；dsh 不會自動錄製回合、推理、工具呼叫或差異，由模型主動記錄。

## 需求

| 元件 | 版本 |
|---|---|
| DeepSeek Harness（`dsh`） | `>=0.2.0 <0.4.0`（開發者預覽） |
| Node.js | `>=22` |
| `fons-mnemosyne` | 最新版（`0.6.0` 起提供 `fons-mnemosyne-mcp` 執行檔） |

## 安裝

```bash
# 1. 記憶引擎與其 MCP 執行檔
npm install --global fons-mnemosyne@latest

# 2. 將 bundle 加入 dsh profile
dsh plugin --profile default add dsh-fons-mnemosyne

# 3. 在專案的 AGENTS.md 寫入工作階段指引
npx dsh-fons-mnemosyne /path/to/your/project
```

重新啟動 `dsh`，請它呼叫 `mcp__fons_mnemosyne__fons_mnemosyne_status`。請從專案目錄啟動 `dsh`：patch 以 `process.cwd()` 綁定工作區。伺服器會在首次工具探索時啟動；工具名稱形如 `mcp__fons_mnemosyne__<tool>`。

`dsh-fons-mnemosyne <workspace>` 只改寫 `AGENTS.md` 中標記區塊（`<!-- fons-mnemosyne:begin -->` … `<!-- fons-mnemosyne:end -->`），其餘內容不動；若 `fons-mnemosyne-mcp` 不在 `PATH` 上會提示。

## Bundle 註冊的內容

一列 `@deepseek-ai/dsh-mcp-client`（`id: memory-fons-mnemosyne`），在工作區啟動 stdio 伺服器。由於 dsh 會從環境中剝除 `DSH_*` 與疑似憑證的變數，bundle 明確傳入工作區路徑：

```yaml
- insert:
    - id: memory-fons-mnemosyne
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: fons_mnemosyne
        transport: stdio
        command: fons-mnemosyne-mcp
        cwd: !!js process.cwd()
        env:
          FONS_MNEMOSYNE_WORKSPACE: !!js process.cwd()
        toolCallTimeoutMs: 120000
```

主要工具：`status`、`recover`、`context`、`search`、`checkpoint`、`record`、`memory`、`memories`、`catalog`、`forget`、`restore`、`code_history`、`code_restore`、`session_close`、`session_markdown`，以及文件與產品記憶工具。全部 50 多個工具都帶 MCP 註解，核准提示與唯讀提示可正常運作。

## 手動安裝（不使用 bundle）

```bash
npx dsh-fons-mnemosyne --print-patch
```

把印出的 `insert` 列合併到 `$DSH_HOME/profiles/<profile>/cordis.patch.yml`（或 `$DSH_HOME/cordis.patch.yml`）。保留既有列與 id；同 id 的 patch 會整列取代設定。

### `fons-mnemosyne-mcp` 不在 `PATH` 時

將 `command`/`args` 改成以下之一：

```yaml
        command: npx
        args: ['-y', '-p', 'fons-mnemosyne@latest', 'fons-mnemosyne-mcp']
```

```yaml
        command: node
        args: ['/absolute/path/to/fons-mnemosyne/dist/mcp.js']
```

## 錄製模型

| 宿主 | 訊息／工具／差異 |
|---|---|
| OpenCode | 由外掛自動錄製 |
| dsh（本 bundle） | **不會**自動錄製；使用 `checkpoint` / `record` |

建議節奏：開始時 `status` → `recover { latest: true }`（若續接舊工作）→ `context`；在決策與編輯集後 `checkpoint`；使用者結束工作階段時 `session_close`。時間戳與事件 ID 由帳本寫入，模型不得自行編造。

## 資料與隱私

- 帳本：`<workspace>/.fons-mnemosyne`（可用 `FONS_MNEMOSYNE_HOME` 覆寫）。
- 無網路呼叫、無遙測、無外部索引。
- 時間範圍刪除在 `apply: true` 前皆為試運行；刪除會留下墓碑，可用 manifest id 還原。

## 移除

```bash
dsh plugin --profile default remove dsh-fons-mnemosyne
```

不再需要指引時，可刪除 `AGENTS.md` 中的標記區塊。帳本目錄由你自行保留或刪除。

## 授權

AGPL-3.0-only。Fons-Mnemosyne's 為 OLITHM 的一部分。

儲存庫：<https://github.com/dirty1234dirty-dev/fons-mnemosyne> · 核心套件：<https://www.npmjs.com/package/fons-mnemosyne>
