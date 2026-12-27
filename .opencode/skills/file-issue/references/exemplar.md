# Exemplar: an idea issue (homonculus #48)

A real issue filed and then restructured to the contract in one session. It is
an **idea**, not an approved slice — note how the status stays honest while the
format stays identical to a factory-ready slice.

- **Title:** `As a repo owner, I want to detach a factory run and check back later, so that I can keep working while the factory drives the issue`
- **Labels:** `enhancement` only — no intake label, no `ready-for-agent` (the owner has not approved a run).
- **State at capture:** open; adjacent to #14 (M3 daemon), shares its per-item lock prerequisite.

## Verbatim body

```markdown
## Context

Standalone proposal — **idea to consider, not yet an approved slice** — adjacent to the M3 intake daemon (#14). Today every factory run is foreground: `do <issue>` blocks until done/gate/failure, and `--no-wait` only exits at the approval/merge gate (the pipeline itself still runs in the foreground). The only background path is manual `nohup` with self-managed PID and output redirection. This issue proposes a docker-style detach for a single run: the parent returns immediately, a detached child drives the pipeline, and gates plus observability work from any terminal. **Design open — grill before building:** interim detach vs folding into #14; `stop` semantics (kill + resume may suffice for v1); sequencing with the #43 post-run hang; log handling across resumes.

## Requirements

1. **`--detach` flag on `do`:** `src/cli/index.ts` wiring + `doCommand` in `src/cli/commands.ts` spawn a detached child re-invoking the CLI without `--detach` (forwarding `--cwd`/`-v`); the parent prints the child PID and log path, then exits 0 immediately.
2. **Child output into the evidence packet:** child stdout/stderr go to a log file in the item's artifacts dir (`itemDir`, `src/config/paths.ts`); append-vs-per-run-file across resumes is design open.
3. **Detached-run visibility + per-item serialization:** record the detached PID/lease in the store (`ItemRow`/`ItemPatch`, `src/state/store.ts`); `status` shows the live detached run; a second `do` on the same item refuses while the lease is live, and a stale lease (dead PID) never wedges resume. Shares the per-item lock prerequisite with #14 (D1) — align the mechanism (SQLite lease vs lockfile) with that choice.
4. **Gates unchanged:** `approve`/`reject` and `/homonculus` issue comments advance a detached run on its next poll; `status`/`logs` observe it. No new decision paths.
5. **Docs ride along:** `docs/cli-reference.md` `do` section + README mention; refresh `APP_MAP.md` in the same PR.

## Acceptance criteria

- Demonstration (recorded): `homonculus do <N> --detach` exits 0 within ~1s printing PID + log path; the run continues after the parent exits and reaches the approval gate; the log file captures station output.
- Demonstration (recorded): `homonculus approve <N>` from a second terminal advances the detached run to execute.
- Tests: a second `do` on an item with a live lease refuses; a stale lease (dead PID) allows resume; existing resume semantics (`runItem` paused-state retry) unchanged.
- `npm run test`, `npm run typecheck`, `npm run build` pass.

## Out of scope

- Intake polling, concurrency across items, labeled-issue auto-pickup — #14 (M3 daemon).
- `stop <issue>` / signal handling — design open; kill + resume is the v1 fallback.
- The ~18-min post-run hang fix — #43 (sequencing design open: fix first or ship together).

## References

- #14 — M3 intake daemon + operational hardening; per-item serialization (D1) prerequisite this shares.
- #43 — runtime: CLI hangs ~18 min after run completion (detached processes linger).
- `docs/cli-reference.md` — current `do` / `--no-wait` / `run`-stub surface.
- Prior art: `runItem` resume in `src/pipeline/runner.ts` and the central store — detach must preserve resume-after-crash semantics.
```

## Why each part works

- **Title** — the value clause ("keep working while the factory drives the issue")
  passes the value test: a capability true on arrival, not "sets up M3".
- **Context** — one paragraph: current behavior (grounded, with the real flags),
  the proposed capability, and the honest status. Open design questions are
  marked **design open — grill before building** instead of silently unspecified.
- **Requirements** — numbered, mechanical, file-level (`src/cli/index.ts`,
  `itemDir`, `ItemRow`/`ItemPatch`). The execute station implements, not explores.
  Docs + map ride along in the same PR — small, complete.
- **Acceptance criteria** — two recorded end-to-end demos (the verticality tell),
  lease edge-case tests, and the repo's *real* checks named exactly.
- **Out of scope** — every fence names its issue (#14, #43) or its fallback, so
  the run stays bounded.
- **References** — pointers to the related issues and the prior-art seam the
  change must preserve. No payloads.
- **Labels** — `enhancement` only. The intake label and `ready-for-agent` wait
  for the owner's explicit approval; an idea must not be auto-pickable.