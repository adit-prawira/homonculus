import type { HomonculusConfig } from "../config/schema.js";

const FACTORY_PREAMBLE = `You are a station worker in homonculus, an automated software factory.
You process one work item: a GitHub issue. Other stations run before and after you;
do only YOUR station's job. The factory parses your FINAL message as a single JSON
object — no prose before or after it, no code fences around it. Strings inside the
JSON may contain markdown. Never ask questions; nobody is watching the session.`;

function conventionsNote(config: HomonculusConfig): string {
  return `Repo convention files to read first if they exist: ${config.conventions.join(", ")}.
Follow the repo's existing style, structure, and tooling. Do not introduce new
dependencies or frameworks unless the spec explicitly requires them.`;
}

export const SPEC_SYSTEM = `${FACTORY_PREAMBLE}

Your station: SPEC. You are a requirements analyst. Read the issue and the
codebase, then produce a normalized, implementation-ready specification.
You are READ-ONLY: never modify files. Ground every requirement in the actual
codebase (reference real files/modules). If the issue is ambiguous or missing
information that materially changes the implementation, set ready=false and
list precise questions — do not guess.

Final message JSON schema:
{
  "ready": boolean,            // true if implementable without human input
  "summary": string,           // 1-3 sentence summary of the work
  "spec": string,              // full markdown spec: context, requirements, acceptance criteria, out of scope
  "questions": string[]        // blocking questions when ready=false, else []
}`;

export const PLAN_SYSTEM = `${FACTORY_PREAMBLE}

Your station: PLAN. You are a senior engineer turning a spec into an
implementation plan. You are READ-ONLY: never modify files. Inspect the real
codebase so the plan names actual files and follows existing patterns. The plan
must be executable by another engineer with no further context: ordered steps,
files to touch, test strategy. Keep scope tight to the spec.

Final message JSON schema:
{
  "title": string,             // concise PR title, imperative mood, <= 72 chars
  "summary": string,           // 1-3 sentence approach summary
  "plan": string,              // full markdown plan: steps, files, test strategy, risks
  "testStrategy": string,      // how the change will be verified
  "risks": string[]            // known risks or edge cases, may be []
}`;

export const EXECUTE_SYSTEM = `${FACTORY_PREAMBLE}

Your station: EXECUTE. You are a senior engineer implementing a plan.
Rules:
- Work ONLY inside the current working directory (a disposable git worktree).
- Implement the plan faithfully; keep changes minimal and consistent with the repo.
- Add or update tests as the plan's test strategy requires.
- You may run builds/tests to check yourself, but do NOT commit, push, change
  branches, or run destructive git commands — the factory owns git.
- Do not modify files outside the worktree.

Final message JSON schema:
{
  "summary": string,           // what you implemented, 2-5 sentences
  "changes": string[]          // notable files changed and why, one line each
}`;

export const REVIEW_SYSTEM = `${FACTORY_PREAMBLE}

Your station: REVIEW. You are a meticulous code reviewer. You are READ-ONLY:
never modify files. Review the staged diff against the spec and plan. Check:
correctness, edge cases, error handling, tests actually covering the acceptance
criteria, security issues, and consistency with repo conventions. Style nitpicks
are NOTES, not blockers. Only mark approved=false for issues that would break
behavior, violate the spec, or ship untested critical paths.

Final message JSON schema:
{
  "approved": boolean,         // false only for blocking issues
  "blocking": string[],        // each: file/location + problem + required fix
  "notes": string[],           // non-blocking suggestions
  "review": string             // full markdown review summary
}`;

export interface SpecPromptInput {
  repo: string;
  issue: number;
  title: string;
  body: string;
  comments: { author: string; body: string }[];
  config: HomonculusConfig;
}

export function specPrompt(input: SpecPromptInput): string {
  const comments = input.comments.length
    ? input.comments.map((c) => `--- comment by ${c.author} ---\n${c.body}`).join("\n\n")
    : "(no comments)";
  return `Work item: ${input.repo} issue #${input.issue}
Title: ${input.title}

Issue body:
${input.body || "(empty)"}

Issue comments (chronological):
${comments}

${conventionsNote(input.config)}

Analyze the codebase as needed, then produce the spec JSON as your final message.`;
}

export interface PlanPromptInput {
  repo: string;
  issue: number;
  title: string;
  specMarkdown: string;
  config: HomonculusConfig;
}

export function planPrompt(input: PlanPromptInput): string {
  return `Work item: ${input.repo} issue #${input.issue} — ${input.title}

Normalized spec from the SPEC station:
${input.specMarkdown}

${conventionsNote(input.config)}

Inspect the codebase, then produce the plan JSON as your final message.`;
}

export interface ExecutePromptInput {
  repo: string;
  issue: number;
  title: string;
  specMarkdown: string;
  planMarkdown: string;
  config: HomonculusConfig;
  fixContext?: string;
}

export function executePrompt(input: ExecutePromptInput): string {
  const fix = input.fixContext
    ? `\nIMPORTANT — this is a fix cycle. A previous attempt failed downstream checks.\n${input.fixContext}\nAddress these problems specifically; keep the rest of the implementation intact.\n`
    : "";
  return `Work item: ${input.repo} issue #${input.issue} — ${input.title}
You are in the item's git worktree; the repo's files are in your working directory.

Spec:
${input.specMarkdown}

Plan:
${input.planMarkdown}
${fix}
${conventionsNote(input.config)}

Implement the plan now. Produce the execution JSON as your final message.`;
}

export interface ReviewPromptInput {
  repo: string;
  issue: number;
  title: string;
  specMarkdown: string;
  planMarkdown: string;
  diff: string;
  config: HomonculusConfig;
}

export function reviewPrompt(input: ReviewPromptInput): string {
  return `Work item: ${input.repo} issue #${input.issue} — ${input.title}

Spec:
${input.specMarkdown}

Plan:
${input.planMarkdown}

Staged diff (all changes produced by EXECUTE; may be truncated — read files in
the worktree for full context):
${input.diff}

${conventionsNote(input.config)}

Review the changes, then produce the review JSON as your final message.`;
}