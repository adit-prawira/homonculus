# APP_MAP — homonculus
<!-- stamp: 2026-12-27 @ d147861 -->

A project-agnostic software factory: GitHub issue in, reviewed PR out. Drives OpenCode
agent stations (spec → plan → plan-judge → execute → verify → verify-behavior → review → PR)
over a resumable state machine. Entry point: `src/cli/index.ts` (bin `homonculus`); library
surface re-exported from `src/index.ts`.

**For agents:** read this map first; open only the files a task needs. Entries
are responsibility + key symbols, not implementation. If an entry disagrees
with the code, trust the code and fix the entry.

## Routing (common tasks → files)
- look up a CLI command, flag, default, or exit code → `docs/cli-reference.md` (user-facing reference)
- add/change a CLI command or flag → `src/cli/index.ts` (wiring) + `src/cli/commands.ts` (behavior)
- change pipeline flow, gates, fix/review budgets, resume → `src/pipeline/states.ts` (pure transitions) + `src/pipeline/runner.ts` (orchestration)
- change what a station agent is told to do → `src/stations/prompts.ts`
- change a station's JSON output contract → `src/stations/structured.ts` (+ the station file)
- add/change a `homonculus.json` option → `src/config/schema.ts` + `templates/homonculus.json` + README config section
- change plan auto-approval / risk gating → `src/pipeline/plan-verdict.ts` + `src/stations/plan-judge.ts`
- change auto-merge / merge gate / CI floor → `src/pipeline/merge-verdict.ts` + `src/stations/merge-gate.ts`
- change adversarial review, repro re-runs, judge adjudication → `src/stations/review-adversarial.ts` + `src/pipeline/review-verdict.ts`
- change deterministic verify or behavioral verify → `src/stations/verify.ts` / `src/stations/verify-behavior.ts` + `src/stations/verification-skill.ts`
- change worktree lifecycle, commit scope, contamination restore → `src/workspace/worktree.ts` + `src/workspace/git.ts`
- change GitHub interaction (issue comments, approval parsing, PR body) → `src/forge/github.ts` + `src/stations/pr.ts`
- change agent permission profiles or the OpenCode adapter → `src/runtime/opencode.ts` + `src/runtime/types.ts`
- change confidence rungs / verdict assessment → `src/pipeline/confidence.ts`
- audit test coverage / write tests → `.opencode/skills/test-audit` + `.opencode/skills/test-apply`
- turn a bug into a property test → `.opencode/skills/property-tests-audit` + `.opencode/skills/property-tests-apply` (rule in AGENTS.md)
- file/track a GitHub issue → `.opencode/skills/file-issue` (contract + exemplar); slicing a PRD into slices → `slice-prd`

## Root
- `README.md` — user journey + architecture docs: onboarding walkthrough, development flow, trust ladder, station reference, cost/tuning, config reference, state layout.
- `AGENTS.md` — repo git policy (never push/merge main; issue branches + PRs only), project commands, and testing discipline (bug → `property-tests-audit` before ending the task).
- `package.json` — npm scripts (`build`, `test`, `typecheck`, `dev`), bin `homonculus`, deps (commander, zod, better-sqlite3, @opencode/client, @octokit/rest).
- `homonculus.json` — this repo's own factory config (dogfooding; `gates.merge: "human"` keeps the owner-merge invariant). `templates/homonculus.json` — scaffold copied by `init`.
- `opencode.json` — OpenCode permission denies enforcing the git policy (push-to-main, pr merge, rulesets).
- `tsconfig.json` / `tsconfig.build.json` — typecheck config / emit-to-`dist` build config. `vitest.config.ts` — test runner config.
- `.gitignore`, `package-lock.json` — ignore rules; npm lockfile (do not hand-edit).

