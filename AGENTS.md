# AGENTS.md

## Git rules (non-negotiable)

`main` belongs to the repo owner (@adit-prawira) alone. These rules apply to every
agent and automated session working in this repository:

- Never push to `main` — no direct push, no force push, no `--all`/`--mirror`,
  no refspec tricks (`HEAD:main`, `+main`). A pre-push hook and a GitHub ruleset
  enforce this; do not attempt to work around them.
- Never merge a pull request. Opening and updating PRs is fine; merging is the
  owner's exclusive action. This includes `gh pr merge`, auto-merge, and merge
  via the API.
- Never change repository settings: rulesets, branch protection, CODEOWNERS,
  collaborators, or the git rules in this file.
- Work only on your assigned branch (e.g. `homonculus/issue-N`). Force-push
  (`--force-with-lease`) is allowed only on your own issue branch, never on
  `main` or anyone else's branch.
- Finish by opening or updating a PR against `main`, then stop. A human reviews
  and merges.
- Merges are squash or rebase only — never merge commits. Repo settings enforce
  this; do not re-enable merge commits.

## Navigation

Read `APP_MAP.md` before searching the codebase — it maps every file's
responsibility and key symbols, and routes common tasks to the right files.
Open only the files a task needs. If an entry disagrees with the code, trust
the code and fix the entry (or run `@app-map-audit` / `@app-map-update`).

## Project commands

Defined in `homonculus.json`: `npm run test`, `npm run typecheck`, `npm run build`.

## Testing discipline

Repo-local skills live in `.opencode/skills/` (`test-audit`, `test-apply`,
`property-tests-audit`, `property-tests-apply`, the `app-map-*` trio,
`file-issue`, and `verify-homonculus`) — they travel with the repo, so every
contributor gets the same workflow.

When a task fixes, finds, or introduces a bug (including one caught and silently
corrected mid-task), run the `property-tests-audit` skill before ending the task.
Report its table, then offer `property-tests-apply`. Never write the tests without
the user's go-ahead.