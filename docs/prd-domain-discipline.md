# PRD: Domain Discipline & Enforced Code Quality

- **Status:** Draft for approval
- **Author:** factory session (2026-12-27), directed by @adit-prawira
- **Type:** Refactor initiative — behavior-preserving
- **Tracking:** one GitHub issue per phase (Phase 2 may split); PRs against `main`, owner merges

## 1. Summary

Establish domain-driven structure and an enforced code-quality baseline for homonculus.
Code is grouped by domain, where each domain is responsible for exactly one thing and is
the sole expert in that area. Code reads like English. `const` is the default and `let`
is a lint error. Quality is enforced at four points — write, commit, verify, CI — so
that both human contributors and factory agents find it easy to produce good code and
hard to produce bad code.

This is a refactor exercise: no user-visible behavior changes. The existing test suite,
including the property tests, is the safety net and must stay green at every step.

## 2. Background & problem statement

Audit of the codebase (2026-12-27) found:

1. **No lint tooling.** No ESLint/Biome/Prettier config, no `lint` script. CI runs only
   typecheck/test/build. Nothing stops style drift, reassignment-heavy code, or
   cross-domain coupling except review.
2. **~57 `let` declarations**, concentrated in `runtime/opencode.ts` (13),
   `pipeline/runner.ts` (6), `stations/review-adversarial.ts` (6), `util/exec.ts` (4).
   Most files are already `let`-free; the standard is achievable.
3. **Domain seams leak.** The directory layout is already domain-ish, but cross-imports
   show inverted and tangled dependencies:
   - `state/store.ts` imports types from `pipeline/` — persistence knows orchestration.
   - `config/load.ts` imports `workspace/git.ts` — config loading reaches into git.
   - `stations/types.ts` imports from six modules — a god-seam every station inherits.
   - `confidence.ts` and the three `*-verdict.ts` modules live inside `pipeline/` —
     "what evidence earns" is a distinct expertise buried in orchestration.
   - `util/` (exec + log) is an unowned grab-bag.
   - `parseRemoteUrl` lives in `workspace/git.ts` but is forge vocabulary (its test
     lives in `forge/`).
4. **Agents have no written quality contract.** Station prompts do not reference coding
   standards, and `commands.lint` is unset, so the factory's deterministic VERIFY gate
   cannot reject low-quality agent output.

TypeScript is already `strict` + `noUncheckedIndexedAccess`; this initiative adds the
layer `tsc` cannot see.

## 3. Goals

- **G1 — One domain, one expertise.** Every module belongs to a named domain with a
  single responsibility, a public interface (`index.ts`), and private internals.
- **G2 — Enforced dependency direction.** Domain coupling rules are machine-checked,
  not conventional.
- **G3 — Code reads like English.** Naming, structure, and flow follow a written
  standard; the lint stack automates the automatable parts.
- **G4 — `const` by default.** `let` is a lint error; legitimate mutation is a rare,
  justified, reviewed exception.
- **G5 — Bad code is hard to produce.** Quality gates fire at write-time (agent
  instructions), commit-time (hooks), verify-time (factory VERIFY), and CI-time.
- **G6 — Behavior preservation.** All existing tests and property tests pass unchanged
  in intent at every commit; only mechanical import updates are allowed in tests.

## 4. Non-goals

- No user-visible behavior changes, no new CLI commands, no config-schema features
  (adding `commands.lint` to this repo's config and the template is in scope; schema
  already supports it).
- No physical regrouping under `src/domains/` — current directory names are kept,
  formalized, and corrected with targeted moves.
- No new runtime adapters, no pipeline-flow changes.
- No rewriting history or big-bang rewrites; every step is a small, reviewable PR.
- Not a migration to a different test runner or build system.

## 5. Stakeholders

| Who | Interest |
| --- | --- |
| @adit-prawira (owner) | Reviewable increments; merges remain owner-only; repo conventions preserved |
| Factory agents (EXECUTE/REVIEW stations) | Clear, machine-checkable quality contract; fast feedback |
| Human contributors | Readable code, predictable structure, no style debates in review |
| Target repos using homonculus | The template carries the same quality defaults (`commands.lint`) |

## 6. Domain model

Each domain owns one responsibility and one expertise. Cross-domain imports go through
the domain's `index.ts` only.

