---
name: file-issue
description: File a single GitHub issue in this repo's factory-ready contract — user-story title plus Context / Requirements / Acceptance criteria / Out of scope / References, grounded in the real code. Use whenever the user wants to create, file, open, or track a GitHub issue (feature, bug, idea, chore), says "turn this into an issue", "track this as an issue", or asks to restructure an existing issue's body — even if they never mention a format. For slicing a PRD or initiative into multiple slice issues, use slice-prd instead.
---

# File Issue

Create one GitHub issue a software factory (or a careful colleague) can consume
without clarification rounds. The format is a contract: the factory's spec and
plan stations read these issues cold, so predictability and grounding are what
make runs ship instead of burning fix cycles on improvised design.

This skill files **one** issue. To slice a PRD or initiative into an ordered
stack of slice issues, use the `slice-prd` skill — it owns that workflow and
uses the same body contract.

## Workflow

### 1. Ground before writing

An issue written from imagination sends the execute station exploring; an issue
written from the code sends it implementing.

- Read `APP_MAP.md` first, then only the files the issue will touch. Name real
  files, symbols, and current behavior in the requirements.
- Search existing issues (`gh issue list --state all --limit 100`) for duplicates
  and related work. Reference them by number; never re-file what exists.
- Detect the project's real verification commands: `homonculus.json`
  `commands.*` if present, else `package.json` scripts / Makefile / manifest.
  Acceptance criteria name these exact commands, not "run the tests".

### 2. Classify the issue — honesty about status

| Kind | Title | Labels | Body markers |
| --- | --- | --- | --- |
| Approved work (owner said "build this") | user story | factory intake label (`intake.label`, default `homonculus`) + `ready-for-agent` | position/prerequisite line in Context |
| Idea / proposal (not yet committed) | user story | `enhancement` only | Context opens "idea to consider — not yet an approved slice"; unsettled design marked **design open — grill before building** |
| Bug report | user story or plain defect statement | repo's bug convention (here: intake label only when approved for a run) | root cause + reproduction in Context |

The intake label means "the factory may pick this up automatically" — apply it
only with the owner's explicit approval. An idea wearing `ready-for-agent` is a
run waiting to happen by accident.

### 3. Draft

**Title** — a user story whose value clause stands alone:

```
As a <factory agent | repo owner | user>, I want <capability>, so that <value delivered on arrival>
```

The value test: finish "the moment this lands, ______ is provably true / someone
can ______" without referencing future work. "Sets up the next step" fails —
re-cut the capability. For bugs, the value is the restored behavior ("so that
runs exit promptly after completion").

**Body** — this exact shape, every section present:

```markdown
## Context
<Position: slice N of M of <initiative> (PRD #n) / standalone idea / bug.>
<Rides on: merged prerequisite #n, or "none".> One paragraph: the capability or
defect, why it matters, and the arrival state ("green on arrival — no report-mode
backlog"). Ideas open with "idea to consider — not yet an approved slice".

## Requirements
1. <Concrete, mechanical requirement — name files, symbols, tools, rules.>
2. <...>

## Acceptance criteria
- <Checkable statement; for refactors: existing tests pass with assertions
  untouched through the changed seam.>
- <A recorded demonstration that the capability works end-to-end — a command
  provably produces the new output, a violation provably fails CI.>
- <The project's real checks pass, named exactly: e.g. `npm run test`,
  `npm run typecheck`, `npm run build`.>

## Out of scope
- <Named deferred work, by issue number/topic — the explicit fence.>

## References
- <PRD/parent issue and the sections this satisfies; related issues; prior art
  (existing tests, seams, properties) the change must preserve. Pointers, not
  payloads.>
```

Rules that keep content high-quality:

- **Requirements are mechanical.** Which file, which symbol, which tool, which
  rule. Where the design is genuinely unsettled, write "design open — grill
  before building" next to the item instead of leaving it silently unspecified;
  an unspecified approach is how execute stations pick flawed ones.
- **Acceptance is provable on arrival.** At least one recorded end-to-end
  demonstration, not just "the code is in place". Checkable statements only.
- **Out of scope names names.** Deferred work gets an issue number or topic, so
  the execute station can't wander into it.
- **References point, never paste.** Link issues/sections; don't inline payloads.
- **Bug issues** use the same shape: Context carries root cause + reproduction,
  Requirements name the fix seam, Acceptance includes regression evidence
  (per AGENTS.md testing discipline, bugs become property-test candidates via
  `property-tests-audit`).

Read `references/exemplar.md` before filing the first issue of a session to
calibrate tone and density.

### 4. Quality gate (before presenting)

1. **Value** — the title's value clause stands alone.
2. **End-to-end** — provable on arrival by a demo, test, or command.
3. **Size** — one factory run; if it sprawls, propose splitting (or slice-prd).
4. **Base** — self-contained on the base branch; rides only on merged work.
5. **Green on arrival** — no "fix later" backlog baked in.
6. **Honesty** — status markers and labels match what the owner actually approved.

A draft that fails a gate gets re-cut, not filed.

### 5. Present, then file on explicit go

Show the owner the full title + body (and labels) before filing. Filing is
design made durable — the owner owns the boundaries. On their go:

```sh
gh issue create --title "<user story>" --body-file <tempfile> --label <labels>
```

Use a body file (long bodies break shell quoting). Report the issue URL. To
restructure an existing issue, `gh issue edit <n> --title/--body-file` — preserve
its number, links, and any owner-approved status.

## Guardrails

- Never file or relabel without the owner's explicit approval of the draft.
- Filing/editing issues is the whole write surface: no pushes, no merges, no
  repo settings, no label creation without asking.
- Respect landed work: never re-file what a merged PR or existing issue covers.
- Keep the format identical across issues — predictability is what lets the
  factory consume them without clarification rounds.