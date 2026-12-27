# merge-gate — evidence-gated auto-merge (toggle, default off)

`gates.merge: "human" | "evidence"` in `homonculus.json` controls whether the
factory may merge the PR itself. Source: `src/pipeline/merge-verdict.ts` (pure
gate), `src/stations/merge-gate.ts` (station + CI wait), `src/pipeline/states.ts`
(`merge_gate`, `awaiting_merge`), `src/forge/github.ts` (`getPR`, `checkRuns`,
`combinedStatus`, `mergePR`, `aggregateCi`). Default `"human"` = unchanged
behavior: PR opens, item ends `done`, the owner merges.

## Sub-features

- Mode off (`human`): `pr → done`; the merge-gate station never runs. No merge
  API call is ever made.
- Mode on (`evidence`): after the PR opens, the gate decides from the latest
  evidence per station at the risk-required rung, the configured-checks floor,
  and the risk class (high/unknown → human). Confident → wait for CI green on
  the PR head (bounded 15 min; no GitHub checks → local floor carries), bind the
  merge to the pushed commit (`pr.json.headSha`), merge via `gates.mergeMethod`
  (squash/rebase). Item records `mergedSha`/`mergeMethod`; issue comment
  announces the autonomous merge.
- Unsure (inconclusive, red/pending CI, moved head, GitHub refusal, legacy
  artifacts): item pauses at `awaiting_merge`, issue comment lists the blockers.
  A waiting `do` polls PR state: human merges → `done`; PR closed → `cancelled`.
  `--no-wait` exits at the pause.
- CI registration race (live #32 finding): when the shipped tree declares
  GitHub Actions workflows (tracked `.github/workflows/*.yml|yaml`), "no checks
  yet" at the first poll waits for registration instead of passing as "none";
  budget timeout escalates. Repos without workflows keep the project-agnostic
  "none" fallback.
- `--auto-approve` skips the plan gate only — never the merge gate.

## How to get to it (user POV)

Set `"gates": { "merge": "evidence" }` in the target repo's `homonculus.json`
(the owner's explicit opt-in), then `homonculus do 123`. Watch `status`/`logs`:
`merge_gate` runs after `pr`; the item ends `done` (merged, see `merged <sha>`
in `status`) or `awaiting_merge` (review + merge the PR yourself; the factory
detects it).

## Driving it

**WARNING: mode-on driving against a real repo MERGES TO THE DEFAULT BRANCH —
irreversible. Never drive mode-on as a verification step without the owner's
explicit go-ahead for that exact run.** Mode-off is safe and is the default.

Offline proofs (no credits, no network):

```sh
# config validation: a bad toggle value fails before any run
# in a configured repo with homonculus.json gates.merge="auto":
node dist/cli/index.js --cwd "$REPO" do 1   # exit 1, zod enum error mentioning gates.merge
```

Gate semantics (floors, CI aggregation, head binding, refusal, awaiting_merge
reconciliation, no-double-merge resume) are covered by `npm test`:
`src/pipeline/merge-verdict.{test,prop.test}.ts`,
`src/stations/merge-gate.test.ts`, and the "merge gate (Phase 4)" block of
`src/pipeline/runner.test.ts` (real local git, mock forge). Live mode-on proof
is a pre-flighted dogfood run, not a skill exercise.

## Gotchas

- Mode off must be byte-identical to pre-Phase-4 behavior: `merge_gate` is only
  entered when `gates.merge=evidence`; `pr → done` otherwise.
- The gate reads the LATEST evidence row per station — stale fix-cycle rows
  cannot certify the shipped commit; the head-sha binding guards the rest.
- `awaiting_merge` reconciliation is mode-independent: flipping config back to
  `human` mid-pause still detects the human's merge.
- GitHub rulesets may refuse the merge (required reviews, disallowed method):
  the station escalates to `awaiting_merge` with the HTTP reason; it never
  retries blindly and never edits repo rules or AGENTS.md.
- CI wait is bounded (15 min, 30 s polls); timeout escalates, never merges.
  With workflows declared, absent checks wait for registration (never "none").