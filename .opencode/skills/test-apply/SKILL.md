---
name: test-apply
disable-model-invocation: true
description: Writes tests using the given/then format with tautology-trap and false-positive guards.
---

# Test Apply

Write tests following the project's conventions.

## Format

Every test name: `given [scenario], then [expectation]`

## Rules

- Test at the **seam** — the public interface. Never private methods or internal state.
- Expected values from an **independent source of truth** — a literal, a worked example, the spec. Never recompute the value the same way the code does (the **tautology trap**).
- No single-character variable names. Code reads like English.
- One assertion intent per test. Don't bundle unrelated checks.
- One file at a time. Verify before moving on.

## Verify

Run the project's test command. Every new test must pass.

**False-positive check:** comment out the implementation body, rerun the test. If it still passes, rewrite it.
