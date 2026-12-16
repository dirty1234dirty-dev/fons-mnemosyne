<p align="center">
  <img src="https://raw.githubusercontent.com/dirty1234dirty-dev/fons-mnemosyne/v0.6.3/assets/hero.jpg" alt="Fons-Mnemosyne's — event-sourced local memory" width="100%">
</p>

<p align="center">
  <a href="https://github.com/dirty1234dirty-dev/fons-mnemosyne"><img alt="GitHub — fons-mnemosyne" src="https://raw.githubusercontent.com/dirty1234dirty-dev/fons-mnemosyne/v0.6.3/assets/badges/github.svg" width="156" height="20"></a>
  <a href="https://olithm.com/?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne"><img alt="OLITHM — olithm.com" src="https://raw.githubusercontent.com/dirty1234dirty-dev/fons-mnemosyne/v0.6.3/assets/badges/olithm.svg" width="129" height="20"></a>
  <a href="https://www.olithm.com/me"><img alt="Sponsor OLITHM" src="https://img.shields.io/badge/sponsor-OLITHM-8B5CF6?style=flat-square"></a>
  <img alt="License — AGPL-3.0-only" src="https://raw.githubusercontent.com/dirty1234dirty-dev/fons-mnemosyne/v0.6.3/assets/badges/license.svg" width="156" height="20">
  <img alt="Node.js — &gt;= 22.5" src="https://raw.githubusercontent.com/dirty1234dirty-dev/fons-mnemosyne/v0.6.3/assets/badges/node.svg" width="101" height="20">
  <img alt="Tests — 363 total" src="https://raw.githubusercontent.com/dirty1234dirty-dev/fons-mnemosyne/main/assets/badges/tests.svg" width="129" height="20">
  <img alt="TypeScript — strict" src="https://raw.githubusercontent.com/dirty1234dirty-dev/fons-mnemosyne/v0.6.3/assets/badges/typescript.svg" width="129" height="20">
  <img alt="Local-first — offline core" src="https://raw.githubusercontent.com/dirty1234dirty-dev/fons-mnemosyne/v0.6.3/assets/badges/local-first.svg" width="177" height="20">
</p>

<p align="center"><sub>AGPL-3.0-only · Node.js ≥ 22.5 · 363 automated tests · TypeScript strict · local-first offline core</sub></p>

<p align="center"><b>English</b> · <a href="README.zh-TW.md">繁體中文</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.ru.md">Русский</a></p>

# Fons-Mnemosyne's · AI Agent Memory & Event-Sourced Long-Term Memory

**A local-first AI agent memory platform for coding agents and ordinary applications.** Event-sourced LLM long-term memory is built on an immutable, hash-chained ledger — the only source of truth. Markdown, pages, recovery views, document indexes, profiles, and context bundles are all derived and rebuildable. No database, no cloud account, no required LLM key.

**Built for retrieval by time and work type.** Every page and event carries a deterministic bilingual work-type label (`coding`, `debugging`, `planning`, `research`, `writing`, `product`, `operations`, `data`, with `general` as the fallback), so questions like “what did I change last week?” or “which product decisions happened this month?” resolve without a vector database. When a conversation switches to a different kind of work, the previous segment is replaced in context by a deterministic, reversible summary — token usage stays bounded and the original transcript remains in the ledger.

> **Measured token savings (2026-12-13):** context retrieval replaces re-reading full history at **89.2% fewer tokens** on a real 61 KB workspace session (15,333 → 1,659 tokens) and **96.4% fewer** on the 96-event natural fixture (377 tokens per query), with recall@20 1.00 · precision@20 0.90 · accuracy unchanged. [Method and raw data](docs/TOKEN-SAVINGS.md).

