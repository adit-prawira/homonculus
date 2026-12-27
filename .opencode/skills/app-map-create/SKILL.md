---
name: app-map-create
description: Create APP_MAP.md — a token-efficient, file-level navigation index of a codebase so an agent can jump straight to the right file instead of traversing the repo. Use this whenever the user asks to "map the codebase", create a project map / file index / APP_MAP, wants agents to navigate the repo cheaply, or asks how to make codebase investigation faster — even if they never say "APP_MAP". For an existing map, use app-map-audit (find drift) and app-map-update (fix it) instead.
---

# App Map Create

Generate `APP_MAP.md` at the repo root: a navigation index describing what each
file contains at a high level. An agent reading the map should know exactly
which file to open for a given task, without reading files one by one.

The economics: reading the whole map costs a few hundred to a couple thousand
tokens; blind traversal of a mid-size repo costs tens of thousands. The map is
only worth it if it stays **lean** (one line per file/unit) and **current**
(stale entries send agents to the wrong place, which is worse than no map).

## Workflow — create

1. **Scope.** Enumerate tracked files: `git ls-files` (fall back to a directory
   walk if not a git repo). Exclude from per-file entries: build output,
   vendored/third-party code, generated files, lockfiles, binary assets. List
   those as one grouped line each ("`third_party/` — vendored X, do not edit").
   Keep: source, tests, build scripts, CI config, models/schemas, docs.

2. **Read efficiently.** For each file, read enough to state its responsibility
   and key symbols — not its implementation. Prefer headers/interfaces/public
   surfaces; skim bodies only when the interface doesn't reveal purpose. For
   files you already know from the current session, write from that knowledge
   and spot-check instead of re-reading. Batch reads in parallel.

3. **Write the map** using the format below. Group entries by directory. Merge
   tightly-coupled files into one entry when they form a single unit
   (header+implementation, component+styles, module+its tests) — the agent
   opens them together anyway.

4. **Verify coverage.** Every in-scope file appears exactly once; no entry
   points at a deleted file. Compare counts against the enumeration.

5. **Report.** Tell the user the map's path, entry count, and line count. If
   the repo has an AGENTS.md / CLAUDE.md, *suggest* adding a one-line pointer
   ("Read APP_MAP.md before searching the codebase") — do not edit it unprompted.
   If `.gitignore` ignores `*.md`, note the map is local-only and ask before
   any force-add; never force-add ignored files.

## Maintenance

For an existing map, use the dedicated pair: `app-map-audit` finds drift
(read-only, concise report, saves `.app-map-audit.json`) and `app-map-update`
applies the fixes with a minimal diff. Findings are reviewable before the map
changes, and the update stays cheap. If those skills are unavailable, refresh
manually: diff against the stamp commit, re-read only changed files, update
entries and stamp, leave untouched entries alone.

## Format

Use this structure exactly:

```markdown
# APP_MAP — <project name>
<!-- stamp: <YYYY-MM-DD> @ <short-commit> -->

<1–2 sentences: what this project is and its entry point.>

**For agents:** read this map first; open only the files a task needs. Entries
are responsibility + key symbols, not implementation. If an entry disagrees
with the code, trust the code and fix the entry.

## Routing (common tasks → files)
- <task phrasing> → `<path(s)>`
- ...

## <directory>/
- `<file>` — <responsibility>. Key: `<symbols>`.
- ...
```

Rules for entries:
- One line per file/unit; two only when a file genuinely carries two distinct
  responsibilities worth separating.
- State what the file *owns/does*, plus the symbol names an agent would grep
  for (classes, functions, commands). Symbols make the map searchable.
- No code blocks, no implementation detail, no line numbers (they rot).
- The Routing section is the highest-value part: 5–12 entries mapping real
  task phrasings ("add a scenario gate", "change physics timestep") to files.
  Derive them from the project's actual workflow (Makefile targets, CLI
  commands, test layout), not generic guesses.

## Scale

- Small/mid repo (≤ ~300 in-scope files): one flat map, grouped by directory.
- Large repo: keep the root map to directory-level summaries + routing, and
  write per-directory `APP_MAP.md` files for the hot areas; link them from the
  root. An agent should never need to read more than ~2 map files per task.
- Monorepo: one root map of packages/services, per-package maps on demand.

## Quality bar

Before finishing, check: could an agent given a concrete task pick the right
file from the map alone? If an entry is so vague ("utils", "helpers") that it
doesn't discriminate, read the file again and say what it actually contains.
A map that merely mirrors filenames is worthless — the value is the
responsibility description and the routing.