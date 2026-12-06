# Compaction prompt

The plugin injects a `buildContext` bundle before compaction. When writing the compacted summary, preserve:

1. **Current objective** — what the user is trying to finish.
2. **Decisions and constraints** — including rejected options and why.
3. **Changed files** — paths plus a one-line purpose each.
4. **Open loops** — TODO, failing tests, unresolved questions, next command.
5. **Source anchors** — page IDs or event IDs for details that matter.

Rules:

- Prefer facts from the injected context and tool results.
- If a detail is missing, say it is missing; do not reconstruct it from memory.
- Do not drop an unresolved error just because it is old.
- Do not include secrets or full file contents.
- After compaction, use `fons_mnemosyne_search` to expand any detail before acting on it.

Suggested shape:

```markdown
## Objective
...

## Decisions
- ... (source: page/event)

## Files
- `path` — ...

## Open loops
- [ ] ...

## Next step
...
```
