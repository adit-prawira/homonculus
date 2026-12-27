---
name: test-audit
disable-model-invocation: true
description: Inventories source files by test coverage — has tests, no tests, no logic — then asks which files to work on.
---

# Test Audit

## Process

1. Read the conversation context to understand what feature/change was implemented.
2. Run `git diff main --stat` and `git diff main`. Read every changed file plus any untracked new files.
3. Run `npm run test` (and `npm run typecheck`) to surface failing tests.
4. Classify findings into three buckets:

### Missing tests
New public functions, CLI commands/flags, state-machine transitions, or config options introduced by the diff that have zero test coverage.

### Test drift (failing tests)
Existing tests that now fail because the diff changed behavior (e.g., normalization, return types, validation rules). These tests need updated expectations.

### Test gaps (existing, unchanged code)
Tests that should exist for old code but don't. Only flag if severely deficient — focus is on the diff.

## What to check

- Every new exported function in a changed `src/` file — is there a `given_*_then_*` test for it?
- Every new CLI command or flag in `src/cli/` — is it covered in `commands.test.ts`?
- Every new state/outcome in `src/pipeline/states.ts` — is the transition tested, and does a property lock the invariant?
- Every new `homonculus.json` option in `src/config/schema.ts` — are parsing and defaults tested?
- New pure decision logic (plan/merge/review verdicts, confidence assessment) — is there a fast-check property for the invariant it must never break?

## Output format

```
### Missing tests

| File | Missing |
|---|---|
| path | function name |

### Test drift (failing)

| File | Test | Reason |
|---|---|---|
| path | test name | brief reason |

### Test gaps (existing, unchanging code)

| File | Gap |
|---|---|
| path | what's missing |

---

Which need tests first?
```

Skip files that have no logic (type-only files, re-export barrels like `src/index.ts`, templates, build scripts, generated output).
