# inspect — status and logs

`homonculus status [issue]` lists factory items and states; `homonculus logs
<issue> [--tail <n>]` shows an item's audit trail and agent cost. Source:
`src/cli/commands.ts` (`statusCommand`, `logsCommand`), `src/state/store.ts`.

## Sub-features

- `status`: per item prints `repo#issue`, state, fix/review cycle counts (when
  > 0), `risk:<class>` (when set by plan-judge), PR URL (when set), title,
  last-updated timestamp. Optional issue argument filters to one item.
- `status` outside a configured repo falls back to showing ALL items in the
  store (config load failure is swallowed); inside one it scopes to that repo.
- `logs`: last N events (default 50, `--tail`), oldest-first, with station tag
  and detail; then session count and total cost `$X.XXXX`.
- Empty results are success: `› no items yet` / `› no events for #N`, exit 0.

## How to get to it (user POV)

While a `do` run is in flight (or after it finished/crashed), the user runs
`homonculus status` to see where every item stands, and `homonculus logs 123`
to read what happened — station transitions, command results, escalations,
and how much the agents cost.

## Driving it

Offline and free. Against an isolated empty home (this is also the skill's
Doctor check):

```sh
HOMONCULUS_HOME="$ISO" node dist/cli/index.js status        # exit 0, "no items yet"
HOMONCULUS_HOME="$ISO" node dist/cli/index.js --cwd "$CONFIGURED_REPO" logs 1
# exit 0, "no events for #1" (config exists) — or exit 1 config error without one
```

With items present (after a live run, or in the integration tests), assert on
the printed state string, cycle counts, and event kinds. State is plain
SQLite at `$HOMONCULUS_HOME/state.db` — readable independently for
resulting-state evidence.

## Gotchas

- `logs` requires config (repo identity) even though the data is central;
  `status` does not.
- `status <issue>` outside a configured repo filters all items by issue
  number across repos; inside one it scopes to the config's repo.
- Colors: output uses picocolors; when piped to a file, ANSI codes are
  stripped automatically (picocolors detects non-TTY) — transcripts stay clean.
- Cost is summed from recorded sessions; a crashed run may show partial cost.