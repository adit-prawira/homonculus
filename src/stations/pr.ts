import fs from "node:fs";
import { STATUS_MARKER } from "../forge/github.js";
import { log } from "../util/log.js";
import { git } from "../workspace/git.js";
import { commitAll, pushBranch, restoreWorktree, worktreeSnapshot } from "../workspace/worktree.js";
import type { AdversarialReviewReport } from "./review-adversarial.js";
import type { ExecuteOutput, PlanOutput, ReviewOutput, SpecOutput } from "./structured.js";
import { artifactPath, readArtifact, readArtifactJson, writeArtifact, type StationContext, type StationResult } from "./types.js";
import type { VerifyReport } from "./verify.js";

function adversarialReviewSection(report: AdversarialReviewReport): string {
  const confirmed = report.findings.filter((f) => f.confirmed);
  const findingsLine = confirmed.length
    ? `**Confirmed findings:**\n${confirmed.map((f) => `- ${f.title} (${f.file}) [${f.kind}] — repro: \`${f.command}\``).join("\n")}`
    : "**No verified findings.**";
  const safety = report.safetyFact
    ? `Safety fact (${report.safetyFact.holds ? "proven by run" : "unproven"}): ${report.safetyFact.fact}`
    : "Safety fact: not established.";
  const seats = report.seats.map((s) => `seat ${s.seat}: ${s.status}, ${s.claimed} claimed / ${s.confirmed} confirmed`).join(" · ");
  const prior = report.prior.length
    ? `\nPrior findings: ${report.prior.map((p) => `${p.title} — ${p.resolved ? "resolved" : "UNRESOLVED"}`).join("; ")}`
    : "";
  return `Adversarial review: **${report.verdict}** at rung ${report.rung} (run-proven; ${report.seats.filter((s) => s.status === "ran").length}/${report.seats.length} seats ran, ${report.dropped.length} claim(s) dropped).

${findingsLine}

${safety}${prior}

<sub>${seats} · full report: \`review-adversarial.json\` in the item artifacts</sub>`;
}

function prBody(ctx: StationContext, plan: PlanOutput, spec: SpecOutput | null): string {
  const verify = readArtifactJson<VerifyReport>(ctx, "verify.json");
  const review = readArtifactJson<ReviewOutput>(ctx, "review.json");
  const adversarial = readArtifactJson<AdversarialReviewReport>(ctx, "review-adversarial.json");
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

  const reviewSection = adversarial
    ? adversarialReviewSection(adversarial)
    : review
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

  // Contamination guard: VERIFY/VERIFY-BEHAVIOR run real commands in the worktree
  // and can dirty source after EXECUTE. Restore the execute baseline before committing.
  const savedSnapshot = readArtifact(ctx, "execute.snapshot");
  const executePatch = artifactPath(ctx, "execute.patch");
  const executeBase = readArtifact(ctx, "execute.base");
  const executeTree = readArtifact(ctx, "execute.tree");
  if (
    savedSnapshot === null ||
    !fs.existsSync(executePatch) ||
    executeBase === null ||
    executeTree === null
  ) {
    log.warn("pr: execute baseline missing or incomplete; refusing to commit without contamination protection");
    return { outcome: "error", detail: "execute baseline missing or incomplete before PR commit" };
  }

  const worktreeClean = (): boolean => git(["status", "--porcelain"], ctx.worktree) === "";
  const headTree = (): string => git(["rev-parse", "HEAD^{tree}"], ctx.worktree);
  const alreadyCommitted = headTree() === executeTree && worktreeClean();
  if (!alreadyCommitted && (
    git(["rev-parse", "HEAD"], ctx.worktree) !== executeBase ||
    worktreeSnapshot(ctx.worktree) !== savedSnapshot
  )) {
    log.warn("pr: worktree or HEAD contaminated after EXECUTE; restoring from execute.patch");
    try {
      restoreWorktree(ctx.worktree, executePatch, executeBase);
    } catch (err) {
      return { outcome: "error", detail: `worktree restore failed before PR commit: ${(err as Error).message}` };
    }
    if (
      git(["rev-parse", "HEAD"], ctx.worktree) !== executeBase ||
      worktreeSnapshot(ctx.worktree) !== savedSnapshot
    ) {
      return { outcome: "error", detail: "worktree restore failed before PR commit: snapshot mismatch after restore" };
    }
  }

  const sha = commitAll(ctx.worktree, `${plan.title}\n\nRefs #${ctx.issue}`);
  // A pre-commit hook can stage or commit changes after the pre-commit snapshot.
  // Check the resulting commit and worktree before anything is pushed.
  if (headTree() !== executeTree || !worktreeClean()) {
    try {
      restoreWorktree(ctx.worktree, executePatch, executeBase);
    } catch (err) {
      return { outcome: "error", detail: `worktree restore failed after PR commit: ${(err as Error).message}` };
    }
    return { outcome: "error", detail: "worktree changed during PR commit; refusing to push unverified changes" };
  }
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
