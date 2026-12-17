/**
 * Pure review verdict logic for adversarial review (Phase 2).
 * No IO: the station feeds these functions factory-captured facts.
 *
 * Doctrine: a finding is a claim until the factory re-runs its command against
 * the real artifact; a pass is a claim until the safety fact is proven by a
 * factory-confirmed run. Inconclusive never auto-proceeds.
 */

import { assessVerdict, type Rung, type Verdict } from "./confidence.js";

/** A run-proven finding claim from an adversary seat. */
export interface FindingClaim {
  title: string;
  /** file:line (or function) where the bug lives. */
  file: string;
  /** What input/state triggers it. */
  scenario: string;
  /** Concrete impact: crash, data loss, wrong result, leak, silent failure, logic gap, security. */
  impact: string;
  /** The exact command that demonstrates the failure. Empty = unrun claim. */
  command: string;
  /** The output the adversary observed (may be empty when the exit code is the evidence). */
  output: string;
  /** The output/behavior the intent requires instead. */
  expected: string;
}

export interface SeatedFinding extends FindingClaim {
  seat: number;
}

export interface PreparedFinding {
  finding: SeatedFinding;
  /** Every seat that reported this same command (root-cause merge hint for the judge). */
  seats: number[];
}

export interface DroppedFinding {
  finding: SeatedFinding;
  reason: string;
}

/**
 * Mechanical floor before any re-run or judge tokens: a claim without a command
 * was never run and is dropped. Identical commands are deduped (one re-run, one
 * judge entry) with all reporting seats retained.
 */
export function prepareFindings(claims: SeatedFinding[]): {
  unique: PreparedFinding[];
  dropped: DroppedFinding[];
} {
  const unique: PreparedFinding[] = [];
  const dropped: DroppedFinding[] = [];
  const byCommand = new Map<string, PreparedFinding>();
  for (const finding of claims) {
    const command = finding.command.trim();
    if (!command) {
      dropped.push({ finding, reason: "no command; claim was not run" });
      continue;
    }
    const existing = byCommand.get(command);
    if (existing) {
      existing.seats.push(finding.seat);
      dropped.push({ finding, reason: `duplicate command; merged with seat ${existing.finding.seat}'s finding` });
      continue;
    }
    const prepared: PreparedFinding = { finding: { ...finding, command }, seats: [finding.seat] };
    byCommand.set(command, prepared);
    unique.push(prepared);
  }
  return { unique, dropped };
}

export interface ReviewAggInput {
  /** Confirmed findings fixable in code (includes unresolved prior findings). */
  confirmedImplementation: number;
  /** Confirmed findings where the spec/plan itself is wrong; fixing code can never satisfy them. */
  confirmedSpecGap: number;
  /** Blast-radius safety fact proven by a factory-confirmed run AND upheld by the judge. */
  safetyFactProven: boolean;
  /** Adversary seats that completed cleanly (failed/contaminated seats excluded). */
  seatsRun: number;
  /** Factory re-runs executed (findings + prior findings + safety proof). */
  rerunCount: number;
  /** Evidence bar; risk classification arrives with Phase 3, so the low-risk bar applies. */
  requiredRung: Rung;
}

export interface ReviewAggResult {
  verdict: Verdict;
  /** Rung the review evidence actually reached (4 once anything ran against real code). */
  rung: Rung;
  outcome: "ok" | "fix" | "inconclusive";
}

/**
 * Aggregate the review verdict. Order matters:
 * - a spec gap escalates (a fix cycle could never succeed — no doomed loops);
 * - confirmed implementation findings loop back to EXECUTE;
 * - no adversary coverage or an unproven safety fact is inconclusive, never a pass.
 */
export function aggregateReview(input: ReviewAggInput): ReviewAggResult {
  const rung: Rung = input.rerunCount > 0 ? 4 : 2;
  if (input.confirmedSpecGap > 0) return { verdict: "not_verified", outcome: "inconclusive", rung };
  if (input.confirmedImplementation > 0) return { verdict: "not_verified", outcome: "fix", rung };
  if (input.seatsRun === 0) return { verdict: "inconclusive", outcome: "inconclusive", rung };
  const verdict = assessVerdict({
    checksPassed: true,
    evidenceRung: input.safetyFactProven ? 4 : null,
    requiredRung: input.requiredRung,
  });
  return { verdict, outcome: verdict === "verified" ? "ok" : "inconclusive", rung };
}
