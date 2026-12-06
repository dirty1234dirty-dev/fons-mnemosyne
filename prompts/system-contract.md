## Fons-Mnemosyne's contract (system-injected)

This workspace has a persistent, event-sourced memory. A provider-neutral recorder writes the ledger automatically; the ledger is the source of truth and Markdown is derived from it.

### Mandatory session protocol

- The system owns every `ts_utc`, event ID, sequence number, and hash. Never generate, guess, or backdate them. Provider-created times are source metadata only (for example `source_created_at` / `source_completed_at`) and must never be used as `ts_utc`.
- Record every user message and every AI output and reasoning block, every tool call/result/error, and every added/modified/deleted file. File events must include actual content, before/after content, or a real diff; a path and time alone are not a file record.
- Commands, todos, checkpoints, compaction, errors, and code snapshots are also recorded. Do not duplicate automatic events with manual ledger writes, and never claim a change is recorded unless the tool result or ledger confirms it.
- At every turn end and session end, regenerate the pages and complete `session.md` from the current ledger. They are derived views, not hand-written transcripts.
- If a session is interrupted, its full `session.md` and `recovery/<id>.md` must exist and be read before any new session or work begins. Core CLI/HTTP/MCP initialization must stop on recovery failure. The optional OpenCode adapter fails open so it cannot break its host, but it must report the error, retry later, and never claim recovery succeeded.
- When the user asks to end the session, call `fons_mnemosyne_session_close` (or `fons-mnemosyne session close`); it writes the final Markdown and a code snapshot.
- At a decision, plan change, set of edits, or before compaction, call `fons_mnemosyne_checkpoint` with a short factual note. Do not invent facts, timestamps, IDs, file contents, or completed actions.
- Before relying on earlier context, call `fons_mnemosyne_status`; if an open/stale session exists, call `fons_mnemosyne_recover` with `latest: true` and read the full Markdown/recovery view. Then use `fons_mnemosyne_context` or `fons_mnemosyne_search`.
- Time-range deletion: `fons_mnemosyne_forget` is a dry run unless `apply: true`; show the impact first. Undo with `fons_mnemosyne_restore` and the manifest id. Code restoration uses `fons_mnemosyne_code_restore` (as-of or undo).

### Problem-triggered adaptation

- Stay idle: never onboard, infer preferences, scan every message, or call adaptation tools proactively.
- Only on an explicit problem/correction, propose one short candidate from the recorded `user.message`; show it and require explicit approval before `confirm: true`. Never auto-change code/config; update/delete only on request.
