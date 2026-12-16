<p align="center">
  <img src="assets/hero.jpg" alt="Fons-Mnemosyne's — 事件溯源本地记忆" width="100%">
</p>

<p align="center">
  <a href="https://github.com/dirty1234dirty-dev/fons-mnemosyne"><img alt="GitHub — fons-mnemosyne" src="assets/badges/github.svg" width="156" height="20"></a>
  <a href="https://olithm.com/?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne"><img alt="OLITHM — olithm.com" src="assets/badges/olithm.svg" width="129" height="20"></a>
  <a href="https://www.olithm.com/me"><img alt="Sponsor OLITHM" src="https://img.shields.io/badge/sponsor-OLITHM-8B5CF6?style=flat-square"></a>
  <img alt="授权 — AGPL-3.0-only" src="assets/badges/license.svg" width="156" height="20">
  <img alt="Node.js — &gt;= 22.5" src="assets/badges/node.svg" width="101" height="20">
  <img alt="测试 — 363 个测试" src="assets/badges/tests.svg" width="129" height="20">
  <img alt="TypeScript — strict" src="assets/badges/typescript.svg" width="129" height="20">
  <img alt="Local-first — offline core" src="assets/badges/local-first.svg" width="177" height="20">
</p>

<p align="center"><sub>AGPL-3.0-only · Node.js ≥ 22.5 · 363 个自动化测试 · TypeScript strict · local-first 脱机内核</sub></p>

<p align="center"><a href="README.md">English</a> · <a href="README.zh-TW.md">繁體中文</a> · <b>简体中文</b> · <a href="README.ru.md">Русский</a></p>

# Fons-Mnemosyne's · AI Agent 记忆与事件溯源长期记忆

**给 coding agent 与一般应用程序使用的本地优先 AI agent 记忆平台。** 以不可变、hash-chained 事件帐本承载事件溯源的 LLM 长期记忆，帐本是唯一真相；Markdown、pages、recovery view、文档索引、profile 与 context bundle 全部是衍生视图，都能重建。不需要数据库、不需要云端帐号、内核不需要 LLM key。

**为时间与工作类型检索而设计。** 每个 page 与事件都带有确定性中英双语工作类型标签（`coding`、`debugging`、`planning`、`research`、`writing`、`product`、`operations`、`data`，并以 `general` 作为后备），因此「上周改了哪些代码？」、「这个月有哪些商品决策？」不需要矢量数据库就能回答。当对话切换到不同类型的工作，前一段会在 context 中以确定性、可逆的摘要取代——token 用量保持可控，原始逐字稿仍完整留在 ledger。

> **实测节省（2026-12-13）：** 以 context 检索替代重读完整历史，在真实 61 KB 工作区 session 上**节省 89.2% token**（15,333 → 1,659），在 96 事件 natural 夹具上**节省 96.4%**（每查询 377 token）；recall@20 1.00 · precision@20 0.90 · 精度不变。[方法与原始数据](docs/TOKEN-SAVINGS.md)。

