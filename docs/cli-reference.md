# CLI reference

Every `homonculus` command, its arguments and flags, and what each one is for.
For the guided walkthrough see the [README](../README.md); this page is the
exhaustive reference.

The CLI drives a **software factory**: a GitHub issue goes in, a reviewed pull
request comes out. Each issue becomes an *item* — a resumable state machine that
moves through agent stations (SPEC → PLAN → PLAN-JUDGE → approval gate → EXECUTE
→ VERIFY → VERIFY-BEHAVIOR → REVIEW → PR → merge gate). All item state lives in a
central SQLite store under `~/.homonculus` (see [Where state lives](../README.md#where-state-lives));
nothing is written into your working copy except `homonculus.json` and, optionally,
a generated verification skill.

```
homonculus [--cwd <dir>] [-v] <command> [args] [flags]
```

## Global options

These belong to the top-level program, so place them **before** the subcommand.

| Option | Purpose |
| --- | --- |
| `--cwd <dir>` | Target repo directory. Defaults to the current directory. Every command that needs a repo (`init`, `verify init`, `do`, `approve`, `reject`, `logs`, and repo-scoped `status`) resolves the git root and `homonculus.json` from here. |
| `-v, --verbose` | Debug logging to stderr, including live agent tool activity (which tool each station is running). Also prints full error objects on failure. |
| `--version` | Print the CLI version. |
| `--help` | Help for the program or any subcommand (`homonculus do --help`). |

Errors from any command are logged to stderr and set exit code `1`.

---

## `init` — scaffold the factory config

```sh
homonculus init [--force]
```

**Intent:** one-time onboarding of a target repo. Creates `homonculus.json` at the
git root with safe defaults and auto-detected verification commands, so the
factory knows how to build, test, and lint your project.

| Flag | Purpose |
| --- | --- |
| `--force` | Overwrite an existing `homonculus.json`. Without it, `init` refuses to touch an existing config (error, exit 1) — your tuned config is never clobbered by accident. |

**What it detects.** `init` inspects the repo's manifests and fills `commands`:

| Manifest | Detected commands |
| --- | --- |
| `package.json` | `test`, `lint`, `typecheck`, `build` — whichever scripts exist, run via the detected package manager (pnpm / yarn / bun / npm, chosen by lockfile). `setup` = `<pm> install`. |
| `Cargo.toml` | `setup: cargo fetch`, `test: cargo test`, `lint: cargo clippy -- -D warnings`, `build: cargo build`. |
| `go.mod` | `setup: go mod download`, `test: go test ./...`, `build: go build ./...`. |
| `pyproject.toml` | `test: pytest`. |

If nothing is detected, `init` warns you to fill in `commands.test`/`lint`/`typecheck`
by hand — VERIFY has nothing to check otherwise.

**Defaults written:** intake label `homonculus` (poll 60s), both gates `human`
(`gates.plan`, `gates.merge` — autonomy is opt-in, never scaffolded on),
`verify.maxFixCycles: 3`, `verify.commandTimeoutMin: 20`, `review.maxReviewCycles: 1`,
conventions `AGENTS.md` / `CLAUDE.md`. Review the detected commands before the first
run; the full option list is in the [configuration reference](../README.md#configuration-reference-homonculusjson).

**Next step:** `homonculus do <issue#>`.

---

## `verify init` — generate a behavioral verification skill

```sh
homonculus verify init
```

**Intent:** teach the factory how to drive *your real app*. Runs an OpenCode agent
(execute profile: edits + shell) that explores the repo and generates a
`.opencode/skills/verify-<app>/` skill — feature map, helper scripts, and
instructions for exercising the running application. The VERIFY-BEHAVIOR station
later consumes this skill to produce rung-5 evidence ("reproduced in the running
app") instead of trusting agent claims.

Notes:

- Requires an existing `homonculus.json` (run `init` first).
- **Uses model credits** — this is an agent run, bounded by `runtime.stationTimeoutMin`.
- Commit the generated skill; it is repo content, not factory state.
- No flags. `--cwd` / `-v` apply.

**Next step:** set `verification.required: true` in `homonculus.json` to make
behavioral proof a gate (inconclusive results then escalate instead of passing).

---

## `do <issue>` — run one issue through the factory

```sh
homonculus do <issue> [--auto-approve] [--no-wait]
```

**Intent:** the main entry point. Takes a GitHub issue number and drives it
end-to-end: fetch the issue, create a disposable worktree, run setup once, then
dispatch stations until the item ships, pauses at a gate, or fails.

| Arg / flag | Purpose |
| --- | --- |
| `<issue>` | GitHub issue number in the repo resolved from `--cwd` (positive integer; anything else is an error). Closed issues produce a warning but still run. |
| `--auto-approve` | Skip the plan approval gate **for this run only**, regardless of `gates.plan`. The plan is still produced and judged; execution just starts without waiting for a human. Does not persist — a later run without the flag gates normally. |
| `--no-wait` | Fire-and-check-later mode: exit when the item reaches `awaiting_approval` or `awaiting_merge` instead of polling for a decision. Default is to wait, polling every `intake.pollIntervalSec` seconds. |

**Gates.** How far `do` gets on its own depends on `homonculus.json`:

- `gates.plan: "human"` (default) — after PLAN-JUDGE, the item pauses at
  `awaiting_approval`. Approve with `homonculus approve <issue>` or a
  `/homonculus approve` comment; reject with `reject` / `/homonculus reject`.
- `gates.plan: "evidence"` — PLAN-JUDGE auto-approves when its verdict reaches the
  rung required for the plan's risk class; otherwise it still pauses for a human.
- `gates.merge: "human"` (default) — the run ends at `done` once the PR is opened;
  merging is yours.
- `gates.merge: "evidence"` — the deterministic MERGE-GATE station (no model
  credits) waits for CI and merges when the evidence bar is met, else escalates to
  `awaiting_merge` for a human. A waiting `do` detects a human merge (→ `done`) or
  a closed PR (→ `cancelled`).

**Resumable.** Re-running `do` on the same issue is always safe and is the
recovery mechanism:

- `done` / `cancelled` — terminal; the run is a no-op.
- `failed` / `needs_human` — resumes by retrying the station that was running
  (e.g. after you fix the cause of a `needs_human` escalation).
- `awaiting_approval` / `awaiting_merge` — re-enters the gate wait (or exits
  immediately with `--no-wait`).
- Mid-pipeline crash — picks up at the last recorded state.

Fix/review loops are bounded by `verify.maxFixCycles` / `review.maxReviewCycles`;
exhausting the fix budget escalates to `needs_human`, while an exhausted review
budget ships the PR with the findings attached (the human is the final gate).

**Output & exit codes.** Prints the final state, PR URL (if any), and the item's
artifacts directory (`~/.homonculus/items/<owner>-<repo>/<issue>/` — the evidence
packet: spec, plan, verify logs, review, diffs, `decisions.tsv`).

| End state | Exit code |
| --- | --- |
| `done`, `awaiting_approval`, `awaiting_merge`, `cancelled` | 0 |
| `failed`, `needs_human` | 1 (error message printed) |

**Examples:**

```sh
homonculus do 123                          # full run, wait at gates
homonculus do 123 --no-wait                # park at the gate, check back later
homonculus do 123 --auto-approve           # trusted issue, skip plan approval
homonculus --cwd ~/repos/api do 123 -v     # another repo, live tool activity
```

---

## `approve <issue>` — approve a pending plan locally

```sh
homonculus approve <issue>
```

**Intent:** the local half of the plan approval gate. Marks the item's plan
approved in the store and records a `plan_approved_locally` event. A `do` that is
waiting at `awaiting_approval` picks this up on its next poll and continues
automatically; if nothing is waiting, re-run `homonculus do <issue>`.

- Requires an existing factory item (run `do` first), else error.
- No flags. This is an authenticated local action — unlike GitHub comment
  decisions, no collaborator check applies.
- The remote equivalent is commenting `/homonculus approve` on the issue.

---

## `reject <issue>` — reject the plan and cancel

```sh
homonculus reject <issue> [--reason <text>]
```

**Intent:** stop an item at the plan gate. Sets the item to `cancelled` and
records the reason in the audit trail (`plan_rejected_locally` event).

| Flag | Purpose |
| --- | --- |
| `--reason <text>` | Why the plan was rejected. Stored as the item's error text and in the event detail; defaults to `"rejected locally"`. |

- Requires an existing factory item, else error.
- A waiting `do` exits when it sees the cancelled state. The remote equivalent is
  `/homonculus reject <reason>` on the issue.
- `cancelled` is terminal: re-running `do` on the item is a no-op.

---

## `status [issue]` — inspect factory items

```sh
homonculus status [issue] [--json]
```

**Intent:** the dashboard. Shows each item's state, fix/review cycle counts, risk
class, PR link, merged sha (when merged), title, and last-update time.

| Arg / flag | Purpose |
| --- | --- |
| `[issue]` | Optional issue number to show a single item. |
| `--json` | Machine-readable output: a JSON array of items with exactly `repo`, `issue`, `state`, `title`, `prUrl`, `fixCycles`, `reviewCycles`, `riskClass`, `mergedSha`, `mergeMethod`. For scripting and dashboards. |

**Scoping:** inside a configured repo (valid `homonculus.json` resolvable from
`--cwd`), `status` shows only that repo's items. Outside any configured repo it
shows **all** items across every repo the factory has touched. With an issue
number outside a configured repo, it matches that issue number across repos.

Item states you'll see: `queued`, `spec`, `plan`, `plan_judge`,
`awaiting_approval`, `execute`, `verify`, `verify_behavior`, `review`, `pr`,
`merge_gate`, `awaiting_merge`, `done`, `needs_human`, `failed`, `cancelled`.

---

## `logs <issue>` — the audit trail

```sh
homonculus logs <issue> [--tail <n>]
```

**Intent:** full transparency into what the factory did for one item: the event
history, what the agents cost, and the evidence each station recorded.

| Flag | Purpose |
| --- | --- |
| `--tail <n>` | Number of most-recent events to show (default `50`). Events print oldest-first. |

Output has three parts:

1. **Events** — timestamp, kind (e.g. `run_start`, `state_change`,
   `plan_approved_locally`), station tag, and detail. All agent-written text is
   sanitized to single terminal-safe lines.
2. **Sessions & cost** — number of agent sessions and their total dollar cost.
3. **Evidence** — per station: the evidence rung (1 *asserted*, 2 *pointed at
   code*, 3 *reasoned*, 4 *ran against real code*, 5 *reproduced in running app*),
   the verdict (`verified` / `not_verified` / `inconclusive`, color-coded), and a
   summary.

Requires a configured repo (`--cwd`). For the raw artifacts behind the events,
open the item's artifacts directory (printed by `do`, listed in
[Where state lives](../README.md#where-state-lives)).

---

## `run` — intake daemon (not yet implemented)

```sh
homonculus run
```

**Intent (planned, M3):** poll for issues labeled `intake.label` and drive them
through the factory automatically — the hands-off intake loop.

**Today:** a stub. Prints a warning pointing you at `homonculus do <issue#>` and
exits with code `1`. No flags.

---

## Environment variables

| Variable | Purpose |
| --- | --- |
| `HOMONCULUS_HOME` | Override the factory state directory (default `~/.homonculus`): SQLite store, per-item artifacts, worktrees. |
| `HOMONCULUS_GITHUB_TOKEN` | GitHub token, first choice. Falls back to `GITHUB_TOKEN`, then to `gh auth token`. Needs issue/comment/PR access to the target repo; auto-merge additionally needs write access. |
| `GITHUB_TOKEN` | GitHub token fallback (see above). |

## Related surface: GitHub comment decisions

Plan decisions can be made on the issue itself instead of the local CLI:

```
/homonculus approve
/homonculus reject <reason>
```

- Only comments posted **after** the factory's plan comment count; the latest
  valid decision wins.
- Authorization: repo collaborators plus anyone listed in `intake.approvers`.
  Everyone else's command comments are ignored.
- The local `approve` / `reject` commands are unaffected by this check — they are
  authenticated local actions.

See the [configuration reference](../README.md#configuration-reference-homonculusjson)
in the README for the full gate semantics.
