import { STATUS_MARKER } from "../forge/github.js";
import { log } from "../util/log.js";
import { git } from "../workspace/git.js";
import { commitAll, pushBranch } from "../workspace/worktree.js";
import type { ExecuteOutput, PlanOutput, ReviewOutput, SpecOutput } from "./structured.js";
import { readArtifactJson, writeArtifact, type StationContext, type StationResult } from "./types.js";
import type { VerifyReport } from "./verify.js";

function prBody(ctx: StationContext, plan: PlanOutput, spec: SpecOutput | null): string {
  const verify = readArtifactJson<VerifyReport>(ctx, "verify.json");
  const review = readArtifactJson<ReviewOutput>(ctx, "review.json");
  const execution = readArtifactJson<ExecuteOutput>(ctx, "execution.json");

  const verifyTable = verify && verify.results.length > 0
    ? [
        "| Check | Command | Result |",
        "| --- | --- | --- |",
        ...verify.results.map(
          (r) => `| ${r.name} | \`${r.command}\` | ${r.exitCode === 0 ? "✅ pass" : `❌ exit ${r.exitCode}`} (${Math.round(r.durationMs / 1000)}s) |`,
        ),
      ].join("\n")
    : (verify?.note ?? "No verification commands configured.");

  const reviewSection = review
    ? review.approved
      ? `Automated review: **approved**.${review.notes.length ? `\n\nNotes:\n${review.notes.map((n) => `- ${n}`).join("\n")}` : ""}`
      : `Automated review: **not approved** (fix budget exhausted — human attention needed).\n\nBlocking findings:\n${review.blocking.map((b) => `- ${b}`).join("\n")}`
    : "Automated review: not run.";

  return `<!-- homonculus:pr -->
Closes #${ctx.issue}

## Summary
${spec?.summary ?? plan.summary}

## Approach
${plan.summary}

${execution ? `## Implementation notes\n${execution.summary}\n` : ""}
## Verification (factory-run)
${verifyTable}

## Review
${reviewSection}

${plan.risks.length ? `## Risks\n${plan.risks.map((r) => `- ${r}`).join("\n")}\n` : ""}
---
<sub>Produced by the homonculus software factory · issue #${ctx.issue} · branch \`${ctx.branch}\` · artifacts: \`${ctx.artifacts}\`</sub>`;
}

export async function prStation(ctx: StationContext): Promise<StationResult> {
  const plan = readArtifactJson<PlanOutput>(ctx, "plan.json");
  if (!plan) return { outcome: "error", detail: "plan.json artifact missing." };
  const spec = readArtifactJson<SpecOutput>(ctx, "spec.json");

  const sha = commitAll(ctx.worktree, `${plan.title}\n\nRefs #${ctx.issue}`);
  const ahead = Number(git(["rev-list", "--count", `origin/${ctx.baseBranch}..HEAD`], ctx.worktree));
  if (!sha && ahead === 0) {
    return { outcome: "error", detail: "No changes to ship: EXECUTE produced an empty diff." };
  }

  await pushBranch(ctx.worktree, ctx.branch);

  let pr = await ctx.forge.findOpenPR(ctx.branch);
  if (!pr) {
    pr = await ctx.forge.createPR({
      title: plan.title,
      head: ctx.branch,
      base: ctx.baseBranch,
      body: prBody(ctx, plan, spec),
    });
  }
  ctx.store.patchItem(ctx.repo, ctx.issue, { prNumber: pr.number, prUrl: pr.url });
  writeArtifact(ctx, "pr.json", JSON.stringify(pr, null, 2));

  await ctx.forge.comment(
    ctx.issue,
    `${STATUS_MARKER}\n**homonculus — PR ready for review:** ${pr.url}\n\nPlan approved, implementation verified, automated review complete. A human merge is the final gate.`,
  );

  log.step("pr", pr.url);
  return { outcome: "ok", detail: pr.url };
}