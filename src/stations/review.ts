import fs from "node:fs";
import type { Evidence } from "../pipeline/confidence.js";
import { log } from "../util/log.js";
import { git } from "../workspace/git.js";
import { restoreWorktree, stagedDiff } from "../workspace/worktree.js";
import { reviewPrompt, REVIEW_SYSTEM } from "./prompts.js";
import { adversarialReviewStation } from "./review-adversarial.js";
import { runStructured, reviewOutputSchema } from "./structured.js";
import {
  artifactPath,
  readArtifact,
  stationModel,
  stationTimeoutMs,
  writeArtifact,
  type StationContext,
  type StationResult,
} from "./types.js";

const DIFF_LIMIT = 120_000;

/**
 * Re-stage the EXECUTE baseline before review. A prior station (VERIFY / VERIFY-BEHAVIOR)
 * may have committed the pre-staged EXECUTE diff, which would leave the staged diff empty
 * and strand review/resume. Restoring to the execute base + patch reproduces the exact
 * staged EXECUTE state regardless of intermediate commits or dirt. No-op without a baseline
 * (legacy items) or when already in the baseline state.
 */
function restoreExecuteBaseline(ctx: StationContext): string | null {
  const patch = artifactPath(ctx, "execute.patch");
  const base = readArtifact(ctx, "execute.base");
  if (base === null || !fs.existsSync(patch)) return null;
  // Only a commit that advanced HEAD can swallow the pre-staged EXECUTE diff and empty
  // the staged diff. Mere dirt leaves the staged EXECUTE changes intact (the PR guard
  // restores those), so leave it for the PR-time guard rather than altering review here.
  if (git(["rev-parse", "HEAD"], ctx.worktree) === base) return null;
  try {
    restoreWorktree(ctx.worktree, patch, base);
  } catch (err) {
    return `could not restore execute baseline before review: ${(err as Error).message}`;
  }
  return null;
}

export async function reviewStation(ctx: StationContext): Promise<StationResult> {
  const restoreError = restoreExecuteBaseline(ctx);
  if (restoreError) return { outcome: "error", detail: restoreError };
  if (ctx.config.review.mode === "adversarial") return adversarialReviewStation(ctx);

  const spec = readArtifact(ctx, "spec.md");
  const plan = readArtifact(ctx, "plan.md");
  if (!spec || !plan) return { outcome: "error", detail: "spec.md/plan.md artifacts missing." };

  const fullDiff = stagedDiff(ctx.worktree);
  if (fullDiff.trim().length === 0) {
    return { outcome: "error", detail: "EXECUTE produced no changes; nothing to review." };
  }
  writeArtifact(ctx, "changes.diff", fullDiff);
  const diff = fullDiff.length > DIFF_LIMIT ? fullDiff.slice(0, DIFF_LIMIT) + "\n…(diff truncated)… " : fullDiff;

  const { output, session } = await runStructured(
    ctx.runtime,
    {
      directory: ctx.worktree,
      sessionTitle: `homonculus #${ctx.issue} review`,
      system: REVIEW_SYSTEM,
      prompt: reviewPrompt({
        repo: ctx.repo,
        issue: ctx.issue,
        title: ctx.issueTitle,
        specMarkdown: spec,
        planMarkdown: plan,
        diff,
        config: ctx.config,
      }),
      readOnly: true,
      model: stationModel(ctx, "review"),
      timeoutMs: stationTimeoutMs(ctx),
      onEvent: ctx.onEvent,
    },
    reviewOutputSchema,
  );

  writeArtifact(ctx, "review.md", output.review);
  writeArtifact(ctx, "review.json", JSON.stringify(output, null, 2));

  // Single-agent review is rung 2 (pointed at code); adversarial mode raises it to run-proven.
  const evidence: Evidence = {
    rung: 2,
    verdict: output.approved ? "verified" : "not_verified",
    summary: output.approved ? `approved (${output.notes.length} note(s))` : `${output.blocking.length} blocking issue(s)`,
    artifacts: [artifactPath(ctx, "review.json"), artifactPath(ctx, "review.md"), artifactPath(ctx, "changes.diff")],
  };

  if (output.approved) {
    log.step("review", `approved (${output.notes.length} note(s))`);
    return { outcome: "ok", detail: "approved", session, evidence };
  }
  log.step("review", `${output.blocking.length} blocking issue(s)`);
  return { outcome: "fix", detail: output.blocking.join("; "), session, evidence };
}