## Summary

<!-- What changed and why. Keep this focused on one problem. -->

## Linked issue or discussion

<!-- Example: Closes #12, or a link to the Discussion. -->

## Type of change

- [ ] Bug fix
- [ ] New feature
- [ ] Documentation or translation
- [ ] Refactor with no behavior change
- [ ] Security hardening
- [ ] Packaging or CI

## Verification

Paste the commands and their exit codes.

- [ ] `npm test`
- [ ] `npm run test:package`
- [ ] `npm run demo`

```text
command:
exit code:
```

## Checklist

- [ ] The ledger format stays compatible, or the schema change is explicit and documented.
- [ ] No existing event, sequence, timestamp, or event ID is rewritten.
- [ ] A regression test covers the change (or the PR explains why none is possible).
- [ ] No tokens, credentials, private paths, or real workspace data are included.
- [ ] All three READMEs are aligned for user-facing changes.
- [ ] Every commit is signed off with `git commit -s` or the web **Sign off** option.
- [ ] Security-sensitive changes were reviewed against `SECURITY.md` guidance.
