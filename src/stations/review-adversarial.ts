import fs from "node:fs";
import path from "node:path";
import type { Evidence, Rung, Verdict } from "../pipeline/confidence.js";
import { aggregateReview, prepareFindings, type SeatedFinding } from "../pipeline/review-verdict.js";
import type { StationRunResult } from "../runtime/types.js";
import { StationRunError } from "../runtime/types.js";
import { exec, type ExecResult } from "../util/exec.js";
import { log } from "../util/log.js";
import { capturePatch, restoreWorktree, stagedDiff, worktreeSnapshot } from "../workspace/worktree.js";
import {
  ADVERSARY_SYSTEM,
  adversaryPrompt,
  BLAST_RADIUS_SYSTEM,
  blastRadiusPrompt,
  JUDGE_SYSTEM,
  judgePrompt,
  type JudgeFindingInput,
  type JudgePriorInput,
} from "./prompts.js";
import {
  adversaryOutputSchema,
  blastRadiusOutputSchema,
  judgeOutputSchema,
  runStructured,
  type BlastRadiusOutput,
  type PlanOutput,
  type ReviewOutput,
  type SpecOutput,
} from "./structured.js";
import {
  artifactPath,
  readArtifact,
  readArtifactJson,
  stationModel,
  stationTimeoutMs,
  writeArtifact,
  type StationContext,
  type StationResult,
} from "./types.js";
import type { VerifyReport } from "./verify.js";

/** Small diffs inline; large diffs become stat + path (seats read hunks selectively). */
const INLINE_DIFF_LIMIT = 20_000;
/** Output tails sent to the judge; full logs stay on disk as artifacts. */
const OUTPUT_TAIL = 3_000;

function tail(text: string, chars = OUTPUT_TAIL): string {
  return text.length > chars ? "…(truncated)…\n" + text.slice(-chars) : text;
}

export interface RerunSummary {
  exitCode: number;
  output: string;
  timedOut: boolean;
  logFile: string;
}

export interface AdversarialFindingReport {
  index: number;
  title: string;
  file: string;
  scenario: string;
  impact: string;
  command: string;
  claimedOutput: string;
  expected: string;
  seats: number[];
  rerun: RerunSummary | null;
  confirmed: boolean;
  kind: "implementation" | "spec_gap";
  reason: string;
}

export interface SeatReport {
  seat: number;
  model: string | undefined;
  status: "ran" | "failed" | "contaminated";
  claimed: number;
  confirmed: number;
  dropped: number;
  coverage: string;
  sessionId?: string;
}

export interface AdversarialReviewReport {
  mode: "adversarial";
  cycle: number;
  verdict: Verdict;
  rung: Rung;
  requiredRung: Rung;
  seats: SeatReport[];
  findings: AdversarialFindingReport[];
  dropped: { seat: number; title: string; reason: string }[];
  prior: { title: string; command: string; resolved: boolean; reason: string }[];
  safetyFact: {
    fact: string;
    proven: boolean;
    ladderLevel: number;
    proofCommand: string | null;
    claimedOutput: string | null;
    rerun: RerunSummary | null;
    holds: boolean;
    reason: string;
  } | null;
  summary: string;
}

/**
 * REVIEW in adversarial mode (issue #7). Sequential adversary seats + a blast-radius
 * seat run in the item worktree under the behavior profile; the FACTORY re-runs every
 * claimed command against the real artifact (zero model tokens, anti-gaming); a
 * read-only judge adjudicates claimed-vs-actual. A pass requires a run-proven safety
 * fact; inconclusive never auto-proceeds.
 */
