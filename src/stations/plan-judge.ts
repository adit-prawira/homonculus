import { PLAN_MARKER } from "../forge/github.js";
import type { Evidence, Rung } from "../pipeline/confidence.js";
import { planGate } from "../pipeline/plan-verdict.js";
import { exec } from "../util/exec.js";
import { log } from "../util/log.js";
import { planJudgePrompt, PLAN_JUDGE_SYSTEM } from "./prompts.js";
import { planJudgeOutputSchema, runStructured } from "./structured.js";
import {
  artifactPath,
  readArtifact,
  stationModel,
  stationTimeoutMs,
  writeArtifact,
  type StationContext,
  type StationResult,
} from "./types.js";

/**
 * PLAN-JUDGE (Phase 3): stress-test the plan (grilling) and classify risk (blast-radius),
 * then decide the plan gate. The factory re-runs the judge's probe commands (anti-gaming)
 * to evidence the assessment; a plan auto-approves only when verified at the risk-required
 * rung. Inconclusive / high-risk / human mode route to human approval.
 */
export async function planJudgeStation(ctx: StationContext): Promise<StationResult> {
  const spec = readArtifact(ctx, "spec.md");
  const plan = readArtifact(ctx, "plan.md");
  if (!spec || !plan) return { outcome: "error", detail: "spec.md/plan.md artifacts missing; re-run from plan." };

  const judgeModel = stationModel(ctx, "plan_judge");
  const planModel = stationModel(ctx, "plan");
  if (judgeModel && planModel && judgeModel === planModel) {
    log.warn("plan_judge: judge model equals plan model; separation of powers is session-level only");
  }

  const { output, session } = await runStructured(
    ctx.runtime,
    {
      directory: ctx.worktree,
      sessionTitle: `homonculus #${ctx.issue} plan_judge`,
      system: PLAN_JUDGE_SYSTEM,
      prompt: planJudgePrompt({
        repo: ctx.repo,
        issue: ctx.issue,
        title: ctx.issueTitle,
        specMarkdown: spec,
        planMarkdown: plan,
        config: ctx.config,
      }),
      readOnly: true,
      model: judgeModel,
      timeoutMs: stationTimeoutMs(ctx),
      onEvent: ctx.onEvent,
    },
    planJudgeOutputSchema,
  );

  writeArtifact(ctx, "plan-judge.json", JSON.stringify(output, null, 2));

  // Factory re-runs the probe commands: deterministic, zero model tokens, deduped by command.
  // A probe that actually executed is run evidence (rung 4); no probes leaves only pointed
  // evidence (rung 2), which cannot meet the low-risk bar of 4.
  let probesRan = 0;
  const probeLogs: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < output.probes.length; i++) {
    const probe = output.probes[i];
    if (!probe) continue;
    const command = probe.command.trim();
    if (!command || seen.has(command)) continue;
    seen.add(command);
    const result = await exec(command, { cwd: ctx.worktree, timeoutMs: ctx.config.verify.commandTimeoutMin * 60_000 });
    probeLogs.push(
      writeArtifact(ctx, `plan-judge-probes/probe-${i}.log`, `$ ${command}\nexit ${result.exitCode}\n\n${result.stdout}\n${result.stderr}`),
    );
    if (!result.timedOut && result.exitCode !== -1) probesRan++;
  }

  const evidenceRung: Rung = probesRan > 0 ? 4 : 2;
  const gate = planGate(
    { risk: output.risk, planSound: output.planSound, evidenceRung },
    ctx.config.gates.plan,
    ctx.config.confidence.requiredRung,
  );

  ctx.store.patchItem(ctx.repo, ctx.issue, { riskClass: output.risk });
  // The runner records this evidence (evidence table + decisions.tsv) from the result.
  const evidence: Evidence = {
    rung: evidenceRung,
    verdict: gate.verdict,
    summary: `risk=${output.risk}, ${gate.verdict} (rung ${evidenceRung}, required ${gate.requiredRung}); ${output.summary}`,
    artifacts: [artifactPath(ctx, "plan-judge.json"), ...probeLogs],
  };
  ctx.store.addEvent(ctx.repo, ctx.issue, "plan_judged", "plan_judge", {
    risk: output.risk,
    verdict: gate.verdict,
    decision: gate.decision,
    rung: evidenceRung,
  });

  // The CLI --auto-approve override skips the human gate (dogfood); otherwise the gate decides.
  if (ctx.autoApprove || gate.decision === "auto") {
    ctx.store.patchItem(ctx.repo, ctx.issue, { planApproved: true });
    log.step("plan_judge", `${gate.verdict} risk=${output.risk} → ${ctx.autoApprove ? "auto-approve (CLI)" : "auto-approved"}`);
    return { outcome: "ok", detail: output.summary, session, evidence };
  }

  const body = `${PLAN_MARKER}
**homonculus — implementation plan for approval**

${plan}

---
**Plan-judge:** risk **${output.risk}**, verdict **${gate.verdict}** (evidence rung ${evidenceRung}, required ${gate.requiredRung}).
${output.summary}

Reply with \`/homonculus approve\` to start implementation, or \`/homonculus reject <reason>\` to cancel.
You can also run \`homonculus approve ${ctx.issue}\` locally.`;
  const commentId = await ctx.forge.comment(ctx.issue, body);
  ctx.store.patchItem(ctx.repo, ctx.issue, { planCommentId: commentId });
  log.step("plan_judge", `${gate.verdict} risk=${output.risk} → human approval (comment ${commentId})`);
  return { outcome: "gate", detail: "plan posted for approval", session, evidence };
}