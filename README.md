# homonculus

A project-agnostic **software factory**. Give it a GitHub issue; it drives the work
through a pipeline of AI agent stations and hands you a reviewed pull request.

```
GitHub issue ──▶ SPEC ─▶ PLAN ─▶ PLAN-JUDGE ─▶ [approval gate] ─▶ EXECUTE ─▶ VERIFY ⇄ FIX ─▶ VERIFY-BEHAVIOR ─▶ REVIEW ⇄ FIX ─▶ PR ─▶ [merge gate] ─▶ done
```

The factory orchestrates [OpenCode](https://opencode.ai) agents as workers. It never
assumes your stack: each target repo declares its own build/test/lint commands, and the
agents read the repo's own conventions. **Verification is deterministic** — the factory
runs your commands itself, so "tests pass" is a fact, not an agent's claim.

You stay in control at two gates — approving the plan, and merging the PR. Each gate can
be automated independently (`gates.plan`, `gates.merge`) once evidence earns it. Both
default to human. The end state: you write issues and review PRs; the factory does
everything in between.

Every command, flag, and default is documented in the [CLI reference](docs/cli-reference.md).

---

## Requirements

- **Node.js ≥ 22**
- **OpenCode V2** — install from [opencode.ai](https://opencode.ai), make sure `opencode`
  is on your PATH, and sign in to a model provider (`opencode auth login`). The factory
  drives the shared OpenCode background service; agent stations consume model credits
  from your account.
- **GitHub access** — `gh auth login` (the factory reuses the gh token), or set
  `HOMONCULUS_GITHUB_TOKEN` / `GITHUB_TOKEN`. The token needs issue/comment/PR access to
  the target repo; merging additionally needs write access.

## Install

```sh
git clone https://github.com/adit-prawira/homonculus.git
cd homonculus
npm install
npm run build
npm link          # puts the `homonculus` CLI on your PATH
```

---

## Onboard your project

Five minutes to the first run. Any language, any repo with a GitHub remote.

### 1. Scaffold the config

```sh
cd /path/to/your-project
homonculus init
```

This writes `homonculus.json` and detects your checks from the manifest:
`package.json` scripts (npm/pnpm/yarn/bun), `Cargo.toml`, `go.mod`, or `pyproject.toml`.
Commit the file — it's the contract between your project and the factory.

### 2. Make the commands real

Open `homonculus.json` and check `commands.*` — **this is the step that matters**. The
factory runs these itself during verification; they are your project's actual quality
bar, not suggestions:

```jsonc
"commands": {
  "setup": "npm install",          // once per worktree (deps, hooks, codegen)
  "test": "npm test",              // the checks you'd run before merging yourself
  "typecheck": "npm run typecheck",
  "lint": "npm run lint",
  "build": "npm run build"
}
```

Only configured checks run. If detection guessed wrong (or your stack isn't detected),
fix them by hand — any shell command works. No checks configured means verification is
skipped with a recorded gap, and the merge gate will never auto-merge.

Also glance at:
- `baseBranch` — defaults to the GitHub default branch; set it if you PR into something else.
- `conventions` — files station agents read first (default `AGENTS.md`, `CLAUDE.md`).
  Put your project's rules there: style, architecture boundaries, "never touch X".

### 3. Write a factory-friendly issue

The factory's output quality tracks the issue's clarity. Good factory issues have:

- **What & why** — one paragraph of intent.
- **Acceptance criteria** — concrete, checkable statements ("`status --json` includes
  `riskClass`; the exact-shape tests are updated; `npm test` passes").
- **Scope boundaries** — what NOT to touch ("display-only; no pipeline changes").
- **Pointers** — the files or symbols involved, if you know them.

Small and well-specified beats large and vague. The SPEC station blocks with questions
when an issue is ambiguous — that's a feature, answer them and re-run.

### 4. Run the factory

```sh
homonculus do 123
```

Watch the terminal: each station announces itself (`[spec]`, `[plan]`, `[execute]`,
`[verify]` …). The factory works in a disposable git worktree under `~/.homonculus` —
your working copy is never touched. With default gates, the run pauses after the plan
is judged and posted to the issue.

### 5. Approve the plan

Read the plan comment on the issue (it carries the judge's risk class and verdict).
If the approach is right:

```sh
homonculus approve 123        # locally; a waiting `do` continues automatically
# …or comment `/homonculus approve` on the issue
```

To stop: `homonculus reject 123 --reason "wrong approach"` (or `/homonculus reject …`).
Only repo collaborators (or the `intake.approvers` allowlist) can decide by comment.

### 6. Review the PR — read the evidence

The factory opens a PR and comments the link on the issue. The PR body is an evidence
packet, not just a description:

- **Verification table** — your commands, factory-run, with exit codes and durations.
- **Review section** — approved, or blocking findings with repro commands.
- **Risks** — from the plan.

For the full trail: `homonculus logs 123` (events + agent cost) and the item's artifacts
dir (`~/.homonculus/items/<owner>-<repo>/123/`) — `decisions.tsv` is the one-line-per-
decision audit a human reads at review time; verify logs, diffs, and proofs sit beside it.

### 7. Merge

With the default `gates.merge: "human"`, merging is yours. The factory never merges
without your explicit opt-in (see [Earning autonomy](#earning-autonomy-the-trust-ladder)).

---

## The development flow

Once onboarded, the rhythm is: **write issue → `do` → approve plan → review PR → merge.**
Everything else is the factory's job. To stay in flow:

**Fire and check later.** `homonculus do 123 --no-wait` exits at the gate instead of
polling. Come back when it suits you; a re-run of `do 123` picks up exactly where the
item paused. Every pause is resumable — crashes, rejections, escalations alike.

**Know what each pause means, and your move:**

| State | What happened | Your move |
| --- | --- | --- |
| `awaiting_approval` | Plan judged and posted | Read the plan; `approve` / `reject` |
| `awaiting_merge` | Merge gate unsure (evidence/CI/risk) | Review + merge the PR yourself; a waiting `do` detects it |
| `needs_human` | Escalation: spec questions, exhausted fix budget, inconclusive evidence | Read the issue comment + `logs`; fix the cause; re-run `do` |
| `failed` | A station errored (often transient) | Re-run `do` — it resumes at the failed station |
| `done` | PR opened (or merged, in evidence mode) | Review / merge |
| `cancelled` | Plan rejected or PR closed | Nothing, or start over with a new issue |

**Right-size the work.** The factory's sweet spot is small, well-specified, low-to-medium
risk changes — the kind you'd delegate to a careful colleague. Large ambiguous epics
should be split into issues first; the plan-judge will tell you (via risk class) when
something deserves more scrutiny.

**Keep a dashboard.** `homonculus status` shows every item's state, cycles, PR link, and
merge sha; `homonculus status --json` for scripting. `homonculus logs 123 --tail 100`
for the deep trail. Add `-v` to any `do` for live agent tool activity.

**Let conventions carry your standards.** Agents read `AGENTS.md`/`CLAUDE.md` (or your
`conventions` list) before working. Rules written there are enforced on every run —
cheaper than repeating them in every issue.

---

## Earning autonomy (the trust ladder)

Autonomy here is **earned by evidence, not asserted**. Stations emit verdicts
(`verified` / `not_verified` / `inconclusive`) at a confidence rung:

> 1 said-so · 2 pointed-at-code · 3 reasoned · 4 ran-against-real-code · 5 reproduced-in-running-app

**Inconclusive never auto-proceeds.** Risk scales the bar: the plan-judge classifies each
item (blast radius × reversibility) and `confidence.requiredRung` sets the evidence each
risk class must reach (default: low → 4, medium → 5, high → 5). High risk also forces
behavioral verification.

Climb one gate at a time, in this order:

1. **Both gates human (default).** Run a few issues. Read the plans, the evidence, the
   PRs. You're calibrating trust — cheap, because you're already reviewing.
2. **Automate the plan gate** (`gates.plan: "evidence"`) when the judge's calls match
   yours. The factory re-runs the judge's probe commands itself; a plan auto-approves
   only when verified at the risk-required rung. High-risk and inconclusive plans still
   come to you.
3. **Automate the merge gate** (`gates.merge: "evidence"`) when the PRs it produces have
   been consistently mergeable. This is the bigger trust step — the factory merges to
   your default branch. Start on a low-stakes repo, or low-risk issues.

### What the merge gate checks

After the PR opens, the MERGE-GATE station (deterministic factory code — no model
credits) decides. It keys on **rung, never verdict alone**: the strongest latest evidence
across VERIFY / VERIFY-BEHAVIOR / REVIEW must reach `confidence.requiredRung[risk]`.

The factory merges only when **all** of these hold:

- every required check passed — verify, review, and behavioral proof when required;
- at least one verify command is configured — no checks, no auto-merge;
- the risk class is known and not high — high-risk and unknown-risk items always route
  to the owner;
- GitHub CI is green on the PR head (bounded wait; repos without CI fall back to the
  local checks). When the repo declares GitHub Actions workflows, "no checks yet" is
  treated as a registration race, not absence: the gate waits for checks to appear.

The merge is bound to exactly the commit the factory pushed and uses `gates.mergeMethod`
(squash/rebase only). Anything unsure — inconclusive evidence, red or pending CI, a moved
head, a GitHub refusal — pauses at `awaiting_merge` and asks you to review and merge; a
waiting `do` detects your merge automatically.

`--auto-approve` skips the **plan** gate only, never the merge gate. Enabling auto-merge
for a repo is the owner's explicit choice, and the factory never edits a repo's agent
git rules (e.g. AGENTS.md) to get there.

---

## Behavioral verification (rung 5)

Deterministic VERIFY proves your checks pass. **VERIFY-BEHAVIOR** proves the app actually
works: an agent drives the real application the way a user would, following a per-repo
verification skill, and captures rung-5 evidence. A `verified` claim with no captured
artifact is downgraded to inconclusive — no evidence, no pass.

Generate the skill once per project:

```sh
homonculus verify init
```

This runs an agent session (uses credits) that interviews the codebase, writes
`.opencode/skills/verify-<app>/` (a `SKILL.md` + `features/` map), then **proves** it by
launching the app and driving one mapped feature before handing it over. Commit the skill.

It's opt-in: skills are auto-discovered under `.opencode/skills/verify-*` (override with
`verification.skill`). Without one, runs proceed with a recorded gap. Set
`"verification": { "required": true }` to make an inconclusive behavioral check escalate
instead. High-risk items always require it, regardless of config.

Worth it when: your project has a runnable surface (CLI, server, UI) and you want the
merge gate to demand reproduced-in-the-running-app proof (medium/high risk requires
rung 5 — behavioral proof is the only way to reach it).

---

## Cost & tuning

Real numbers from this repo's own dogfood runs (your costs depend on models and issue size):

- **Single-review run** (default): typically **under $1** end-to-end (~6 sessions).
- **Adversarial review**: **$7–9** — review dominates (~84%). Use it for high-stakes
  changes, not every typo fix.

Levers, in order of impact:

- `review.mode: "single" | "adversarial"` — the big one. Adversarial runs multi-model
  adversaries + a blast-radius pass; the factory re-runs every claimed repro against the
  real artifact and a judge (different session/model from the executor) confirms only
  what reproduces and breaks intent. A clean adversarial pass requires the safety fact
  proven by a run.
- `model` / `stations.<name>.model` — per-station model overrides
  (`"provider/model#variant"`). Cheap models for spec/plan, stronger ones for execute/review.
- `verify.maxFixCycles` (default 3) and `review.maxReviewCycles` (default 1) — bounded
  loops; exhaustion escalates to you rather than burning credits forever.
- `runtime.stationTimeoutMin` (default 30), `verify.commandTimeoutMin` (default 20).

Every run's cost is recorded per session — `homonculus logs 123` shows it.

---

## Configuration reference (`homonculus.json`)

```jsonc
{
  "repo": "owner/name",            // optional; defaults to git remote origin
  "baseBranch": "main",            // optional; defaults to the GitHub default branch
  "intake": {
    "label": "homonculus",         // for the future intake daemon; `do` works on any issue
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
  "runtime": {
    "stationTimeoutMin": 30,
    "serverUrl": "http://localhost:4096" // optional; connect to an existing OpenCode server instead of spawning one
  },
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

---

## Where state lives

The factory writes only `homonculus.json` (commit it) and — if you run `verify init` —
a generated verification skill under `.opencode/skills/verify-<app>/` (commit that too).
All other factory state is central, under `~/.homonculus` (override with `HOMONCULUS_HOME`):

```
~/.homonculus/
  state.db                          # items, events, sessions, evidence (SQLite)
  items/<owner>-<repo>/<issue>/     # spec.md, plan.md, verify logs, review, diffs, decisions.tsv
  worktrees/<owner>-<repo>/issue-N/ # disposable git worktrees, one per item
```

Nothing is written into your working copy; the factory never disturbs your uncommitted
work. Each item's artifacts dir is its evidence packet — keep it for audit, delete it
when you no longer need the trail.

## How it works (station reference)

Each work item is a state machine. Every station is an isolated OpenCode session running
in the disposable worktree, with a tailored system prompt and permission profile:

| Station | Job | Permissions |
| --- | --- | --- |
| **SPEC** | Read the issue + codebase, produce a normalized spec. Blocks with questions if ambiguous. | read-only |
| **PLAN** | Turn the spec into an executable implementation plan (architect discipline: types/signatures before steps). | read-only |
| **PLAN-JUDGE** | Grill the plan + assess blast-radius → risk class (low/medium/high) and a verdict. The factory re-runs its probe commands for run evidence. In `evidence` gate mode, auto-approves a plan verified at the risk-required rung; otherwise routes to human approval. Inconclusive/high-risk never auto-approve. | read-only + factory-run probes |
| **EXECUTE** | Implement the plan in the worktree. | edit + shell |
| **VERIFY** | The factory runs your `typecheck`/`lint`/`build`/`test` commands and records evidence. On failure, loops back to EXECUTE (bounded). | factory-run |
| **VERIFY-BEHAVIOR** | Drives the real app via the repo's verification skill. Opt-in; records rung-5 evidence or an honest inconclusive gap. | behavior (run, no source edits) |
| **REVIEW** | `single`: a fresh read-only session reviews the diff (rung 2). `adversarial`: multi-model adversaries + blast-radius; factory re-runs every claimed repro, a judge adjudicates (rung 4). Blocking findings loop back to EXECUTE; inconclusive escalates. | read-only / behavior |
| **PR** | Commit, push, open a PR with the evidence packet, link the issue. The commit contains exactly the EXECUTE changes — a contamination guard restores the baseline if any later station dirtied the worktree. | forge API |
| **MERGE-GATE** | In `gates.merge: "evidence"` mode: merge when the evidence bar is met (see above), else escalate to `awaiting_merge`. Deterministic — no model credits. Skipped entirely in `human` mode. | forge API |

Separation of powers is structural: the executor, the reviewer, and the judge are
different sessions (and can be different models). Review seats run under the behavior
profile; a seat that touches source is restored from a saved patch and its findings dropped.

Every item has a full audit trail (events, sessions, cost, command logs) and is
**resumable** — re-run `homonculus do <issue>` after a crash, a rejection, or a
`needs_human` escalation and it picks up where it left off.

## Architecture

```
src/
  cli/         command wiring (init, verify init, do, approve, reject, status, logs, run stub)
  config/      zod schema, loader, central paths
  state/       SQLite store: items, events, sessions, evidence
  pipeline/    pure state machine + the runner (gates, fix loops, resume, escalation)
  stations/    spec, plan, plan-judge, execute, verify, review, pr, merge-gate + prompts + structured output
  runtime/     AgentRuntime seam + OpenCode V2 implementation
  workspace/   git helpers + worktree/commit/push
  forge/       GitHub client (issues, comments, PRs, CI checks) + approval parsing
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

## Roadmap

- **M3** — intake daemon (`homonculus run`): poll labeled issues, drive them with a
  concurrency limit.
- Learning flywheel (recurring mistakes become structure), delta-aware behavioral
  re-checks, adversary probe budgets.
- Webhook intake, richer review policies, multi-item orchestration, additional runtimes.