# Token savings measurement (2026-12-13)

How many tokens context retrieval saves compared with re-reading the full session history. Raw data: [`benchmarks/token-savings-2026-12-13.json`](../benchmarks/token-savings-2026-12-13.json).

## Method

- Estimator: `estimateTokens` from `src/core/util.ts` — CJK code points count as 1 token, every other character as 0.25 token.
- Baseline (no memory): re-read the complete `session.md` of a recorded session.
- With memory: `fons-mnemosyne context <query> --budget 1200`, the bundle returned to the agent.

## Result 1 — real workspace session

Session `ses_20261128T110953_9e7a96` (61 KB, 58,563 characters).

| Metric | Tokens |
|---|---|
| Full session re-read | 15,333 |
| Context bundle (6 realistic queries) | 1,658–1,660 |
| Average bundle | 1,659 |
| **Savings** | **89.2%** |

The bundle includes a fixed header, core-memory sections, and the recent transcript; only the retrieved page selection is capped by `--budget`.

## Result 2 — benchmark fixture cross-check

`benchmarks/latest-natural.json`: 96 events, 12 sessions, 32 queries.

| Metric | Value |
|---|---|
| Full event replay | 10,413 tokens |
| Evidence-mode retrieval | 377 tokens/query (12,079 / 32) |
| **Savings** | **96.4%** |
| recall@20 | 1.00 |
| Supported accuracy proxy | 1.00 |
| Evidence precision@20 | 0.90 |
| Supported-correct per 1000 tokens | 2.36× the strongest baseline |

## Interpretation

Savings grow with history length: the retrieved bundle is budget-capped (~1.2k tokens plus fixed overhead), while re-reading history grows linearly. Accuracy is unchanged in the fixture run (accuracy delta 0 with a positive 95% CI on tokens-per-correct).

## Limitations

- The local corpus holds two sessions and two pages, so the six queries resolved to the same top page; the real-workspace numbers measure token volume, not retrieval accuracy.
- The estimator approximates a BPE tokenizer; expect a few percentage points of deviation.
- Cross-session project-memory gains are not included.