| Domain | The one thing it is expert in | Contents |
| --- | --- | --- |
| `pipeline` | Driving a work item through its lifecycle | `states`, `runner`, `trail` |
| `evidence` | Deciding what evidence earns | `confidence`, `plan-verdict`, `merge-verdict`, `review-verdict` (extracted from `pipeline/`) |
| `stations` | Instructing & interpreting agent sessions | station files, `prompts`, `structured`, slimmed `types` |
| `runtime` | Executing agent sessions | `types` (AgentRuntime seam), `opencode` |
| `forge` | Talking to GitHub | `github`, `parseRemoteUrl` (moved in) |
| `workspace` | Owning the git worktree | `git`, `worktree` |
| `store` | Persisting factory state | `store` |
| `config` | Loading & validating settings | `schema`, `load`, `paths` |
| `cli` | Composition root | `index`, `commands` |
| `shared` | Process execution + logging | `exec`, `log` (dissolves `util/`) |

### Dependency rules (machine-checked by dependency-cruiser)

1. `evidence` is pure: imports nothing outside itself.
2. Cross-domain imports go through the target domain's `index.ts`; no reaching into
   internals.
3. `store` never imports `pipeline`. Shared vocabulary types (`ItemState`, `Verdict`,
   `Rung`, `Evidence`, `RiskClass`) move to a small shared-kernel module, or `store`
   owns its row types — decided in Phase 2 design, recorded in the glossary.
4. `config` never imports `workspace`; git/remote facts are injected at the composition
   root.
5. `cli` is the only module allowed to import every domain.
6. Type-only imports obey the same rules — type coupling is coupling.
7. No import cycles anywhere.

A domain glossary (ubiquitous language: work item, station, rung, verdict, gate, seat,
repro, worktree, forge…) is maintained alongside the map; code names use it.

## 7. Requirements

### R1 — Lint stack (ESLint + Prettier + dependency-cruiser)

- ESLint with typescript-eslint strict + stylistic **type-checked** configs.
- `unicorn` readability rules; `import-x` ordering and cycle detection.
- Prettier for formatting, run via lint-staged so formatting is never a review topic.
- dependency-cruiser encodes §6 rules; runs in CI and pre-commit.
- `npm run lint` exists and is green on `main` at the end of Phase 0.

### R2 — `const` by default, hard `let` ban

- `no-restricted-syntax` on `VariableDeclaration[kind='let']` (error), plus
  `prefer-const`, `no-param-reassign`, `no-loop-func`.
- All ~57 existing `let`s are removed by refactor (accumulators → pure reducers/helper
  functions) or, where mutation is genuinely the right shape (e.g. OpenCode event
  streaming), carry an explicit `eslint-disable` with a justification comment.
- Every disable is a deliberate, reviewed exception; the count is tracked and expected
  to be low single digits.

### R3 — Reads-like-English standard