## docs/
- `cli-reference.md` — exhaustive CLI reference: every command's intent, args/flags + defaults, gate/resume/exit-code semantics, env vars, `/homonculus` comment decisions. Cross-linked from README intro.
- `prd-domain-discipline.md` — PRD for the domain-discipline & code-quality initiative (issue #33, slices #35–#39): domain model, dependency rules, lint stack, enforcement ladder, phases.

## .github/
- `workflows/ci.yml` — CI gate: separate Typecheck / Test / Build jobs on PRs and pushes to main.
- `CODEOWNERS` — owner review assignment.

## .opencode/skills/
- `verify-homonculus/SKILL.md` + `features/*.md` + `helpers/*.sh` — this repo's behavioral verification skill (CLI surface map: init, do-pipeline, plan-gate, merge-gate, inspect; shell helpers `run-cli.sh`, `prove-init.sh`). Consumed by VERIFY-BEHAVIOR; generated-shape reference for `verify init`.
- `app-map-create/SKILL.md` — create APP_MAP.md (file-level navigation index; format + scope rules).
- `app-map-audit/SKILL.md` — read-only audit of APP_MAP.md vs the codebase; saves findings to `.app-map-audit.json`.
- `app-map-update/SKILL.md` — apply audit findings to APP_MAP.md with a minimal diff; refresh the stamp.
- `test-audit/SKILL.md` — inventory diff coverage (missing tests / drift / gaps), adapted to this repo's TS/vitest surface.
- `test-apply/SKILL.md` — write given/then tests at the public seam; tautology-trap and false-positive guards.
- `property-tests-audit/SKILL.md` — audit-only: propose which bugs become property tests (invariant + input class); changes nothing.
- `property-tests-apply/SKILL.md` — write the audited properties, prove red on buggy code / green on the fix, land them.
- `file-issue/SKILL.md` + `references/exemplar.md` — file one GitHub issue in the factory-ready contract (user-story title; Context/Requirements/Acceptance/Out of scope/References); idea-vs-approved labeling; exemplar is issue #48.

## scripts/
- `smoke-runtime.ts` — live OpenCode adapter smoke test: fresh session + same-session continuation canary. Run: `npx tsx scripts/smoke-runtime.ts`.
- `smoke-permissions.ts` — live canary proving read-only/execute/behavior permission profiles against real OpenCode semantics (uses credits).
- `git-hooks/pre-push` — blocks pushes to main unless `ALLOW_MAIN_PUSH=1`; installed via config `commands.setup`.

## src/
- `index.ts` — public library barrel: re-exports config, store, pipeline, runtime, forge, worktree APIs.

## src/cli/
- `index.ts` — commander wiring for `init`, `verify init`, `do`, `approve`, `reject`, `status`, `logs`, `run` (M3 stub); global `--cwd`/`-v`.
- `commands.ts` (+ `commands.test.ts`, `commands.prop.test.ts`) — command implementations: config scaffolding/detection (incl. `gates.merge` default off), runner invocation, local approve/reject, status table (merged sha display) + `--json` projection, audit logs. Key: `initCommand`, `doCommand`, `verifyInitCommand`, `approveCommand`, `statusCommand`, `logsCommand`, `sanitizeCell`.

## src/config/
- `schema.ts` (+ `schema.test.ts`) — zod config schema with defaults: commands, gates (`plan`/`merge` `human`/`evidence`, legacy `approval` alias, `mergeMethod` squash/rebase), verify/review budgets, adversaries, verification, confidence rungs, model refs. Key: `configSchema`, `parseConfig`, `STATIONS`.
- `load.ts` (+ `load.test.ts`) — reads `homonculus.json` from target repo, resolves repo slug/root. Key: `loadConfig`, `CONFIG_FILENAME`, `LoadedConfig`.
- `paths.ts` — central `~/.homonculus` layout (override `HOMONCULUS_HOME`). Key: `factoryHome`, `dbPath`, `itemDir`, `worktreePath`, `branchName`, `repoSlug`.

## src/state/
- `store.ts` (+ `store.test.ts`) — SQLite persistence for items, events, sessions, evidence; schema migration in constructor. Key: `Store` (`ensureItem`, `patchItem`, `addEvent`, `recordSession`, `recordEvidence`), `ItemRow` (incl. `riskClass`, `mergedSha`, `mergeMethod`), `ItemPatch`.

## src/pipeline/
- `states.ts` (+ `states.test.ts`, `states.prop.test.ts`) — pure state machine: states (incl. `merge_gate`, `awaiting_merge`), outcomes (incl. `merge`/`merged`/`closed`), fix/review budget transitions, resume targets. Key: `transition`, `ITEM_STATES`, `PAUSED_STATES`, `exhaustionResumeTarget`, `CycleBudget`.
- `runner.ts` (+ `runner.test.ts`) — orchestration loop: station dispatch, approval gate polling + comment-decision authorization, `awaiting_merge` PR-state reconciliation, escalation comments, resume, iteration budget. Key: `runItem`, `RunnerDeps`, `RunnerOptions`, `STATION_MAP`. `runner.test.ts` is the full-pipeline integration suite (real local git repo, mock runtime/forge; happy path, gates, adversarial review, fix budgets, merge gate).
- `confidence.ts` (+ `confidence.test.ts`) — evidence rungs 1–5, risk classes, verdict assessment. Key: `assessVerdict`, `isVerified`, `Verdict`, `Rung`, `Evidence`, `RequiredRungPolicy`.
- `plan-verdict.ts` (+ `plan-verdict.prop.test.ts`) — pure plan-gate decision: auto-approve only at risk-required rung in `evidence` mode. Key: `planGate`, `PlanJudgeFacts`, `PlanGateMode`.
- `merge-verdict.ts` (+ `merge-verdict.test.ts`, `merge-verdict.prop.test.ts`) — pure merge-gate decision (Phase 4): strongest-evidence rung + required-checks conjunction + checks floor + risk floor; auto only in `evidence` mode. Key: `mergeGate`, `MergeGateFacts`, `MergeGateResult`, `StationEvidenceFact`.
- `review-verdict.ts` (+ `review-verdict.test.ts`) — pure adversarial aggregation: drop unproven findings, inconclusive never auto-proceeds, spec gaps don't burn cycles. Key: `prepareFindings`, `aggregateReview`, `SeatedFinding`, `ReviewAggResult`.
- `trail.ts` (+ `trail.test.ts`) — append-only per-item `decisions.tsv` audit trail. Key: `trailLog`, `trailPath`.
- `commit-scope.prop.test.ts` — fast-check invariant: shipped commit contains exactly execute changes, never setup-induced dirt (spans runner + worktree).

## src/stations/
- `types.ts` — station seam: context/result shapes, artifact IO, model/timeout resolution. Key: `StationContext`, `StationResult`, `writeArtifact`, `readArtifactJson`, `stationModel`.
- `prompts.ts` — all system + user prompts for every station and review seat. Key: `SPEC_SYSTEM`, `PLAN_SYSTEM`, `PLAN_JUDGE_SYSTEM`, `EXECUTE_SYSTEM`, `REVIEW_SYSTEM`, `ADVERSARY_SYSTEM`, `BLAST_RADIUS_SYSTEM`, `JUDGE_SYSTEM`, `VERIFY_BEHAVIOR_SYSTEM`, `VERIFY_INIT_SYSTEM`, `*Prompt` builders.
- `structured.ts` (+ `structured.test.ts`) — zod output schemas per station + JSON extraction and retrying structured runs. Key: `runStructured`, `extractJson`, `specOutputSchema`, `planJudgeOutputSchema`, `adversaryOutputSchema`, `judgeOutputSchema`, `StructuredOutputError`.
- `spec.ts` — SPEC station: issue + codebase → normalized spec; blocks on open questions. Key: `specStation`.
- `plan.ts` — PLAN station: spec → implementation plan artifact. Key: `planStation`.
- `plan-judge.ts` — PLAN-JUDGE station: grills plan, classifies risk, factory re-runs probe commands, applies `planGate`. Key: `planJudgeStation`.
- `execute.ts` — EXECUTE station: implements plan in worktree under edit+bash profile. Key: `executeStation`.
- `verify.ts` — VERIFY station: factory runs config commands itself, records evidence, fix outcome on failure. Key: `verifyStation`, `VerifyReport`, `VerifyCommandResult`, `CHECKS`.
- `verify-behavior.ts` (+ `verify-behavior.prop.test.ts`) — VERIFY-BEHAVIOR station: drives real app via repo skill, rung-5 evidence, downgrades evidence-less claims. Key: `verifyBehaviorStation`.
- `verification-skill.ts` — discovers `.opencode/skills/verify-*` skill + feature map. Key: `discoverVerificationSkill`, `VerificationSkill`, `VerificationFeature`.
- `review.ts` — REVIEW station dispatcher: `single` read-only review vs adversarial mode. Key: `reviewStation`.
- `review-adversarial.ts` — adversarial review: multi-model adversary + blast-radius seats, factory repro re-runs, judge adjudication, worktree contamination guard/restore. Key: `adversarialReviewStation`, `AdversarialReviewReport`, `SeatReport`, `RerunSummary`.
- `pr.ts` — PR station: commit, push, open PR with spec/plan/verify/review evidence, comment link on issue; records `pr.json.headSha` and routes to `merge_gate` in evidence mode. Key: `prStation`.
- `merge-gate.ts` (+ `merge-gate.test.ts`) — MERGE-GATE station (Phase 4): deterministic, zero credits; latest-evidence facts → `mergeGate`, CI wait (workflow-aware registration-race guard), head-sha binding, merge or escalate to `awaiting_merge`. Key: `mergeGateStation`, `waitForCi`, `CiWaitResult`, `mergeGateTiming` (test seam).

## src/runtime/
- `types.ts` (+ `types.test.ts`) — `AgentRuntime` seam: run options/result, events, model-ref parsing. Key: `AgentRuntime`, `StationRunOptions`, `StationRunResult`, `StationRunError`, `parseModel`.
- `opencode.ts` (+ `opencode.test.ts`) — OpenCode V2 adapter: shared service, session create/continue, permission profiles, event streaming, timeouts. Key: `OpenCodeRuntime`, `EXECUTE_PERMISSIONS`, `READ_ONLY_PERMISSIONS`, `BEHAVIOR_PERMISSIONS`.

## src/forge/
- `github.ts` (+ `github.test.ts`, `github.prop.test.ts`) — GitHub client: issues, comments, collaborator checks, PRs (get/merge/checks); approval-comment parsing and markers; pure CI aggregation. Key: `Forge`, `parseDecisionComment`, `findDecision`, `resolveGitHubToken`, `aggregateCi`, `GREEN_CONCLUSIONS`, `PLAN_MARKER`, `STATUS_MARKER`.

## src/workspace/
- `git.ts` — thin git shell helpers + remote parsing. Key: `git`, `gitQuiet`, `gitBuffer`, `repoRoot`, `remoteInfo`, `parseRemoteUrl`.
- `worktree.ts` (+ `worktree-restore.prop.test.ts`) — disposable worktree lifecycle, snapshot/capture/restore (contamination recovery), commit-all, push. Key: `ensureWorktree`, `pristineWorktree`, `worktreeSnapshot`, `capturePatch`, `restoreWorktree`, `commitAll`, `pushBranch`. Property test locks byte-exact restore round-trips.

## src/util/
- `exec.ts` — shell command execution with timeout/capture for factory-run verification. Key: `exec`, `execOk`, `ExecResult`, `ExecOptions`.
- `log.ts` — leveled stderr logging. Key: `log`, `setLogLevel`, `LogLevel`.
