import { STATUS_MARKER, aggregateCi, GREEN_CONCLUSIONS, type CiState, type Forge } from "../forge/github.js";
import type { Evidence, Rung, Verdict } from "../pipeline/confidence.js";
import { mergeGate, type MergeGateFacts, type MergeGateResult, type StationEvidenceFact } from "../pipeline/merge-verdict.js";
import { log } from "../util/log.js";
import { git } from "../workspace/git.js";
import { CHECKS } from "./verify.js";
import { artifactPath, readArtifactJson, writeArtifact, type StationContext, type StationResult } from "./types.js";

/**
 * MERGE-GATE (Phase 4): the evidence-gated merge decision. Deterministic factory
 * code — no agent session, zero model credits. The pure gate keys on the latest
 * evidence per station at the risk-required rung (never verdict alone), the
 * configured-checks floor, and the toggle. When the gate says auto, the factory
 * waits for CI green on the PR head, binds the merge to the pushed commit, and
 * merges. Anything unsure escalates to human review + merge (awaiting_merge).
 */

const CI_POLL_MS = 30_000;
const CI_TIMEOUT_MS = 15 * 60_000;

/** Production CI-wait timing. Mutable test seam (mirrors RunnerOptions.maxIterations). */
export const mergeGateTiming = { ciPollMs: CI_POLL_MS, ciTimeoutMs: CI_TIMEOUT_MS };

export interface CiWaitResult {
  state: CiState;
  timedOut: boolean;
  detail: string;
}

/**
 * Poll CI on a ref until green, red, or the budget exhausts. Failure wins over
 * pending (aggregateCi). "none" means the repo has no CI — the local checks floor
 * carries — UNLESS `expectChecks` is set (the repo declares CI workflows): then
 * absent checks are a registration race, not absence, and must wait. Live dogfood
 * #32 proved the race: checks registered after the gate's first poll.
 * Timing is injectable for tests; production uses 30s polls / 15min budget.
 */
export async function waitForCi(
  forge: Pick<Forge, "checkRuns" | "combinedStatus">,
  ref: string,
  opts: {
    pollMs?: number;
    timeoutMs?: number;
    sleep?: (ms: number) => Promise<void>;
    now?: () => number;
    /** The repo declares CI; absent checks must wait for registration, never pass as "none". */
    expectChecks?: boolean;
  } = {},
): Promise<CiWaitResult> {
  const pollMs = opts.pollMs ?? CI_POLL_MS;
  const timeoutMs = opts.timeoutMs ?? CI_TIMEOUT_MS;
  const sleep = opts.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = opts.now ?? Date.now;
  const deadline = now() + timeoutMs;
  for (;;) {
    const runs = await forge.checkRuns(ref);
    const combined = await forge.combinedStatus(ref);
    const state = aggregateCi(runs, combined);
    if (state === "none" && !opts.expectChecks) {
      return { state, timedOut: false, detail: "no GitHub checks configured; local checks floor carries" };
    }
    if (state === "success") return { state, timedOut: false, detail: `${runs.length} check run(s) green${combined.totalCount > 0 ? " + commit status success" : ""}` };
    if (state === "failure") {
      const failed = runs.filter((r) => r.status === "completed" && !GREEN_CONCLUSIONS.has(r.conclusion ?? "")).map((r) => r.name);
      const parts = [...failed.map((n) => `check '${n}' failed`), ...(combined.totalCount > 0 && (combined.state === "failure" || combined.state === "error") ? [`commit status ${combined.state}`] : [])];
      return { state, timedOut: false, detail: parts.join("; ") || "CI failed" };
    }
    if (now() >= deadline) {
      const detail =
        state === "none"
          ? `CI checks have not registered after ${Math.round(timeoutMs / 60_000)} min budget (repo declares CI)`
          : `CI still pending after ${Math.round(timeoutMs / 60_000)} min budget`;
      return { state: "pending", timedOut: true, detail };
    }
    await sleep(pollMs);
  }
}