export async function adversarialReviewStation(ctx: StationContext): Promise<StationResult> {
  const spec = readArtifact(ctx, "spec.md");
  const plan = readArtifact(ctx, "plan.md");
  if (!spec || !plan) return { outcome: "error", detail: "spec.md/plan.md artifacts missing." };

  const fullDiff = stagedDiff(ctx.worktree);
  if (fullDiff.trim().length === 0) {
    return { outcome: "error", detail: "EXECUTE produced no changes; nothing to review." };
  }
  writeArtifact(ctx, "changes.diff", fullDiff);
  // Binary-safe pure patch: the factory's recovery point if a seat contaminates the worktree.
  const patchFile = artifactPath(ctx, "changes.patch");
  fs.writeFileSync(patchFile, capturePatch(ctx.worktree));

  const cycle = ctx.item.reviewCycles;
  const cycleDir = `review-cycle-${cycle}`;
  const rerunDir = `review-rerun-${cycle}`;
  const requiredRung = ctx.config.confidence.requiredRung[ctx.item.riskClass ?? "low"];

  const specOut = readArtifactJson<SpecOutput>(ctx, "spec.json");
  const planOut = readArtifactJson<PlanOutput>(ctx, "plan.json");
  const intent = specOut?.summary ?? planOut?.summary ?? ctx.issueTitle;
  const verify = readArtifactJson<VerifyReport>(ctx, "verify.json");
  const verifySummary = verify
    ? verify.results.map((r) => `- ${r.name}: ${r.exitCode === 0 ? "pass" : `FAIL (exit ${r.exitCode})`}`).join("\n") ||
      verify.note ||
      "no checks configured"
    : "no verify report";

  // Focused re-review: prior confirmed findings are re-run and must be proven resolved.
  const priorReport = cycle > 0 ? readArtifactJson<AdversarialReviewReport>(ctx, "review-adversarial.json") : null;
  const priorConfirmed = (priorReport?.findings ?? []).filter((f) => f.confirmed && f.kind === "implementation");

  const seatInput = {
    repo: ctx.repo,
    issue: ctx.issue,
    title: ctx.issueTitle,
    intent,
    specPath: artifactPath(ctx, "spec.md"),
    planPath: artifactPath(ctx, "plan.md"),
    diff: fullDiff.length <= INLINE_DIFF_LIMIT ? fullDiff : null,
    diffStat: fullDiff.split("\n\n")[0] ?? "",
    diffPath: artifactPath(ctx, "changes.diff"),
    verifySummary,
    config: ctx.config,
  };

  const adv = ctx.config.review.adversaries;
  const seatModels: (string | undefined)[] =
    adv.models.length > 0 ? adv.models : Array.from({ length: adv.count }, () => stationModel(ctx, "review"));
  const judgeModel = stationModel(ctx, "review");
  const executeModel = stationModel(ctx, "execute");
  if (judgeModel && executeModel && judgeModel === executeModel) {
    log.warn("review: judge model equals execute model; separation of powers is session-level only");
  }

  const sessions: StationRunResult[] = [];
  const claims: SeatedFinding[] = [];
  const seats: SeatReport[] = [];
  const baseline = worktreeSnapshot(ctx.worktree);

  /** Failed sessions still spent credits; keep them observable. */
  const partialSession = (err: unknown): StationRunResult | null =>
    err instanceof StationRunError && err.partial
      ? { sessionId: err.partial.sessionId, messageId: "", text: "", cost: err.partial.cost, tokensIn: err.partial.tokensIn, tokensOut: err.partial.tokensOut }
      : null;

  const recover = (label: string): boolean => {
    log.warn(`review: ${label} contaminated the worktree; restoring from changes.patch`);
    try {
      restoreWorktree(ctx.worktree, patchFile);
    } catch (err) {
      log.error(`review: worktree restore failed: ${(err as Error).message}`);
      return false;
    }
    return worktreeSnapshot(ctx.worktree) === baseline;
  };

  // 1. Adversary seats: sequential, shared worktree, behavior profile (run code, no source edits).
  for (let i = 0; i < seatModels.length; i++) {
    const seat = i + 1;
    const seatReport: SeatReport = {
      seat,
      model: seatModels[i],
      status: "ran",
      claimed: 0,
      confirmed: 0,
      dropped: 0,
      coverage: "",
    };
    seats.push(seatReport);
    const reproDir = path.join(ctx.artifacts, cycleDir, `adversary-${seat}`);
    fs.mkdirSync(reproDir, { recursive: true });
    try {
      const { output, session } = await runStructured(
        ctx.runtime,
        {
          directory: ctx.worktree,
          sessionTitle: `homonculus #${ctx.issue} adversary-${seat}`,
          system: ADVERSARY_SYSTEM,
          prompt: adversaryPrompt({ ...seatInput, reproDir, priorConfirmed: priorConfirmed.map((f) => `${f.title} (${f.file}): ${f.impact}`) }),
          profile: "behavior",
          model: seatModels[i],
          timeoutMs: stationTimeoutMs(ctx),
          onEvent: ctx.onEvent,
        },
        adversaryOutputSchema,
      );
      sessions.push(session);
      seatReport.sessionId = session.sessionId;
      seatReport.coverage = output.coverage;
      seatReport.claimed = output.findings.length;
      if (worktreeSnapshot(ctx.worktree) !== baseline) {
        if (!recover(`adversary ${seat}`)) {
          return { outcome: "error", detail: `worktree restore failed after adversary ${seat}`, sessions };
        }
        seatReport.status = "contaminated";
        continue;
      }
      for (const f of output.findings) claims.push({ ...f, seat });
    } catch (err) {
      log.warn(`review: adversary ${seat} failed: ${(err as Error).message}`);
      const p = partialSession(err);
      if (p) sessions.push(p);
      seatReport.status = "failed";
      if (worktreeSnapshot(ctx.worktree) !== baseline) {
        if (!recover(`adversary ${seat}`)) {
          return { outcome: "error", detail: `worktree restore failed after adversary ${seat}`, sessions };
        }
        seatReport.status = "contaminated";
      }
    }
  }
  const seatsRun = seats.filter((s) => s.status === "ran").length;

  // 2. Blast-radius seat: prove the one safety fact by running real code.
  let blast: BlastRadiusOutput | null = null;
  const blastReproDir = path.join(ctx.artifacts, cycleDir, "blast-radius");
  fs.mkdirSync(blastReproDir, { recursive: true });
  try {
    const { output, session } = await runStructured(
      ctx.runtime,
      {
        directory: ctx.worktree,
        sessionTitle: `homonculus #${ctx.issue} blast-radius`,
        system: BLAST_RADIUS_SYSTEM,
        prompt: blastRadiusPrompt({ ...seatInput, reproDir: blastReproDir }),
        profile: "behavior",
        model: judgeModel,
        timeoutMs: stationTimeoutMs(ctx),
        onEvent: ctx.onEvent,
      },
      blastRadiusOutputSchema,
    );
    sessions.push(session);
    blast = output;
    if (worktreeSnapshot(ctx.worktree) !== baseline) {
      if (!recover("blast-radius seat")) {
        return { outcome: "error", detail: "worktree restore failed after blast-radius seat", sessions };
      }
      blast = null; // a contaminated proof is untrustworthy
    }
  } catch (err) {
    log.warn(`review: blast-radius seat failed: ${(err as Error).message}`);
    const p = partialSession(err);
    if (p) sessions.push(p);
    if (worktreeSnapshot(ctx.worktree) !== baseline && !recover("blast-radius seat")) {
      return { outcome: "error", detail: "worktree restore failed after blast-radius seat", sessions };
    }
  }
  // Anti-gaming: "proven" without a proof command is a claim, not evidence.
  if (blast?.proven && !blast.proof?.command.trim()) {
    blast = { ...blast, proven: false };
  }

  // 3. Factory re-runs: deterministic, zero model tokens, deduped by command.
  const { unique, dropped } = prepareFindings(claims);
  const droppedReport = dropped.map((d) => ({ seat: d.finding.seat, title: d.finding.title, reason: d.reason }));
  const rerunCache = new Map<string, { result: ExecResult; logFile: string }>();
  let rerunCount = 0;
  const runOnce = async (command: string, label: string): Promise<{ result: ExecResult; logFile: string }> => {
    const cached = rerunCache.get(command);
    if (cached) return cached;
    let result: ExecResult;
    try {
      result = await exec(command, { cwd: ctx.worktree, timeoutMs: ctx.config.verify.commandTimeoutMin * 60_000 });
    } catch (err) {
      result = { command, exitCode: -1, stdout: "", stderr: (err as Error).message, timedOut: false, durationMs: 0 };
    }
    const logFile = writeArtifact(
      ctx,
      path.join(rerunDir, `${label}.log`),
      `$ ${command}\nexit ${result.exitCode}${result.timedOut ? " (TIMED OUT)" : ""}\n\n--- stdout ---\n${result.stdout}\n--- stderr ---\n${result.stderr}`,
    );
    const record = { result, logFile };
    rerunCache.set(command, record);
    rerunCount++;
    return record;
  };
  const rerunSummary = (r: { result: ExecResult; logFile: string }): RerunSummary => ({
    exitCode: r.result.exitCode,
    output: tail(r.result.stdout + r.result.stderr),
    timedOut: r.result.timedOut,
    logFile: r.logFile,
  });
  const rerunFailed = (r: { result: ExecResult }) => r.result.timedOut || r.result.exitCode === -1;

  const findingReports: AdversarialFindingReport[] = [];
  const judgeCandidates: { report: AdversarialFindingReport; rerun: { result: ExecResult; logFile: string } }[] = [];
  for (const prep of unique) {
    const rerun = await runOnce(prep.finding.command, `finding-${findingReports.length}`);
    const entry: AdversarialFindingReport = {
      index: findingReports.length,
      title: prep.finding.title,
      file: prep.finding.file,
      scenario: prep.finding.scenario,
      impact: prep.finding.impact,
      command: prep.finding.command,
      claimedOutput: tail(prep.finding.output),
      expected: prep.finding.expected,
      seats: prep.seats,
      rerun: rerunSummary(rerun),
      confirmed: false,
      kind: "implementation",
      reason: "",
    };
    findingReports.push(entry);
    if (rerunFailed(rerun)) {
      entry.reason = rerun.result.timedOut ? "dropped: re-run timed out" : "dropped: re-run failed to start";
      droppedReport.push({ seat: prep.finding.seat, title: prep.finding.title, reason: entry.reason });
    } else {
      judgeCandidates.push({ report: entry, rerun });
    }
  }

  const priorReruns: { title: string; command: string; originalFailure: string; rerun: { result: ExecResult; logFile: string } }[] = [];
  for (let i = 0; i < priorConfirmed.length; i++) {
    const p = priorConfirmed[i]!;
    const rerun = await runOnce(p.command, `prior-${i}`);
    priorReruns.push({ title: p.title, command: p.command, originalFailure: `${p.impact}; intent requires: ${p.expected}`, rerun });
  }

  let safetyRerun: { result: ExecResult; logFile: string } | null = null;
  if (blast?.proven && blast.proof) {
    safetyRerun = await runOnce(blast.proof.command, "safety-proof");
    if (rerunFailed(safetyRerun)) blast = { ...blast, proven: false };
  }

  // 4. Judge: one batched read-only session; adjudicates claimed vs factory-captured actual.
  const judgeFindings: JudgeFindingInput[] = judgeCandidates.map((c, idx) => ({
    index: idx,
    title: c.report.title,
    file: c.report.file,
    scenario: c.report.scenario,
    impact: c.report.impact,
    command: c.report.command,
    claimedOutput: c.report.claimedOutput,
    expected: c.report.expected,
    seats: c.report.seats,
    exitCode: c.rerun.result.exitCode,
    actualOutput: tail(c.rerun.result.stdout + c.rerun.result.stderr),
    logFile: c.rerun.logFile,
  }));
  const judgePrior: JudgePriorInput[] = priorReruns.map((p, idx) => ({
    index: idx,
    title: p.title,
    command: p.command,
    originalFailure: p.originalFailure,
    exitCode: p.rerun.result.exitCode,
    actualOutput: tail(p.rerun.result.stdout + p.rerun.result.stderr),
  }));
  let judge;
  let judgeSession: StationRunResult;
  try {
    const r = await runStructured(
      ctx.runtime,
      {
        directory: ctx.worktree,
        sessionTitle: `homonculus #${ctx.issue} review`,
        system: JUDGE_SYSTEM,
        prompt: judgePrompt({
          repo: ctx.repo,
          issue: ctx.issue,
          title: ctx.issueTitle,
          intent,
          findings: judgeFindings,
          prior: judgePrior,
          safety:
            blast?.proven && blast.proof && safetyRerun
              ? {
                  fact: blast.fact,
                  ladderLevel: blast.ladderLevel,
                  proofCommand: blast.proof.command,
                  claimedOutput: tail(blast.proof.output),
                  exitCode: safetyRerun.result.exitCode,
                  actualOutput: tail(safetyRerun.result.stdout + safetyRerun.result.stderr),
                }
              : null,
        }),
        readOnly: true,
        model: judgeModel,
        timeoutMs: stationTimeoutMs(ctx),
        onEvent: ctx.onEvent,
      },
      judgeOutputSchema,
    );
    judge = r.output;
    judgeSession = r.session;
  } catch (err) {
    const p = partialSession(err);
    if (p) sessions.push(p);
    return { outcome: "error", detail: `review judge failed: ${(err as Error).message}`, sessions };
  }

  // 5. Adjudication mapping (out-of-range judge indices are ignored: no invented findings).
  const verdictByIndex = new Map(judge.findings.map((f) => [f.index, f]));
  for (let idx = 0; idx < judgeCandidates.length; idx++) {
    const j = verdictByIndex.get(idx);
    if (!j) continue;
    const report = judgeCandidates[idx]!.report;
    report.confirmed = j.confirmed;
    report.kind = j.confirmed ? j.kind : "implementation";
    report.reason = j.reason;
  }
  for (const entry of findingReports) {
    if (!entry.reason && !verdictByIndex.has(judgeCandidates.findIndex((c) => c.report === entry))) {
      entry.reason = "dropped: no judge verdict";
    }
  }

  const priorReports = priorReruns.map((p, idx) => {
    const j = judge.prior.find((x) => x.index === idx);
    const failed = rerunFailed(p.rerun);
    const resolved = failed ? false : (j?.resolved ?? false);
    return {
      title: p.title,
      command: p.command,
      resolved,
      reason: failed
        ? "re-run failed; resolution unproven"
        : (j?.reason ?? "no judge verdict; resolution unproven"),
    };
  });

  const safetyHolds =
    blast?.proven === true && safetyRerun !== null && !rerunFailed(safetyRerun) && judge.safetyFactHolds;
  const confirmedImplementation =
    findingReports.filter((f) => f.confirmed && f.kind === "implementation").length +
    priorReports.filter((p) => !p.resolved).length;
  const confirmedSpecGap = findingReports.filter((f) => f.confirmed && f.kind === "spec_gap").length;

  const agg = aggregateReview({
    confirmedImplementation,
    confirmedSpecGap,
    safetyFactProven: safetyHolds,
    seatsRun,
    rerunCount,
    requiredRung,
  });

  for (const s of seats) {
    s.confirmed = findingReports.filter((f) => f.confirmed && f.seats.includes(s.seat)).length;
    s.dropped = s.claimed - s.confirmed;
  }

  const summary =
    agg.outcome === "fix"
      ? `${confirmedImplementation} confirmed finding(s)`
      : confirmedSpecGap > 0
        ? `spec/plan gap confirmed; human decision needed`
        : agg.verdict === "verified"
          ? "no verified findings; safety fact proven by run"
          : seatsRun === 0
            ? "no adversary coverage (all seats failed)"
            : !safetyHolds
              ? "no verified findings, but the safety fact is unproven"
              : `review evidence rung ${agg.rung} below required rung ${requiredRung}`;

  const report: AdversarialReviewReport = {
    mode: "adversarial",
    cycle,
    verdict: agg.verdict,
    rung: agg.rung,
    requiredRung,
    seats,
    findings: findingReports,
    dropped: droppedReport,
    prior: priorReports,
    safetyFact: blast
      ? {
          fact: blast.fact,
          proven: blast.proven,
          ladderLevel: blast.ladderLevel,
          proofCommand: blast.proof?.command ?? null,
          claimedOutput: blast.proof ? tail(blast.proof.output) : null,
          rerun: safetyRerun ? rerunSummary(safetyRerun) : null,
          holds: safetyHolds,
          reason: judge.safetyFactReason,
        }
      : null,
    summary,
  };

  const blocking = [
    ...findingReports
      .filter((f) => f.confirmed)
      .map((f) => `${f.title} (${f.file}): ${f.impact} [${f.kind}] — repro: \`${f.command}\` — ${f.reason}`),
    ...priorReports.filter((p) => !p.resolved).map((p) => `prior finding unresolved: ${p.title} — \`${p.command}\` — ${p.reason}`),
  ];
  const legacy: ReviewOutput = {
    approved: agg.verdict === "verified",
    blocking,
    notes: [
      `adversarial review: ${seatsRun}/${seats.length} seats ran; ${droppedReport.length} claim(s) dropped`,
      blast ? `safety fact (${safetyHolds ? "proven" : "unproven"}): ${blast.fact}` : "safety fact: not established",
    ],
    review: judge.review,
  };
  writeArtifact(ctx, "review.md", judge.review);
  writeArtifact(ctx, "review.json", JSON.stringify(legacy, null, 2));
  const reportFile = writeArtifact(ctx, "review-adversarial.json", JSON.stringify(report, null, 2));

  const evidence: Evidence = {
    rung: agg.rung,
    verdict: agg.verdict,
    summary,
    artifacts: [
      reportFile,
      artifactPath(ctx, "review.json"),
      artifactPath(ctx, "review.md"),
      artifactPath(ctx, "changes.diff"),
      ...findingReports.map((f) => f.rerun?.logFile).filter((l): l is string => !!l),
      ...(safetyRerun ? [safetyRerun.logFile] : []),
    ],
    ...(safetyHolds && blast?.proof && safetyRerun
      ? { proof: { command: blast.proof.command, output: tail(safetyRerun.result.stdout + safetyRerun.result.stderr) } }
      : {}),
  };

  log.step("review", `${agg.verdict} (rung ${agg.rung}): ${summary}`);
  return {
    outcome: agg.outcome,
    detail: agg.outcome === "fix" ? blocking.join("; ") : summary,
    session: judgeSession,
    sessions,
    evidence,
  };
}
