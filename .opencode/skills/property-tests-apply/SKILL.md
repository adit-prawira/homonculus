---
name: property-tests-apply
description: "Write property tests that lock down bug classes so mistakes can't recur. Takes the property-tests-audit report (or a named bug), proves each property fails on the buggy code and passes on the fix, and lands it. Use when the user asks to turn bugs into property tests or to apply a property-tests audit."
disable-model-invocation: true
---

# Property Tests Apply

Do the work the audit proposed: one property per property-worthy bug, proven red on the buggy code and green on the fix. A property that was never seen failing is a guess, not a regression guard.

## 1. Take the input

Prefer the `property-tests-audit` report in the conversation. Without one, derive the same facts for the named bug yourself: root cause, the invariant in "for all X satisfying G, f(X) satisfies P" form, the input class that triggers it. If the invariant can only be stated by mirroring the implementation, stop and say the bug is example-only — write the plain regression test instead.

## 2. Set up the framework

Use what the repo already has. If the framework is missing, add it as a dev dependency with the repo's own package manager (proptest for Rust, fast-check for TS/JS, hypothesis for Python, testing/quick or gopter for Go, QuickCheck for Haskell, jqwik for JVM, FsCheck for .NET). Follow the file layout and naming of existing property tests; if none exist, put properties next to the unit tests for the same seam.

## 3. Write the property

- Test at the public seam the bug escaped through. Never private internals.
- Name the test after the invariant, not the incident: `prop_parse_round_trips_any_valid_input`, not `prop_issue_412`.
- The expected side comes from an independent oracle: the spec, a literal, an inverse operation, an algebraic law. Never recompute the value the way the implementation does — that tautology passes on buggy and fixed code alike.
- Generators must reach the bug's input class, including its boundaries (empty, single, max, duplicates, unicode — whatever the audit named). Constrain with `assume`/filters only when the precondition is real; over-filtering silently empties the input space.
- Keep the original reproduction as an explicit example case beside the property, so the exact incident is locked even if generators drift.
- Deterministic seed, bounded case count sized to the repo's suite. A property that takes minutes gets tuned, not deleted.

## 4. Prove red on the buggy code

The property must fail on the code that had the bug, for the intended reason. Pick the case that matches reality:

- **Fix is uncommitted:** copy the fixed file to a scratch dir, restore the pre-fix version with `git show HEAD:<path> > <path>`, run the property, then restore the fixed copy — restore even if the run fails. Never `git stash`, `reset --hard`, or `checkout` over the user's work.
- **Fix is committed:** find the fix commit, temporarily write `git show <fix-commit>^:<path>` over the file, run, restore the current version the same way.
- **Bug still unfixed:** the current code is the buggy code. Run the property, capture the failure, then mark the test skipped/pending with a reason naming the open bug. Report that the fix is pending. Never leave the suite silently red, never weaken the property to make it pass, never fix production code yourself unless the user asked.

Check the failure, don't just count it: the shrunk counterexample must belong to the original bug class. If the property fails on something unrelated, it encodes the wrong invariant — fix the property before proceeding. If it passes on buggy code, the generators miss the bug class or the oracle is a tautology; fix that too.

## 5. Prove green and land

Restore the fixed code (verify the file matches what you copied aside). Run the property: green. Run the full test suite: no drift. If the property exposes inputs the fix didn't handle, that is a new bug — report it back for audit, don't patch production code to silence the property.

## Final report

Per property: name and file, the invariant in one line, red evidence (the shrunk counterexample on buggy code), green evidence (passing run on the fix), and the framework/seed used. Name any bug left with a skipped property and why. Evidence over adjectives: "fails on `[]` pre-fix, passes post-fix" beats "comprehensive coverage".