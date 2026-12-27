import { log } from "../util/log.js";
import { planPrompt, PLAN_SYSTEM } from "./prompts.js";
import { runStructured, planOutputSchema } from "./structured.js";
import {
  readArtifact,
  stationModel,
  stationTimeoutMs,
  writeArtifact,
  type StationContext,
  type StationResult,
} from "./types.js";

export async function planStation(ctx: StationContext): Promise<StationResult> {
  const spec = readArtifact(ctx, "spec.md");
  if (!spec) return { outcome: "error", detail: "spec.md artifact missing; re-run from spec." };

  const { output, session } = await runStructured(
    ctx.runtime,
    {
      directory: ctx.worktree,
      sessionTitle: `homonculus #${ctx.issue} plan`,
      system: PLAN_SYSTEM,
      prompt: planPrompt({
        repo: ctx.repo,
        issue: ctx.issue,
        title: ctx.issueTitle,
        specMarkdown: spec,
        config: ctx.config,
      }),
      readOnly: true,
      model: stationModel(ctx, "plan"),
      timeoutMs: stationTimeoutMs(ctx),
      onEvent: ctx.onEvent,
    },
    planOutputSchema,
  );

  writeArtifact(ctx, "plan.md", output.plan);
  writeArtifact(ctx, "plan.json", JSON.stringify(output, null, 2));
  log.step("plan", output.title);
  // The PLAN-JUDGE station classifies risk and decides approval (auto vs human) next.
  return { outcome: "ok", detail: output.title, session };
}