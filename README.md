# homonculus

A project-agnostic **software factory**. Give it a GitHub issue; it drives the work
through a pipeline of AI agent stations and hands you a reviewed pull request.

```
GitHub issue ──▶ SPEC ─▶ PLAN ─▶ PLAN-JUDGE ─▶ [approval gate] ─▶ EXECUTE ─▶ VERIFY ⇄ FIX ─▶ VERIFY-BEHAVIOR ─▶ REVIEW ─▶ PR ─▶ [merge gate] ─▶ done
```

The factory orchestrates [OpenCode](https://opencode.ai) agents as workers. It never
assumes your stack: each target repo declares its own build/test/lint commands, and the
agents read the repo's own conventions. **Verification is deterministic** — the factory
runs your commands itself, so "tests pass" is a fact, not an agent's claim. Humans stay
in control at two gates — approving the plan, and merging the PR — and each gate can be
automated independently (`gates.plan`, `gates.merge`) once evidence earns it. Both
default to human.

## How it works

Each work item is a state machine. Every station is an isolated OpenCode session running
in a disposable git worktree, with a tailored system prompt and permission profile:

| Station | Job | Permissions |
| --- | --- | --- |
| **SPEC** | Read the issue + codebase, produce a normalized spec. Blocks with questions if ambiguous. | read-only |
| **PLAN** | Turn the spec into an executable implementation plan (architect discipline: types/signatures before steps). | read-only |
| **PLAN-JUDGE** | Grill the plan + assess blast-radius → risk class (low/medium/high) and a verdict. The factory re-runs its probe commands for run evidence. In `evidence` gate mode, auto-approves a plan verified at the risk-required rung; otherwise routes to human approval. Inconclusive/high-risk never auto-approve. | read-only + factory-run probes |
| **EXECUTE** | Implement the plan in the worktree. | edit + bash |
| **VERIFY** | The factory runs your `typecheck`/`lint`/`build`/`test` commands and records evidence. On failure, loops back to EXECUTE (bounded). | factory-run |
| **VERIFY-BEHAVIOR** | Drives the real app via the repo's verification skill (`homonculus verify init` generates one). Opt-in; records rung-5 evidence or an honest inconclusive gap. | behavior (run, no source edits) |
| **REVIEW** | `single`: a fresh read-only session reviews the diff (rung 2). `adversarial`: multi-model adversaries + a blast-radius pass; the factory re-runs every claimed repro against the real artifact and a judge adjudicates claimed-vs-actual (rung 4). Blocking findings loop back to EXECUTE; inconclusive escalates. | read-only / behavior |
| **PR** | Commit, push, open a PR with spec/plan/verification/review evidence, link the issue. | forge API |
| **MERGE-GATE** | In `gates.merge: "evidence"` mode: the factory merges the PR itself only when the latest evidence meets the risk-scaled rung, configured checks passed, and CI is green; otherwise it escalates to human review + merge (`awaiting_merge`). Deterministic factory code — no model credits. Default `human` mode skips this station entirely. | forge API |

Every item has a full audit trail (events, sessions, cost, command logs) and is
**resumable** — re-run `homonculus do <issue>` after a crash, a rejection, or a
`needs_human` escalation and it picks up where it left off.

### Evidence-earned autonomy

Stations emit verdicts (`verified` / `not_verified` / `inconclusive`) at a confidence
rung: 1 said-so · 2 pointed-at-code · 3 reasoned · 4 ran-against-real-code ·
5 reproduced-in-running-app. **Inconclusive never auto-proceeds.** In adversarial
review, adversary findings are claims until the *factory itself* re-runs the repro
command against the real artifact; a read-only judge (a different session/model from
the executor) confirms only what reproduces and breaks intent. A clean review passes
only when the blast-radius safety fact is proven by a run. Review seats run under the
behavior profile and the factory guards worktree integrity — a seat that touches
source is restored from a saved patch and its findings are dropped.

## Requirements

- **Node.js ≥ 22**
- **OpenCode V2** (`opencode` on your PATH, signed in to a model provider). The factory
  uses the shared OpenCode background service via `@opencode/client`.
- **GitHub access**: `gh auth login`, or set `HOMONCULUS_GITHUB_TOKEN` / `GITHUB_TOKEN`.

## Install & build

```sh
npm install
npm run build
# optional: put the CLI on your PATH
npm link
```

## Quickstart

In any target repo (any language):

```sh
homonculus init            # scaffolds homonculus.json, detects test/lint/build commands
# review homonculus.json — especially commands.* and gates.plan

homonculus do 123          # drive issue #123 through the factory
```

With the default `gates.plan: "human"`, the plan-judge classifies risk but the factory
posts the plan to the issue and waits. Approve it either way:

```sh
homonculus approve 123     # locally; a waiting `do` continues automatically
# …or comment `/homonculus approve` on the issue (or `/homonculus reject <reason>`)
```

When verification and review pass, the factory opens a PR and comments the link on the
issue. With the default `gates.merge: "human"`, you review and merge.

```sh
homonculus status          # all items and their states
homonculus logs 123        # audit trail + agent cost for an item
```

Useful flags: `homonculus do 123 --auto-approve` (skip the plan gate), `--no-wait` (exit
at the gate instead of polling), `--cwd <dir>` (target a different repo), `-v` (verbose).

## Configuration (`homonculus.json`)

```jsonc
{
  "repo": "owner/name",            // optional; defaults to git remote origin
  "baseBranch": "main",            // optional; defaults to the GitHub default branch
  "intake": {
    "label": "homonculus",
    "pollIntervalSec": 60,
    "approvers": []                // logins allowed to approve/reject; when non-empty, replaces the collaborator check
  },
  "commands": {                    // language-agnostic; the factory runs these itself
    "setup": "npm install",        // run once in the worktree
    "test": "npm test",
    "lint": "npm run lint",
    "typecheck": "npm run typecheck",
    "build": "npm run build"
  },
  "gates": {
    "plan": "human",               // "human" (always approve) | "evidence" (judge auto-approves at the risk-required rung)
    "merge": "human",              // "human" (owner reviews + merges) | "evidence" (factory merges when evidence clears the risk-scaled bar)
    "mergeMethod": "squash"        // "squash" | "rebase" — used when gates.merge="evidence"; never merge commits
  },
  "verify": { "maxFixCycles": 3, "commandTimeoutMin": 20 },
  "review": {
    "maxReviewCycles": 1,
    "mode": "single",              // "single" (rung 2) | "adversarial" (run-proven, rung 4)
    "adversaries": {
      "count": 3,                  // seats when models is empty
      "models": []                 // one "provider/model#variant" per seat; overrides count
    }
  },
  "verification": { "required": false, "features": [] }, // behavioral verification via repo skill
  "confidence": { "requiredRung": { "low": 4, "medium": 5, "high": 5 } },
  "model": "provider/model",       // optional default for all stations
  "stations": {                    // optional per-station model overrides
    "execute": { "model": "provider/model#variant" }
  },
  "runtime": { "stationTimeoutMin": 30 },
  "conventions": ["AGENTS.md", "CLAUDE.md"]
}
```

Only `commands` really needs your attention — point them at your project's real checks.
Everything else has sensible defaults. An empty `{}` is valid.

**Who can approve a plan:** `/homonculus approve|reject` issue comments are honored only
from repo **collaborators** (GitHub API check), or from the explicit `intake.approvers`
allowlist when it is non-empty (the allowlist then replaces the collaborator check).
Unauthorized decision comments are ignored, so the human gate is not spoofable on a public
repo. The local `homonculus approve/reject` CLI is unaffected (an authenticated local action).

**Automating the plan gate (`gates.plan: "evidence"`):** the PLAN-JUDGE station grills the
plan and classifies risk (blast radius × reversibility). The factory re-runs the judge's
probe commands for run evidence. A plan auto-approves only when the judge verifies it at
the risk-required rung (`confidence.requiredRung[risk]`); high-risk and inconclusive plans
always route to human approval — a maybe never earns autonomy. The risk class also scales
downstream rigor (high risk forces behavioral verification). Default stays `human` until
the judge is trusted.

**Automating the merge gate (`gates.merge: "evidence"`):** after the PR opens, the
MERGE-GATE station decides whether the factory may merge it. The gate keys on **rung,
never verdict alone**: the strongest latest evidence across VERIFY / VERIFY-BEHAVIOR /
REVIEW must reach `confidence.requiredRung[risk]`, every required check must have passed
(verify, review, and behavioral proof when required), and at least one verify command must
be configured — no checks, no auto-merge. High-risk and unknown-risk items always route to
the owner. When the gate is confident, the factory waits for GitHub CI green on the PR
head (bounded; repos without CI fall back to the local checks), binds the merge to exactly
the commit it pushed, and merges via `gates.mergeMethod` (squash/rebase only). Anything
unsure — inconclusive evidence, red or pending CI, a moved head, a GitHub refusal — pauses
at `awaiting_merge` and asks you to review and merge; a waiting `do` detects your merge
automatically. When the repo declares GitHub Actions workflows, "no checks yet" is treated
as a registration race, not absence: the gate waits for checks to appear (live dogfood #32
exposed that race). `--auto-approve` skips the **plan** gate only, never the merge gate.
Default stays `human`: enabling auto-merge for a repo is the owner's explicit choice, and
the factory never edits a repo's agent git rules (e.g. AGENTS.md) to get there.

## Where state lives

Nothing is written into your target repo except `homonculus.json` (commit it). All
factory state is central, under `~/.homonculus` (override with `HOMONCULUS_HOME`):

```
~/.homonculus/
  state.db                          # items, events, sessions (SQLite)
  items/<owner>-<repo>/<issue>/     # spec.md, plan.md, verify logs, review, diffs
  worktrees/<owner>-<repo>/issue-N/ # disposable git worktrees, one per item
```

## Architecture

```
src/
  cli/         command wiring (init, do, approve, reject, status, logs)
  config/      zod schema, loader, central paths
  state/       SQLite store: items, events, sessions
  pipeline/    pure state machine + the runner (gates, fix loops, resume, escalation)
  stations/    spec, plan, plan-judge, execute, verify, review, pr, merge-gate + prompts + structured output
  runtime/     AgentRuntime seam + OpenCode V2 implementation
  workspace/   git helpers + worktree/commit/push
  forge/       GitHub client (issues, comments, PRs) + approval parsing
```

The `AgentRuntime` interface is the seam between the factory and whatever executes agent
work. OpenCode V2 is the only implementation today; other runtimes can be added without
touching the pipeline.

## Development

```sh
npm test                       # unit + integration + property-based tests
npx tsx scripts/smoke-runtime.ts      # live OpenCode adapter smoke test
npx tsx scripts/smoke-permissions.ts  # live read-only/execute permission canary
npm run typecheck
```

The integration tests (`src/pipeline/runner.test.ts`) run the whole pipeline against a
real local git repo (bare origin, worktree, commit, push) with a mock runtime and forge —
covering the happy path, approval gate + resume, comment approval/rejection, fix-budget
escalation, and the merge gate (toggle, rung/checks floors, CI, head binding, refusal,
awaiting_merge reconciliation), without touching the network.

A fast-check property (`src/pipeline/commit-scope.prop.test.ts`) locks the commit-scope
invariant: for arbitrary setup-induced dirt and execute changes, the shipped commit
contains exactly the execute changes. It was proven red on the pre-fix code and green on
the fix. The read-only safety invariant depends on OpenCode's live permission semantics,
so it is guarded by the runnable `smoke-permissions.ts` canary rather than a pure property.

Adversarial review is covered offline end-to-end (`src/pipeline/runner.test.ts`): mock
adversary/judge seats, but **real factory re-runs** against a real local git repo —
confirmed-finding fix loops, the unproven-findings-dropped regression, unproven-safety
and spec-gap escalation, contamination recovery, and total seat failure. Verdict
aggregation invariants are locked by fast-check properties
(`src/pipeline/review-verdict.test.ts`): inconclusive never auto-proceeds, unproven
safety never passes, spec gaps never burn fix cycles. A restore round-trip property
(`src/workspace/worktree-restore.prop.test.ts`) locks the contamination recovery:
for arbitrary staged change sets (text, binary, no trailing newline), capture+restore
reproduces the exact snapshot and file bytes.

### Behavioral verification

After deterministic VERIFY passes, **VERIFY-BEHAVIOR** drives the real app the way a
user would, following the repo's verification skill, and captures **rung-5 evidence**
("reproduced in the running app"). A failed behavioral check loops back to EXECUTE
within the shared fix budget (`verify.maxFixCycles`); a `verified` claim with no
captured evidence is downgraded to inconclusive — no evidence, no pass.

Generate the skill first:

```sh
homonculus verify init
```

This runs an OpenCode agent session (uses model credits) that interviews the codebase
and writes `.opencode/skills/verify-<app>/` — a `SKILL.md` plus a `features/` map —
then **proves** it by launching the app and driving one mapped feature before handing
it over. This repo's own skill lives at `.opencode/skills/verify-homonculus/`.

Behavioral verification is **opt-in**: skills are auto-discovered under
`.opencode/skills/verify-*` (override with `verification.skill`). Without a skill the
run proceeds with a recorded gap; set `"verification": { "required": true }` in
`homonculus.json` (default `false`) to make an inconclusive behavioral check escalate
to `needs_human` instead of proceeding.

Every station appends a row to the item's append-only `decisions.tsv`
(ts / phase / decision / why / evidence / result) in its artifacts dir under
`~/.homonculus/items/<owner>-<repo>/<issue>/` — the show-me-your-work trail a human
reads at PR-review time.

## Roadmap

- **M3** — intake daemon (`homonculus run`): poll labeled issues, drive them with a
  concurrency limit.
- Webhook intake, richer review policies, multi-item orchestration, additional runtimes.