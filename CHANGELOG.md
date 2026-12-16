# Changelog

All notable changes to Fons-Mnemosyne's are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.6.3] - 2026-12-17

### Added

- Proactive segment compaction: `compactSegmentOnTurn()` now also writes a same-type `proactive_size` compaction when the active segment reaches `segmentProactiveTokens` (default 8000, `FONS_MNEMOSYNE_SEGMENT_PROACTIVE_TOKENS`) or `segmentProactiveEvents` (default 40, `FONS_MNEMOSYNE_SEGMENT_PROACTIVE_EVENTS`). Thresholds are checked before `user.message` writes and at recorder idle; `0` disables one dimension, and a work-type switch takes precedence when both triggers match. Payload records `trigger`/`reason`, `proactive_reason`, from/to work type, and source event IDs.
- Derived views — `buildContext`, hybrid memory, `session.md`, pages, and catalog — recognize both segment-compaction triggers and keep the same reversible summary-chain reconstruction.
- Skill, AGENTS block, recorder system contract, MCP tool descriptions, and shipped prompts now spell out proactive recall trigger conditions (continuation/resume/existing work, bilingual keywords, 600–1200 token budget) and proactive compaction/checkpoint guidance.

### Changed

- `compactOnWorkTypeSwitch` was replaced by `compactSegmentOnTurn`; all `user.message` write paths plus recorder idle share it.
- Retrieval now normalizes English morphology (`deploy`/`deployed`/`deploying`) and uses boundary-safe token sets for directed memories, pages, events, documents, and query-match bonuses, removing substring false positives such as `cat` matching `category`.
- Multi-term queries require coverage (`minimumQueryMatches`) across `searchPages`, `searchEvents`, `searchDocuments`, `searchMemories`, and `buildContext`; a single hyphenated/dotted identifier is treated as an exact lookup so shared parts cannot match unrelated records. `buildContext` ranks matching core files and transcript events, keeps selected transcript chronological, and omits everything for queries with no searchable terms.
- Queries without indexable tokens now return no hits instead of every page, event, document, or directed memory.
- MCP tool descriptions and the memory contract/skill/AGENTS trigger text now state concrete call triggers, query specificity, and coverage behavior.
- Benchmark artifacts and verify snapshots were regenerated with the same package version and new core tree hash (exact TAU ratio 4.24×, natural 2.46×; both accepted).

### Fixed

- Benchmark code identity no longer depends on source line endings: `CORE_TEMPLATES` joins explicit lines with `\n`, so CRLF and LF checkouts compile to byte-identical `dist/core` output and the same core tree hash.

## [0.6.2] - 2026-12-15

### Changed

- Memory is pull-only and relevance-gated. `systemContract()` no longer injects core memory files and now carries only the instruction contract plus a ledger pointer; `compactionContext()` queries with the last user message under an 800-token budget and injects nothing when there is no query.
- `buildContext` filters core memory files and recent transcript events against query tokens, so unrelated memory is not rendered into context bundles.
- MCP `fons_mnemosyne_context` and `fons_mnemosyne_memory` default budgets drop from 3,000 to 1,200 tokens. `fons_mnemosyne_recover` with `latest: true` caps `latest_markdown` at 8,000 characters; the full transcript is returned only when `full_markdown: true` is passed, and `fons_mnemosyne_session_markdown` is documented as explicit-request only.
- Install templates (skill and `AGENTS.md`) now instruct pull-only recall with small budgets instead of dumping all memory or full transcripts.

### Fixed

- Leaked DSML tool-call markup (`｜DSML｜` and `|DSML|` invoke/parameter tags) is redacted from every prompt-facing derived view — `session.md`, recovery Markdown, pages, search hits, context bundles, hybrid memory, compaction, system contract, and MCP responses — while the raw hash-chained ledger keeps the original bytes.
- Benchmark artifacts and verify snapshots were regenerated for 0.6.2 with the new package version and core tree hash.

## [0.6.1] - 2026-12-13

### Added

- `mcpName` in `package.json` plus `server.json`, so the server can be published to the official MCP Registry (`io.github.dirty1234dirty-dev/fons-mnemosyne`); `.github/workflows/publish-mcp.yml` publishes over GitHub OIDC after an npm release.

## [0.6.0] - 2026-12-13

### Added

