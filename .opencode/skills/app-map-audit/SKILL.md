---
name: app-map-audit
description: Audit APP_MAP.md against the actual codebase and report stale, missing, or dead entries in a few concise lines. Use whenever the user asks to audit/check/validate the app map, asks whether APP_MAP.md is still accurate or up to date, or before trusting the map for a large investigation — even if they only say "is the map stale?". Read-only: it reports drift and saves findings; it never edits the map (that is app-map-update's job).
---

# App Map Audit

Find where `APP_MAP.md` no longer matches the code, and report it in the fewest
lines that still let the user act. The map's value is trust: one stale entry
sends agents to the wrong file, so drift must be surfaced, not guessed around.

This skill is **read-only on the map**. It writes a findings file that
`app-map-update` consumes; it never edits APP_MAP.md itself.

## Procedure

1. **Read the map.** Note its stamp (`<!-- stamp: <date> @ <commit> -->`). No
   stamp → audit everything against HEAD.

2. **Structural drift.** `git diff --name-status <stamp>..HEAD` plus
   `git status --short` for uncommitted work. Classify:
   - added files → need entries (`missing-entry`)
   - deleted files → entries pointing at them are dead (`dead-entry`)
   - renamed/moved files → entries/routing need path fixes (`moved-entry`)

3. **Coverage.** Enumerate in-scope tracked files (`git ls-files`, excluding
   build/vendor/generated/binaries — same scope rules as the `app-map-create` skill).
   Every in-scope file must be covered by an entry (merged header+impl pairs
   and grouped lines count); every entry path must exist. Report gaps both ways.

4. **Content drift.** For files *changed since the stamp* only, read the public
   surface (headers/interfaces; skim bodies only if needed) and compare against
   the entry: does the responsibility still hold? Do the named key symbols
   still exist under those names? Flag `stale-description` / `stale-symbols`.
   Do not re-read unchanged files — the audit must stay cheaper than the
   traversal it replaces.

5. **Routing drift.** Every routing target path must exist. If the Makefile,
   CLI, or test layout changed since the stamp, re-check the affected task
   phrasings (`stale-routing`).

6. **Save findings** to `.app-map-audit.json` at the repo root (local scratch
   file; `app-map-update` reads it):

```json
{
  "audited_at": "<YYYY-MM-DD>",
  "map_stamp": "<commit the map claims>",
  "head": "<current HEAD>",
  "dirty": true,
  "findings": [
    {"kind": "missing-entry", "path": "src/new.cpp", "detail": "new gate runner, no entry"},
    {"kind": "dead-entry", "entry": "src/old.cpp", "detail": "file deleted"},
    {"kind": "stale-symbols", "path": "src/x.cpp", "detail": "Foo renamed to Bar"}
  ]
}
```

   `dirty` records whether uncommitted changes were included, so the updater
   knows when the findings are stale.

## Report format

Concise — counts plus one line per finding, no preamble:

```
APP_MAP audit (map @ <stamp>, code @ <head>): <N> issues
- missing: <path> — <why it needs an entry>
- dead: <entry> — deleted
- stale: <path> — <what changed vs what the map says>
- routing: "<task>" — target moved to <path>
```

If clean: one line — `APP_MAP audit: clean @ <head> (<M> entries verified)`.
End by pointing at `app-map-update` to apply the fixes. Do not paste file
contents or long explanations; the user wants the delta, not a code review.