Written standard in `AGENTS.md`, enforced by lint where possible and by review
(including the factory's REVIEW station) otherwise:

- Verb-named functions; names from the domain glossary.
- Guard clauses and early returns (`no-else-return`); no nested ternaries.
- Small pure functions; side effects pushed to the edges.
- Comments explain *why*, never *what*.
- One domain vocabulary per concept — no synonyms across modules.

### R4 — Domain contracts

- Every domain exposes an `index.ts` public interface; internals are not imported
  cross-domain.
- `stations/types.ts` is slimmed so stations no longer inherit knowledge of everything.
- `APP_MAP.md` is updated in the same PR as any structural move.

### R5 — Enforcement ladder (bad code is hard at four times)

1. **Write-time:** coding standards + glossary in `AGENTS.md`; `EXECUTE_SYSTEM` and
   `REVIEW_SYSTEM` prompts reference them so factory agents are told the rules.
2. **Commit-time:** husky + lint-staged → `eslint --fix`, prettier, typecheck.
3. **Verify-time:** `commands.lint` set in `homonculus.json` **and
   `templates/homonculus.json`** — the factory's VERIFY station runs lint
   deterministically; agent output cannot pass the gate with violations.
4. **CI-time:** a Lint job (eslint + dependency-cruiser) alongside Typecheck/Test/Build.

### R6 — Behavior preservation

- All existing unit, integration, and property tests pass at every commit.
- Test files change only mechanically (import paths, `let`→`const` where trivial);
  assertions and scenarios are untouched.
- The property tests (commit-scope, worktree restore round-trip, verdict aggregation)
  are the proof of behavior preservation.

## 8. Success metrics

- `npm run lint` and dependency-cruiser: **zero violations, zero unexplained disables**
  on `main`.
- `let` count: 0 outside justified disables (target: ≤ 5 disables, each commented).
- Cross-domain imports: 100% through `index.ts`; zero rule exceptions in
  dependency-cruiser config.
- All pre-existing tests green; no assertion weakened or deleted.
- A factory run on a toy issue rejects lint-violating EXECUTE output at VERIFY
  (demonstrated once, recorded as evidence).
- Pre-commit hook demonstrably blocks a deliberately bad commit.

## 9. Milestones

Each phase is one GitHub issue (Phase 2 may split into ~4), worked on
`homonculus/issue-N` branches, small commits, PR against `main`, owner merges.

### Phase 0 — Lint baseline
ESLint + Prettier + dependency-cruiser installed; hooks + CI Lint job; `let` ban; fix
all existing `let`s (hotspots: `opencode.ts` 13, `runner.ts` 6,
`review-adversarial.ts` 6, `exec.ts` 4).
**Acceptance:** `npm run lint` green; zero unexplained disables; tests/typecheck/build
green; pre-commit blocks a deliberately bad commit.

### Phase 1 — Domain contracts
`index.ts` per domain; dependency-cruiser rules from §6 checked in (initially reporting
current violations); domain glossary doc; `APP_MAP.md` refreshed.
**Acceptance:** rules checked in; the violation list is documented as the Phase 2
worklist; no behavior change.

### Phase 2 — Targeted refactors
Extract `evidence/`; fix the store↔pipeline inversion; decouple `config` from git;
dissolve `util/` into `shared/`; move `parseRemoteUrl` to `forge`; slim
`stations/types.ts`; const-refactor the streaming loops.
**Acceptance:** dependency-cruiser fully green with no exceptions; all existing tests
and property tests pass with assertions untouched.

### Phase 3 — Agent guardrails
Standards + glossary referenced from `AGENTS.md`; `EXECUTE_SYSTEM`/`REVIEW_SYSTEM`
prompt updates; `commands.lint` in `homonculus.json`, template, and README config docs;
normalize the legacy `gates.plan: "approval"` alias to `"human"` in this repo's config.
**Acceptance:** a factory run on a toy issue rejects lint-violating execute output at
VERIFY; docs match reality.

## 10. Risks & mitigations

| Risk | Mitigation |
| --- | --- |
| `let` hotspots in `opencode.ts` are event-streaming accumulators; extracting pure reducers is real design work | Scope honestly in Phase 0; if a deeper runtime refactor emerges, split it into its own issue rather than papering over with disables |
| Slimming `stations/types.ts` touches every station | Do it last in Phase 2, after seams exist; one PR, mechanical diff |
| Lint baseline floods review with noise | Phase 0 is its own PR; autofix-first, manual fixes second; formatting separated from logic changes |
| Refactor silently changes behavior | Property tests + full integration suite green at every commit; no assertion edits allowed |
| dependency-cruiser rules too strict too early | Phase 1 lands rules in report mode with a documented violation list; Phase 2 burns it down to zero |
| Template changes affect target repos | `commands.lint` in the template is a default, overridable per repo; documented in README |

## 11. Open questions

1. Shared-kernel location for vocabulary types (`ItemState`, `Verdict`, `Rung`,
   `Evidence`): `src/shared/vocabulary.ts` vs `store` owning its row types — decide at
   Phase 2 design, record in glossary.
2. Whether Phase 2 ships as one issue or four (evidence extraction / inversions /
   util+forge moves / stations seam) — default: four, for reviewability.
3. Exact disable budget for `let` (proposed ≤ 5) — confirm at Phase 0 review.

## 12. References

- `APP_MAP.md` — file-level navigation index (kept current by this initiative).
- `AGENTS.md` — git policy and project commands; gains the coding standard in Phase 3.
- `README.md` — architecture and evidence-rung model the domain glossary builds on.
- Audit data: `let` counts and cross-import map gathered 2026-12-27 (this PRD §2).