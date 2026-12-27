---
name: verify-homonculus
description: Verify the homonculus CLI (a software-factory command-line app; surface = shell commands, no server/UI). Use when asked to verify, smoke-test, or prove a change to homonculus behavior by driving the real CLI and capturing evidence.
---

# verify-homonculus

homonculus is a **CLI app**: a project-agnostic software factory (`GitHub issue → spec → plan → approval → execute → verify → review → PR`). The user touches it only through shell commands (`homonculus init|do|approve|reject|status|logs|verify init`). There is **no server, no port, no UI** — every command is one-shot: it runs, prints, exits. "Launching the app" means building it and invoking commands; there is nothing to keep running.

Repo root: the directory containing this skill's repo (resolve as `<skill-dir>/../../../..`, i.e. four levels up from `.opencode/skills/verify-homonculus/`). All commands below assume `cd <repo-root>` first.

Two classes of commands — know which you are driving:

| Class | Commands | Needs |
| --- | --- | --- |
| **Offline** (safe, free, deterministic) | `init`, `status`, `logs`, `approve`, `reject`, `--help`, `--version`, argument-validation errors of `do` | nothing but Node ≥ 22 and a git repo |
| **Online** (network + model credits) | `do <issue>` (full run), `verify init` | GitHub auth (`gh` or `HOMONCULUS_GITHUB_TOKEN`/`GITHUB_TOKEN`), OpenCode V2 signed in, a real issue |

Default proof path is **offline**. Do not run online commands unless the task explicitly asks for a live factory run. `run` is a stub (prints a warning, exits 1 — M3 not implemented); that exit 1 is expected, not a bug.

## Launch

```sh
cd <repo-root>
[ -d node_modules ] || npm install
npm run build                      # tsc -p tsconfig.build.json; silent on success
node dist/cli/index.js --version   # READY SIGNAL: prints "0.1.0", exit 0
```

- Ready signal = `--version` prints `0.1.0` with exit 0. If build fails, stop and report; do not drive a stale `dist/`.
- `dist/` is gitignored and may be stale or missing — **always rebuild before driving**, especially when the working tree has uncommitted changes.
- Dev alternative (no build step): `npm run dev -- <args>` runs the TypeScript CLI via tsx, e.g. `npm run dev -- status`. Same behavior; slower startup.
- Teardown: nothing. Commands are one-shot; no process survives a command. Cleanup is only about scratch state (see Cleanup).

## Doctor

One read-only health check — exercises the binary, the native SQLite module, and config paths without touching real user state:

```sh
HOMONCULUS_HOME="$(mktemp -d)" node dist/cli/index.js status
```

Expected: stdout `› no items yet`, exit 0. The empty temp home guarantees no real `~/.homonculus` state is read or written. (The temp dir is empty and harmless; remove it if you like.) If this fails with a `better-sqlite3` binding error, run `npm rebuild better-sqlite3` and retry once.

## Drive

Drive = run real CLI commands in a shell and capture stdout+stderr+exit code. Use `helpers/run-cli.sh` (below) so every invocation is transcribed automatically.

**Isolation first.** All factory state (SQLite DB, artifacts, worktrees) lives under `HOMONCULUS_HOME` (default `~/.homonculus`). For any verification run:

```sh
export HOMONCULUS_HOME="$(mktemp -d)/homonculus-home"   # isolated factory state
```

Target repos are selected with the global `--cwd <dir>` flag (or process cwd). Use a **scratch git repo**, never the homonculus repo itself or a real user repo, for write commands like `init`. Two instances can run side by side with different `HOMONCULUS_HOME` values and different `--cwd` targets; offline commands never conflict. (Online `do` runs share one OpenCode background service — avoid concurrent live runs.)

### Canonical offline drive: `init` (real user path, fully deterministic)

```sh
SCRATCH="$(mktemp -d)/target-repo"
mkdir -p "$SCRATCH" && git -C "$SCRATCH" init -q
cat > "$SCRATCH/package.json" <<'EOF'
{ "name": "scratch-target", "scripts": { "test": "vitest run", "typecheck": "tsc --noEmit", "build": "tsc" } }
EOF

# 1. action: scaffold config in the target repo
node dist/cli/index.js --cwd "$SCRATCH" init
#    → exit 0; stdout "✓ created <scratch>/homonculus.json" and
#      "› detected commands: test, typecheck, build, setup"

# 2. resulting state: the config file exists with detected commands
cat "$SCRATCH/homonculus.json"
#    → commands.test="npm run test", commands.typecheck="npm run typecheck",
#      commands.build="npm run build", commands.setup="npm install",
#      gates.plan="approval"

# 3. side effect / guard: second init refuses to overwrite
node dist/cli/index.js --cwd "$SCRATCH" init
#    → exit 1; stderr "✗ homonculus.json already exists. Use --force to overwrite."

# 4. --force overwrites
node dist/cli/index.js --cwd "$SCRATCH" init --force   # → exit 0
```

