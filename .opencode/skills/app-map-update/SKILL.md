---
name: app-map-update
description: Bring APP_MAP.md up to date from app-map-audit findings — add missing entries, drop dead ones, rewrite stale descriptions/symbols/routing, and refresh the stamp with a minimal diff. Use whenever the user asks to update/refresh/sync the app map, fix stale map entries, apply audit results, or says the map is out of date — even if they just say "make the map current". Runs the audit first when no fresh findings exist.
---

# App Map Update

Apply audit findings to `APP_MAP.md` so every entry matches the code again.
The map is a navigation index: correctness beats completeness, and a minimal
diff keeps both the update and its review cheap.

## Procedure

1. **Get findings.** Read `.app-map-audit.json` at the repo root. Re-audit
   (follow the `app-map-audit` procedure) when it is missing, its `head`
   differs from current HEAD, or the working tree changed since (`dirty`
   mismatch / new `git status` output). Never apply findings that predate the
   current code state — fixing yesterday's drift onto today's code creates new
   drift.

2. **Apply fixes by kind**, re-reading only the files involved:
   - `missing-entry` → read the new file's public surface; write a one-line
     entry (responsibility + key symbols) in the right directory group.
   - `dead-entry` → remove the entry; if it was a merged pair/group, keep the
     surviving members.
   - `moved-entry` → update paths in entries and routing; keep descriptions
     unless the move changed responsibility.
   - `stale-description` / `stale-symbols` → re-read the file's interface and
     rewrite the entry to match reality.
   - `stale-routing` → fix the target paths; re-derive the task phrasing from
     the current Makefile/CLI/test layout if the workflow itself changed.

3. **Preserve everything else byte-for-byte.** Untouched entries, section
   order, and the header stay exactly as they were. The diff should contain
   only the fixes — this is what makes the update reviewable and cheap.

4. **Refresh the stamp** to today's date + current HEAD short sha. If the
   update includes uncommitted work, note that in the report (the stamp
   describes committed state; say the map also covers pending changes).

5. **Verify coverage.** Every in-scope tracked file covered exactly once; no
   entry points at a missing file; routing targets all exist. Same check the
   audit runs — the update must leave the map auditable-clean.

6. **Clean up and report.** Delete `.app-map-audit.json` (its job is done).
   Report concisely: `<N> added / <M> fixed / <K> removed, stamp now <sha>`.
   Do not commit unless the user asks; if the repo tracks APP_MAP.md, mention
   it is ready to commit.

## Style rules for rewritten entries

Follow the `app-map-create` skill's format: one line per file/unit, responsibility +
grep-able key symbols, no implementation detail, no line numbers, no code
blocks. If a fix reveals the file now carries two distinct responsibilities,
split the entry — but only then.