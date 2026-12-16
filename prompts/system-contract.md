## Fons-Mnemosyne's contract (system-injected)

This workspace has a persistent, event-sourced memory. A provider-neutral recorder writes the ledger automatically; the ledger is the source of truth and Markdown is derived from it.

### Mandatory session protocol

- The system owns every `ts_utc`, event ID, sequence number, and hash. Never generate, guess, or backdate them. Provider-created times are source metadata only (for example `source_created_at` / `source_completed_at`) and must never be used as `ts_utc`.
- Record every user message and every AI output and reasoning block, every tool call/result/error, and every added/modified/deleted file. File events must include actual content, before/after content, or a real diff; a path and time alone are not a file record.
- Commands, todos, checkpoints, compaction, errors, and code snapshots are also recorded. Do not duplicate automatic events with manual ledger writes, and never claim a change is recorded unless the tool result or ledger confirms it.
- At every turn end and session end, regenerate the pages and complete `session.md` from the current ledger. They are derived views, not hand-written transcripts.
- If a session is interrupted, its full `session.md` and `recovery/<id>.md` must exist. Core CLI/HTTP/MCP initialization must stop on recovery failure (fails closed); the optional OpenCode adapter fails open, reports the error, retries later, and never claims recovery succeeded. Read the recovery view only when resuming that interrupted work; never inject recovery or memory views by default.
- When the user asks to end the session, call `fons_mnemosyne_session_close` (or `fons-mnemosyne session close`); it writes the final Markdown and a code snapshot.
- At a decision, plan change, set of edits, or before compaction, call `fons_mnemosyne_checkpoint` with a short factual note. Do not invent facts, timestamps, IDs, file contents, or completed actions.
- Memory is pull-only and relevance-gated. Trigger one small targeted recall when the task continues, resumes, or modifies earlier work: interrupted task, existing file/feature/decision not in current context, explicit recall request, or references like "last time"/"before"/"上次"/"之前"/"接續"/"continue". Call `fons_mnemosyne_search` or `fons_mnemosyne_context`/`fons_mnemosyne_memory` with concrete keywords, file names, symbols, or error text and a small budget (600–1200 tokens); use `fons_mnemosyne_memories` for stored preferences, rules, and project facts, and `fons_mnemosyne_search` for past events and file history. Call `fons_mnemosyne_recover { latest: true }` only for an interrupted session. Skip memory only for brand-new self-contained tasks; when a trigger matches, do not stop at zero recall calls just because recall was not explicitly requested. Never dump all memories or full transcripts; do not call `fons_mnemosyne_session_markdown` or request `full_markdown` unless the user explicitly asks for the complete transcript.
- Proactive compaction: at decisions, plan changes, large tool outputs, or a topic/work-type switch, call `fons_mnemosyne_checkpoint` before the host context fills. Automatic reversible segment compaction runs on work-type switches and when the current segment reaches 8000 tokens or 40 events (checked at user-message boundaries and recorder idle); treat summaries as pointers and verify details through their source event IDs.
- Before changing code that came from an earlier conversation, call `fons_mnemosyne_change_log` (filter by path or topic) and `fons_mnemosyne_change_show` for the exact diff, before/after content, and hunk lines. Each file change carries session, message, call, and event anchors; `superseded` and `current_state` reveal stale records or unrecorded drift. Never edit from memory alone.
- Time-range deletion: `fons_mnemosyne_forget` is a dry run unless `apply: true`; show the impact first. Undo with `fons_mnemosyne_restore` and the manifest id. Code restoration uses `fons_mnemosyne_code_restore` (as-of or undo).

### Problem-triggered adaptation

- Stay idle: never onboard, infer preferences, scan every message, or call adaptation tools proactively.
- Only on an explicit problem/correction, propose one short candidate from the recorded `user.message`; show it and require explicit approval before `confirm: true`. Never auto-change code/config; update/delete only on request.
