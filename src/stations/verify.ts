import path from "node:path";
import type { Evidence } from "../pipeline/confidence.js";
import { exec } from "../util/exec.js";
import { log } from "../util/log.js";
import { artifactPath, writeArtifact, type StationContext, type StationResult } from "./types.js";

export interface VerifyCommandResult {
  name: string;
  command: string;
  exitCode: number;
  durationMs: number;
  timedOut: boolean;
  logFile: string;
}

export interface VerifyReport {
  passed: boolean;
  cycle: number;
  results: VerifyCommandResult[];
  note?: string;
}

/** Commands the factory runs itself, in order. Only configured ones run. */
export const CHECKS = ["typecheck", "lint", "build", "test"] as const;

/**
 * VERIFY is deterministic: the factory runs the project's own commands and
 * records the evidence. No agent is involved, so "tests pass" is a fact, not a claim.
 */
export async function verifyStation(ctx: StationContext): Promise<StationResult> {
  const cycle = ctx.item.fixCycles;
  const results: VerifyCommandResult[] = [];
  const configured = CHECKS.filter((name) => ctx.config.commands[name]);

  if (configured.length === 0) {
    const report: VerifyReport = {
      passed: true,
      cycle,
      results: [],
      note: "No verify commands configured; verification skipped. Configure commands.test/lint/typecheck in homonculus.json.",
    };
    writeArtifact(ctx, "verify.json", JSON.stringify(report, null, 2));
    log.warn("verify: no commands configured — skipping checks");
    const evidence: Evidence = {
      rung: 1,
      verdict: "inconclusive",
      summary: report.note!,
      artifacts: [artifactPath(ctx, "verify.json")],
    };
    return { outcome: "ok", detail: report.note, evidence };
  }

  for (const name of configured) {
    const command = ctx.config.commands[name]!;
    log.step("verify", `running ${name}: ${command}`);
    const result = await exec(command, {
      cwd: ctx.worktree,
      timeoutMs: ctx.config.verify.commandTimeoutMin * 60_000,
    });
    const logFile = writeArtifact(
      ctx,
      path.join(`verify-cycle-${cycle}`, `${name}.log`),
      `$ ${command}\nexit ${result.exitCode}${result.timedOut ? " (TIMED OUT)" : ""}\n\n--- stdout ---\n${result.stdout}\n--- stderr ---\n${result.stderr}`,
    );
    results.push({
      name,
      command,
      exitCode: result.exitCode,
      durationMs: result.durationMs,
      timedOut: result.timedOut,
      logFile,
    });
    if (result.exitCode !== 0) {
      log.step("verify", `${name} FAILED (exit ${result.exitCode})`);
    }
  }

  const passed = results.every((r) => r.exitCode === 0);
  const report: VerifyReport = { passed, cycle, results };
  writeArtifact(ctx, "verify.json", JSON.stringify(report, null, 2));

  const evidence: Evidence = {
    rung: 4,
    verdict: passed ? "verified" : "not_verified",
    summary: passed
      ? `${results.length} check(s) passed`
      : `failed: ${results.filter((r) => r.exitCode !== 0).map((r) => r.name).join(", ")}`,
    artifacts: [artifactPath(ctx, "verify.json"), ...results.map((r) => r.logFile)],
  };

  if (passed) {
    log.step("verify", `all ${results.length} check(s) passed`);
    return { outcome: "ok", detail: `${results.length} check(s) passed`, evidence };
  }
  const failed = results.filter((r) => r.exitCode !== 0).map((r) => r.name);
  return { outcome: "fix", detail: `failed: ${failed.join(", ")}`, evidence };
}