> **0.6.3 新增** — [发行说明](https://github.com/dirty1234dirty-dev/fons-mnemosyne/releases/tag/v0.6.3) · [变更记录](CHANGELOG.md)
>
> - **主动段落压缩：** 当活动段落达到 8,000 token 或 40 个事件，会在下一次 `user.message` 前与 recorder idle 时写入同类型的 `proactive_size` 压缩（设为 `0` 可停用单个阈值），且仅次于工作类型切换；context、混合记忆、`session.md`、page 与 catalog 都会呈现可逆摘要链。
> - **精准优先检索：** 英文词形规范化、边界安全 token 集合、查询词覆盖门槛，以及复合标识符精确匹配，消除子串误命中；没有可索引词汇的查询不再返回任何命中。
> - **更明确的触发指引：** skill、AGENTS 区块、MCP 工具描述与内置提示词说明续接／恢复／既有工作文件的召回时机、中英关键词、小预算，以及主动 checkpoint／压缩规则。
> - **承袭 0.6.2 / 0.6.0 / 0.5.0：** pull-only 相关性记忆、DSML 清除、可执行 `fons-mnemosyne-mcp` bin、六类 directed memory 与覆盖率感知检索、时间 × 工作类型目录、可逆切换压缩。

> Fons — 泉源。Mnemosyne — 记忆。一口在自己的机器上运作、可验证的记忆之泉。

---

<details>
<summary><b>目录</b></summary>

- [一眼看懂](#一眼看懂)
- [这是什么](#这是什么)
- [为什么需要它](#为什么需要它)
- [功能总览](#功能总览)
- [架构](#架构)
- [Token 与缓存效率](#token-与缓存效率)
- [实测结果](#实测结果)
- [快速开始](#快速开始)
- [CLI 导览](#cli-导览)
- [数据目录](#数据目录)
- [安全与隐私](#安全与隐私)
- [本地能力对照（不含云端）](#本地能力对照不含云端)
- [Roadmap](#roadmap)
- [目录结构](#目录结构)
- [开发](#开发)
- [常见问题](#常见问题)
- [搜索关键字](#搜索关键字)
- [更多文档](#更多文档)
- [贡献者](#贡献者)
- [社群](#社群)
- [致谢](#致谢)
- [授权与商用](#授权与商用)

</details>

## 一眼看懂

| 项目 | 内容 |
| --- | --- |
| 套件 | `fons-mnemosyne` 0.6.3，ESM，TypeScript strict |
| 授权 | AGPL-3.0-only（商用授权请洽 [olithm.com](https://olithm.com/?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne)） |
| 运行环境 | Node.js ≥ 22.5；不需要数据库、云端帐号、模型或 embedding key |
| 唯一真相 | 只追加、hash-chained 的 JSONL 帐本，加上 content-addressed blob 保存 |
| 衍生视图 | `session.md`、recovery Markdown、pages、summary、文档索引、context bundle |
| 主打能力 | 六类别 directed memories 与 supersede／archive；时间 × 工作类型 catalog；可逆切换压缩；证据把关的混合检索；时间范围 forget/restore；shadow Git 代码历史 |
| 验证状态 | 363 个自动化测试 · 362 通过 · 1 个平台略过（Windows symlink）· 0 失败 |
| 基准测试 | CodeLedgerBench exact / natural · 10,001 份文档 ingest · 43 条 directed-memory 夹具 · 付费对照 `not_run` |
| 实测 token 节省 | 真实 session 89.2% · natural 夹具 96.4%（recall@20 1.00、precision@20 0.90、精度不变） |
| 接口 | CLI、本地 HTTP API 与 dashboard、TypeScript SDK、MCP server、OpenCode recorder |
| 状态 | v0.6.3 本地优先预览版；设计上为单用户 |

---

## OlithmRouter · 一个 API 接通所有模型

<div align="center">
  <a href="https://olithm.com/?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="assets/router-banner-dark.png">
      <img src="assets/router-banner-light.png" alt="OlithmRouter — 统一 LLM API 中转站：一个 Key 接入 GPT、Claude、Gemini" width="100%">
    </picture>
  </a>
</div>

本项目由 **OLITHM** 制作与维护。Agent 要稳定跑起来，还需要一个可靠的模型入口。[**OlithmRouter**](https://olithm.com/?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne) 是 OLITHM 自营的 **统一 LLM API 中转站**：**一个 API Key、一个 Base URL**，同一个域名原生支持 **OpenAI、Anthropic、Gemini** 三种协议，接入 GPT、Claude、Gemini、Grok、DeepSeek、GLM、Kimi 等模型。Codex、Claude Code、Gemini CLI、OpenCode 只改一行 Base URL 即可使用；稳定分组、按量计费、逐条可查。

<p align="center">
  <a href="https://olithm.com/?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne"><b>官方网站</b></a> ·
  <a href="https://olithm.com/models?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne">模型广场与即时价格</a> ·
  <a href="https://olithm.com/docs?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne">API 文档</a> ·
  <a href="https://github.com/dirty1234dirty-dev/OLAPIConnect">Windows 客户端</a>
</p>

---

## 这是什么

多数「agent memory」把摘要、矢量索引或托管数据库放在关键路径上。摘要一旦失真、索引一旦过期、服务一旦不可用，记忆就会悄悄变成小说。

Fons-Mnemosyne's 反过来做：

1. **每个事件都追加到 hash-chained JSONL 帐本。** 序号、时间戳、event ID 与 hash 全部由系统产生，模型只能提供内容。
2. **其他一切都是视图。** `session.md`、recovery、pages、summary、文档索引与 context bundle 都从已验证的 ledger 事件衍生，任何时候都能重建。
3. **回答必须有证据。** Evidence bundle 先验证 hash chain、metadata tip 与 blob hash，再输出有 citation 的 bounded excerpt。链坏掉就跳过并回报，不会「修」成更好听的故事。
4. **删除缺省可逆。** 时间范围 forget 先出影响报告，再写 tombstone、重建全部衍生视图，之后可以 restore。
5. **内核完全脱机。** 没有遥测、没有云端同步、没有隐藏 outbound。可选的语意 rerank 由调用端注入，失败时确定性回退。

### 不是什么

- 不是 hosted SaaS、不是多租户服务器、不是跨设备同步产品。
- 不是语意知识图谱：provenance graph 只陈述哪个 session 碰过哪个文件、决策或文档。
- 不是文档 AI 管线：只处理 UTF-8 文本，没有 PDF/OCR、图片、音频或云端 connector。
- 不宣称超越付费服务。付费 side-by-side 仍是 **`not_run`**；以下每个数字都是本机、可重现的。

### 适合谁

- 想要 coding-agent 记忆能跨重启存活，但不想把完整对话交给托管服务的开发者。
- 需要「agent 改了什么」的可验证纪录，而不只是听起来合理的摘要的团队。
- 想用同一套记忆内核，架在自己 CLI、HTTP 服务、SDK 或 MCP client 后面的工具开发者。
- 需要可重现、脱机、固定 ledger 格式之基准测试的研究者。

如果你需要多租户隔离、跨设备同步、PDF/OCR 管线或托管服务，这个 repo 刻意不是那样的产品。

---

## 为什么需要它

Coding agent 有一种特定失忆：它可以写出两千行正确的程序，却忘记 40 分钟前才做过的架构决策。聊天纪录不是记忆，摘要会漂移，所谓「恢复」常常只是听起来合理的脑补。

设计不变量故意订得很硬：

| 不变量 | 后果 |
| --- | --- |
| 帐本是唯一真相 | 任何衍生档都不能变成第二个真相来源。 |
| 时间与 ID 由系统产生 | 模型不能回填时间或伪造事件。 |
| 先验证再渲染 | 坏链 fail closed；不会从未验证事件重写 Markdown。 |
| 先证据再回答 | claim 要带 event ID；没有来源的主张会被拒绝或标记。 |
| 删除附收据 | forget 先 dry-run，再写 tombstone；可还原。 |
| 索引可重建 | pages、文档索引与 graph 都可以丢掉重算。 |
| 内核脱机 | 内核不需要 key、不需要网络、不需要厂商帐号。 |

---

## 功能总览

### 1. 可验证事件帐本

- 每个 session 一个 append-only JSONL，包含 `seq`、`prev_hash`、`hash`。
- 系统产生 UTC 时间戳与 event ID；支持 dedupe key。
- 跨进程锁、hard-link reaper guard、torn-write 尾端修复、stale metadata 恢复。
- Session 创建采 staging 目录：初始 `session.start` 与 metadata 都耐久后才原子发布；失败不留半成品。
- 大型 payload 超过门槛会转 content-addressed blob。
- `doctor` 走唯读路径检查通用内核，不修历史。

<p align="center">
  <img src="assets/concept-ledger.jpg" alt="Append-only ledger：玻璃事件方块由一道连续光链串起" width="100%">
</p>

### 2. 框架中立记录

- 同一个 recorder 接受 user message、assistant output、reasoning、tool call/result/error、file add/modify/delete、command、TODO、checkpoint、compaction 与 session error。
- OpenCode 只是可选薄 adapter，不是依赖；内核、CLI、HTTP、SDK 与 MCP 都能单独运作。
- 敏感内容进 ledger 前先 redaction：常见 token 格式、`Authorization`/`Bearer`、API key、password 指派、URL credentials、PEM private key、workspace symlink，以及 `.env*`、`opencode.json*`、无扩展名 `READMe` 等 private path。
- private tool call 在 call、result、error 三种事件中一致抑制，进程重启后仍成立。

### 3. 完整 Markdown 与中断恢复

- 每个 session 产生 `session.md` 时间轴，包含决策、open loops、文件变更、code snapshot、checkpoint 与 event anchor。
- idle、close、dispose、下次启动都会重建 `recovery/<session-id>.md` 与 `recovery/latest.md`。
- 启动时先验证 ledger 再重写 Markdown；验证失败就保留原档并回报，不覆盖。
- 内核 CLI／HTTP／MCP 会在接下新工作前恢复中断 session；可选 OpenCode adapter 失败时回报并重试，不阻断 host。

### 4. 确定性分页与重点抽取

- 依 turn、token 预算、主题转移与时间间隔分页。
- 规则抽取 decision、TODO、file、command、error、question、fact。
- Page cache 以 ledger sequence/hash revision 判断 freshness；没变的 page 直接重用。
- Consolidation 合并重复重点并回报 explicit update candidate，不写回 ledger。

### 5. 混合检索与证据闸门

- Page、event、document BM25。
- Provenance graph 展开：session ↔ file / decision / document。
- Evidence bundle 提供 current/historical 冲突时间线、被取代的旧决策、bounded excerpt 与 claim-level citation。
- 可选 provider-neutral cosine rerank 只在 runtime 运行；矢量不落地，provider 失败时回退本地 baseline。
- 六段 context 预算：working、episodic、archival、graph、evidence、recent transcript。

### 6. 时间范围遗忘与还原

```bash
fons-mnemosyne forget --from 2026-11-20 --to 2026-11-24        # dry-run 影响报告
fons-mnemosyne forget --from 2026-11-20 --to 2026-11-24 --apply # 写 tombstone + 重建
fons-mnemosyne restore --latest
```

- 涵盖 session、event、page、文件、code snapshot、core memory、adaptation state、Markdown、recovery、export 与统计。
- 影响快照之后才并行 append 的事件，仍会被同一张 tombstone 隐藏。
- restore 移除 tombstone 并重建全部视图。
- `--hard` 目前只记录意图，不会物理改写帐本。这是刻意的：在独立 compaction 设计被验证前，保留 hash chain 与可恢复性。

<p align="center">
  <img src="assets/concept-forget-restore.jpg" alt="时间范围遗忘与还原：时间在线的一段记忆被封存在琥珀玻璃中" width="100%">
</p>

### 7. 阴影 Git 代码历史

- 独立 shadow repository 追踪工作区文件内容，不碰真实 Git index。
- `as-of` 还原处理添加、修改、删除与 rename 两侧。
- `undo` 以 shadow blob bytes 还原区间，支持二进位档。
- 动档前先做 safety snapshot；任一文件失败，受影响文件由 safety blob 回滚。
- 拒绝 symlink/junction、路径穿越、目录占用文件路径、空路径与不可能日期。
- 不使用 `git checkout`、`git apply` 或 `--3way`，真实 repository index 不会被改写。

### 8. 文档库

- `document.ingest`、`document.delete` 都是 ledger 事件。
- Content-addressed blob、确定性 chunk、space、version、delete/revive。
- 索引由 session tips + tombstones 重建；tamper 或坏链 fail closed。
- 没有 10,000 份文档上限；不需要 LLM/embedding key；完全脱机。
- 只处理文本：md、txt、json、csv 与常见代码扩展名。

### 9. 商品规格储藏库（客服机器人）

- 同一 ledger 内的独立逻辑储藏库，不与文档或 page 混用：SKU、名称、分类、品牌、价格、规格 key/value、别名、标签、摘要与详情。
- `product.upsert`、`product.archive` 事件；`prd_` ID 由 space + SKU 稳定产生；支持 space、version/rev 与 archive 软删除。
- 自然语言判定完全在本地规则执行（无 LLM/embedding key）：SKU/名称/别名比对、价格与币别推断、规格变更、新增商品与停产语句，附信心与 confirm 标记。
- 判定默认唯读。要写入必须用 CLI `product apply`、`POST /v1/products/detect` 的 `apply: true`，或 MCP `product_apply` 的 `confirm: true`。
- 字段级 BM25 搜索与 SKU/名称 exact 加成；被 forget 的商品事件和其他记忆一样从 list/search 消失。

### 10. Profile 与 provenance

- `profile` 组合 core memory、最近决策、open loops、文件与文档统计，附 page/document/event 来源。
- `graph` 只陈述来源关系：哪个 session 碰过哪个档、产生哪个决策、ingest 哪份文档。
- forget/delete 的可见性一路贯穿。

### 11. 本机平台，不只是 library demo

- 跨会话文件改动账本：按 session、path、message、tool call 或关键词列出、查看并追踪每次已记录的改动，含 before/after、unified diff、hunk 行号、superseded 状态与磁盘漂移。
- CLI：init、doctor、session、record、search、context、memory、evidence、page、documents、products、profile、graph、forget/restore、code history、adaptation、export、serve。
- Loopback-only HTTP API：Bearer、timing-safe 比较、body limit、结构化错误、session lifecycle、dedupe。
- Token-gated 唯读 dashboard：HttpOnly cookie、CSP、HTML escaping。
- 类型化 TypeScript client：`AbortSignal` 与结构化 API error。
- MCP stdio server 50 个工具；`createMcpServer(getConfig?)` 可嵌入既有 Node 进程。
- Subpath exports：core、types、mcp、plugin、recorder、adapters、memory、opencode types、server、client。

### 12. 问题触发适配

多数记忆系统不是一开始问卷，就是每则消息都扫描。这一个平常保持 idle。

- 只有明确问题或纠正才触发候选。
- 每个可见 `user.message` 最多一个候选。
- 候选必须引用已记录的来源 event；用户必须明确确认。
- 确认前不进入常态 context。
- 已确认偏好写入紧凑、受管理的 `adaptation.md`，并遵守 forget/restore。

### 13. 时间 × 工作类型 catalog 与段落压缩

<p align="center">
  <img src="assets/work-type-catalog.svg" alt="工作类型流程：分类每条用户消息，只在 token 真的变少时写入可逆切换压缩，再把已验证 page 按时间与工作类型分桶；context 使用摘要加上切换后事件" width="100%">
</p>

- 每一页与事件都会由确定性双语分类器标上工作类型（`coding`、`debugging`、`planning`、`research`、`writing`、`product`、`operations`、`data`、`general`）：加权关键词加上 code fence、源文件路径、stack trace 与 build/infra 命令等结构信号。不需要 LLM 或 embedding key。
- `catalog` 把可见 page 分到 hour/day/week/month 桶，可按时间范围、session、工作类型与关键词过滤；同一组 `work_type` 也可用于 CLI、HTTP API、SDK 与 MCP 的 `search`、`context`、hybrid `memory` 与 `consolidate`。
- 段落压缩有两种触发条件。当用户开始不同类型的工作，所有 `user.message` 写入路径（recorder、CLI `record`、HTTP `POST /v1/records`）都会在新消息前写入可逆的 `work_type_switch` compaction；当当前片段达到主动预算（默认 8,000 tokens 或 40 events，于 `user.message` 前与 recorder idle 检查），则写入同类型的 `proactive_size` compaction，让长时间单一主题对话也保持有界。两者都对前一段对话做确定性 extractive 摘要（requests、decisions、TODOs、files、commands、errors、tokens 前后），并附来源 event IDs。之后的 context 与 hybrid memory 只带摘要加上后续事件，不再重播旧逐字稿。
- 摘要保证比被取代的段落使用更少 token（CJK 文字会确定性缩减字符预算）；若无法缩小就不写入，dedupe 重播也不会重复触发；两种条件同时成立时，工作类型切换优先。
- 原文永不删除。摘要是指针：每个细节都能通过 event ID 回到 hash-chained ledger。可用 `FONS_MNEMOSYNE_SEGMENT_PROACTIVE_TOKENS`、`FONS_MNEMOSYNE_SEGMENT_PROACTIVE_EVENTS` 调整（设 `0` 停用单一门槛）；设 `FONS_MNEMOSYNE_SEGMENT_COMPACTION=0` 停用全部。
- 方向参考 [Headroom](https://github.com/headroomlabs-ai/headroom) 的本地可逆压缩；未复制其代码，另加入工作类型分段与逐事件锚点。

### 14. Directed memories 与 agent memory contract

- `memory.upsert` / `memory.archive` 是一等账本事件，具有稳定的 `mem_` ID、六种类别（`preference`、`project`、`rules`、`lesson`、`decision`、`skill`）、tags、source、revision 与 soft archive。
- 修正沿用同一个 ID；矛盾时传入 `supersedes`，旧记录仍可审计并标记为 `superseded`，不会被静默覆盖。
- 内容指纹让重试具备幂等性；每条记录都带有创建它的 event ID。
- 可通过 CLI `memories`、HTTP `/v1/memories`、SDK 与四个 MCP 工具操作，另有 MCP prompt 说明何时 capture、recall、revise、supersede 与 archive。
- Context 注入只在存在符合查询的 active memory 时加入受预算限制的 `## Directed memories` 区段，因此空 workspace 的 token 占用完全不变。
- 方向参考公开 agent system prompts 中的 create/update/delete 与 contradiction 模式（[x1xhlol/system-prompts-and-models-of-ai-tools](https://github.com/x1xhlol/system-prompts-and-models-of-ai-tools)）；未复制任何 prompt 文字或代码。

<p align="center">
  <img src="assets/agent-memory-loop.svg" alt="Directed memory 循环：capture 进入账本、按 revision 折叠、受预算注入、以 ID 修正、supersede 矛盾、附理由 archive" width="100%">
</p>

---

## 架构

<p align="center">
  <img src="assets/architecture.svg" alt="四层记忆架构：不可变事件账本、含工作类型目录的确定性抽取、含可逆压缩的 session memory、检索与注入" width="100%">
</p>

```text
Layer 3  检索与注入     BM25 + provenance + evidence + 可选 cosine
Layer 2  Session 记忆   core memory · pages · adaptation · compression
Layer 1  记忆抽取       确定性分页、重点、partitioning
Layer 0  不可变事件帐本 hash-chained JSONL · shadow Git · transcript
```

唯一重要的基础规则：

> 每个衍生视图都能从已验证的 Layer 0 事件重建。Markdown、pages、索引、recovery 与 context bundle 永远不是唯一副本。

<p align="center">
  <img src="assets/crash-recovery.png" alt="中断恢复：系统耐久性 vs 模型重建" width="100%">
</p>

本节描述程序实际运行的行为；每一项都能对应到 `src/core/` 的模块，不依赖任何托管组件。

### 数据流

```mermaid
flowchart LR
  H["Agent host<br/>OpenCode · CLI · HTTP · SDK · MCP"] -->|"append(event)"| L0["Layer 0<br/>hash-chained JSONL"]
  L0 --> V{"验证<br/>hash chain · meta tip · blobs"}
  V -->|"通过"| X["已验证事件流"]
  V -->|"失败"| S["跳过该 session<br/>并回报"]
  X --> T["Layer 1<br/>turns → pages → 重点"]
  T --> M["Layer 2<br/>core memory · compaction · adaptation"]
  X --> G["Provenance graph"]
  X --> E["Evidence claims · conflicts"]
  T --> R["Layer 3<br/>BM25 + graph + evidence + cosine"]
  G --> R
  E --> R
  R --> B["六段式 bundle<br/>token 上限 · citations"]
  B --> H
  X --> D["衍生视图<br/>session.md · recovery · indexes"]
```

| 产物 | 由什么产生 | 何时重建 |
| --- | --- | --- |
| `session.md` | 单一 session 的已验证事件 | 每轮结束、checkpoint、明确 rebuild、recovery |
| Recovery Markdown | 中断 session 的已验证事件 | 下次启动、任何新 session 工作之前 |
| Pages | 事件分组成的 turns | session tip 改变、tombstone 改变、checkpoint |
| 搜索索引 | Pages、events、documents | revision 不符、损坏、`rebuild` |
| 文档索引 | `document.ingest` / `document.delete` 事件 | 文档 revision 改变、forget |
| Context bundle | Pages、graph、evidence、transcript | 每次检索即时产生；永不持久化成真相 |

### Layer 0 — 不可变帐本

每次状态变更都是一个固定 envelope 的事件：

| 字段 | 类型 | 意义 |
| --- | --- | --- |
| `schema` | `1` | Envelope schema 版本 |
| `event_id` | string | `evt_` + base36 时间 + 12 个随机 hex，在 append 时产生 |
| `session_id` | string | 所属 session；出现外来 ID 即验证失败 |
| `seq` | integer | 每个 session 从 1 开始严格递增，不得跳号 |
| `ts_utc` | ISO-8601 UTC | 由系统在 append 时产生，绝不采用模型输出的值 |
| `ts_source` | string? | 可选的时钟来源标记，与系统时间戳一并记录 |
| `type` | string | 下表的事件类型 |
| `payload` | JSON | 事件内容；过长字符串会换成 blob reference |
| `dedupe_key` | string? | Host 重试时的幂等键 |
| `prev_hash` | string | 前一事件的 hash；第一个事件为 `""` |
| `hash` | string | 除 `hash` 自身外，所有字段 canonical JSON 的 SHA-256 |

Canonical JSON 会排序 key，因此同一个逻辑事件在任何平台都得到相同 hash。`seq` 跳号、重复 ID、`prev_hash` 错误、重算 `hash` 不符、外来 `session_id`、JSON 无效、档尾缺少换行，全部视为验证失败。

| 类别 | 事件类型 |
| --- | --- |
| Session 生命周期 | `session.start`、`session.status`、`session.end`、`checkpoint`、`heartbeat`、`error` |
| 对话 | `user.message`、`assistant.message`、`assistant.reasoning`、`note`、`compaction` |
| 工具与文件 | `tool.call`、`tool.result`、`tool.error`、`file.edit`、`file.changed`、`code.snapshot` |
| 文档 | `document.ingest`、`document.delete` |

超过 `BLOB_THRESHOLD_BYTES`（缺省 64 KiB）的字符串只写入一次 `blobs/<sha256>.txt`，payload 内改存 `{ "kind": "blob", "id", "bytes", "sha256", "preview" }`。Blob 以内容寻址、原子写入；每次读取都重验长度与 SHA-256。这让 JSONL 保持精简，又不遗失完整工具输出、diff 或文件内容。

### 写入路径：唯一的变更入口

1. 取得该 session 的 `.ledger.lock`（hard-link 实作，跨行程生效）。
2. 将过大的 payload 字符串溢写到 blob store。
3. 以 `seq = last_seq + 1`、`prev_hash = last_hash` 与系统时间戳创建事件。
4. 对不含 `hash` 字段的 canonical JSON 计算 `hash`。
5. 追加一行 JSONL；`fsync` 可设置，缺省打开。
6. 以原子替换更新 `meta.json` 的新 tip（count、sequence、hash）。
7. 释放锁。

事件没有 update 或 delete。写错的事件由后续事件取代，不会被就地改写。

| 崩溃点 | 磁盘上的结果 | 恢复行为 |
| --- | --- | --- |
| JSONL append 之前 | 帐本与 meta 未变 | 无事可做 |
| JSONL 写入途中 | 最后一行撕裂或缺少换行 | 验证回报 torn tail；不会被悄悄「修好」 |
| JSONL 之后、`meta.json` 之前 | 多一个有效事件，meta 仍是旧的 | meta count/tip 检查 fail closed，不会悄悄对帐 |
| `meta.json` 替换途中 | 旧档或新档，不会是半个档 | 原子 rename 保证只剩完整版本 |
| Session 创建途中 | 不完整的 `.staging-*` 目录 | 验证后 rename，或整个删除；永不暴露成 session |

### 读取路径：先验证再渲染

`verifyReadOnly` 以唯读方式重走整条链：envelope 形状、session 身分、重复 `event_id`、`seq` 连续性、`prev_hash`、重算 `hash`、逐行 JSON 解析、档尾换行，并可选择检查 `meta.json` tip。检索与 Markdown 产生只使用通过验证的 session；坏掉的 session 会被跳过并回报，不会被修成更好听的故事。验证成本与事件数呈线性，page cache 则避免正常检索每次重新分页。

### Session 生命周期与记录

新 session 先在随机 `.staging-*` 目录中创建帐本、第一个 `session.start` 与 meta，通过验证后再 rename 到正式位置；任何一步失败就删除 staging。新 session 开始之前，所有 open 或 interrupted session 都会先以系统产生的 Markdown 与 recovery view 恢复，否则 fail closed。

Recorder 将 host 活动映射成 ledger 事件：

| Host 活动 | Ledger 事件 |
| --- | --- |
| 用户消息 | `user.message`，带 message/part identity 供去重 |
| Assistant 文本 | `assistant.message` |
| Reasoning block | `assistant.reasoning` |
| 工具调用 | `tool.call`，input 经 redaction |
| 工具结果／失败 | `tool.result` / `tool.error` |
| 文件编辑 | `file.edit`，含实际 before/after、patch 或 diff |
| 定期 checkpoint | `checkpoint`，并尝试 snapshot |

Host 重试以 message、part、call identity 去重。敏感工具 input 与结果在保存前 redaction；private 路径以 alias 记录，内容不进 ledger。`READMe`、`opencode.json`、`.env*` 排除于 shadow Git。模型不能写时间戳或 event ID：recorder 忽略模型提供的值，一律在 append 时盖章。

### Layer 1 — turns、pages 与重点

事件先组成 turns：一个 turn 从 `user.message` 开始，吸收后续 assistant、reasoning、tool、file、snapshot、checkpoint 事件，直到下一个用户消息。Turns 再以确定性规则分页：

| 分页条件 | 门槛 |
| --- | --- |
| Token 大小 | 加入下一个 turn 会超过 1,400 estimated tokens |
| 时间间隔 | 相邻 turns 相隔超过 15 分钟 |
| 主题转移 | 页内至少两个 turns，且 keyword token 的 cosine similarity < 0.08 |

每个 page 保存 `title`、`summary`、`text`、起讫时间、event 与 turn ID、重点、决策、open loops、entities、files、commands、errors、token 估计、importance 与状态（`active`、`stale`、`forgotten`）。重点分为 `decision`、`todo`、`error`、`file`、`command`、`fact`、`question`、`other`，每页上限 80 个。

Page cache 以 session tip 的 sequence 与 hash、加上 pages checksum 为键；只有 schema、checksum 与可见性状态都相符时才重用。`ensurePagesForSession` 不会让被 tombstone 隐藏的事件复活；过期 cache 会从可见事件重建，或在唯读检索中被排除。

### Layer 2 — session 记忆与压缩

Core memory 是一组受管理的小型 Markdown 文件，以固定顺序渲染，让 prompt prefix 保持稳定：

| 顺序 | 文件 | 用途 |
| --- | --- | --- |
| 1 | `adaptation.md` | 经用户确认的偏好 |
| 2 | `active.md` | 目前工作状态与 open loops |
| 3 | `project.md` | 长期项目事实 |
| 4 | `profile.md` | 长期用户／agent profile |

整包上限 1,200 estimated tokens；空文件与模板文件会跳过，剩余额度确定性截断，最后附上一行 ledger/session 指针。Memory contract 每个 recorder 只在 system prompt 数组尾端注入一次，不会逐消息重复注入。

问题触发式适配是一个三态状态机：缺省 `idle`；在 `user.message` 中出现明确问题或纠正后进入 `pending`；经明确批准后才 `active`。最多同时 8 个 pending candidate，每个都指向来源事件；新确认的偏好会 supersede 被取代者；来源事件被 forget 的偏好会从渲染的 core 中消失。未经明确确认，不会写入 managed memory。

Compaction 使用同一个 hybrid builder，budget 800 tokens 并关闭 page generation，因此是压缩既有的已验证材料，而不是发明新材料。

### Directed memories 与 agent memory contract

Directed memories 是 agent 或用户刻意保留的稳定事实，不是自动挖掘的逐字稿。每次写入都是 helper session 或调用方指定 session 中的普通事件：

| 属性 | 行为 |
| --- | --- |
| 事件类型 | `memory.upsert`、`memory.archive`；保留类型，通用 record API 无法伪造 |
| 身份 | 由账本分配 `mem_` ID；修订沿用 ID 并递增 `version` 与 `rev` |
| 类别 | `preference`、`project`、`rules`、`lesson`、`decision`、`skill`；`user_preference`、`workflow` 等别名会规范化 |
| 修正 | 用 `memory_id` 更新；矛盾时传 `supersedes`，较旧的 active 记录会呈现为 `superseded` |
| Archive | 附理由的 soft delete；记录仍可审计，只有新的写入能让它复活 |
| 重复写入 | 对 category、title、text、tags、source、supersedes 取内容指纹，重复时返回 `unchanged` |
| 折叠 | 每个 session 先验证；同一 ID 取最新可见 revision；active tombstone 会隐藏匹配的事件 |
| 读取 | 按类别、状态与关键字 list/search；缺省排除 archived 与 superseded |
| Context | 独立且受预算限制的区段与 `memory_ids`；只在存在符合请求的 memory 时注入 |
| Agent 契约 | `fons_mnemosyne_memory_contract` prompt 要求刻意 capture、先 recall 再假设、以修正取代重复、并验证每次写入 |

写入会在 state 目录取得 `memories.lock`，且只在没有 open session 时建立短命的 helper session。旧数据行永不修改：账本保持 append-only，每个衍生视图都从已验证事件重建。

### Layer 3 — 检索与注入

检索缺省为确定性，候选来源有三：pages、events、document chunks。

| 阶段 | 行为 |
| --- | --- |
| BM25 | `k1 = 1.5`、`b = 0.75`，对 page、event、document 文本 token 计分 |
| 字段加权 | 标题 +1.2、summary +0.4、文件名命中 +0.8、完整词组 +2.0，再加 recency 与 importance |
| Provenance graph | 从命中节点扩展到 session、文件、决策、文档；graph evidence 增加权重，但不能取代文本命中 |
| Evidence gate | 抽取 claims、侦测 current 与 historical 冲突、retire 被取代的 claim、附上 event citation、标记无支撑 claim |
| 可选 cosine | 调用端注入 embedding provider 时重排候选；任何失败都警告并回退本地分数 |
| Hybrid 分数 | `bm25 + graphScore × 0.75 + evidenceScore × 0.75 + cosine × 2` |

最终 context bundle 分成六段，扣除少量 overhead 后依固定比例分配：

| 区段 | 比例 | 优先保留 |
| --- | --- | --- |
| Working memory | 24% | 决策、open loops、active session 指针 |
| Episodic memory | 34% | 高分 pages、决策、errors |
| Archival memory | 16% | Event 与 document 命中 |
| Graph provenance | 10% | 相连节点；剩余额度留给 edges |
| Evidence | 11% | 冲突、retired claims、citations |
| Recent transcript | 5% | 最近被引用的事件 |

每个输出的 claim 都保留 event ID。若链无法验证，该 session 的检索 fail closed，而不是回传没有 citation 的文本。Bundle 是已验证状态的渲染，不是新的保存层。

### Forget 与 restore：附收据的删除

1. Dry run 先计算影响报告：范围内的 sessions、events、pages、files、code snapshots，可限定单一 session。
2. 实际套用时，在 adaptation lock 内重新计算影响，避免并行变更让 manifest 过期。
3. 以原子写入 tombstone manifest，记录精确的 event、page、session ID。
4. 从可见事件重建 pages、adaptation core 与文档索引。
5. 任一步失败，manifest 与衍生视图一并回滚。
6. Restore 将 manifest 标为 `restored`，并重建受影响视图。

可见性是在读取时依 active manifest 判定，而不是改写帐本。同一组 hidden ID 会过滤 pages、event 检索、evidence、transcript 与 adaptation 来源。Forget 期间才 append、但落在 tombstone 范围内的事件，仍会被排除。整个过程帐本保持 append-only 且可验证。

### Shadow Git 程序历史

Snapshot 存在 Fons 数据目录下独立的 Git repo，绝不写入用户自己的 repo。每次 snapshot 会 stage workspace、排除 private 文件（`READMe`、`opencode.json`、`.env*`）与 linked path、以产生的消息 commit，并在 `snapshots/index.jsonl` 追加一笔记录。Snapshot 以锁串行化，并受最小间隔限制。即使 snapshot 无法链接到 session ledger，snapshot 本身仍有效，bookkeeping 失败不会破坏安全网。`as-of` 与 `undo` restore 会先做 safety snapshot，拒绝 linked 或冲突路径；无法证明安全时不改动任何文件。

### 跨会话文件改动账本

除了整棵工作区的 snapshot，recorder 会把每次文件改动写成独立事件：

- `file.edit`：可从工具参数与执行前后文件内容取得真实 `before_content`／`after_content`，并计算 unified diff、增删行数与 `@@` hunk 行号；大型内容由 ledger 转为 content-addressed blob，事件只留引用。
- `file.changed`：watcher 观察到的变更或删除；能取得前后内容时同样附 diff。
- 事件会关联 `session_id`、`message_id`（该 turn 的 assistant message）与 `call_id`；若文件改动事件本身没有 message，查询层会用同一个 `call_id` 的 `tool.call` 补上 turn 锚点。
- `changes` 查询会标注 `superseded`（同一路径已有更晚改动）与 `superseded_by`；每条路径最新的一笔改动再与磁盘现状比对，给出 `current_state: matches_after | differs | missing | unknown`。
- `differs` 代表记录之后文件又被改过（含未经 recorder 的 shell 修改）；`missing` 代表文件不存在；`unknown` 代表当时没有 `after_hash`。因为内容在写账前会先做敏感数据脱敏，含密钥的文件可能出现假性漂移，应以事件内的 diff 与实际内容交叉核对。
- 这层只读取既有 ledger，不会重建或改写历史；找不到 session、事件或无法验证 chain 时会跳过该 session，不会为了查询而放宽验证。

### 文档

文档只接受 UTF-8 文本。Ingest 以 1,200 字符切块、重叠 150 字符，超过 5,000 块即拒绝 ingest，并将每个 revision 记录成 `document.ingest` 事件；删除记录 `document.delete`。索引带有由文档事件推导的 revision 与 integrity hash；revision 不符、事件档缺失或记录无法解析时，索引 fail closed 并重建，而不是回传部分结果。

### 商品规格储藏库

商品 catalog 是同一 ledger 内的独立逻辑储藏库。`product.upsert` 写入 SKU、名称、分类、品牌、摘要、详情、规格、别名、标签与价格的完整 snapshot；`product.archive` 标记 archived 但不删除历史。`product_id` 由 space + 小写 SKU 推导，同一 SKU 在不同 space 是不同商品。专用 `products.lock` 串行化 fold+append；forget/restore 与其他记忆一样过滤商品事件并重新 fold 可见性。

自然语言判定是确定性规则：切句、以 SKU/名称/别名比对既有商品、抽取价格（含币别推断）、规格指定与变更、新增商品与停产语句，回传 classification、逐项 candidates、confidence、`should_store` 与 `requires_confirmation`。判定本身不写入；只有 CLI `product apply`、`POST /v1/products/detect` 的 `apply: true`、MCP `product_apply` 的 `confirm: true` 是写入路径。

### 工作类型 catalog 与段落压缩

`src/core/worktypes.ts` 以加权双语关键词加结构信号（code fence、源文件扩展名、stack trace、build/test/infra 命令）分类文本；NFKC + lowercase、CJK 子串计数、英文词边界匹配。低于 3 分、compact 长度 <8、前两名分数接近，或短且低分，都回 `general`。信心为 `top / (top + second + 1.5)`，结果附 `reason` 与 `signals` 便于调试。

Page 按估算 tokens 加权投票 user turn 的分类，保留最高分 40% 以上的类型（最多三个），写入 `work_type`、`work_types`、`work_type_confidence`；page cache 验证会检查值域。没有 cache 时，`inferPageWorkTypes` 直接分类 title + summary + text，因此 catalog 与 search 不必先 materialize page。

`catalog.ts` 按本地时间把可见 page 分到 hour/day/week/month 桶（周从周一开始），应用时间范围、session、工作类型与关键词过滤，回传工作类型统计与 `segment_compactions`。limit 从最新桶开始分配，`truncated` 明确标示。只读路径不改写 ledger；MCP catalog 工具严格只读，缺少新鲜 page cache 时会回报警告。CLI `catalog --ensure` 可补建缺少的派生 page cache，仍可从 ledger 重建。

所有 `user.message` 写入路径（recorder、CLI `record`、HTTP `POST /v1/records`）与 recorder idle 共用 `compactSegmentOnTurn()` 无状态重建当前段：当新消息的分类不同、达到 `segmentMinConfidence`，且前段达到 `segmentMinEvents`／`segmentMinTokens` 时触发 `work_type_switch`；或当前片段达到 `segmentProactiveTokens`（默认 8,000）／`segmentProactiveEvents`（默认 40）时触发 `proactive_size`。两者同时成立时工作类型切换优先；主动门槛设为 `0` 即停用该维度。每次 append `compaction`：`trigger`／`reason`、`proactive_reason`、from/to、`from_seq`／`to_seq`／`trigger_seq`、来源 event IDs、事件数、tokens 前后、ratio、summary、key points、files、commands 与 errors。CJK 段落的字符预算会确定性缩减，摘要 token 未下降就不写入；dedupe 重播不重复触发。`buildContext`、hybrid memory、session Markdown、pages 与 catalog 都识别这两种触发，以摘要链加上后续事件取代压缩前事件；archived pages 与 search 仍能取回原始细节。

### 接口与共用内核

| 接口 | 入口 | 使用 |
| --- | --- | --- |
| TypeScript SDK | `fons-mnemosyne` package exports | Core ledger、pages、retrieval、forget/restore、code history |
| CLI | `dist/cli.js` | 同一内核，提供 `record`、`search`、`forget`、`restore`、`code` 等命令 |
| HTTP API + dashboard | `dist/server.js` | 同一内核，经本地 HTTP 暴露 |
| MCP server | `dist/mcp.js` | 同一内核，包成 agent host 的 MCP tools |
| Recorder | `dist/recorder.js` | 只负责事件截取，保存委派给内核 |
| OpenCode plugin | `dist/plugin.js` | Recorder 上的薄适配层，可选 |

任何接口背后都没有第二套保存实作。若 CLI、HTTP、SDK、MCP 行为不一致，那是 adapter 的 bug，不是另一个产品。

### 并发与失败模型

| 资源 | 锁 | 竞争时行为 |
| --- | --- | --- |
| Session ledger | 每个 session 的 `.ledger.lock` | Append 等待，逾时回报 lock error |
| Session 创建 | Staging 目录 + rename | 失败者看不到半成品 session |
| Recovery | `.recovery.lock` | 串行化重建 |
| Adaptation / forget | Adaptation lock | Forget 在锁内重读影响范围 |
| Shadow Git | snapshots 内的 `.lock` | 第二次 snapshot 回报「another snapshot is in progress」 |
| Documents | Revision guard | 并行 revision 变更会中止建置 |

内核缺省 fail closed（断链、无效 meta、torn tail、manifest 回滚失败）；只有可选的 OpenCode adapter 采 fail open，会记录错误、稍后重试，且绝不宣称恢复成功。

### 设计取舍与非目标

- **JSONL 而非数据库。** Append 简单、可 diff、无需服务器即可验证；代价是线性验证，保存层没有索引查找。
- **确定性抽取而非 LLM 摘要。** Pages 与重点可脱机重现；代价是语意细节要靠检索与可选 rerank，而不是生成式摘要。
- **软删除而非物理抹除。** 帐本保持可验证、可恢复；代价是每个读取端都必须查 tombstone。
- **单一 workspace、单一用户。** 没有租户隔离、认证层或同步协议；这是刻意的非目标，不是漏掉的设置。
- **不宣称超越付费服务。** 付费 baseline 为 `not_run`；本 repo 的唯一证据是本机测量。

---

## Token 与缓存效率

目标不是「少给 context 所以知道得少」，而是**在 supported accuracy 不下降的前提下，用更少 token、更稳定的 prompt prefix 完成同一件事**。

### 已实作

| 机制 | 效果 |
| --- | --- |
| Idle 就是 idle | 不问卷、不逐消息扫描、不产生候选、不写 core。闲置 session 不注入 core memory 或 adaptation token；只保留固定记忆 contract 与一行 ledger/session 指针。 |
| Contract 只注入一次 | 记忆 contract 只追加在 system prompt 数组尾端；host 原有 system prefix 不改写。 |
| 稳定排序 | Core memory 永远照 adaptation → active → project → profile 的顺序渲染。稳定 prefix 天生对 prompt cache 友善。 |
| 硬预算 | Core memory 上限 1,200 估算 token，确定性裁切；hybrid bundle 缺省 1,200（compaction 800）。 |
| Revision-keyed page cache | ledger sequence/hash 没变就重用 page；只有 session tips 或 tombstones 变动才重建索引。 |
| 六段压缩 | Working、episodic、archival、graph、evidence、recent transcript 各有上限；决策、open loop、错误与有 citation 的事实优先保留。 |
| 段落压缩 | 用户切换工作类型，或当前片段达到主动预算（默认 8,000 tokens／40 events）时，前一段在 context 中由有界的 extractive 摘要取代；原文仍可用 event ID 取回，节省不依赖丢弃证据。 |
| 没有隐藏模型调用 | 内核不需要 LLM/embedding key。只有调用端注入 provider 才跑 cosine rerank；失败回退本地。 |
| 用证据取代大量 context | Exact fixture 实测：evidence 7,075 tokens，BM25-event 24,336 tokens（少约 70%），两边 supported accuracy 都是 1.00。Natural fixture：12,079 vs 24,289（少约 50%），同样 1.00 vs 1.00。 |

### 诚实界线

- Fons-Mnemosyne's 不控制模型供应商的 prompt cache。实际 cache 命中率取决于 host、模型与供应商。
- 本 repo 没有专有「cache API」或持久化 KV cache。这里的主张比较窄：**确定性预算、稳定 prefix 排序、idle 不注入 core memory、revision-keyed 重用，以及在 supported accuracy 不下降的前提下量到的 token 缩减**。
- 少给 context 永远可能伤到某些查找。所以 benchmark 有 non-inferiority gate 与 category-drop 检查，而不是只报一个更小的 token 数。

---

## 实测结果

全部是本机、合成、可重现。原始报告在 [`benchmarks/`](benchmarks)。付费商业基准是 **`not_run`**。

### CodeLedgerBench · exact-selector fixture

| 指针 | Evidence bundle | 最强本地 baseline（BM25 events） |
| --- | ---: | ---: |
| TAU / 1k tokens | **0.1413** | 0.0333 |
| Supported-accuracy proxy | **1.00** | 1.00 |
| R@20 | **1.00** | 1.00 |
| 渲染证据精确度 @20 | **1.00** | 0.406 |
| 矛盾揭露 | **1.00** | 0.00 |
| 拒答准确率 | **1.00** | 1.00 |
| Evidence tokens | **7,075** | 24,336 |
| TAU ratio | **4.24×** | 1.00× |
| p50 / p95 latency | **5.84 / 8.43 ms** | 20.27 / 22.70 ms |

32 题中有 28 题内嵌 gold dedupe selector，22 题 answerable 全部 selector-assisted。**4.24× 是 oracle-assisted 上限，不是自然语言结果。**

### CodeLedgerBench · natural fixture

| 指针 | Evidence bundle | 最强本地 baseline（BM25 events） |
| --- | ---: | ---: |
| TAU / 1k tokens | **0.0816** | 0.0332 |
| Supported-accuracy proxy | **1.00** | 1.00 |
| R@20 | **1.00** | 1.00 |
| 渲染证据精确度 @20 | **0.903** | 0.372 |
| 矛盾揭露 | **1.00** | 0.00 |
| Evidence tokens | **12,079** | 24,289 |
| TAU ratio | **2.46×** | 1.00× |

Natural fixture 是 **0/32 selector**，但仍有 24/32 提到 session、22/32 提到 event role，所以它是「无 selector」而非完全自由。两种 fixture 的 supported-accuracy delta 都是 0，因此 acceptance 用 **−0.05 non-inferiority**，不是宣称原始准确率领先。

### 文档规模 · 10,001 份

| 指针 | 结果 |
| --- | ---: |
| 文档数 | **10,001** |
| Ingest 吞吐 | 112 docs/s（89.3 秒） |
| 索引重建 | 1,723 docs/s（5.81 秒） |
| Recall@20 | 1.00（100 题 marker 查找） |
| 查找延迟 | median 30.84 ms · p95 38.88 ms · max 195.96 ms |
| RSS | 350 MB |
| LLM / embedding key | **不需要** |
| 网络 | **不需要** |
| 付费 side-by-side | **`not_run`** |

100 题文档查找使用唯一 `record kwN` marker，属于 ingest/index 基础设施 smoke test，不是语意检索品质主张。墙钟数字依机器而异。

### 定向记忆 · 43 条记忆夹具

| 指标 | 结果 |
| --- | ---: |
| Recall@5 / top-1 / MRR | **1.00 / 1.00 / 1.00**（11 个查询） |
| 矛盾取代正确性 | **3/3**（旧记录为 superseded、新记录为 active、旧记录不再返回） |
| 归档排除 | **2/2** |
| 类别过滤正确性 | **3/3**（rules、decision、skill） |
| 上下文命中率 / 零额外开销查询 | **11/11 / 2/2** |
| 搜索延迟 | 中位数 5.35 ms · p95 6.31 ms |
| LLM / embedding key | **不需要** |
| 付费对照 | **`not_run`** |

三个词以上的查询现在至少需命中两个词，排序也优先命中更多查询词的记录，避免单一偶然词汇注入无关记忆。以 `npm run bench:memories` 重跑。夹具为合成且确定性；测量召回、矛盾处理、归档排除与上下文额外开销，不代表 LLM 答案质量。

### 重跑

```bash
npm test
npm run bench
npm run bench:natural
npm run bench:docs
npm run bench:memories
```

---

## 快速开始

需求：Node.js **>= 22.5**。代码历史需要 `git`；其余功能没有 git 也能用。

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
npm link                 # 可选：把 fons-mnemosyne 放进 PATH
fons-mnemosyne doctor
```

没有 link 时：

```bash
node dist/cli.js doctor
npm run fons-mnemosyne -- doctor
```

### 可选 OpenCode 集成

只有使用 OpenCode 才需要：

```bash
node dist/cli.js install
node dist/cli.js doctor --opencode
```

安装器会创建：

```text
.opencode/plugins/fons-mnemosyne.js
.opencode/skills/fons-mnemosyne/SKILL.md
opencode.json                 # 合并 mcp["fons-mnemosyne"]，修改前备份
AGENTS.md                     # 加入 Fons-Mnemosyne's 区块（非 global 安装）
```

若没有 `opencode.json`，会改写 `fons-mnemosyne-mcp.json` 供手动合并。之后重新启动 OpenCode。内核不 import、也不要求 `@opencode-ai/plugin` 或 `@opencode-ai/sdk`。

### 本机 API 与 Dashboard

```bash
export FONS_MNEMOSYNE_API_TOKEN="$(openssl rand -hex 24)"
node dist/cli.js serve --port 7437
```

打开 `http://127.0.0.1:7437/ui?token=...` 一次，换取 HttpOnly、SameSite=Strict cookie。服务器缺省只绑 loopback；除非明确加 `--allow-remote`。没有 TLS、RBAC 或多租户；需要远程时请放在反向代理后。

```bash
curl -s http://127.0.0.1:7437/v1/status \
  -H "Authorization: Bearer $FONS_MNEMOSYNE_API_TOKEN"

curl -s http://127.0.0.1:7437/v1/search \
  -H "Authorization: Bearer $FONS_MNEMOSYNE_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"query":"ledger","scope":"all","limit":5}'
```

### 文件改动 API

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

### 文件改动

```ts
const changes = await client.changes({ path: "src/server.ts", includeContent: true });
if (changes.changes[0]) {
  const exact = await client.change(changes.changes[0].event_id);
  console.log(exact.diff, exact.current_state);
}
```

### 工作类型 catalog

```ts
const week = await client.catalog({ work_type: "coding", granularity: "week", limit: 50 });
console.log(week.buckets, week.segment_compactions);
```

### Directed memories

```ts
const saved = await client.rememberMemory({
  category: "preference",
  title: "回复语言",
  text: "用户偏好简体中文回复。",
  tags: ["language"],
});
const revised = await client.updateMemoryRecord(saved.memory.memory_id, {
  text: "用户偏好简洁的简体中文回复。",
});
const hits = await client.searchMemories("简体中文");
await client.archiveMemoryRecord(revised.memory.memory_id, { reason: "已被团队规范取代" });
```

### MCP server

```ts
import { createMcpServer } from "fons-mnemosyne/mcp";

const server = createMcpServer(() => config);
await server.connect(yourTransport);
```

导入模块不会启动 transport 或结束 process。独立 server 提供 50 个工具，涵盖 status、doctor、session、record、checkpoint、search、context、evidence、hybrid memory、consolidation、pages、Markdown、core memory、directed memories、forget/restore、recovery、code history、跨会话文件改动、时间 × 工作类型 catalog、export、documents、products 与 adaptation。所有工具都显式声明四个 boolean MCP annotations：`readOnlyHint`、`destructiveHint`、`idempotentHint` 与 `openWorldHint`；`openWorldHint` 一律为 `false`，因为工具只访问本地 workspace。

---

## CLI 导览

```bash
# Session 与记录
fons-mnemosyne session start --title "Refactor auth" --agent build --model provider/model
fons-mnemosyne session list
fons-mnemosyne session checkpoint <session-id> --note "Use JSONL" --summary "..."
fons-mnemosyne session close <session-id> --summary-file summary.md
fons-mnemosyne session recover --latest

# 检索
fons-mnemosyne search "jsonl ledger" --limit 5
fons-mnemosyne context "current task" --budget 3000
fons-mnemosyne memory hybrid "current task" --budget 3000 --limit 8
fons-mnemosyne evidence "current cache policy" --budget 1200 --limit 12
fons-mnemosyne page build --session <session-id> --force

# 时间 × 工作类型 catalog
fons-mnemosyne catalog --granularity day --from 2026-12-01 --to 2026-12-11
fons-mnemosyne catalog --work-type coding --granularity week
fons-mnemosyne catalog "耳机" --work-type product
fons-mnemosyne search "refactor" --work-type coding
fons-mnemosyne context "当前任务" --work-type planning --budget 3000

# Directed memories
fons-mnemosyne memories add --title "回复语言" --text "简体中文回复" --category preference --tag language
fons-mnemosyne memories list --category preference
fons-mnemosyne memories update <memory-id> --text "简洁的简体中文回复"
fons-mnemosyne memories archive <memory-id> --reason "已被团队规范取代"

# 文档
fons-mnemosyne ingest README.md docs/ --space project
cat notes.txt | fons-mnemosyne ingest --stdin --name notes.txt --space inbox
fons-mnemosyne documents list --space project --limit 20
fons-mnemosyne documents delete <doc-id>

# 平台
fons-mnemosyne profile
fons-mnemosyne graph --limit 200
fons-mnemosyne serve --port 7437

# 问题触发适配
fons-mnemosyne adaptation status
fons-mnemosyne adaptation propose --kind response_style \
  --value "Keep replies concise." \
  --reason "The user reported overly long replies." \
  --source-event <user-message-event-id>
fons-mnemosyne adaptation confirm <candidate-id> --confirm

# 遗忘 / 还原
fons-mnemosyne forget --from 2026-11-20 --to 2026-11-24
fons-mnemosyne forget --from 2026-11-20 --to 2026-11-24 --apply
fons-mnemosyne restore --latest

# 代码历史
fons-mnemosyne code snapshot --message "before refactor"
fons-mnemosyne code restore --mode as-of --at 2026-11-24T12:00:00Z
fons-mnemosyne code restore --mode undo --from 2026-11-24T12:00:00Z --to 2026-11-24T13:00:00Z

# 跨会话文件改动
fons-mnemosyne changes list --path src/server.ts --query catalog --full
fons-mnemosyne changes show <event-id> --full
fons-mnemosyne changes file src/server.ts --from 2026-11-20 --to 2026-11-30

# 导出
fons-mnemosyne export <session-id> --format md --out session.md
```

`--from`/`--to` 只给日期时，会展开为**本地时区**的整天；带时间或 `Z` 的值依原值解析。Ledger 时间仍是 UTC ISO。

---

## 数据目录

```text
.fons-mnemosyne/
  workspace.json
  core/
    profile.md          # 稳定用户信息
    project.md          # 架构、惯例、指令
    active.md           # 目前目标、决策、open loops
    rules.md            # 记忆规则
    adaptation.md       # 已确认的问题触发偏好
  sessions/<session-id>/
    meta.json           # metadata 与最后 seq/hash
    events.jsonl        # append-only hash-chained ledger
    pages.jsonl         # 衍生分页
    session.md          # 完整衍生视图
    summary.md          # 可选衍生摘要
  tombstones/           # forget manifest
  recovery/             # per-session 与 latest recovery
  snapshots/            # shadow Git repository 与 snapshot index
  state/                # current session、external map、API token、adaptation state
  index/documents.json  # 可重建文档索引
  blobs/                # content-addressed 大型 payload 与文档
  logs/recorder.log
```

`FONS_MNEMOSYNE_HOME` 可把数据根移到工作区外；shadow Git 两种情况都会排除它。

---

## 安全与隐私

- 缺省本地。没有遥测、云端同步或内置 outbound。只有 loopback HTTP server/client，以及你明确注入的 embedding provider 可能产生网络流量。
- API 缺省只绑 loopback；Bearer token 用 timing-safe 比较；非 loopback 必须明确 `--allow-remote`。
- Token 值不会被印出；从文件加载时只显示文件路径。
- Redaction 涵盖常见 token 格式、Authorization/Bearer、API key、password/secret 指派、URL credentials、敏感 query、PEM private key、workspace symlink/junction 与 private path。
- CLI、HTTP、MCP 与 Markdown 重建都走唯读验证路径；验证不会修 torn tail、不会改 metadata。
- Shadow Git 会保存工作区文件内容；敏感文件请排除。曾曝露的凭证仍应轮换。
- 软删除不会物理抹除 ledger 或 content-addressed blob。真正合规删除需要独立 compaction/rewrite 流程，仍在 roadmap。
- API 没有 TLS、RBAC、rate limiting 或多租户。不要直接暴露到互联网。

### 回报安全问题

请勿在公开 issue 贴出可用的 exploit 细节。请通过 [olithm.com](https://olithm.com/?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne) 的联系方式私下回报，附上受影响版本与最小重现步骤，并在修复前保留揭露时间。回报中绝不要包含真实凭证、token 或私人工作区内容。

---

## 本地能力对照（不含云端）

本表只比较本地／自架能力。云端限定功能（hosted connector、云端 console、RBAC、PDF/OCR）不在范围。付费 side-by-side 是 **`not_run`**。

| 能力 | 商业自架基准（公开信息，2026-11） | 本项目 | 本地证据 |
| --- | --- | --- | --- |
| 引擎原代码 | OSS repo 主要为 client/docs/visualization；自架引擎是闭源 binary | 全部 TypeScript 原代码，随 repo 建置 | `src/core/*`、`npm test` |
| 文档数上限 | 自架 10,000 份 | 未设 10,000 上限；以 10,001 份实测 | `npm run bench:docs` |
| LLM/embedding key | 至少需要一个 LLM key | 内核不需要；脱机 BM25 + 确定性 chunk | `llm_key_required: false`、`network_required: false` |
| 文档 ingest | 引擎闭源；OSS 层不含 ingest | ledger 事件、content-addressed blob、space、version、delete/revive | `src/tests/documents.test.ts` |
| 商品／客服知识 | 需外部数据库或云端结构化存储 | 同一 ledger 的独立 product catalog：`product.upsert`/`product.archive`、稳定 SKU ID、specs、价格、BM25 搜索、自然语言判定与 confirm-gated 写入 | `src/tests/products.test.ts` |
| Namespace 隔离 | Namespaces | Spaces（1–64 字符，禁止控制字符与斜线） | 同上 |
| Profiles | 有 | `profile` CLI / `GET /v1/profile`，附来源 | `src/tests/profile.test.ts` |
| Temporal / 关联 | 引擎内 temporal graph | Provenance graph + evidence 冲突时间线；不是语意 KG | `src/tests/graph.test.ts`、`memory.test.ts` |
| Context 压缩 | 引擎内 | 六段 token 预算 + priority extraction + 确定性 consolidation + 可逆工作类型切换与主动大小段落压缩 | `src/tests/memory.test.ts`、`segment-compaction.test.ts` |
| 时间 × 工作类型检索 | 未公开 | 确定性双语分类器、hour/day/week/month catalog、search/context/memory/consolidate 的 `work_type` 过滤 | `src/tests/catalog.test.ts`、`worktypes.test.ts` |
| API / SDK | 云端 API/SDK；自架无 OSS dashboard | 本机 HTTP API、TypeScript client、MCP、CLI | `src/tests/server.test.ts` |
| Dashboard | 云端 console；自架无 OSS dashboard | token-gated 唯读 dashboard（HttpOnly cookie、CSP、escaping） | 同上 |
| 可稽核性 | 引擎内部不可验 | hash-chained ledger、`doctor`、fail-closed 验证、可重建索引 | `src/tests/ledger.test.ts`、`documents.test.ts` |
| 遥测 | 自架 binary 缺省遥测 | 无内置遥测、无云端同步 | `network_required: false` |

**差距要说清楚：** 本项目有本地 hybrid retrieval、evidence gating、provenance 与可选 runtime cosine rerank，但没有持久化 embedding 索引、语意知识图谱、实际 Zep/Graphiti/Letta 后端，也没有 PDF/OCR 或云端 connector。云端功能与营运规模不在比较内，也不宣称付费版胜负。

---

## Roadmap

- **Phase 2：** 持久化 embedding 字段、层级摘要、跨页 consolidation、真实语意评测。
- **Phase 3：** 增量 snapshot 索引、交互式冲突处理、snapshot retention、`file.edit` 到 snapshot 的 UI 链接。
- **Phase 4：** 可选 Zep/Graphiti episode adapter。
- **Phase 5：** 可选 Letta memory-block adapter，ledger-first 冲突处理。
- **Phase 6：** 真正 `forget --hard` compaction、at-rest 加密、字段级排除、审计报告。
- **Phase 7：** 交互式 TUI、dashboard page/document 展开与 diff viewer、多 workspace 检索、更完整的 `doctor --fix`。

详细且以证据为导向的清单见 [`docs/ROADMAP.md`](docs/ROADMAP.md)。

---

## 目录结构

```text
fons-mnemosyne/
├── src/
│   ├── core/            # ledger、sessions、pages、search、memory、evidence、documents、
│   │                    # tombstones、code history、profile、graph、adaptation、config、util
│   ├── adapters/        # 可选 OpenCode types
│   ├── tests/           # 363 个 node:test
│   ├── cli.ts           # CLI
│   ├── server.ts        # loopback HTTP API + dashboard
│   ├── client.ts        # 类型化 TypeScript client
│   ├── mcp.ts           # MCP stdio server + 可嵌入 factory
│   ├── recorder.ts      # 框架中立 recorder
│   └── plugin.ts        # 可选 OpenCode plugin
├── docs/
│   ├── ARCHITECTURE.md  # 数据模型、事件流、检索、删除、恢复
│   └── ROADMAP.md
├── benchmarks/          # 可重现报告与逐题证据
├── prompts/             # system contract、checkpoint、compaction prompts
├── scripts/             # demo、benchmark、fixture、package smoke test
├── assets/              # hero、概念图、架构与恢复图
├── package.json
├── tsconfig.json
├── LICENSE              # AGPL-3.0-only
└── NOTICE
```

---

## 开发

```bash
npm install
npm test                 # 363 个测试（362 pass、1 个 Windows symlink EPERM skip）
npm run test:package     # pack 后在干净 consumer 安装并验证 CLI/API/MCP/SDK
npm run demo             # 暂存工作区跑完整流程；-- --keep 保留
npm run bench            # exact fixture
npm run bench:natural    # natural fixture
npm run bench:docs       # 10,001 份文档 ingest/search
node dist/cli.js doctor
```

测试使用独立暂存 workspace，不会碰你的项目数据。

### 参与贡献

欢迎 issue 与 pull request。开 PR 之前：

- 运行 `npm test`、`npm run test:package`、`npm run demo`，并在 PR 中附上 exit code。
- 保持 ledger 格式兼容，或明确提升 schema 版本；不要为了让测试通过而改写既有事件。
- 每个行为变更都要有回归测试，尤其是 locking、torn tail 与 tombstone 可见性。
- 不要提交真实 workspace 数据、token、private path，或含有上述内容的 benchmark fixture。
- 用户可见行为变更时，三份 README 要同步更新；文档漂移视为 bug。

项目由 OLITHM 维护。商用支持或授权请洽 [olithm.com](https://olithm.com/?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne)。

---

## 常见问题

**Fons-Mnemosyne's 会调用模型吗？**
不会。内核不需要模型或 embedding key。只有你明确注入 embedding provider 时才会加入 cosine rerank，任何失败都回退到确定性本地分数。

**一定要用 OpenCode 吗？**
不用。CLI、本地 HTTP API、TypeScript SDK、MCP server、recorder 都共用同一个内核；OpenCode plugin 只是可选 adapter。

**数据存在哪里？**
缺省在工作区的 `.fons-mnemosyne/`；设置 `FONS_MNEMOSYNE_HOME` 时则放在该路径下。帐本是 `sessions/<id>/events.jsonl`，其余都是衍生文件。

**为什么说 363 个测试，却只有 362 通过？**
有一个测试在 Windows 上被略过，因为创建 symlink 需要测试运行器不假设具备的权限。Skip 不是 pass，也不是 fail；数字照实呈现。

**写入途中程序崩溃会怎样？**
Append 有锁、fsync 与原子 metadata 替换。最后一行撕裂或 meta tip 不一致都会被验证侦测，session 不会被悄悄修复；中断的 session 会在开始新工作前，从已验证事件重新产生。

**可以永久抹除一段时间范围吗？**
Forget 是软删除：帐本维持 append-only，衍生视图通过 tombstone manifest 隐藏该范围。物理抹除尚未实作，列在 roadmap。

**可以上 production 吗？**
目前是 v0.6.3 本地优先预览版，针对单用户工作区。没有 TLS、认证、rate limiting 或多租户；不要把 API 暴露到互联网。

**可以放进闭源产品吗？**
授权是 AGPL-3.0-only。闭源或托管商用需要另外授权，请通过 [olithm.com](https://olithm.com/?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne) 联系 OLITHM。

---

## 搜索关键字

Fons-Mnemosyne's 也常被以下描述找到：**AI agent 记忆**、**LLM 长期记忆**、AI agent 持久记忆、chat 与 coding session 记忆、**MCP memory server**、明确的 MCP tool annotations、本地优先 RAG、BM25 混合检索、事件溯源审计帐本、**context 压缩**、**记忆压缩**、省 token 记忆、对话摘要、**时间 × 工作类型记忆 catalog**、按时间检索记忆、工作类型分类、工作类型切换与主动段落压缩摘要、prompt cache 友善记忆、context window 管理、session 恢复、时间范围 forget/restore、shadow Git 程序历史、来源追溯与证据把关检索，以及免矢量数据库（不需 SQLite、不需托管向量库）的脱机检索。可通过 MCP server 或 CLI，用于 OpenCode、Claude Code、Codex、Cursor 等支持 MCP 的 host。

---

## 更多文档

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)：数据模型、事件流、检索、删除、恢复、插件与 MCP。
- [`docs/ROADMAP.md`](docs/ROADMAP.md)：以证据为导向的 roadmap 与验收条件。
- [`memory_architecture.html`](memory_architecture.html)：公开架构报告，含本地能力对照与 `not_run` 付费基准。
- [`prompts/`](prompts/)：system contract、checkpoint 与 compaction prompts。
- [`benchmarks/`](benchmarks/)：可重现报告与逐题证据。

---

## 贡献者

<!-- contributors:start -->
<p align="center">
  <a href="https://github.com/dirty1234dirty-dev" title="dirty1234dirty-dev (35)"><img src="https://avatars.githubusercontent.com/u/317493478?v=4&s=96" width="56" height="56" alt="dirty1234dirty-dev"></a>
</p>
<!-- contributors:end -->

每位贡献者与其贡献次数都列在 [CONTRIBUTORS.md](CONTRIBUTORS.md)。贡献墙由 GitHub contributors API 经 [`.github/workflows/contributors.yml`](.github/workflows/contributors.yml) 自动重建；送出带 sign-off 的 pull request 即可加入。

## 社群

- [贡献指南](CONTRIBUTING.md)
- [行为准则](CODE_OF_CONDUCT.md)
- [安全政策](SECURITY.md)
- [支持](SUPPORT.md)
- [贡献者墙](CONTRIBUTORS.md)
- [更新纪录](CHANGELOG.md)
- [分享你的集成案例](https://github.com/dirty1234dirty-dev/fons-mnemosyne/issues/new?template=use_case.yml)
- [GitHub Discussions](https://github.com/dirty1234dirty-dev/fons-mnemosyne/discussions)
- [赞助本项目](https://www.olithm.com/me)：充值额度可同时用于 OlithmRouter 中转，充值本身也视为赞助
- [Buy Me a Coffee](https://buymeacoffee.com/dirty1234dj)：一次性小额支持

## 致谢

设计参考 [Zep](https://github.com/getzep/zep)、[Letta](https://github.com/letta-ai/letta) 与 [Graphiti](https://github.com/getzep/graphiti) 作为概念上的先行工作；未内嵌其代码，也不宣称集成。感谢开源 agent-memory 社群的讨论形塑了四层模型。

---

## 授权与商用

Copyright **OLITHM**。授权为 **GNU AGPL-3.0-only**；条款见 [`LICENSE`](LICENSE) 与 [`NOTICE`](NOTICE)。

AGPL 允许商用。若需商用授权、支持或集成服务，请联系 [OLITHM](https://olithm.com/?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne)。散布修改版或提供修改版网络服务时，仍须遵守 AGPL 的原代码提供义务。

---

## 更多 OLITHM 项目

<p align="center">
  <a href="https://olithm.com/?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne"><b>OLITHM 官方网站</b></a> ·
  <a href="https://github.com/dirty1234dirty-dev?tab=repositories">更多 GitHub 项目</a>
</p>

若你需要 LLM API 中转、Windows 客户端、自动化或客制 agent 工具，欢迎从 [olithm.com](https://olithm.com/?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne) 开始。

---

**付费商业基准：`not_run`。** 以上性能数字全部是本机、合成、可重现的本机结果，不构成对任何付费服务的超越宣称。
