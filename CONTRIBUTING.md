# Contributing to Fons-Mnemosyne's

Thanks for helping improve a local-first, verifiable memory system. This guide covers setup, the non-negotiable ledger rules, and the pull-request checklist.

By participating, you agree to the [Code of Conduct](CODE_OF_CONDUCT.md). Report security issues privately through [SECURITY.md](SECURITY.md), not in a public issue.

## Before you start

- Search existing issues and [Discussions](https://github.com/dirty1234dirty-dev/fons-mnemosyne/discussions).
- For a large change, open a feature request or Discussion first so the design can be agreed before code.
- Good first contributions: documentation fixes, translation improvements, reproduction cases, and tests for edge conditions.

## Development setup

Requirements: Node.js >= 22.5 and npm.

```bash
npm install
npm test
npm run test:package
npm run demo
```

`npm test` uses isolated temporary workspaces. It must not read or write your real `.fons-mnemosyne` data.

## Non-negotiable rules

1. **The ledger is append-only.** Never rewrite an event, renumber a sequence, or fabricate a timestamp or event ID to make a test pass.
2. **Derived views must stay rebuildable.** If a change makes `session.md`, pages, indexes, or recovery files a second source of truth, it will be rejected.
3. **Verification stays fail-closed.** Do not add a "repair" path that silently accepts a broken hash chain, torn tail, or inconsistent metadata.
4. **Forget and restore stay auditable.** Every destructive range operation needs an impact report and a manifest.
5. **No secrets in the repository.** Do not commit tokens, private paths, workspace contents, or real user data in fixtures.
6. **Keep the three READMEs aligned** when user-facing behavior changes.

## Tests

- Add a regression test for every bug fix and behavior change.
- Cover locking, crash windows, tombstone visibility, and malformed input where relevant.
- Run the full checks before opening a PR:

```bash
npm test
npm run test:package
npm run demo
```

Include the commands and exit codes in the pull request.

## Sign-off (DCO)

This repository requires a sign-off on web-based commits and asks all contributors to certify the [Developer Certificate of Origin 1.1](https://developercertificate.org/).

Sign every commit:

```bash
git commit -s -m "your message"
```

The sign-off is a simple line:

```text
Signed-off-by: Your Name <you@example.com>
```

If you commit through the GitHub web UI, use the **Sign off** option. Do not add a sign-off for someone else.

## Pull requests

- Keep the change focused; unrelated refactors belong in a separate PR.
- Fill in the pull request template, including verification commands and exit codes.
- Link the issue or Discussion that motivated the change.
- Expect review comments about invariants, failure modes, and tests, not only style.

## Documentation and translations

- English is the default README; Traditional Chinese and Russian editions must receive the same user-facing changes.
- Prefer clear, testable statements over marketing claims. Do not claim paid-service superiority; the paid baseline remains `not_run` unless a reproducible comparison is added.
- Screenshots and diagrams should have descriptive alt text.

## Contributors wall

Every contributor is listed in [CONTRIBUTORS.md](CONTRIBUTORS.md). The wall is regenerated from the GitHub contributors API by `.github/workflows/contributors.yml`; do not edit the generated block by hand.

## License

Contributions are accepted under AGPL-3.0-only. By submitting a pull request, you agree that your contribution can be distributed under that license.
