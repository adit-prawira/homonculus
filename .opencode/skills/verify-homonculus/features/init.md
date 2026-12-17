# init — config scaffolding

`homonculus init [--force]` creates `homonculus.json` in the target repo's git
root, detecting verify commands from the repo's manifests. Source:
`src/cli/commands.ts` (`initCommand`, `detectCommands`).

## Sub-features

- Command detection from `package.json` scripts (`test`, `lint`, `typecheck`,
  `build`) plus a `setup` install command; package manager inferred from
  lockfiles (pnpm-lock.yaml → pnpm, yarn.lock → yarn, bun.lockb/bun.lock → bun,
  else `npm run` / `npm install`).
- Non-Node fallbacks: `Cargo.toml` (cargo fetch/test/clippy/build), `go.mod`
  (go mod download/test/build), `pyproject.toml` (pytest).
- Defaults written: `intake.label: "homonculus"`, `gates.plan: "approval"`,
  `verify.maxFixCycles: 3`, `verify.commandTimeoutMin: 20`,
  `review.maxReviewCycles: 1`, `conventions: ["AGENTS.md", "CLAUDE.md"]`.
- Overwrite guard: existing config → error unless `--force`.
- Warning when no commands were detected.

## How to get to it (user POV)

User clones a repo they want the factory to work on, `cd`s into it, and runs
`homonculus init` once. They then review `homonculus.json` (especially
`commands.*`) and commit it. It is the only file the factory ever writes into
the target repo.

## Driving it

Offline, free, deterministic — the canonical proof feature. In a scratch git
repo with a `package.json`:

```sh
node dist/cli/index.js --cwd "$SCRATCH" init          # exit 0, "✓ created …"
cat "$SCRATCH/homonculus.json"                        # read back detected commands
node dist/cli/index.js --cwd "$SCRATCH" init          # exit 1, "already exists"
node dist/cli/index.js --cwd "$SCRATCH" init --force  # exit 0, overwrites
```

Or run the whole proof: `helpers/prove-init.sh`.

## Gotchas

- Requires a git repo (`repoRoot`); outside one → exit 1 `Not a git repository`.
- Does NOT need a GitHub origin — but every later command that loads config
  (`do`, `approve`, `logs`, …) needs origin or an explicit `repo` field.
- Writes at the git root, not the cwd: `--cwd` pointing into a subdirectory
  still creates the config at the repo top level.
- Detection only reads `scripts` names; a repo whose test script is named
  differently (e.g. `test:unit`) gets no `commands.test` and a warning.
- `--force` silently replaces a hand-edited config.