# homonculus feature map

Top user-facing features of the homonculus CLI. Surface: shell commands only
(`node dist/cli/index.js <cmd>` or `npm run dev -- <cmd>`); no server, no UI.
Read the feature file before driving it; drive per `../SKILL.md`.

| Feature | File | Commands | Class |
| --- | --- | --- | --- |
| Config scaffolding | [init.md](init.md) | `init [--force]` | offline |
| Factory pipeline run | [do-pipeline.md](do-pipeline.md) | `do <issue> [--auto-approve] [--no-wait]` | online (credits) |
| Plan approval gate | [plan-gate.md](plan-gate.md) | `approve <issue>`, `reject <issue> [--reason]` | offline (needs an existing item) |
| Merge gate (toggle, default off) | [merge-gate.md](merge-gate.md) | `gates.merge` config; observed via `do`, `status`, `logs` | online (mode-on merges — owner opt-in only) |
| Item inspection | [inspect.md](inspect.md) | `status [issue]`, `logs <issue> [--tail n]` | offline |
| Verification-skill generation | [verify-init.md](verify-init.md) | `verify init` | online (credits) |

`run` (intake daemon) is a stub: warns "not implemented yet (M3)", exits 1. Not a feature yet.

Offline proof anchor: `init` — fully deterministic, no network, no credits.
`helpers/prove-init.sh` proves it end to end.