/** Latest evidence row for a station, reduced to gate facts. */
function latestFact(ctx: StationContext, station: string): StationEvidenceFact | null {
  const rows = ctx.store.evidence(ctx.repo, ctx.issue);
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i]!;
    if (r.station === station) return { rung: r.rung as Rung, verdict: r.verdict as Verdict };
  }
  return null;
}

/**
 * Whether the shipped tree declares GitHub Actions workflows. Tracked files only
 * (git ls-files) — exactly what the PR carries. When true, "no checks yet" at the
 * gate's first poll is a registration race, not absence: waitForCi must wait.
 * Deterministic, zero API calls (the worktree is the pushed commit's content).
 */
function expectsCi(ctx: StationContext): boolean {
  return git(["ls-files", ".github/workflows"], ctx.worktree)
    .split("\n")
    .some((f) => f.endsWith(".yml") || f.endsWith(".yaml"));
}

function gateComment(ctx: StationContext, gate: MergeGateResult, extra: string[]): string {
  const reasons = [...gate.reasons, ...extra];
  return `${STATUS_MARKER}
**homonculus — merge gate: human review + merge required**

PR: ${ctx.item.prUrl ?? "(unknown)"}
Gate verdict: **${gate.verdict}** (risk ${gate.risk ?? "unknown"}, evidence rung ${gate.evidenceRung ?? "none"}, required ${gate.requiredRung}).

Why the factory did not merge:
${reasons.map((r) => `- ${r}`).join("\n")}

Review and merge the PR when satisfied. A waiting \`homonculus do ${ctx.issue}\` detects the merge automatically, or re-run it after merging.`;
}

