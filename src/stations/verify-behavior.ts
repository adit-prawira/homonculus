import fs from "node:fs";
import nodePath from "node:path";
import type { Evidence } from "../pipeline/confidence.js";
import { log } from "../util/log.js";
import { behaviorPrompt, VERIFY_BEHAVIOR_SYSTEM } from "./prompts.js";
import { behaviorOutputSchema, runStructured } from "./structured.js";
import {
  readArtifact,
  stationModel,
  stationTimeoutMs,
  writeArtifact,
  type StationContext,
  type StationResult,
} from "./types.js";
import { discoverVerificationSkill } from "./verification-skill.js";

function isFile(file: string): boolean {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

/**
 * VERIFY-BEHAVIOR drives the real app via the repo's verification skill (rung 5).
 * Opt-in: with no skill present it records an inconclusive gap and proceeds,
 * unless verification.required, in which case it escalates.
 */
export async function verifyBehaviorStation(ctx: StationContext): Promise<StationResult> {
  // High-risk plans (plan-judge) always require behavioral proof, regardless of config.
  const required = ctx.config.verification.required || ctx.item.riskClass === "high";
  const skill = discoverVerificationSkill(ctx.worktree, ctx.config.verification.skill);

  if (!skill) {
    const evidence: Evidence = {
      rung: 1,
      verdict: "inconclusive",
      summary: "No verification skill found; behavioral proof skipped. Run 'homonculus verify init'.",
      artifacts: [],
    };
    writeArtifact(ctx, "behavior.json", JSON.stringify(evidence, null, 2));
    log.step("verify_behavior", evidence.summary);
    return { outcome: required ? "inconclusive" : "ok", detail: evidence.summary, evidence };
  }

  const { output, session } = await runStructured(
    ctx.runtime,
    {
      directory: ctx.worktree,
      sessionTitle: `homonculus #${ctx.issue} verify_behavior`,
      system: VERIFY_BEHAVIOR_SYSTEM,
      prompt: behaviorPrompt({
        repo: ctx.repo,
        issue: ctx.issue,
        title: ctx.issueTitle,
        skillMd: skill.skillMd,
        features: skill.features,
        specMarkdown: readArtifact(ctx, "spec.md"),
        planMarkdown: readArtifact(ctx, "plan.md"),
        artifactsDir: ctx.artifacts,
      }),
      profile: "behavior",
      model: stationModel(ctx, "verify_behavior"),
      timeoutMs: stationTimeoutMs(ctx),
      onEvent: ctx.onEvent,
    },
    behaviorOutputSchema,
  );

  // Anti-gaming: a "verified" claim needs at least one captured artifact, and every
  // claimed artifact must actually exist (relative paths resolve against the artifacts
  // dir the prompt names, or the worktree; absolute paths are checked as-is).
  const claimed = output.evidence.map((e) => e.artifact).filter((a): a is string => !!a);
  let verdict = output.verdict;
  let summary = output.summary;
  if (verdict === "verified") {
    const present = (a: string): boolean =>
      nodePath.isAbsolute(a)
        ? isFile(a)
        : isFile(nodePath.join(ctx.artifacts, a)) || isFile(nodePath.join(ctx.worktree, a));
    const missing = claimed.filter((a) => !present(a));
    if (output.evidence.length === 0 || claimed.length === 0 || missing.length > 0) {
      verdict = "inconclusive";
      const reason = missing.length > 0
        ? `claimed artifact(s) missing: ${missing.join(", ")}`
        : "no evidence entry carries a captured artifact path";
      summary = `${output.summary} — downgraded: ${reason}`;
      log.warn(`verify_behavior: ${reason}`);
    }
  }

  // PR-time contamination recovery restores the worktree to the EXECUTE patch, which would
  // delete worktree-only proofs. Preserve accepted proofs into a dedicated artifact subdir
  // (never clobbering factory artifacts like execute.patch/plan.json, never EISDIR on a
  // directory, no stale proofs across cycles) and point Evidence at the preserved copies so
  // they survive restoration. Handles worktree-relative, absolute, and canonical-realpath
  // sources (e.g. a symlinked home) uniformly.
  const preservedArtifacts: string[] = [];
  if (verdict === "verified") {
    const proofDir = nodePath.join(ctx.artifacts, "behavior-proof");
    fs.rmSync(proofDir, { recursive: true, force: true });
    fs.mkdirSync(proofDir, { recursive: true });
    const artifactsReal = fs.realpathSync(ctx.artifacts);
    let i = 0;
    for (const artifact of claimed) {
      const src = nodePath.isAbsolute(artifact) ? artifact : nodePath.resolve(ctx.worktree, artifact);
      if (!isFile(src)) continue;
      const srcReal = fs.realpathSync(src);
      // Already inside the artifact dir: it survives PR restoration; keep it as-is.
      if (srcReal === artifactsReal || srcReal.startsWith(artifactsReal + nodePath.sep)) {
        preservedArtifacts.push(srcReal);
        continue;
      }
      const dest = nodePath.join(proofDir, `${i++}-${nodePath.basename(srcReal)}`);
      fs.copyFileSync(srcReal, dest);
      preservedArtifacts.push(dest);
    }
  }

  // behavior.json stays the raw model claim; the adjudicated verdict lives in Evidence.
  const behaviorFile = writeArtifact(ctx, "behavior.json", JSON.stringify(output, null, 2));
  const evidence: Evidence = {
    rung: 5,
    verdict,
    summary,
    artifacts: [behaviorFile, ...(verdict === "verified" ? preservedArtifacts : claimed)],
    ...(output.proof ? { proof: output.proof } : {}),
  };

  log.step("verify_behavior", `${verdict} (drove ${output.featuresDriven.length} feature(s))`);
  if (verdict === "verified") return { outcome: "ok", detail: summary, session, evidence };
  if (verdict === "not_verified") return { outcome: "fix", detail: summary, session, evidence };
  return { outcome: required ? "inconclusive" : "ok", detail: summary, session, evidence };
}
