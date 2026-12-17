import fs from "node:fs";
import { log } from "../util/log.js";
import { executePrompt, EXECUTE_SYSTEM } from "./prompts.js";
import { runStructured, executeOutputSchema } from "./structured.js";
import type { ReviewOutput } from "./structured.js";
import {
  readArtifact,
  readArtifactJson,
  stationModel,
  stationTimeoutMs,
  writeArtifact,
  type StationContext,
  type StationResult,
} from "./types.js";
import type { VerifyReport } from "./verify.js";

function tail(file: string, chars = 4000): string {
  try {
    const content = fs.readFileSync(file, "utf8");
    return content.length > chars ? "…(truncated)…\n" + content.slice(-chars) : content;
  } catch {
    return "(log unavailable)";
  }
}

/** Assemble downstream failure feedback when this execute run is a fix cycle. */
function fixContext(ctx: StationContext): string | undefined {
  const parts: string[] = [];
  const verify = readArtifactJson<VerifyReport>(ctx, "verify.json");
  if (verify && !verify.passed) {
    const failed = verify.results.filter((r) => r.exitCode !== 0);
    parts.push(
      "VERIFY station failed:\n" +
        failed.map((r) => `- \`${r.command}\` exited ${r.exitCode}\nLog tail:\n${tail(r.logFile)}`).join("\n\n"),
    );
  }
  const review = readArtifactJson<ReviewOutput>(ctx, "review.json");
  if (review && !review.approved && review.blocking.length > 0) {
    parts.push("REVIEW station found blocking issues:\n" + review.blocking.map((b) => `- ${b}`).join("\n"));
  }
  return parts.length > 0 ? parts.join("\n\n") : undefined;
}

export async function executeStation(ctx: StationContext): Promise<StationResult> {
  const spec = readArtifact(ctx, "spec.md");
  const plan = readArtifact(ctx, "plan.md");
  if (!spec || !plan) return { outcome: "error", detail: "spec.md/plan.md artifacts missing." };

  const { output, session } = await runStructured(
    ctx.runtime,
    {
      directory: ctx.worktree,
      sessionTitle: `homonculus #${ctx.issue} execute`,
      system: EXECUTE_SYSTEM,
      prompt: executePrompt({
        repo: ctx.repo,
        issue: ctx.issue,
        title: ctx.issueTitle,
        specMarkdown: spec,
        planMarkdown: plan,
        config: ctx.config,
        fixContext: fixContext(ctx),
      }),
      model: stationModel(ctx, "execute"),
      timeoutMs: stationTimeoutMs(ctx),
      onEvent: ctx.onEvent,
    },
    executeOutputSchema,
  );

  writeArtifact(ctx, "execution.json", JSON.stringify(output, null, 2));
  log.step("execute", output.summary);
  return { outcome: "ok", detail: output.summary, session };
}