> **New in 0.6.3** — [release notes](https://github.com/dirty1234dirty-dev/fons-mnemosyne/releases/tag/v0.6.3) · [changelog](https://github.com/dirty1234dirty-dev/fons-mnemosyne/blob/v0.6.3/CHANGELOG.md)
>
> - **Proactive segment compaction:** `proactive_size` compactions now trigger at 8,000 active-segment tokens or 40 events (checked before each `user.message` and on recorder idle; `0` disables a threshold) and yield only to a work-type switch; context, hybrid memory, `session.md`, pages, and catalog all render the reversible summary chain.
> - **Precision-first retrieval:** English morphology normalization, boundary-safe token sets, minimum query-term coverage, and exact matching for compound identifiers remove substring false positives; queries with no indexable terms return no hits.
> - **Sharper trigger guidance:** the skill, AGENTS block, MCP tool descriptions, and shipped prompts explain continuation/resume/existing-work recall triggers, bilingual keywords, small budgets, and proactive checkpoint/compaction rules.
> - **Carried from 0.6.2 / 0.6.0 / 0.5.0:** pull-only relevance-gated memory, DSML redaction, executable `fons-mnemosyne-mcp` bin, six directed-memory categories with coverage-aware recall, time × work-type catalog, reversible switch compression.

> Fons — the source. Mnemosyne — memory. A spring of verifiable memory that runs on your machine.

---

<details>
<summary><b>Contents</b></summary>

- [At a glance](#at-a-glance)
- [What this is](#what-this-is)
- [Why it exists](#why-it-exists)
- [Feature overview](#feature-overview)
- [Architecture](#architecture)
- [Token and cache efficiency](#token-and-cache-efficiency)
- [Measured results](#measured-results)
- [Quick start](#quick-start)
- [CLI tour](#cli-tour)
- [Data layout](#data-layout)
- [Security and privacy](#security-and-privacy)
- [Local capability comparison](#local-capability-comparison-no-cloud-features)
- [Roadmap](#roadmap)
- [Repository structure](#repository-structure)
- [Development](#development)
- [FAQ](#faq)
- [Search terms](#search-terms)
- [Further reading](#further-reading)
- [Contributors](#contributors)
- [Community](#community)
- [Acknowledgements](#acknowledgements)
- [License and commercial use](#license-and-commercial-use)

</details>

## At a glance

| Item | Value |
| --- | --- |
| Package | `fons-mnemosyne` 0.6.3, ESM, TypeScript strict |
| Licence | AGPL-3.0-only (commercial licensing via [olithm.com](https://olithm.com/?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne)) |
| Runtime | Node.js ≥ 22.5; no database, no cloud account, no required model or embedding key |
| Source of truth | Append-only, hash-chained JSONL ledger plus a content-addressed blob store |
| Derived views | `session.md`, recovery Markdown, pages, summaries, document indexes, context bundles |
| Signature features | Directed memories with six categories and supersede/archive; time × work-type catalog; reversible switch compression; evidence-gated hybrid retrieval; time-range forget/restore; shadow Git code history |
| Verification | 363 automated tests · 362 pass · 1 platform skip (Windows symlink) · 0 fail |
| Benchmarks | CodeLedgerBench exact and natural fixtures · 10,001-document ingest · 43-memory directed-memory fixture · paid baseline `not_run` |
| Measured token savings | 89.2% real session · 96.4% natural fixture (recall@20 1.00, precision@20 0.90, accuracy unchanged) |
| Interfaces | CLI, local HTTP API and dashboard, TypeScript SDK, MCP server, OpenCode recorder |
| Status | v0.6.3 local-first preview; single-user by design |

---

## OlithmRouter · one API for every model

<div align="center">
  <a href="https://olithm.com/?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/dirty1234dirty-dev/fons-mnemosyne/v0.6.3/assets/router-banner-dark.png">
      <img src="https://raw.githubusercontent.com/dirty1234dirty-dev/fons-mnemosyne/v0.6.3/assets/router-banner-light.png" alt="OlithmRouter — unified LLM API gateway: one key for GPT, Claude and Gemini" width="100%">
    </picture>
  </a>
</div>

This project is built and maintained by **OLITHM**. If you need a reliable model endpoint to pair with your agents, [**OlithmRouter**](https://olithm.com/?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne) is OLITHM's unified LLM API gateway: **one API key, one Base URL**, with OpenAI, Anthropic, and Gemini protocols served from the same domain. It routes GPT, Claude, Gemini, Grok, DeepSeek, GLM, Kimi, and more. Codex, Claude Code, Gemini CLI, and OpenCode only need a one-line Base URL change. Stable routing groups, volume-based billing, and per-request traceability.

<p align="center">
  <a href="https://olithm.com/?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne"><b>Website</b></a> ·
  <a href="https://olithm.com/models?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne">Models and live pricing</a> ·
  <a href="https://olithm.com/docs?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne">API docs</a> ·
  <a href="https://github.com/dirty1234dirty-dev/OLAPIConnect">Windows client</a>
</p>

---

## What this is

Most "agent memory" systems keep a summary, a vector index, or a hosted database in the critical path. When the summary is wrong, the index is stale, or the service is unavailable, the memory silently becomes fiction.

Fons-Mnemosyne's takes the opposite approach:

1. **Every event is appended to a hash-chained JSONL ledger.** Sequence numbers, timestamps, event IDs, and hashes are generated by the system — never by the model.
2. **Everything else is a view.** `session.md`, recovery files, pages, summaries, document indexes, and context bundles are derived from verified ledger events and can be rebuilt at any time.
3. **Retrieval must show evidence.** The evidence bundle verifies the hash chain, metadata tip, and blob hashes before emitting bounded excerpts with citations. If the chain is broken, the session is skipped and reported, not "repaired" into a nicer story.
4. **Deletion is reversible by design.** A time-range forget produces an impact report first, writes a tombstone manifest, rebuilds every derived view, and can be restored.
5. **The core is offline.** No telemetry, no cloud sync, no hidden outbound calls. Optional semantic reranking is injected by the caller and falls back deterministically when unavailable.

### What it is not

- Not a hosted SaaS, not a multi-tenant server, not a cross-device sync product.
- Not a semantic knowledge graph: the provenance graph only states which session touched which file, decision, or document.
- Not a document AI pipeline: documents are UTF-8 text; there is no PDF/OCR, image, audio, or cloud connector.
- Not a claim of paid-service superiority. The paid side-by-side remains **`not_run`**; every number below is local and reproducible.

### Who it is for

- Developers who want coding-agent memory that survives restarts without handing the transcript to a hosted service.
- Teams that need a verifiable record of what an agent changed, not just a plausible summary.
- Tool builders who want one memory core behind their own CLI, HTTP service, SDK, or MCP client.
- Researchers who need reproducible, offline benchmarks with a fixed ledger format.

If you need multi-tenant isolation, cross-device sync, PDF/OCR pipelines, or a managed service, this repository is intentionally not that product.

---

## Why it exists

Coding agents have a specific failure mode: they can write 2,000 lines of correct code and still forget the one architectural decision made 40 minutes ago. Chat logs are not memory. Summaries drift. Reconstructed "recovery" is often just plausible-sounding invention.

The design invariants are deliberately strict:

| Invariant | Consequence |
| --- | --- |
| Ledger is the only truth | No derived file is allowed to become a second source of truth. |
| Timestamps and IDs are system-generated | The model cannot backdate or forge an event. |
| Verified before rendered | Broken chains fail closed; Markdown is not regenerated from unverified events. |
| Evidence before answer | Claims carry event IDs; unsupported claims are rejected or flagged. |
| Delete with a receipt | Forget is a dry-run first, then a tombstone; restore is possible. |
| Rebuildable indexes | Pages, document indexes, and graphs can be discarded and rebuilt. |
| Offline core | No key, no network, no vendor account required for the core. |

---

## Feature overview

### 1. Verifiable event ledger

- Append-only JSONL per session with `seq`, `prev_hash`, and `hash`.
- System-generated UTC timestamps and event IDs; dedupe keys.
- Cross-process locks, hard-link reaper guards, torn-write tail repair, stale metadata recovery.
- Crash-safe session creation: a session is staged in a temporary directory and atomically published only after its initial `session.start` event and metadata are durable.
- Large payloads move to content-addressed blobs past a configurable threshold.
- `doctor` verifies the general core without rewriting history.

<p align="center">
  <img src="https://raw.githubusercontent.com/dirty1234dirty-dev/fons-mnemosyne/v0.6.3/assets/concept-ledger.jpg" alt="Append-only ledger: glass event blocks linked by one continuous chain of light" width="100%">
</p>

### 2. Framework-neutral recording

- One recorder accepts user messages, assistant output, reasoning, tool calls, tool results, tool errors, file add/modify/delete, commands, TODOs, checkpoints, compaction, and session errors.
- OpenCode is an optional thin adapter, not a dependency. The core, CLI, HTTP API, SDK, and MCP server work without it.
- Sensitive values are redacted before they reach the ledger: common token formats, `Authorization`/`Bearer` headers, API keys, password assignments, URL credentials, PEM private keys, workspace symlinks, and private paths such as `.env*`, `opencode.json*`, and extensionless `READMe`.
- Private tool calls are suppressed consistently across call, result, and error events, including after a process restart.

### 3. Complete Markdown and recovery

- Every session produces a `session.md` timeline with decisions, open loops, file changes, code snapshots, checkpoints, and event anchors.
- `recovery/<session-id>.md` and `recovery/latest.md` are regenerated on idle, close, dispose, and next startup.
- Startup verifies the ledger before regenerating Markdown. If verification fails, the existing file is left untouched and the error is surfaced.
- Interrupted sessions are recovered **before** new work is accepted by the core CLI, HTTP server, or MCP server. The optional OpenCode adapter reports failure and retries without blocking the host.

### 4. Deterministic pages and key points

- Partitioning by turn, token budget, topic shift, and time gap.
- Rule-based extraction of decisions, TODOs, files, commands, errors, questions, and facts.
- Page cache keyed by ledger sequence and hash revisions; unchanged pages are reused.
- Consolidation merges duplicate key points and reports explicit update candidates without writing to the ledger.

### 5. Hybrid retrieval with evidence gating

- Page, event, and document BM25.
- Provenance graph expansion: session ↔ file / decision / document.
- Evidence bundle with current/historical conflict timelines, superseded decisions, bounded excerpts, and claim-level citations.
- Optional provider-neutral cosine rerank at runtime; vectors are not persisted and provider failure falls back to the local baseline.
- Six-section context budget: working, episodic, archival, graph, evidence, recent transcript.

### 6. Time-range forget and restore

```bash
fons-mnemosyne forget --from 2026-11-20 --to 2026-11-24        # dry-run impact report
fons-mnemosyne forget --from 2026-11-20 --to 2026-11-24 --apply # tombstone + rebuild
fons-mnemosyne restore --latest
```

- Applies to sessions, events, pages, files, code snapshots, core memory, adaptation state, Markdown, recovery views, exports, and statistics.
- Concurrent appends after the impact snapshot are still hidden by the same tombstone.
- Restoring removes the tombstone and rebuilds every view.
- `--hard` currently records intent only; it does not physically rewrite the ledger. This is deliberate: the hash chain and recoverability stay intact until a separate compaction design is proven.

<p align="center">
  <img src="https://raw.githubusercontent.com/dirty1234dirty-dev/fons-mnemosyne/v0.6.3/assets/concept-forget-restore.jpg" alt="Time-range forget and restore: one segment preserved in amber glass on a continuous timeline" width="100%">
</p>

### 7. Shadow Git code history

- A separate shadow repository tracks workspace file contents without touching the real Git index.
- `as-of` restore handles added, modified, deleted, and renamed files on both sides of the rename.
- `undo` restores a range using shadow blob bytes, including binary files.
- Safety snapshots are taken before mutation; if any file fails, affected files are rolled back from safety blobs.
- Rejects symlinks/junctions, path traversal, directory-occupied file paths, empty paths, and impossible dates.
- Does not use `git checkout`, `git apply`, or `--3way`, so the real repository index is never rewritten.

### 8. Document library

- `document.ingest` and `document.delete` are ledger events.
- Content-addressed blobs, deterministic chunking, spaces, versions, delete/revive.
- Index is rebuilt from session tips plus tombstones and fails closed on tampering.
- No 10,000-document cap; no LLM or embedding key; fully offline.
- Text only: md, txt, json, csv, and common source-code extensions.

### 9. Product catalog for customer-service bots

- A separate logical store in the same ledger, not mixed into documents or pages: SKU, name, category, brand, price, specs (key/value), aliases, tags, summary, and details.
- `product.upsert` / `product.archive` events, stable `prd_` IDs from space + SKU, spaces, versions/rev, and soft-delete archive.
- Natural-language detection classifies text locally (no LLM or embedding key): SKU/name/alias matching, price with currency inference, spec changes, new-product and discontinue intent, plus confidence and confirmation flags.
- Detection is read-only by default. `product apply` (CLI), `POST /v1/products/detect` with `apply: true`, or MCP `product_apply` with `confirm: true` is required to write.
- Field-level BM25 search with exact SKU/name boosts; forgotten product events drop out of list/search just like any other memory.

### 10. Profiles and provenance

- `profile` combines core memory, recent decisions, open loops, files, and document statistics with page/document/event sources.
- `graph` states provenance only: which session touched which file, produced which decision, or ingested which document.
- Forget and delete visibility is respected throughout.

### 11. Local platform, not a library-only demo

- Cross-session file-change ledger: list, inspect, and trace every recorded edit by session, path, message, tool call, or keyword, with before/after content, unified diff, hunk ranges, superseded status, and on-disk drift.
- CLI with init, doctor, sessions, records, search, context, memory, evidence, pages, documents, products, profile, graph, forget/restore, code history, adaptation, export, and serve.
- Loopback-only HTTP API with Bearer auth, timing-safe comparison, body limits, structured errors, session lifecycle, and dedupe.
- Token-gated read-only dashboard with HttpOnly cookie, CSP, and HTML escaping.
- Typed TypeScript client with `AbortSignal` and structured API errors.
- MCP stdio server with 50 tools; `createMcpServer(getConfig?)` can embed it in an existing Node process.
- Subpath exports for core, types, MCP, plugin, recorder, adapters, memory, OpenCode types, server, and client.

### 12. Problem-triggered adaptation

Most memory systems either ask onboarding questions or scan every message. This one stays idle.

- Only an explicit problem or correction triggers a candidate.
- Exactly one candidate per visible `user.message`.
- The candidate must cite the recorded source event; the user must confirm explicitly.
- Nothing enters the normal context before confirmation.
- Confirmed preferences live in a compact, managed `adaptation.md` and respect forget/restore.

### 13. Time × work-type catalog and switch compression

- Every page and event is labeled with a work type (`coding`, `debugging`, `planning`, `research`, `writing`, `product`, `operations`, `data`, `general`) by a deterministic bilingual classifier: weighted keywords plus code fences, source-file paths, stack traces, and build/infra commands. No LLM or embedding key.
- `catalog` groups visible pages into hour/day/week/month buckets with filters for time range, session, work type, and keywords. The same `work_type` filter is accepted by `search`, `context`, hybrid `memory`, and `consolidate` across CLI, HTTP API, SDK, and MCP.
- Segment compaction runs on two triggers. When the user starts a different kind of work, every `user.message` write path (recorder, CLI `record`, HTTP `POST /v1/records`) writes a reversible `work_type_switch` compaction before the new message. When the current segment reaches the proactive budget (default 8,000 tokens or 40 events, checked before a `user.message` and at recorder idle), it writes a same-type `proactive_size` compaction so long single-topic conversations are bounded too. Both produce a deterministic extractive summary (requests, decisions, TODOs, files, commands, errors, tokens before/after) with its source event IDs. Context and hybrid memory then carry that summary plus later events instead of replaying the old transcript.
- The summary is guaranteed to use fewer tokens than the segment it replaces (the character budget shrinks deterministically for CJK text); if it would not shrink, no compaction is written. Deduped message replays never trigger it twice, and a work-type switch takes precedence when both triggers match.
- Originals are never deleted. The summary is a pointer: every detail can be traced back through its event IDs in the hash-chained ledger. Tune with `FONS_MNEMOSYNE_SEGMENT_PROACTIVE_TOKENS` and `FONS_MNEMOSYNE_SEGMENT_PROACTIVE_EVENTS` (`0` disables one threshold); disable all with `FONS_MNEMOSYNE_SEGMENT_COMPACTION=0`.
- The direction is inspired by local reversible compression in [Headroom](https://github.com/headroomlabs-ai/headroom); no Headroom code is copied, and work-type segmentation plus per-event anchors are added on top.

### 14. Directed memories and an agent memory contract

- `memory.upsert` / `memory.archive` are first-class ledger events with stable `mem_` IDs, six categories (`preference`, `project`, `rules`, `lesson`, `decision`, `skill`), tags, source, revisions, and soft archive.
- Corrections reuse the same ID. Contradictions pass `supersedes`, so the older record stays auditable and is marked `superseded` instead of being silently overwritten.
- A content-fingerprint check makes retries idempotent; every record carries the event ID that created it.
- Exposed through CLI `memories`, HTTP `/v1/memories`, the SDK, and four MCP tools, plus an MCP prompt that states when to capture, recall, revise, supersede, and archive.
- Context injection adds a bounded `## Directed memories` section only when active memories exist and match the query, so an empty workspace keeps its previous token footprint exactly.
- The direction is inspired by the explicit create/update/delete and contradiction patterns visible in public agent system prompts ([x1xhlol/system-prompts-and-models-of-ai-tools](https://github.com/x1xhlol/system-prompts-and-models-of-ai-tools)); no prompt text or code is copied.

<p align="center">
  <img src="https://raw.githubusercontent.com/dirty1234dirty-dev/fons-mnemosyne/v0.6.3/assets/agent-memory-loop.svg" alt="Directed memory loop: capture into the ledger, fold by revision, inject with a budget, revise by ID, supersede contradictions, archive with a reason" width="100%">
</p>

---

## Architecture

<p align="center">
  <img src="https://raw.githubusercontent.com/dirty1234dirty-dev/fons-mnemosyne/v0.6.3/assets/architecture.svg" alt="Four-layer memory architecture: immutable event log, deterministic extraction with work-type catalog, session memory with reversible compression, retrieval and injection" width="100%">
</p>

```text
Layer 3  Retrieval & injection   BM25 + provenance + evidence + optional cosine
Layer 2  Session memory           core memory · pages · adaptation · compression
Layer 1  Memory extraction        deterministic pages, key points, partitioning
Layer 0  Immutable event log      hash-chained JSONL · shadow Git · transcripts
```

The foundation is the only rule that matters:

> Every derived view can be rebuilt from verified Layer 0 events. Markdown, pages, indexes, recovery views, and context bundles are never the only copy.

<p align="center">
  <img src="https://raw.githubusercontent.com/dirty1234dirty-dev/fons-mnemosyne/v0.6.3/assets/crash-recovery.png" alt="Crash recovery: system durability versus model reconstruction" width="100%">
</p>

This section describes what the code actually does. Every statement maps to a module under `src/core/`; nothing here depends on a hosted component.

### Data flow

```mermaid
flowchart LR
  H["Agent host<br/>OpenCode · CLI · HTTP · SDK · MCP"] -->|"append(event)"| L0["Layer 0<br/>hash-chained JSONL"]
  L0 --> V{"verify<br/>chain · meta tip · blobs"}
  V -->|"ok"| X["Verified event stream"]
  V -->|"broken"| S["Session skipped<br/>and reported"]
  X --> T["Layer 1<br/>turns → pages → key points"]
  T --> M["Layer 2<br/>core memory · compaction · adaptation"]
  X --> G["Provenance graph"]
  X --> E["Evidence claims · conflicts"]
  T --> R["Layer 3<br/>BM25 + graph + evidence + cosine"]
  G --> R
  E --> R
  R --> B["Six-section bundle<br/>bounded tokens · citations"]
  B --> H
  X --> D["Derived views<br/>session.md · recovery · indexes"]
```

| Artifact | Built from | Rebuilt when |
| --- | --- | --- |
| `session.md` | Verified events of one session | Turn end, checkpoint, explicit rebuild, recovery |
| Recovery Markdown | Verified events of an interrupted session | Next startup, before any new session work |
| Pages | Events grouped into turns | Session tip changes, tombstone changes, checkpoint |
| Search index | Pages, events, documents | Revision mismatch, corruption, `rebuild` |
| Document index | `document.ingest` / `document.delete` events | Document revision changes, forget |
| Context bundle | Pages, graph, evidence, transcript | Every retrieval call; never persisted as truth |

### Layer 0 — the immutable ledger

Every state change is one event with a fixed envelope:

| Field | Type | Meaning |
| --- | --- | --- |
| `schema` | `1` | Envelope schema version |
| `event_id` | string | `evt_` + base36 time + 12 random hex characters, generated at append |
| `session_id` | string | Owning session; foreign IDs are a verification failure |
| `seq` | integer | 1-based, strictly increasing per session, no gaps |
| `ts_utc` | ISO-8601 UTC | Generated by the system at append time; never taken from model output |
| `ts_source` | string? | Optional clock-provenance label recorded alongside the system timestamp |
| `type` | string | Event type from the table below |
| `payload` | JSON | Event body; large strings are replaced by blob references |
| `dedupe_key` | string? | Idempotency key for host retries |
| `prev_hash` | string | Previous event hash, or `""` for the first event |
| `hash` | string | SHA-256 of canonical JSON of every field except `hash` |

Canonical JSON sorts keys, so the same logical event always hashes to the same value on every platform. `seq` gaps, duplicate IDs, a wrong `prev_hash`, a recomputed `hash` mismatch, a foreign `session_id`, invalid JSON, or a missing trailing newline are all verification failures.

| Group | Event types |
| --- | --- |
| Session lifecycle | `session.start`, `session.status`, `session.end`, `checkpoint`, `heartbeat`, `error` |
| Conversation | `user.message`, `assistant.message`, `assistant.reasoning`, `note`, `compaction` |
| Tools and files | `tool.call`, `tool.result`, `tool.error`, `file.edit`, `file.changed`, `code.snapshot` |
| Documents | `document.ingest`, `document.delete` |

Strings larger than `BLOB_THRESHOLD_BYTES` (64 KiB by default) are written once to `blobs/<sha256>.txt` and replaced in the payload by `{ "kind": "blob", "id", "bytes", "sha256", "preview" }`. Blob files are content-addressed and written atomically; every read re-checks byte length and SHA-256 before use. This keeps the JSONL small without losing the full tool output, diff, or file body.

### Write path: the only mutation

1. Acquire the per-session `.ledger.lock` (hard-link based, cross-process).
2. Spill oversized payload strings to the blob store.
3. Build the event with `seq = last_seq + 1`, `prev_hash = last_hash`, and a system timestamp.
4. Compute `hash` over canonical JSON without the `hash` field.
5. Append one JSONL line; `fsync` is configurable and on by default.
6. Atomically replace `meta.json` with the new tip (count, sequence, hash).
7. Release the lock.

There is no update or delete operation on events. A wrong event is superseded by a later event, not rewritten.

| Crash point | On-disk result | Recovery behavior |
| --- | --- | --- |
| Before the JSONL append | Ledger and meta unchanged | Nothing to do |
| During the JSONL write | Torn final line or missing newline | Verification reports the torn tail; the session is not silently "fixed" |
| After JSONL, before `meta.json` | One extra valid event, stale meta | Meta count/tip check fails closed; nothing is silently reconciled |
| During `meta.json` replace | Old or new file, never a partial file | Atomic rename leaves one complete version |
| During session creation | Incomplete `.staging-*` directory | Staging is verified and renamed, or removed; it is never exposed as a session |

### Read path: verify before rendering

`verifyReadOnly` re-walks the chain without writing: envelope shape, session identity, duplicate `event_id`, `seq` continuity, `prev_hash`, recomputed `hash`, JSON parse per line, trailing newline, and optionally the `meta.json` tip. Retrieval and Markdown generation use only sessions that pass. A broken session is skipped and reported to the caller; it is not repaired into a nicer story. Verification is linear in events, while the page cache keeps normal retrieval from re-deriving pages on every call.

### Session lifecycle and recording

A new session is built in a random `.staging-*` directory: ledger, first `session.start`, and meta are written there, verified, then renamed into place. If anything fails, the staging directory is removed. Before a new session starts, every open or interrupted session is recovered with system-generated Markdown and a recovery view, or the operation fails closed.

The recorder maps host activity to ledger types:

| Host activity | Ledger event |
| --- | --- |
| User message | `user.message` with message/part identity for dedupe |
| Assistant text | `assistant.message` |
| Reasoning block | `assistant.reasoning` |
| Tool invocation | `tool.call` with redacted input |
| Tool result / failure | `tool.result` / `tool.error` |
| File edit | `file.edit` with real before/after content, patch, or diff |
| Periodic checkpoint | `checkpoint` plus snapshot attempt |

Host retries are deduplicated by message, part, and call identity. Sensitive tool inputs and results are redacted before storage; private paths are recorded as aliases, and their payloads never enter the ledger. `READMe`, `opencode.json`, and `.env*` are excluded from shadow Git. Models cannot write timestamps or event IDs: the recorder ignores model-supplied values and stamps everything at append time.

### Layer 1 — turns, pages, and key points

Events are grouped into turns: a turn starts at a `user.message` and absorbs the following assistant, reasoning, tool, file, snapshot, and checkpoint events until the next user message. Turns are then partitioned deterministically:

| Split condition | Threshold |
| --- | --- |
| Token size | Adding the next turn would exceed 1,400 estimated tokens |
| Time gap | More than 15 minutes between turns |
| Topic shift | At least two turns in the page and cosine similarity of keyword tokens < 0.08 |

Each page stores `title`, `summary`, `text`, start/end timestamps, event and turn IDs, key points, decisions, open loops, entities, files, commands, errors, token estimates, importance, and status (`active`, `stale`, `forgotten`). Key points are typed `decision`, `todo`, `error`, `file`, `command`, `fact`, `question`, or `other`, and capped at 80 per page.

Page caches are keyed by session tip sequence and hash plus a pages checksum. They are reused only while the schema, checksum, and visibility state still match. `ensurePagesForSession` never resurrects an event hidden by a tombstone; a stale cache is rebuilt from visible events or excluded from read-only retrieval.

### Layer 2 — session memory and compression

Core memory is a small managed set of Markdown files, rendered in a fixed order so the prompt prefix stays stable:

| Order | File | Purpose |
| --- | --- | --- |
| 1 | `adaptation.md` | Confirmed, user-approved preferences |
| 2 | `active.md` | Current working state and open loops |
| 3 | `project.md` | Durable project facts |
| 4 | `profile.md` | Durable user/agent profile |

The bundle is capped at 1,200 estimated tokens; empty and template files are skipped and the remainder is clipped deterministically. A one-line ledger/session pointer is appended last. Core memory is not injected automatically: the recorder's system contract is instruction-only, and core files are rendered only on demand (or through query-filtered context bundles). The memory contract itself is injected once per recorder at the tail of the system prompt array, and never re-injected per message.

Problem-triggered adaptation is a three-state machine: `idle` by default, `pending` after an explicit problem or correction visible in `user.message`, and `active` after explicit approval. At most eight candidates may be pending; each candidate points to its source event; a confirmed preference supersedes the one it replaces; a preference whose source event is forgotten disappears from the rendered core. Nothing is written to managed memory without explicit confirmation.

Compaction uses the same hybrid builder with an 800-token budget and page generation disabled, so it compresses existing verified material rather than inventing new material.

### Directed memories and the agent memory contract

Directed memories are stable facts an agent or user chooses to keep, not automatically mined transcript text. Each write is an ordinary event in a helper or caller-supplied session:

| Property | Behavior |
| --- | --- |
| Event types | `memory.upsert`, `memory.archive`; reserved, so generic record APIs cannot forge them |
| Identity | `mem_` ID assigned by the ledger; revisions keep the ID and increment `version` and `rev` |
| Categories | `preference`, `project`, `rules`, `lesson`, `decision`, `skill`; aliases such as `user_preference` and `workflow` normalize |
| Corrections | `memory_id` updates; a contradiction passes `supersedes`, and the older active record renders as `superseded` |
| Archive | Soft delete with a reason; the record stays auditable and can be revived only by a new write |
| Duplicate writes | Content fingerprint over category, title, text, tags, source, and supersedes returns `unchanged` |
| Folding | Every session is verified; the latest visible revision per ID wins; active tombstones hide matching events |
| Reads | List/search by category, status, and keyword; archived and superseded records are excluded by default |
| Context | A separate bounded section and `memory_ids`; injected only when memories exist and match the request |
| Agent contract | The `fons_mnemosyne_memory_contract` prompt tells hosts to capture deliberately, recall before assuming, revise instead of duplicating, and verify every write |

Writes take `memories.lock` under the state directory and create a short-lived helper session only when no session is open. They never edit old rows: the ledger stays append-only and each derived view is rebuilt from verified events.

### Layer 3 — retrieval and injection

Retrieval is deterministic by default and has three candidate sources: pages, events, and document chunks.

| Stage | Behavior |
| --- | --- |
| BM25 | `k1 = 1.5`, `b = 0.75` over tokenized page, event, and document text |
| Field boosts | Title +1.2, summary +0.4, file match +0.8, exact phrase +2.0, then recency and importance |
| Provenance graph | Expands from matched nodes to sessions, files, decisions, and documents; graph evidence adds weight but cannot replace a text hit |
| Evidence gate | Extracts claims, detects current-versus-historical conflicts, retires superseded claims, attaches event citations, and marks unsupported claims |
| Optional cosine | A caller-injected embedding provider reranks candidates; on any failure it warns and falls back to the local score |
| Hybrid score | `bm25 + graphScore × 0.75 + evidenceScore × 0.75 + cosine × 2` |

The final context bundle is split into six sections with fixed budget shares, applied after a small overhead reserve:

| Section | Share | Retained first |
| --- | --- | --- |
| Working memory | 24% | Decisions, open loops, active session pointer |
| Episodic memory | 34% | Best-scoring pages, decisions, errors |
| Archival memory | 16% | Event and document hits |
| Graph provenance | 10% | Connected nodes; edges reserve the remainder |
| Evidence | 11% | Conflicts, retired claims, citations |
| Recent transcript | 5% | Most recent cited events |

Every emitted claim keeps its event IDs. If the chain cannot be verified, retrieval fails closed for that session instead of returning uncited text. The bundle is a rendering of verified state, not a new storage layer.

### Forget and restore: deletion with a receipt

1. A dry run computes the impact report: sessions, events, pages, files, and code snapshots in the range, with optional session scoping.
2. On apply, the impact is recomputed under the adaptation lock, so a concurrent change cannot make the manifest stale.
3. A tombstone manifest is written atomically with the exact event, page, and session IDs.
4. Pages, adaptation core, and the document index are rebuilt from visible events.
5. If any step fails, the manifest and derived views are rolled back.
6. Restore marks the manifest `restored` and rebuilds the affected views.

Visibility is evaluated at read time from active manifests, not by rewriting the ledger. The same hidden-ID set filters pages, event retrieval, evidence, transcript, and adaptation sources. An event appended during a forget is still excluded if it falls inside the tombstoned range. The ledger remains append-only and verifiable throughout.

### Shadow Git code history

Snapshots live in a separate Git repository under the Fons data directory, never in the user's repository. Each snapshot stages the workspace, excludes private files (`READMe`, `opencode.json`, `.env*`) and linked paths, commits with a generated message, and appends a record to `snapshots/index.jsonl`. Snapshots are serialized with a lock and rate-limited by a minimum interval. A snapshot remains valid even if it cannot be linked to a session ledger, so bookkeeping failures do not break the safety net. `as-of` and `undo` restores take a safety snapshot first, refuse linked or conflicting paths, and change no files when the restore cannot be proven safe.

### Cross-session file-change ledger

Every recorded edit remains queryable after the conversation that produced it:

- `file.edit` stores real `before_content` / `after_content`, a unified diff, add/delete counts, and `@@` hunk ranges; oversized bodies become content-addressed blobs.
- `file.changed` covers watcher-observed modifications and deletions.
- Each change links `session_id`, `message_id` (the assistant turn), and `call_id`; when the file event has no message, the query resolves the turn from the matching `tool.call`.
- `superseded` / `superseded_by` mark older edits to the same path. The newest edit per path is compared with the file on disk: `current_state: matches_after | differs | missing | unknown`.
- `differs` means the file changed after the record (including shell edits the recorder never saw); `missing` means the path is gone; `unknown` means no `after_hash` was stored. Redaction happens before hashing, so a secret-bearing file can report false drift; cross-check the recorded diff.
- The layer is read-only: it verifies existing sessions and never rewrites the ledger or workspace.

### Documents

Documents are UTF-8 text. Ingest splits them into 1,200-character chunks with 150 characters of overlap, and refuses documents that would exceed 5,000 chunks, recording each revision as a `document.ingest` event. Deleting records `document.delete`. The index carries a revision derived from the document events and an integrity hash; a mismatch, missing event file, or unparseable record makes the index fail closed and rebuild instead of returning partial results.

### Product catalog

The product catalog is an independent logical store inside the same ledger. `product.upsert` writes a full snapshot of SKU, name, category, brand, summary, details, specs, aliases, tags, and price; `product.archive` marks it archived without deleting history. `product_id` is derived from space + lowercase SKU, so the same SKU in another space is a different product. A dedicated `products.lock` serializes fold-and-append, while forget/restore filters product events exactly like other memory and re-folds visibility.

Natural-language detection is deterministic: it splits sentences, matches known products by SKU, name, or alias, extracts prices (with currency inference), spec assignments and changes, new-product wording, and discontinue intent. It returns a classification, per-change candidates, confidence, `should_store`, and `requires_confirmation`. Detection never writes on its own; the CLI `product apply`, `POST /v1/products/detect` with `apply: true`, and MCP `product_apply` with `confirm: true` are the only write paths.

### Work-type catalog and segment compression

<p align="center">
  <img src="https://raw.githubusercontent.com/dirty1234dirty-dev/fons-mnemosyne/v0.6.3/assets/work-type-catalog.svg" alt="Work-type flow: classify each user message, write a reversible switch compaction only when tokens shrink, then bucket verified pages by time and work type; context uses the summary plus post-switch events" width="100%">
</p>

`src/core/worktypes.ts` classifies text with weighted bilingual keywords plus structural signals (code fences, source-file extensions, stack traces, build/test/infra commands). NFKC + lowercase normalization, CJK substring counting, and word-boundary matching for English. Scores below 3, compact inputs under 8 characters, ambiguous top-two scores, or short low-score inputs return `general`. Confidence is `top / (top + second + 1.5)`, and each result carries `reason` and `signals` for debugging.

Pages vote user-turn classifications weighted by estimated tokens, keep types within 40% of the top score (at most three), and store `work_type`, `work_types`, and `work_type_confidence`. Page-cache validation checks the value domain. When no cache exists, `inferPageWorkTypes` classifies title + summary + text, so catalog and search can filter without materializing pages.

`catalog.ts` buckets visible pages by local-time hour/day/week/month (weeks start Monday), applies time-range, session, work-type, and keyword filters, and returns work-type totals plus `segment_compactions`. The limit is distributed newest-first and `truncated` is explicit. Read paths never rewrite the ledger; the MCP catalog tool is strictly read-only and warns when no fresh page cache exists. CLI `catalog --ensure` may materialize a missing derived page cache, which is still rebuildable from the ledger.

All `user.message` write paths (recorder, CLI `record`, HTTP `POST /v1/records`) plus recorder idle share `compactSegmentOnTurn()`, which rebuilds the current segment without stored state. A compaction fires when either the incoming message indicates a different work type meeting `segmentMinConfidence` while the prior segment meets `segmentMinEvents`/`segmentMinTokens` (`work_type_switch`), or the current segment reaches `segmentProactiveTokens` (default 8,000) or `segmentProactiveEvents` (default 40) (`proactive_size`). A switch takes precedence when both match; proactive thresholds set to `0` disable that dimension. Each compaction event carries `trigger`/`reason`, `proactive_reason`, from/to types, `from_seq`/`to_seq`/`trigger_seq`, source event IDs, counts, tokens before/after, ratio, summary, key points, files, commands, and errors. Character budgets shrink deterministically for CJK text; if the summary would not reduce tokens it is not written, and deduped replays never trigger it twice. `buildContext`, hybrid memory, session Markdown, pages, and catalog recognize both triggers and replace pre-compaction events with the summary chain plus later events; archived pages and search still reach the original detail.

### Interfaces and the shared core

| Interface | Entry point | Uses |
| --- | --- | --- |
| TypeScript SDK | `fons-mnemosyne` package exports | Core ledger, pages, retrieval, forget/restore, code history |
| CLI | `dist/cli.js` | Same core through commands such as `record`, `search`, `forget`, `restore`, `code` |
| HTTP API + dashboard | `dist/server.js` | Same core over local HTTP |
| MCP server | `dist/mcp.js` | Same core as MCP tools for agent hosts |
| Recorder | `dist/recorder.js` | Event capture only; delegates storage to the core |
| OpenCode plugin | `dist/plugin.js` | Thin adapter over the recorder; optional |

There is no second storage implementation behind any interface. If a behavior differs between CLI, HTTP, SDK, and MCP, it is a bug in the adapter, not a separate product.

### Concurrency and failure model

| Resource | Lock | Contention behavior |
| --- | --- | --- |
| Session ledger | `.ledger.lock` per session | Append waits, then fails with a lock error |
| Session creation | Staging directory + rename | Losers see no partial session |
| Recovery | `.recovery.lock` | Serialized regeneration |
| Adaptation / forget | Adaptation lock | Forget re-reads impact inside the lock |
| Shadow Git | `.lock` in snapshots | Second snapshot reports "another snapshot is in progress" |
| Documents | Revision guard | Concurrent revision change aborts the build |

The default posture is fail-closed for the core (broken chain, invalid meta, torn tail, failed manifest rollback) and fail-open only for the optional OpenCode adapter, which records the error, retries later, and never claims recovery succeeded.

### Design tradeoffs and non-goals

- **JSONL over a database.** Appends are simple, diffable, and verifiable without a server; the cost is linear verification and no indexed queries at the storage layer.
- **Deterministic extraction over an LLM summarizer.** Pages and key points are reproducible offline; the cost is that semantic nuance comes from retrieval and optional reranking, not from generated summaries.
- **Soft deletion over physical erasure.** The ledger stays verifiable and restorable; the cost is that a tombstone must be consulted by every reader.
- **Single workspace, single user.** There is no tenant isolation, authentication layer, or sync protocol; those are deliberate non-goals, not missing configuration.
- **No paid-service claim.** The paid baseline is `not_run`; local measurements are the only evidence in this repository.

---

## Token and cache efficiency

The goal is not "use fewer tokens by knowing less". The goal is **the same supported accuracy with less context and a more stable prompt prefix**.

### What is implemented

| Mechanism | Effect |
| --- | --- |
| Idle means idle | No onboarding, no per-message scanning, no candidate generation, no core writes. Idle sessions inject no core-memory or adaptation tokens; only the fixed memory contract and a one-line ledger/session pointer remain. |
| One-time contract injection | The memory contract is appended once at the end of the system prompt array; the host's existing system prefix is not rewritten. |
| Stable ordering | Core memory is always rendered in the same order: adaptation → active → project → profile. Stable prefixes are cache-friendly by construction. |
| Hard budget | Core memory is capped at 1,200 estimated tokens and clipped deterministically; hybrid bundles default to 1,200 tokens (800 for compaction). |
| Revision-keyed page cache | Pages are reused while ledger sequence/hash revisions are unchanged; indexes are rebuilt only when session tips or tombstones change. |
| Six-section compression | Working, episodic, archival, graph, evidence, and recent transcript each get a bounded share; decisions, open loops, errors, and cited facts are retained first. |
| Segment compaction | When the user changes work type or the active segment reaches the proactive budget (default 8,000 tokens / 40 events), the prior segment is replaced in context by a bounded extractive summary; originals remain addressable by event ID, so the saving does not depend on dropping evidence. |
| No hidden model calls | The core needs no LLM or embedding key. Optional cosine reranking runs only if the caller injects a provider; failures fall back locally. |
| Evidence instead of bulk context | Measured on the exact fixture: 7,075 evidence tokens vs 24,336 BM25-event tokens (≈70% fewer) with supported accuracy 1.00 in both. Natural fixture: 12,079 vs 24,289 (≈50% fewer), again 1.00 vs 1.00. |

### What is honestly not claimed

- Fons-Mnemosyne's does not control the model provider's prompt cache. Actual cache-hit rate depends on the host, model, and provider.
- There is no proprietary "cache API" or persistent KV cache in this repository. The claim is narrower: **deterministic budgets, stable prefix ordering, no idle core-memory injection, revision-keyed reuse, and measured token reduction without dropping supported accuracy**.
- Removing context can always hurt some query. That is why the benchmark includes a non-inferiority gate and category-drop checks instead of only reporting a smaller token count.

---

## Measured results

All results are local, synthetic, and reproducible. Artifacts live in [`benchmarks/`](https://github.com/dirty1234dirty-dev/fons-mnemosyne/tree/v0.6.3/benchmarks). The paid commercial baseline is **`not_run`**.

### CodeLedgerBench · exact-selector fixture

| Metric | Evidence bundle | Strongest local baseline (BM25 events) |
| --- | ---: | ---: |
| TAU per 1k tokens | **0.1413** | 0.0333 |
| Supported-accuracy proxy | **1.00** | 1.00 |
| R@20 | **1.00** | 1.00 |
| Rendered evidence precision @20 | **1.00** | 0.406 |
| Contradiction exposure | **1.00** | 0.00 |
| Abstention accuracy | **1.00** | 1.00 |
| Evidence tokens | **7,075** | 24,336 |
| TAU ratio | **4.24×** | 1.00× |
| p50 / p95 latency | **5.84 / 8.43 ms** | 20.27 / 22.70 ms |

28 of 32 prompts embed a gold dedupe selector, and all 22 answerable prompts are selector-assisted. **4.24× is an oracle-assisted upper bound, not a natural-language result.**

### CodeLedgerBench · natural fixture

| Metric | Evidence bundle | Strongest local baseline (BM25 events) |
| --- | ---: | ---: |
| TAU per 1k tokens | **0.0816** | 0.0332 |
| Supported-accuracy proxy | **1.00** | 1.00 |
| R@20 | **1.00** | 1.00 |
| Rendered evidence precision @20 | **0.903** | 0.372 |
| Contradiction exposure | **1.00** | 0.00 |
| Evidence tokens | **12,079** | 24,289 |
| TAU ratio | **2.46×** | 1.00× |

The natural fixture has **0/32 selectors**, but 24/32 prompts still mention a session and 22/32 mention an event role. It is "selector-free", not fully unconstrained. Supported-accuracy delta is 0 in both fixtures, so the acceptance gate is a **−0.05 non-inferiority** check, not a claim of higher raw accuracy.

### Document scale · 10,001 documents

| Metric | Result |
| --- | ---: |
| Documents ingested | **10,001** |
| Ingest throughput | 112 docs/s (89.3 s total) |
| Index rebuild | 1,723 docs/s (5.81 s) |
| Recall@20 | 1.00 (100 marker queries) |
| Query latency | 30.84 ms median · 38.88 ms p95 · 195.96 ms max |
| RSS | 350 MB |
| LLM / embedding key | **not required** |
| Network | **not required** |
| Paid side-by-side | **`not_run`** |

The 100 document queries use unique `record kwN` markers, so this is an ingest/index infrastructure smoke test, not a semantic retrieval-quality claim. Wall-clock timings are machine-dependent.

### Directed memories · 43-memory fixture

| Metric | Result |
| --- | ---: |
| Recall@5 / top-1 / MRR | **1.00 / 1.00 / 1.00** (11 queries) |
| Supersede correctness | **3/3** (old superseded, new active, old never returned) |
| Archived exclusion | **2/2** |
| Category-filter accuracy | **3/3** (rules, decision, skill) |
| Context hit rate / zero-overhead queries | **11/11 / 2/2** |
| Search latency | 2.85 ms median · 3.39 ms p95 |
| LLM / embedding key | **not required** |
| Paid side-by-side | **`not_run`** |

Queries with three or more terms now require at least two matching terms, and ranking prefers records that match more query terms; this keeps a single incidental word from injecting an unrelated memory. Run `npm run bench:memories` to reproduce. The fixture is synthetic and deterministic; it measures recall, contradiction handling, archive exclusion, and context overhead, not LLM answer quality.

### Reproduce

```bash
npm test
npm run bench
npm run bench:natural
npm run bench:docs
npm run bench:memories
```

---

## Quick start

Requirements: Node.js **>= 22.5**. Code history needs `git`; everything else works without it.

### Install from npm

```bash
npm install -g fons-mnemosyne
fons-mnemosyne init
fons-mnemosyne doctor
```

Run it without a global install: `npx fons-mnemosyne doctor`. Use it as a library: `npm install fons-mnemosyne` (ESM, typed exports).

### From source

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

Use the CLI directly:

```bash
npm link                 # from a source checkout: put fons-mnemosyne on PATH
fons-mnemosyne doctor
```

Or without linking:

```bash
node dist/cli.js doctor
npm run fons-mnemosyne -- doctor
```

### Optional OpenCode integration

Only run this if you use OpenCode:

```bash
node dist/cli.js install
node dist/cli.js doctor --opencode
```

The installer creates:

```text
.opencode/plugins/fons-mnemosyne.js
.opencode/skills/fons-mnemosyne/SKILL.md
opencode.json                 # merges mcp["fons-mnemosyne"], backs up before editing
AGENTS.md                     # adds the Fons-Mnemosyne's section (non-global install)
```

If no `opencode.json` exists, it writes `fons-mnemosyne-mcp.json` for manual merging. Restart OpenCode afterwards. The core does not import or require `@opencode-ai/plugin` or `@opencode-ai/sdk`.

### Local API and dashboard

```bash
export FONS_MNEMOSYNE_API_TOKEN="$(openssl rand -hex 24)"
node dist/cli.js serve --port 7437
```

Open `http://127.0.0.1:7437/ui?token=...` once to exchange the token for an HttpOnly, SameSite=Strict cookie. The server binds loopback only unless `--allow-remote` is explicitly passed. There is no TLS, RBAC, or multi-tenancy; put a reverse proxy in front if you need remote access.

```bash
curl -s http://127.0.0.1:7437/v1/status \
  -H "Authorization: Bearer $FONS_MNEMOSYNE_API_TOKEN"

curl -s http://127.0.0.1:7437/v1/search \
  -H "Authorization: Bearer $FONS_MNEMOSYNE_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"query":"ledger","scope":"all","limit":5}'
```

### File changes API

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

### File changes

```ts
const changes = await client.changes({ path: "src/server.ts", includeContent: true });
if (changes.changes[0]) {
  const exact = await client.change(changes.changes[0].event_id);
  console.log(exact.diff, exact.current_state);
}
```

### Work-type catalog

```ts
const week = await client.catalog({ work_type: "coding", granularity: "week", limit: 50 });
console.log(week.buckets, week.segment_compactions);
```

### Directed memories

```ts
const saved = await client.rememberMemory({
  category: "preference",
  title: "Reply language",
  text: "The user prefers Traditional Chinese replies.",
  tags: ["language"],
});
const revised = await client.updateMemoryRecord(saved.memory.memory_id, {
  text: "The user prefers concise Traditional Chinese replies.",
});
const hits = await client.searchMemories("Traditional Chinese");
await client.archiveMemoryRecord(revised.memory.memory_id, { reason: "Replaced by team guideline" });
```

### MCP server

```ts
import { createMcpServer } from "fons-mnemosyne/mcp";

const server = createMcpServer(() => config);
await server.connect(yourTransport);
```

Importing the module does not start a transport or exit the process. The standalone server exposes 50 tools covering status, doctor, sessions, records, checkpoints, search, context, evidence, hybrid memory, consolidation, pages, Markdown, core memory, directed memories, forget/restore, recovery, code history, cross-session file changes, time × work-type catalog, export, documents, products, and adaptation. Every tool declares all four MCP annotations explicitly — `readOnlyHint`, `destructiveHint`, `idempotentHint`, and `openWorldHint` — with `openWorldHint: false` because tools only touch the local workspace.

---

## CLI tour

```bash
# Sessions and records
fons-mnemosyne session start --title "Refactor auth" --agent build --model provider/model
fons-mnemosyne session list
fons-mnemosyne session checkpoint <session-id> --note "Use JSONL" --summary "..."
fons-mnemosyne session close <session-id> --summary-file summary.md
fons-mnemosyne session recover --latest

# Retrieval
fons-mnemosyne search "jsonl ledger" --limit 5
fons-mnemosyne context "current task" --budget 3000
fons-mnemosyne memory hybrid "current task" --budget 3000 --limit 8
fons-mnemosyne evidence "current cache policy" --budget 1200 --limit 12
fons-mnemosyne page build --session <session-id> --force

# Time × work-type catalog
fons-mnemosyne catalog --granularity day --from 2026-12-01 --to 2026-12-11
fons-mnemosyne catalog --work-type coding --granularity week
fons-mnemosyne catalog "earbuds" --work-type product
fons-mnemosyne search "refactor" --work-type coding
fons-mnemosyne context "current task" --work-type planning --budget 3000

# Directed memories
fons-mnemosyne memories add --title "Reply language" --text "Traditional Chinese replies" --category preference --tag language
fons-mnemosyne memories list --category preference
fons-mnemosyne memories update <memory-id> --text "Concise Traditional Chinese replies"
fons-mnemosyne memories archive <memory-id> --reason "Team guideline superseded it"

# Documents
fons-mnemosyne ingest README.md docs/ --space project
cat notes.txt | fons-mnemosyne ingest --stdin --name notes.txt --space inbox
fons-mnemosyne documents list --space project --limit 20
fons-mnemosyne documents delete <doc-id>

# Platform
fons-mnemosyne profile
fons-mnemosyne graph --limit 200
fons-mnemosyne serve --port 7437

# Problem-triggered adaptation
fons-mnemosyne adaptation status
fons-mnemosyne adaptation propose --kind response_style \
  --value "Keep replies concise." \
  --reason "The user reported overly long replies." \
  --source-event <user-message-event-id>
fons-mnemosyne adaptation confirm <candidate-id> --confirm

# Forget / restore
fons-mnemosyne forget --from 2026-11-20 --to 2026-11-24
fons-mnemosyne forget --from 2026-11-20 --to 2026-11-24 --apply
fons-mnemosyne restore --latest

# Code history
fons-mnemosyne code snapshot --message "before refactor"
fons-mnemosyne code restore --mode as-of --at 2026-11-24T12:00:00Z
fons-mnemosyne code restore --mode undo --from 2026-11-24T12:00:00Z --to 2026-11-24T13:00:00Z

# File changes across conversations
fons-mnemosyne changes list --path src/server.ts --query catalog --full
fons-mnemosyne changes show <event-id> --full
fons-mnemosyne changes file src/server.ts --from 2026-11-20 --to 2026-11-30

# Export
fons-mnemosyne export <session-id> --format md --out session.md
```

Date-only `--from`/`--to` values expand to the full local day; values with a time or `Z` are parsed as given. Ledger timestamps are always UTC ISO.

---

## Data layout

```text
.fons-mnemosyne/
  workspace.json
  core/
    profile.md          # stable user facts
    project.md          # architecture, conventions, commands
    active.md           # current goals, decisions, open loops
    rules.md            # memory rules
    adaptation.md       # confirmed problem-triggered preferences
  sessions/<session-id>/
    meta.json           # metadata and last seq/hash
    events.jsonl        # append-only hash-chained ledger
    pages.jsonl         # derived pages
    session.md          # complete derived view
    summary.md          # optional derived summary
  tombstones/           # forget manifests
  recovery/             # per-session and latest recovery views
  snapshots/            # shadow Git repository and snapshot index
  state/                # current session, external map, API token, adaptation state
  index/documents.json  # rebuildable document index
  blobs/                # content-addressed large payloads and documents
  logs/recorder.log
```

`FONS_MNEMOSYNE_HOME` moves the data root outside the workspace; the shadow Git repository excludes it either way.

---

## Security and privacy

- Local by default. No telemetry, no cloud sync, no built-in outbound traffic. Only the loopback HTTP server/client and any embedding provider you explicitly inject can make network calls.
- Loopback-only API binding; Bearer token with timing-safe comparison; `--allow-remote` required for non-loopback.
- Token values are never printed. File-loaded tokens show the file path only.
- Redaction covers common token formats, Authorization/Bearer headers, API keys, password/secret assignments, URL credentials, sensitive query parameters, PEM private keys, workspace symlinks/junctions, and private paths.
- A read-only verification path is used by CLI, HTTP, MCP, and Markdown regeneration. Verification does not repair torn tails or rewrite metadata.
- Shadows Git stores workspace file contents. Exclude sensitive files; rotating exposed credentials is still your responsibility.
- Soft deletion does not physically erase the ledger or content-addressed blobs. True compliance deletion needs a separate compaction/rewrite process, which is roadmap work.
- The API has no TLS, RBAC, rate limiting, or multi-tenancy. Do not expose it directly to the internet.

### Reporting a vulnerability

Do not open a public issue with working exploit details. Report privately through the contact link at [olithm.com](https://olithm.com/?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne), include the affected version and a minimal reproduction, and allow time for a fix before disclosure. Never include live credentials, tokens, or private workspace contents in a report.

---

## Local capability comparison (no cloud features)

This table compares only local/self-hosted capabilities. Cloud-only features (hosted connectors, cloud console, RBAC, PDF/OCR) are out of scope. The paid side-by-side is **`not_run`**.

| Capability | Commercial self-host baseline (public info, 2026-11) | This project | Local evidence |
| --- | --- | --- | --- |
| Engine source | OSS repo is mostly client/docs/visualization; self-host engine is a closed binary | All TypeScript source, built from this repo | `src/core/*`, `npm test` |
| Document cap | 10,000 documents on self-host | No 10,000 cap; tested with 10,001 | `npm run bench:docs` |
| LLM/embedding key | At least one LLM key required | Core needs neither; offline BM25 + deterministic chunks | `llm_key_required: false`, `network_required: false` |
| Document ingest | Closed engine; OSS layer has no ingest | Ledger events, content-addressed blobs, spaces, versions, delete/revive | `src/tests/documents.test.ts` |
| Product / support knowledge | Requires an external database or cloud structured store | Independent product catalog in the same ledger: `product.upsert`/`product.archive`, stable SKU IDs, specs, price, BM25 search, NL detection with confirm-gated writes | `src/tests/products.test.ts` |
| Namespace isolation | Namespaces | Spaces (1–64 chars, no control chars or slashes) | Same |
| Profiles | Yes | `profile` CLI / `GET /v1/profile` with page/document/event sources | `src/tests/profile.test.ts` |
| Temporal / relations | Temporal graph in the engine | Provenance graph + evidence conflict timeline; not a semantic KG | `src/tests/graph.test.ts`, `memory.test.ts` |
| Context compression | Engine-internal | Six-section token budget + priority extraction + deterministic consolidation + reversible work-type switch and proactive-size segment compaction | `src/tests/memory.test.ts`, `segment-compaction.test.ts` |
| Time × work-type retrieval | Not exposed | Deterministic bilingual classifier, hour/day/week/month catalog, `work_type` filters on search/context/memory/consolidate | `src/tests/catalog.test.ts`, `worktypes.test.ts` |
| API / SDK | Cloud API/SDK; no self-host OSS dashboard | Local HTTP API, TypeScript client, MCP, CLI | `src/tests/server.test.ts` |
| Dashboard | Cloud console; no self-host OSS dashboard | Token-gated read-only dashboard (HttpOnly cookie, CSP, escaping) | Same |
| Auditability | Closed engine internals | Hash-chained ledger, `doctor`, fail-closed verification, rebuildable indexes | `src/tests/ledger.test.ts`, `documents.test.ts` |
| Telemetry | Self-host binary telemetry by default | None built in; no cloud sync | `network_required: false` |

**Gap statement:** this project has local hybrid retrieval, evidence gating, provenance, and optional runtime cosine reranking, but no persistent embedding index, no semantic knowledge graph, no actual Zep/Graphiti/Letta backend, and no PDF/OCR or cloud connectors. Cloud features and operational scale are not compared. Paid superiority is not claimed.

---

## Roadmap

- **Phase 2:** persisted embedding fields, hierarchical summaries, stronger cross-page consolidation, real semantic evaluation.
- **Phase 3:** incremental snapshot indexing, interactive conflict resolution, snapshot retention policy, UI links from `file.edit` to snapshots.
- **Phase 4:** optional Zep/Graphiti episode adapter.
- **Phase 5:** optional Letta memory-block adapter with ledger-first conflict handling.
- **Phase 6:** true `forget --hard` compaction with deletion proof, encryption at rest, field-level exclusion, audit reports.
- **Phase 7:** interactive TUI, dashboard page/document expansion and diff viewer, multi-workspace search, fuller `doctor --fix`.

See [`docs/ROADMAP.md`](https://github.com/dirty1234dirty-dev/fons-mnemosyne/blob/v0.6.3/docs/ROADMAP.md) for the detailed, evidence-oriented checklist.

---

## Repository structure

```text
fons-mnemosyne/
├── src/
│   ├── core/            # ledger, sessions, pages, search, memory, evidence, documents,
│   │                    # tombstones, code history, profile, graph, adaptation, config, util
│   ├── adapters/        # optional OpenCode types
│   ├── tests/           # 363 node:test cases
│   ├── cli.ts           # CLI
│   ├── server.ts        # loopback HTTP API + dashboard
│   ├── client.ts        # typed TypeScript client
│   ├── mcp.ts           # MCP stdio server + embeddable factory
│   ├── recorder.ts      # framework-neutral recorder
│   └── plugin.ts        # optional OpenCode plugin
├── docs/
│   ├── ARCHITECTURE.md  # data model, event flow, retrieval, deletion, recovery
│   └── ROADMAP.md
├── benchmarks/          # reproducible reports and per-query evidence
├── prompts/             # system contract, checkpoint, compaction prompts
├── scripts/             # demo, benchmarks, fixture generation, package smoke test
├── assets/              # hero, concept art, architecture and recovery diagrams
├── package.json
├── tsconfig.json
├── LICENSE              # AGPL-3.0-only
└── NOTICE
```

---

## Development

```bash
npm install
npm test                 # 363 tests (362 pass, 1 skipped on Windows symlink EPERM)
npm run test:package     # pack, install in a clean consumer, verify CLI/API/MCP/SDK
npm run demo             # full flow in a temporary workspace; -- --keep keeps it
npm run bench            # exact fixture
npm run bench:natural    # natural fixture
npm run bench:docs       # 10,001-document ingest/search
node dist/cli.js doctor
```

Tests use isolated temporary workspaces and never touch your project data.

### Contributing

Issues and pull requests are welcome. Before opening a PR:

- Run `npm test`, `npm run test:package`, and `npm run demo`; include the exit codes in the PR.
- Keep the ledger format compatible or bump the schema explicitly; never rewrite an existing event to make a test pass.
- Add a regression test for every behavior change, especially around locking, torn tails, and tombstone visibility.
- Do not commit real workspace data, tokens, private paths, or benchmark fixtures that contain either.
- Keep the three READMEs aligned when a user-facing behavior changes; documentation drift is treated as a bug.

The project is maintained by OLITHM. For commercial support or licensing, use the contact link at [olithm.com](https://olithm.com/?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne).

---

## FAQ

**Does Fons-Mnemosyne's call a model?**
No. The core needs no model or embedding key. Only an explicitly injected embedding provider can add cosine reranking, and any failure falls back to the deterministic local score.

**Do I need OpenCode to use it?**
No. The CLI, local HTTP API, TypeScript SDK, MCP server, and recorder all use the same core. The OpenCode plugin is an optional adapter.

**Where is my data stored?**
In `.fons-mnemosyne/` inside the workspace, or under `FONS_MNEMOSYNE_HOME` if that variable is set. The ledger is `sessions/<id>/events.jsonl`; everything else is derived.

**Why do you say 363 tests when 362 pass?**
One test is skipped on Windows because creating a symlink requires a privilege the test runner does not assume. A skip is not a pass and not a failure; the count is stated exactly.

**What happens if the process crashes during a write?**
The append is locked, fsynced, and committed with an atomic metadata replace. A torn final line or an inconsistent meta tip is detected by verification; the session is not silently repaired. Interrupted sessions are regenerated from verified events before new work starts.

**Can I permanently erase a time range?**
Forget is soft deletion: the ledger stays append-only and the derived views hide the range through a tombstone manifest. Physical erasure is not implemented and is listed as roadmap work.

**Is it production-ready?**
It is a v0.6.3 local-first preview for single-user workspaces. It has no TLS, authentication, rate limiting, or multi-tenancy; do not expose the API to the internet.

**Can I use it in a closed-source product?**
The licence is AGPL-3.0-only. A closed-source or hosted commercial use needs a separate licence; contact OLITHM through [olithm.com](https://olithm.com/?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne).

---

## Search terms

Fons-Mnemosyne's is also found under these descriptions: **AI agent memory**, **LLM long-term memory**, persistent memory for AI agents, chat and coding-session memory, **MCP memory server**, explicit MCP tool annotations, local-first RAG, hybrid BM25 search, event-sourced audit log, **context compression**, **memory compaction**, token-efficient memory, conversation summarization, **time × work-type memory catalog**, time-based memory retrieval, work-type classification, work-type switch and proactive segment compaction, prompt-cache-friendly memory, context window management, session recovery, time-range forget/restore, shadow Git code history, provenance and evidence-gated retrieval, and offline search without a required vector database (no SQLite, no hosted vector store). It is usable from OpenCode, Claude Code, Codex, Cursor, and any MCP-capable host through the MCP server or CLI.

---

## Further reading

- [`docs/ARCHITECTURE.md`](https://github.com/dirty1234dirty-dev/fons-mnemosyne/blob/v0.6.3/docs/ARCHITECTURE.md) — data model, event flow, retrieval, deletion, recovery, plugin and MCP details.
- [`docs/ROADMAP.md`](https://github.com/dirty1234dirty-dev/fons-mnemosyne/blob/v0.6.3/docs/ROADMAP.md) — evidence-oriented roadmap and acceptance criteria.
- [`memory_architecture.html`](https://github.com/dirty1234dirty-dev/fons-mnemosyne/blob/v0.6.3/memory_architecture.html) — public architecture report, including the local-only comparison and the `not_run` paid baseline.
- [`prompts/`](https://github.com/dirty1234dirty-dev/fons-mnemosyne/tree/v0.6.3/prompts/) — system contract, checkpoint and compaction prompts.
- [`benchmarks/`](https://github.com/dirty1234dirty-dev/fons-mnemosyne/tree/v0.6.3/benchmarks/) — reproducible reports and per-query evidence.

---

## Contributors

<!-- contributors:start -->
<p align="center">
  <a href="https://github.com/dirty1234dirty-dev" title="dirty1234dirty-dev (35)"><img src="https://avatars.githubusercontent.com/u/317493478?v=4&s=96" width="56" height="56" alt="dirty1234dirty-dev"></a>
</p>
<!-- contributors:end -->

Every contributor is listed with their contribution count in [CONTRIBUTORS.md](https://github.com/dirty1234dirty-dev/fons-mnemosyne/blob/v0.6.3/CONTRIBUTORS.md). The wall is regenerated from the GitHub contributors API by [`.github/workflows/contributors.yml`](https://github.com/dirty1234dirty-dev/fons-mnemosyne/blob/v0.6.3/.github/workflows/contributors.yml); send a signed-off pull request to join it.

## Community

- [Contributing guide](https://github.com/dirty1234dirty-dev/fons-mnemosyne/blob/v0.6.3/CONTRIBUTING.md)
- [Code of Conduct](https://github.com/dirty1234dirty-dev/fons-mnemosyne/blob/v0.6.3/CODE_OF_CONDUCT.md)
- [Security policy](https://github.com/dirty1234dirty-dev/fons-mnemosyne/blob/v0.6.3/SECURITY.md)
- [Support](https://github.com/dirty1234dirty-dev/fons-mnemosyne/blob/v0.6.3/SUPPORT.md)
- [Contributors wall](https://github.com/dirty1234dirty-dev/fons-mnemosyne/blob/v0.6.3/CONTRIBUTORS.md)
- [Changelog](https://github.com/dirty1234dirty-dev/fons-mnemosyne/blob/v0.6.3/CHANGELOG.md)
- [Share your integration](https://github.com/dirty1234dirty-dev/fons-mnemosyne/issues/new?template=use_case.yml)
- [GitHub Discussions](https://github.com/dirty1234dirty-dev/fons-mnemosyne/discussions)
- [Sponsor this project](https://www.olithm.com/me) — credit top-ups are usable through the OlithmRouter relay, and the top-up itself counts as sponsorship
- [Buy Me a Coffee](https://buymeacoffee.com/dirty1234dj) — one-off support

## Acknowledgements

The design references [Zep](https://github.com/getzep/zep), [Letta](https://github.com/letta-ai/letta), and [Graphiti](https://github.com/getzep/graphiti) as conceptual prior art. No code is vendored and no integration is claimed. Thanks to the open-source agent-memory community for the discussions that shaped the four-layer model.

---

## License and commercial use

Copyright **OLITHM**. Licensed under **GNU AGPL-3.0-only**; see [`LICENSE`](https://github.com/dirty1234dirty-dev/fons-mnemosyne/blob/v0.6.3/LICENSE) and [`NOTICE`](https://github.com/dirty1234dirty-dev/fons-mnemosyne/blob/v0.6.3/NOTICE).

AGPL permits commercial use. If you need a commercial license, support, or integration services, contact [OLITHM](https://olithm.com/?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne). If you distribute a modified version or offer it as a network service, the AGPL source-availability obligations still apply.

---

## Star history

<p align="center">
  <a href="https://star-history.com/#dirty1234dirty-dev/fons-mnemosyne&Date">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=dirty1234dirty-dev/fons-mnemosyne&type=Date&theme=dark">
      <img src="https://api.star-history.com/svg?repos=dirty1234dirty-dev/fons-mnemosyne&type=Date" alt="Star history of fons-mnemosyne" width="600">
    </picture>
  </a>
</p>

## More from OLITHM

<p align="center">
  <a href="https://olithm.com/?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne"><b>OLITHM website</b></a> ·
  <a href="https://github.com/dirty1234dirty-dev?tab=repositories">More GitHub projects</a>
</p>

If you need a unified LLM API gateway, a Windows client, automation, or custom agent tooling, start at [olithm.com](https://olithm.com/?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne).

---

**Paid commercial baseline: `not_run`.** All performance figures above are local, synthetic, and reproducible. They are not a claim of superiority over any paid service.