`helpers/prove-init.sh` runs exactly this sequence with assertions and evidence capture.

### Other offline drives

- `status` / `logs` / `approve` / `reject` against an isolated home with no items: `status` → `› no items yet` exit 0; `logs 1` / `approve 1` / `reject 1` → exit 1 with a clear error (`No homonculus.json found…` outside a configured repo, or `No factory item for #1…` inside one). Error paths are legitimate proof of guard behavior.
- `do abc` → exit 1, `✗ Invalid issue number: abc` (validation happens before any network call).
- Full-pipeline behavior without network/credits: `npm test` — the integration tests (`src/pipeline/runner.test.ts`) drive the entire pipeline against a real local git repo with mock runtime/forge. Use this to prove pipeline changes; use the CLI drives above to prove CLI-surface changes.

### Online drives (only when explicitly requested)

`do <issue>` needs a configured target repo with a GitHub origin, auth, and OpenCode. Expect long runs (minutes), model cost, and a real PR. `verify init` spawns an OpenCode agent session and consumes credits. Capture the same evidence (transcript, exit code, artifact dir printed at the end).

## Evidence

Capture into `<skill-dir>/evidence/<UTC-timestamp>/` (created by the helpers; gitignored, survives cleanup):

- `<label>.transcript.txt` — combined stdout+stderr of each invocation, verbatim.
- `<label>.exit` — the exit code, one line.
- Copies of resulting artifacts (e.g. the generated `homonculus.json`) and an `assertions.txt` recording each check and PASS/FAIL.

Proof standard — a feature is proven only when the evidence shows all three:

1. **Action**: the real command a user would run (not a unit test, not a function call), with its transcript and exit code.
2. **Resulting state**: the observable outcome read back independently (file contents, `status` output, DB rows) — not just the command's own success message.
3. **Side effects / guards**: what else changed or was correctly refused (overwrite guard, error messages, files that must NOT appear in the target repo — `init` writes only `homonculus.json`).

An agent's claim or a green build alone is not proof. No placeholders: every assertion must reference captured output.

## Cleanup

Kill/remove only what you started; evidence survives.

```sh
rm -rf "$SCRATCH" "$HOMONCULUS_HOME"   # only the dirs THIS run created
```

- Offline commands leave no processes behind — there is nothing to kill.
- Never delete or modify the real `~/.homonculus`, the homonculus repo's own `homonculus.json`, or any repo you did not create.
- If a live `do` run was started against a repo that survives cleanup, it registered a git worktree: run `git -C <target-repo> worktree prune` after removing the isolated home. Scratch repos deleted whole need no prune.
- After cleanup, confirm the evidence dir still exists and contains the transcripts (`ls <skill-dir>/evidence/<timestamp>/`).

## Helpers

Both live in `<skill-dir>/helpers/`, are executable, and resolve the repo root themselves.

- `run-cli.sh <evidence-dir> <label> [cli-args...]` — runs `node <repo>/dist/cli/index.js` with the given args, inherits the caller's `HOMONCULUS_HOME`/env, writes `<evidence-dir>/<label>.transcript.txt` and `.exit`, echoes the exit code. Invocation:

  ```sh
  .opencode/skills/verify-homonculus/helpers/run-cli.sh "$EV" doctor status
  ```

- `prove-init.sh [evidence-parent-dir]` — end-to-end proof of the `init` feature: build check → doctor → scratch repo → init/assert/guard/force → evidence → cleanup of scratch state. Exits 0 only if every assertion passes; prints the evidence dir. Invocation:

  ```sh
  .opencode/skills/verify-homonculus/helpers/prove-init.sh
  ```

## Feature map

`features/README.md` indexes one file per top user-facing feature (`init`, `do-pipeline`, `plan-gate`, `merge-gate`, `inspect`, `verify-init`), each with sub-features, user-POV entry, driving commands, and gotchas. Read the relevant feature file before driving it.