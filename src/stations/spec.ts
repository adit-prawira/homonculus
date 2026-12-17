import { PLAN_MARKER, STATUS_MARKER } from "../forge/github.js";
import { log } from "../util/log.js";
import { specPrompt, SPEC_SYSTEM } from "./prompts.js";
import { runStructured, specOutputSchema } from "./structured.js";
import { stationModel, stationTimeoutMs, writeArtifact, type StationContext, type StationResult } from "./types.js";

export async function specStation(ctx: StationContext): Promise<StationResult> {
  const comments = (await ctx.forge.listComments(ctx.issue))
    .filter((c) => !c.body.includes(PLAN_MARKER) && !c.body.includes(STATUS_MARKER))
    .map((c) => ({ author: c.author, body: c.body }));

  const { output, session } = await runStructured(
    ctx.runtime,
    {
      directory: ctx.worktree,
      sessionTitle: `homonculus #${ctx.issue} spec`,
      system: SPEC_SYSTEM,
      prompt: specPrompt({
        repo: ctx.repo,
        issue: ctx.issue,
        title: ctx.issueTitle,
        body: ctx.issueBody,
        comments,
        config: ctx.config,
      }),
      readOnly: true,
      model: stationModel(ctx, "spec"),
      timeoutMs: stationTimeoutMs(ctx),
      onEvent: ctx.onEvent,
    },
    specOutputSchema,
  );

  writeArtifact(ctx, "spec.md", output.spec);
  writeArtifact(ctx, "spec.json", JSON.stringify(output, null, 2));

  if (!output.ready) {
    const questions = output.questions.map((q, i) => `${i + 1}. ${q}`).join("\n");
    await ctx.forge.comment(
      ctx.issue,
      `${STATUS_MARKER}\n**homonculus — spec needs clarification**\n\nThe spec station cannot proceed without answers:\n\n${questions}\n\nReply on this issue, then re-run \`homonculus do ${ctx.issue}\`.`,
    );
    log.step("spec", `blocked with ${output.questions.length} question(s)`);
    return { outcome: "blocked", detail: output.questions.join("; "), session };
  }

  log.step("spec", output.summary);
  return { outcome: "ok", detail: output.summary, session };
}