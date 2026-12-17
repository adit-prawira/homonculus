# verify-init — generate a per-repo verification skill

`homonculus verify init` spawns an OpenCode agent session (execute profile)
that drives the target repo's real app and writes a verification skill for
it. Source: `src/cli/commands.ts` (`verifyInitCommand`),
`src/stations/prompts.ts` (`VERIFY_INIT_SYSTEM`, `verifyInitPrompt`).

## Sub-features

- Loads target config, runs one agent session titled "homonculus verify init"
  in the target repo root with the station timeout
  (`runtime.stationTimeoutMin`, default 30 min).
- Streams tool activity at `-v` (debug log).
- Prints the agent's final text, then suggests setting
  `verification.required=true` in `homonculus.json` to make behavioral proof
  a pipeline gate (consumed by the VERIFY/verify-behavior stations).

## How to get to it (user POV)

After `homonculus init`, the user runs `homonculus verify init` once in the
target repo so future factory runs can demand behavioral proof (not just
"tests pass"). They then review the generated skill and optionally enable
`verification.required`.

## Driving it

**Online — consumes model credits and needs OpenCode V2 signed in.** Do not
run it as part of routine verification of homonculus itself; only when the
task explicitly asks to exercise this command:

```sh
node dist/cli/index.js --cwd <target-repo> verify init -v
# exit 0, "✓ verification skill generation finished" + agent text
```

Evidence: transcript, exit code, and the skill files the agent wrote into the
target repo (read them back). Offline probes: outside a configured repo it
fails fast with the config error (exit 1) before touching the runtime.

## Gotchas

- This command and the `verification.*` config/stations are part of recent
  (possibly uncommitted) work in this repo — rebuild `dist/` before driving.
- It drives the REAL app of the target repo: side effects depend on that app.
  Use a scratch target.
- Costs credits and can run up to the station timeout; a failure may leave a
  half-written skill in the target repo.
- Do not confuse it with this skill (`verify-homonculus`): this feature
  GENERATES verification skills for target repos; this skill VERIFIES
  homonculus itself.