- `fons-mnemosyne-mcp` bin entry for `dist/mcp.js`, so MCP hosts that spawn `command`/`args` start the server without a wrapper.

## [0.5.0] - 2026-12-12

### Added

- `skill` as a sixth directed-memory category for reusable procedures; aliases such as `workflow`, `runbook`, `playbook`, and `procedure` normalize on write. Tags act as triggers, and the text holds steps plus validation.
- `npm run bench:memories` builds a deterministic 43-record fixture and measures recall@5, top-1 accuracy, MRR, supersede correctness, archive exclusion, category filtering, context hit rate, zero-overhead irrelevant queries, and search latency. The artifact is `benchmarks/latest-memories.json`.

### Changed

- Directed-memory search requires at least two matching terms for queries with three or more terms, and ranks by matched-term count before weighted field score. This stops a single incidental word from injecting an unrelated memory into context; single- and two-term behavior is unchanged. Measured by the new benchmark (recall@5 1.00, zero-overhead queries 2/2).
- Queries with no indexable tokens (punctuation, unsupported scripts) return no matches instead of every memory; only an empty query still browses recent records.

### Fixed

- Updating a memory whose `supersedes` target is already superseded no longer fails. Only an explicit `supersedes` patch is validated, and a supersede cycle is rejected.
- Duplicate query terms no longer inflate memory scores or weaken the coverage rule.
- Context bundles collapse control characters and ANSI escapes in memory fields, so stored text cannot fabricate sections or inject terminal output.
- HTTP maps an invalid memory `status` or malformed `supersedes` value to 400 instead of 500.
- Helper sessions created by directed-memory writes now close before the memory lock is released, avoiding spurious `session_closed` errors for concurrent writers.
- Forgotten (tombstoned) memory payloads can no longer break list/search; revision accounting still advances past them.

## [0.4.0] - 2026-12-12

### Added

- Directed memories: append-only `memory.upsert` / `memory.archive` events with stable `mem_` IDs, five categories (`preference`, `project`, `rules`, `lesson`, `decision`), tags, source, revisions, soft archive, and `supersedes` for contradictions. Folded from verified sessions; forgotten and tombstoned writes drop out of list/search like other derived views.
- Memory API across the stack: CLI `memories list|add|update|show|archive`, `GET/POST/DELETE /v1/memories*`, SDK `memories()`/`searchMemories()`/`rememberMemory()`/`updateMemoryRecord()`/`archiveMemoryRecord()`, and four MCP tools (`remember`, `memories`, `memory_get`, `forget_memory`).
- MCP prompt `fons_mnemosyne_memory_contract` documents capture, recall, revise-by-ID, supersede, archive, and verify-write behavior for agents.
- Context bundles gain a budgeted `## Directed memories` section and `memory_ids`; it appears only when active memories exist and match the query, so benchmark output is unchanged without memories.
- New `assets/agent-memory-loop.svg` lifecycle diagram and a 2.4 architecture-report section.

### Changed

- MCP `fons_mnemosyne_catalog` is strictly read-only: the `ensure` argument was removed and the tool never materializes page caches, matching its `readOnlyHint`. Use page build, checkpoint, or CLI `catalog --ensure` to materialize a missing cache.
- `work_type_switch` compaction now records `event_ids_truncated` when the source segment exceeds the 400-ID payload cap while keeping `event_count` exact.
- `listSegmentCompactions` rejects non-positive or non-finite limits and reversed time ranges instead of silently clamping them.

### Fixed

- Removed a duplicate `summary` field from event search haystacks.

### Docs

- Added a four-layer architecture diagram, an agent directed-memory loop diagram, and a work-type catalog / switch-compression flow diagram.
- All four READMEs now summarize the 0.4.0 directed-memory capabilities and embed the new diagram.
- The architecture report gains section 2.4 and 3.3.4, repaired figure references, and renumbered figures.

## [0.3.0] - 2026-12-11

### Changed

- Every MCP tool now declares all four boolean annotations — `readOnlyHint`, `destructiveHint`, `idempotentHint`, and `openWorldHint` — with `openWorldHint: false` for the local-only server. Read-only tools are explicitly non-destructive, destructive write tools are never marked read-only, and product apply now reports its archive side effect. This matches MCP/OpenAI directory requirements that reject missing or non-boolean hints.

### Added

