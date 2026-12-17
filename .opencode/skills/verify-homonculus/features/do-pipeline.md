# do-pipeline — drive an issue through the factory

`homonculus do <issue> [--auto-approve] [--no-wait]` runs the state machine:
SPEC → PLAN → [approval gate] → EXECUTE → VERIFY ⇄ FIX → REVIEW → PR.
Source: `src/cli/commands.ts` (`doCommand`), `src/pipeline/runner.ts`,
`src/pipeline/states.ts`.

## Sub-features

- Stations as isolated OpenCode sessions in a disposable git worktree
  (`HOMONCULUS_HOME/worktrees/<owner>-<repo>/issue-N`, branch
  `homonculus/issue-N`).
- Deterministic VERIFY: the factory itself runs `commands.typecheck/lint/
  build/test` from `homonculus.json`; failure loops back to EXECUTE, bounded by
  `verify.maxFixCycles` (default 3), then escalates `needs_human`.
- Plan gate: `gates.plan: "approval"` posts the plan to the issue and waits;
  `--auto-approve` skips the gate; `--no-wait` exits at the gate (exit 0,
  state `awaiting_approval`) instead of polling.
- REVIEW station: fresh read-only session; blocking findings loop back to
  EXECUTE, bounded by `review.maxReviewCycles` (default 1).
- PR station: commit (execute changes only — commit-scope invariant), push,
  open PR with evidence, comment link on the issue.
- Resume: re-running `do <issue>` after crash/rejection/escalation picks up
  from stored state.

## How to get to it (user POV)

User has run `init`, committed `homonculus.json`, labeled/picked a GitHub
issue, and runs `homonculus do 123`. With the default gate they later run
`homonculus approve 123` (or comment `/homonculus approve` on the issue); the
waiting `do` continues and eventually prints the PR URL.

## Driving it

**Online — needs GitHub auth, OpenCode V2 signed in, real issue, model
credits, minutes of runtime.** Only drive when explicitly requested:

```sh
node dist/cli/index.js --cwd <target-repo> do 123 --auto-approve -v
```

Exit codes: 0 on success or `awaiting_approval`; 1 on `failed`/`needs_human`
(error printed). Artifacts dir is printed at the end
(`HOMONCULUS_HOME/items/<owner>-<repo>/<issue>/`: spec.md, plan.md, verify
logs, review, diffs).

Offline proxy for pipeline logic: `npm test` — `src/pipeline/runner.test.ts`
runs the whole pipeline against a real local git repo (bare origin, worktree,
commit, push) with mock runtime and forge: happy path, approval gate + resume,
comment approval/rejection, fix-budget escalation. No network, no credits.

## Gotchas

- `do abc` → exit 1 `Invalid issue number: abc` before any network call (safe
  offline validation probe).
- Needs `homonculus.json` AND a parseable GitHub origin (or `repo` in config);
  missing either → exit 1 with a clear message.
- Long-running: station timeout default 30 min each; a full run can take much
  longer. Never treat a timeout as a hang without checking `-v` output.
- Side effects are real: pushes a branch, opens a PR, comments on the issue.
  Use a throwaway repo/issue for live proofs.
- Worktrees register in the target repo's `.git/worktrees`; after deleting an
  isolated `HOMONCULUS_HOME`, run `git worktree prune` in the target repo.