export async function mergeGateStation(ctx: StationContext): Promise<StationResult> {
  const facts: MergeGateFacts = {
    risk: ctx.item.riskClass,
    checksConfigured: CHECKS.some((name) => ctx.config.commands[name]),
    verify: latestFact(ctx, "verify"),
    behavior: latestFact(ctx, "verify_behavior"),
    behaviorRequired: ctx.config.verification.required || ctx.item.riskClass === "high",
    review: latestFact(ctx, "review"),
  };
  const gate = mergeGate(facts, ctx.config.gates.merge, ctx.config.confidence.requiredRung);
  writeArtifact(ctx, "merge-gate.json", JSON.stringify({ facts, gate }, null, 2));
  ctx.store.addEvent(ctx.repo, ctx.issue, "merge_decided", "merge_gate", {
    decision: gate.decision,
    verdict: gate.verdict,
    risk: gate.risk,
    rung: gate.evidenceRung,
    requiredRung: gate.requiredRung,
  });

  const evidence: Evidence = {
    rung: gate.evidenceRung ?? 1,
    verdict: gate.verdict,
    summary: `merge gate: ${gate.decision} (risk ${gate.risk ?? "unknown"}, ${gate.verdict}, rung ${gate.evidenceRung ?? "none"}, required ${gate.requiredRung})`,
    artifacts: [artifactPath(ctx, "merge-gate.json")],
  };

  const escalateToHuman = async (extra: string[]): Promise<StationResult> => {
    await ctx.forge.comment(ctx.issue, gateComment(ctx, gate, extra)).catch((err) => {
      log.warn(`merge_gate: could not post escalation comment: ${(err as Error).message}`);
    });
    log.step("merge_gate", `${gate.verdict} → human review + merge`);
    return { outcome: "gate", detail: [...gate.reasons, ...extra].join("; "), evidence };
  };

  if (gate.decision !== "auto") return escalateToHuman([]);

  // Auto path: the gate is confident. Bind the merge to the shipped commit and CI.
  const prNumber = ctx.item.prNumber;
  if (!prNumber) return { outcome: "error", detail: "merge gate reached without a PR number." };
  const prArtifact = readArtifactJson<{ number: number; url: string; headSha?: string }>(ctx, "pr.json");
  const expectedSha = prArtifact?.headSha ?? null;
  if (!expectedSha) {
    return escalateToHuman(["pushed commit sha not recorded (legacy item); cannot bind the merge to the shipped commit"]);
  }

  let pr = await ctx.forge.getPR(prNumber);
  if (pr.merged) {
    // Resume after a crash between merge and state patch: never double-act.
    ctx.store.patchItem(ctx.repo, ctx.issue, { mergedSha: pr.mergeCommitSha ?? expectedSha, mergeMethod: ctx.config.gates.mergeMethod });
    log.step("merge_gate", "PR already merged; reconciled");
    return { outcome: "ok", detail: "PR already merged", evidence };
  }
  if (pr.state !== "open") return escalateToHuman([`PR is ${pr.state}, not open`]);
  if (pr.headSha !== expectedSha) {
    return escalateToHuman([`PR head ${pr.headSha.slice(0, 7)} differs from the shipped commit ${expectedSha.slice(0, 7)}; history changed after push`]);
  }

  const ci = await waitForCi(ctx.forge, pr.headSha, {
    expectChecks: expectsCi(ctx),
    pollMs: mergeGateTiming.ciPollMs,
    timeoutMs: mergeGateTiming.ciTimeoutMs,
  });
  writeArtifact(ctx, "merge-gate.json", JSON.stringify({ facts, gate, ci }, null, 2));
  if (ci.state === "failure" || ci.timedOut) {
    return escalateToHuman([`CI: ${ci.detail}`]);
  }

  // Re-check immediately before merging: the head may have moved during the CI wait.
  pr = await ctx.forge.getPR(prNumber);
  if (pr.merged) {
    ctx.store.patchItem(ctx.repo, ctx.issue, { mergedSha: pr.mergeCommitSha ?? expectedSha, mergeMethod: ctx.config.gates.mergeMethod });
    return { outcome: "ok", detail: "PR already merged", evidence };
  }
  if (pr.state !== "open" || pr.headSha !== expectedSha) {
    return escalateToHuman(["PR state or head changed during the CI wait; refusing to merge a moving target"]);
  }

  const method = ctx.config.gates.mergeMethod;
  let merged: { sha: string };
  try {
    merged = await ctx.forge.mergePR(prNumber, { method, sha: expectedSha });
  } catch (err) {
    const status = (err as { status?: number }).status;
    if (status === 405 || status === 409 || status === 422) {
      return escalateToHuman([`GitHub refused the merge (HTTP ${status}): ${(err as Error).message}`]);
    }
    throw err;
  }

  ctx.store.patchItem(ctx.repo, ctx.issue, { mergedSha: merged.sha, mergeMethod: method });
  writeArtifact(ctx, "merge.json", JSON.stringify({ number: prNumber, sha: merged.sha, method, headSha: expectedSha, ci: ci.state }, null, 2));
  ctx.store.addEvent(ctx.repo, ctx.issue, "merged", "merge_gate", { sha: merged.sha, method, prNumber });
  await ctx.forge.comment(
    ctx.issue,
    `${STATUS_MARKER}
**homonculus — merged autonomously (evidence gate)**

PR ${ctx.item.prUrl ?? `#${prNumber}`} merged via ${method}: \`${merged.sha.slice(0, 7)}\`
Risk ${gate.risk}, verdict **verified** at rung ${gate.evidenceRung} (required ${gate.requiredRung}); configured checks passed; CI: ${ci.state}.
Artifacts: \`${ctx.artifacts}\``,
  ).catch((err) => {
    log.warn(`merge_gate: could not post merge comment: ${(err as Error).message}`);
  });
  log.step("merge_gate", `merged via ${method}: ${merged.sha.slice(0, 7)}`);
  return { outcome: "ok", detail: `merged ${merged.sha.slice(0, 7)}`, evidence };
}