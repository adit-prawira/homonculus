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

/**
 * VERIFY-BEHAVIOR drives the real app via the repo's verification skill (rung 5).
 * Opt-in: with no skill present it records an inconclusive gap and proceeds,
 * unless verification.required, in which case it escalates.
 */
export async function verifyBehaviorStation(ctx: StationContext): Promise<StationResult> {
  const required = ctx.config.verification.required;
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

  // Anti-gaming: a "verified" claim with no captured evidence is not a pass.
  let verdict = output.verdict;
  if (verdict === "verified" && output.evidence.length === 0) {
    verdict = "inconclusive";
  }

  const artifacts = output.evidence.map((e) => e.artifact).filter((a): a is string => !!a);
  const behaviorFile = writeArtifact(ctx, "behavior.json", JSON.stringify(output, null, 2));
  const evidence: Evidence = {
    rung: 5,
    verdict,
    summary: output.summary,
    artifacts: [behaviorFile, ...artifacts],
    ...(output.proof ? { proof: output.proof } : {}),
  };

  log.step("verify_behavior", `${verdict} (drove ${output.featuresDriven.length} feature(s))`);
  if (verdict === "verified") return { outcome: "ok", detail: output.summary, session, evidence };
  if (verdict === "not_verified") return { outcome: "fix", detail: output.summary, session, evidence };
  return { outcome: required ? "inconclusive" : "ok", detail: output.summary, session, evidence };
}