# plan-gate — approve / reject a pending plan

`homonculus approve <issue>` and `homonculus reject <issue> [--reason <text>]`
control the human approval gate locally. Source: `src/cli/commands.ts`
(`approveCommand`, `rejectCommand`); GitHub-comment equivalents
(`/homonculus approve`, `/homonculus reject <reason>`) are parsed by the forge
layer during a waiting `do`.

## Sub-features

- `approve`: sets `planApproved: true` on the item, records event
  `plan_approved_locally`. A waiting `do` polls and continues automatically;
  otherwise re-run `do`.
- `reject`: sets item state `cancelled` with the reason as `error`, records
  event `plan_rejected_locally` (reason in event data).
- Both print follow-up guidance and operate purely on the local SQLite store.

## How to get to it (user POV)

After `homonculus do 123` posts the plan and waits (or exits with
`--no-wait`), the user reads the plan on the issue, then runs
`homonculus approve 123` in the target repo — or comments
`/homonculus approve` on GitHub. To stop the item: `homonculus reject 123
--reason "wrong approach"`.

## Driving it

Offline commands, but they require a configured repo and an existing item.
Error paths are provable offline without any item:

```sh
# inside a configured repo with no item #1:
node dist/cli/index.js --cwd "$REPO" approve 1   # exit 1, "No factory item for #1. Run 'homonculus do 1' first."
node dist/cli/index.js --cwd "$REPO" reject 1    # exit 1, "No factory item for #1."
# outside a configured repo: exit 1, "No homonculus.json found … Run 'homonculus init' first."
```

Happy path needs an item in `awaiting_approval`, which in real usage comes
from a live `do` run. For offline coverage of the gate semantics (approve
continues the run, reject cancels, comment approval/rejection), use
`npm test` — the runner integration tests exercise exactly these flows with
mocks.

## Gotchas

- `approve` only checks the item exists — it does not verify the item is
  actually awaiting approval; it will set the flag on any item.
- `reject` is terminal for the item (`cancelled`); resume semantics after
  rejection are handled by the runner, not by this command.
- Both load config first: no `homonculus.json` → config error, not item error.
- State lives in `HOMONCULUS_HOME/state.db`; with an isolated home you will
  never see items created under the real home.