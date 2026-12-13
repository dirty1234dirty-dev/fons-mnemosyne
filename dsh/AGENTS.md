<!-- fons-mnemosyne:begin -->
## Fons-Mnemosyne's (DeepSeek Harness)

This project uses Fons-Mnemosyne's, a local event-sourced memory mounted into DeepSeek Harness through the `dsh-fons-mnemosyne` bundle. Tools are namespaced `mcp__fons_mnemosyne__<tool>`.

This integration is MCP-only: DSH does not automatically record turns, reasoning, tool calls, or diffs. An empty session cannot be recovered, so record deliberately.

**Protocol**

- Start or resume work: `mcp__fons_mnemosyne__fons_mnemosyne_status`. If earlier work may be unfinished, call `mcp__fons_mnemosyne__fons_mnemosyne_recover` with `{ "latest": true }` and read the returned Markdown. Then `mcp__fons_mnemosyne__fons_mnemosyne_context` with a short task description and a token budget (usually 2500–4000).
- Before relying on earlier details: `mcp__fons_mnemosyne__fons_mnemosyne_search` with keywords, a file name, an error message, or a question. Read the page or event it returns before acting.
- Record judgment: `mcp__fons_mnemosyne__fons_mnemosyne_checkpoint` at decisions, plan changes, sets of edits, and before compaction; `mcp__fons_mnemosyne__fons_mnemosyne_record` for a single factual note. Do not record secrets, tokens, or passwords.
- Timestamps and event IDs are written by the ledger. Never invent, write, or backdate them, and never claim a file changed or a task completed unless a tool result confirms it.
- Time-range deletion is a dry run unless `apply: true` is passed. Show the impact report first, then restore with the manifest id via `mcp__fons_mnemosyne__fons_mnemosyne_restore`.
- Code history: `mcp__fons_mnemosyne__fons_mnemosyne_code_history` lists snapshots; `mcp__fons_mnemosyne__fons_mnemosyne_code_restore` restores or undoes changes.
- When the user ends the session, call `mcp__fons_mnemosyne__fons_mnemosyne_session_close`.
<!-- fons-mnemosyne:end -->
