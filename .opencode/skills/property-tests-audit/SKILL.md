---
name: property-tests-audit
description: "Audit-only: after fixing, finding, or introducing a bug, inventory which bugs should become property tests so the mistake class can't recur. Reads the conversation and git diff, proposes invariants, changes nothing. Use when the user asks for a property-test audit, or a bug-related task just finished and regression coverage is undecided."
---

# Property Tests Audit

Turn bugs into candidate properties. A regression test locks one input; a property test locks the whole input class. This skill decides, per bug, whether a property is worth writing — and says exactly what it would assert. It never writes code, installs anything, or runs tests. The work happens in `property-tests-apply`.

## 1. Collect the bugs

Sources, in order:

1. The conversation: bugs fixed, bugs found, bugs introduced by the current task. Include ones caught mid-task and silently corrected — those are the ones that recur.
2. `git diff main --stat` and `git diff main` (use the merge-base if the branch diverged). Read fix-shaped hunks: boundary corrections, off-by-ones, swapped conditions, added guards, normalization changes. Each is a bug someone hit.
3. Untracked new files with their own fix history in the conversation.

For each bug record: what broke, the root cause (not the symptom), and the smallest input class that triggers it. If the root cause is unclear from the diff, read the surrounding code until it is. An audit that names symptoms instead of causes produces useless properties.

## 2. Detect the framework

Read the repo's manifests and existing tests once; report what apply will use:

| Repo signal | Framework |
|---|---|
| Cargo.toml | proptest (quickcheck if already present) |
| package.json | fast-check |
| pyproject.toml / requirements | hypothesis |
| go.mod | testing/quick, gopter if present |
| *.cabal / stack.yaml | QuickCheck |
| build.sbt / pom.xml | jqwik (ScalaCheck for Scala) |
| *.fsproj / *.csproj | FsCheck |

Note whether the framework is already a dependency and where existing property tests live, so apply follows the local pattern instead of inventing one.

## 3. Classify each bug

- **Property-worthy** — the violated invariant generalizes over an input space: round-trip (encode/decode, serialize/parse), idempotence, ordering/monotonicity, conservation (totals, counts, balances), bounds (outputs stay in range), commutativity/independence of order, structure preservation (length, keys, membership), state-machine invariants across operation sequences.
- **Example-only** — a one-off wiring, config, typo, or integration mistake with no generalizable invariant. A plain regression test is the right tool; say so and name the example.
- **Already covered** — an existing test encodes this invariant. Only claim this after reading the test and checking its generators actually reach the bug's input class. A round-trip property whose generator never produces the failing input does not cover the bug.

State each property in plain English first, then quantified: "for all X satisfying G, f(X) satisfies P". The property must come from the spec or intended behavior, never from re-reading what the implementation computes — a property that mirrors the code is a tautology and catches nothing.

## 4. Report

```
### Property-worthy
| Bug | Root cause | Property (for all …, …) | Generator must include | Seam |
|---|---|---|---|---|

### Example-only
| Bug | Why no property | Regression example to lock |
|---|---|---|

### Already covered
| Bug | Existing test | Verified generator reaches bug class? |
|---|---|---|

Framework: <detected>, <already a dependency? / needs install>
```

For each property-worthy row, add one line on shrinking: what the minimal counterexample should look like if the property fails. That is apply's red-proof target.

End by pointing at `@property-tests-apply` to do the work. Do not start writing tests yourself.

## Guardrails

- Read-only. No edits, no installs, no test runs, no report files unless asked.
- Never propose a property whose expected value is computed the same way the implementation computes it.
- Never stretch a bug into a property it doesn't support; example-only is a valid verdict, not a failure.
- If the fix itself looks incomplete (the invariant still fails on inputs the fix didn't touch), flag it as a new finding — the audit reports bugs, it doesn't hide them.