- Time × work-type retrieval: a deterministic bilingual classifier labels pages and events with `coding`, `debugging`, `planning`, `research`, `writing`, `product`, `operations`, `data`, or `general`; `catalog` buckets visible pages by hour/day/week/month and filters by time range, session, work type, and keyword. Exposed through CLI `catalog`, `GET /v1/catalog`, SDK `catalog()`, and MCP `fons_mnemosyne_catalog`; `work_type` also filters search, context, hybrid memory, and consolidation.
- Reversible work-type switch compression: when the user starts a different kind of work, every `user.message` write path (recorder, CLI `record`, HTTP `POST /v1/records`) appends a `work_type_switch` compaction with a deterministic extractive summary, source event IDs, and token accounting; context and hybrid transcripts replace the pre-switch segment with that summary while originals remain in the ledger. The summary must use fewer tokens than the segment it replaces (CJK budgets shrink deterministically); deduped replays never trigger it twice. Configurable with `FONS_MNEMOSYNE_SEGMENT_*`; inspired by Headroom's local reversible compression.
- Cross-session file-change ledger: `file.edit`/`file.changed` events are queryable by session, path, message, tool call, date, or keyword with before/after content, unified diff and hunk ranges; `superseded` and `current_state` expose overwritten records and on-disk drift. Exposed through CLI `changes list|show|file`, `GET /v1/changes`, SDK `changes()`/`change()`/`fileChanges()`, and three read-only MCP tools.
- Independent product catalog for customer-service bots: `product.upsert`/`product.archive` ledger events, stable space+SKU IDs, specs, prices, aliases, tags, archive, and field-level BM25 search.
- Deterministic natural-language product-change detection (SKU/name/alias matching, price and currency inference, spec changes, new-product and discontinue intent) exposed through CLI `product detect|apply|add|list|show|search|archive`, `/v1/products*`, SDK methods, and six MCP tools; writes require explicit confirmation.

### Security

- The MCP server exposes 46 tools, of which 27 are read-only and 6 are destructive; every tool declares `openWorldHint: false` and no tool performs network egress.

## [0.2.0] - 2026-12-06

### Added

- Append-only, hash-chained JSONL ledger with canonical JSON hashing, sequence continuity checks, torn-tail detection, and fail-closed verification.
- Deterministic turn and page partitioning with key-point extraction, plus a six-section core memory budget and one-time contract injection.
- Problem-triggered adaptation with an explicit approval state machine; no silent prompt rewriting.
- Hybrid retrieval combining BM25, graph proximity, evidence scoring, and an optional cosine fallback.
- Evidence layer with claims, conflicts, retired claims, citations, and a provenance graph.
- Time-range forget and restore through tombstone manifests, with impact reporting, rollback, and adaptation-lock coordination.
- Shadow Git history in a separate repository with private exclusions, as-of reads, undo, and safety snapshots.
- UTF-8 document library with 1,200-character chunks, 150-character overlap, revision tracking, and integrity checks.
- CLI, HTTP API, SDK surface, and MCP server over one framework-neutral core.
- Session recorder and derived Markdown/session views that rebuild from the ledger after interruptions.
- English, Traditional Chinese, and Russian READMEs; architecture report; offline SVG badges; concept figures.
- Community standards: CONTRIBUTING, CODE_OF_CONDUCT, SECURITY, SUPPORT, issue forms, PR template.
- Automated contributor wall generated from the GitHub contributors API.

### Security

- No network calls are required for core memory operations, retrieval, or verification.
- Secrets scanning guidance and a private vulnerability reporting path are documented in `SECURITY.md`.

[Unreleased]: https://github.com/dirty1234dirty-dev/fons-mnemosyne/compare/v0.6.3...main
[0.6.3]: https://github.com/dirty1234dirty-dev/fons-mnemosyne/compare/v0.6.2...v0.6.3
[0.6.2]: https://github.com/dirty1234dirty-dev/fons-mnemosyne/compare/v0.6.1...v0.6.2
[0.6.1]: https://github.com/dirty1234dirty-dev/fons-mnemosyne/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/dirty1234dirty-dev/fons-mnemosyne/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/dirty1234dirty-dev/fons-mnemosyne/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/dirty1234dirty-dev/fons-mnemosyne/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/dirty1234dirty-dev/fons-mnemosyne/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/dirty1234dirty-dev/fons-mnemosyne/releases/tag/v0.2.0
