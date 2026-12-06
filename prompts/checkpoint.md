# Checkpoint prompt

Use a checkpoint when a decision, plan change, set of edits, or blocker happens. Keep it factual and short.

```text
Call fons_mnemosyne_checkpoint with:
- note: one or two sentences describing what changed and why.
- summary (optional): the longer state that should survive compaction.

Include only:
- Decisions made (and the reason)
- Open loops / next steps
- Files changed (paths, not full diffs)
- Errors or blockers
- Anything the user explicitly asked to remember

Do not include:
- Secrets, tokens, passwords, private keys
- Guesses presented as facts
- Timestamps or event IDs you did not receive from a tool
- A transcript replay; the ledger already has it
```

Example:

```json
{
  "note": "Chose append-only JSONL over SQLite for portability; pages are deterministic and rebuilt from the ledger.",
  "summary": "Ledger design settled. Next: add hybrid retrieval tests and document the Zep/Graphiti adapter boundary."
}
```
