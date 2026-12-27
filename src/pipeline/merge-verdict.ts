/**
 * Pure merge-gate logic (Phase 4). No IO: the merge-gate station feeds these
 * functions factory-captured facts — the latest evidence per station, the
 * configured-checks floor, and the plan-judge's risk class.
 *
 * Doctrine: the human merge gate is automated away only when the item's evidence
 * clearly meets the risk-scaled bar. The gate keys on rung, never verdict alone
 * (audit B3), and never merges without configured checks (audit B4). Inconclusive
 * never auto-merges; high or unknown risk retains the human gate. A maybe never
 * earns autonomy.
 */

import { assessVerdict, type RequiredRungPolicy, type RiskClass, type Rung, type Verdict } from "./confidence.js";

export type MergeGateMode = "human" | "evidence";
export type MergeGateDecision = "auto" | "human";

/** The latest evidence row for one station, reduced to what the gate reasons about. */
export interface StationEvidenceFact {
  rung: Rung;
  verdict: Verdict;
}

export interface MergeGateFacts {
  /** Plan-judge risk class; null for legacy items that predate Phase 3. */
  risk: RiskClass | null;
  /** At least one verify command (test/lint/typecheck/build) is configured. */
  checksConfigured: boolean;
  /** Latest VERIFY evidence; null when the station never recorded any. */
  verify: StationEvidenceFact | null;
  /** Latest VERIFY-BEHAVIOR evidence; null when never recorded. */
  behavior: StationEvidenceFact | null;
  /** Behavioral proof is required (verification.required or high risk). */
  behaviorRequired: boolean;
  /** Latest REVIEW evidence; null when never recorded. */
  review: StationEvidenceFact | null;
}

export interface MergeGateResult {
  decision: MergeGateDecision;
  verdict: Verdict;
  risk: RiskClass | null;
  requiredRung: Rung;
  /** Strongest rung across the latest station evidence; null when none recorded. */
  evidenceRung: Rung | null;
  /** Human-readable blockers for the escalation comment. Empty when auto. */
  reasons: string[];
}

/**
 * Decide the merge gate. Auto-merge only in evidence mode when the risk is known
 * and not high, checks are configured, every required check passed, and the
 * strongest evidence reaches the risk-required rung. Everything else routes to
 * human review + merge.
 *
 * Aggregation (strongest-evidence rule): `checksPassed` conjoins the station
 * checks — verify passed, review approved, and behavior verified when required;
 * `evidenceRung` is the MAX rung across the latest station evidence, so a rung-2
 * single-mode review never carries the bar alone, but factory-run checks (rung 4)
 * can earn low-risk autonomy. An optional behavior gap neither blocks nor carries.
 */
export function mergeGate(
  facts: MergeGateFacts,
  mode: MergeGateMode,
  requiredRung: RequiredRungPolicy,
): MergeGateResult {
  const required = requiredRung[facts.risk ?? "high"];
  const reasons: string[] = [];

  if (mode !== "evidence") reasons.push("gates.merge is 'human' — the owner reviews and merges");
  if (facts.risk === null) reasons.push("risk class unknown (legacy item); the evidence bar cannot be scaled");
  else if (facts.risk === "high") reasons.push("high risk retains the human merge gate");
  if (!facts.checksConfigured) reasons.push("no verify commands configured (checks floor)");

  const verifyPassed = facts.verify !== null && facts.verify.verdict === "verified";
  const reviewApproved = facts.review !== null && facts.review.verdict === "verified";
  const behaviorOk =
    !facts.behaviorRequired || (facts.behavior !== null && facts.behavior.verdict === "verified");

  if (!verifyPassed) {
    reasons.push(
      facts.verify === null
        ? "no VERIFY evidence recorded"
        : `VERIFY ${facts.verify.verdict} (rung ${facts.verify.rung})`,
    );
  }
  if (!reviewApproved) {
    reasons.push(
      facts.review === null
        ? "no REVIEW evidence recorded"
        : `REVIEW ${facts.review.verdict} (rung ${facts.review.rung})`,
    );
  }
  if (!behaviorOk) {
    reasons.push(
      facts.behavior === null
        ? "behavioral proof required but no VERIFY-BEHAVIOR evidence recorded"
        : `behavioral proof required; VERIFY-BEHAVIOR ${facts.behavior.verdict} (rung ${facts.behavior.rung})`,
    );
  }

  const rungs = [facts.verify, facts.behavior, facts.review]
    .filter((f): f is StationEvidenceFact => f !== null)
    .map((f) => f.rung);
  const evidenceRung: Rung | null = rungs.length > 0 ? (Math.max(...rungs) as Rung) : null;
  const checksPassed = verifyPassed && reviewApproved && behaviorOk;
  const verdict = assessVerdict({ checksPassed, evidenceRung, requiredRung: required });
  if (checksPassed && verdict === "inconclusive") {
    reasons.push(
      evidenceRung === null
        ? "no evidence rung recorded"
        : `evidence rung ${evidenceRung} below required rung ${required} for risk ${facts.risk}`,
    );
  }

  const auto =
    mode === "evidence" &&
    facts.risk !== null &&
    facts.risk !== "high" &&
    facts.checksConfigured &&
    verdict === "verified";
  return {
    decision: auto ? "auto" : "human",
    verdict,
    risk: facts.risk,
    requiredRung: required,
    evidenceRung,
    reasons: auto ? [] : reasons,
  };
}