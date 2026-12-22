/**
 * Pure plan-approval gate logic (Phase 3). No IO: the plan-judge station feeds these
 * functions factory-captured facts.
 *
 * Doctrine: the human plan gate is automated away only when the judge supplies evidence
 * at the risk-required rung. Inconclusive never auto-approves; high risk retains the
 * human gate (uncertainty floor). Autonomy is earned by evidence, not asserted.
 */

import { assessVerdict, type RequiredRungPolicy, type RiskClass, type Rung, type Verdict } from "./confidence.js";

export type PlanGateMode = "human" | "evidence";
export type PlanGateDecision = "auto" | "human";

export interface PlanJudgeFacts {
  risk: RiskClass;
  /** Grilling found the plan sound: no blocking premise failure or unaddressed blind spot. */
  planSound: boolean;
  /** Rung the judge's evidence reached (factory re-ran probes → 4), or null when none ran. */
  evidenceRung: Rung | null;
}

export interface PlanGateResult {
  decision: PlanGateDecision;
  verdict: Verdict;
  risk: RiskClass;
  requiredRung: Rung;
}

/**
 * Decide the plan gate. Auto-approve only in evidence mode when the judge verified the
 * plan at the risk-required rung and the risk is not high. Everything else — human mode,
 * high risk, inconclusive, not_verified, insufficient evidence rung — routes to human
 * approval. A maybe never earns autonomy.
 */
export function planGate(facts: PlanJudgeFacts, mode: PlanGateMode, requiredRung: RequiredRungPolicy): PlanGateResult {
  const required = requiredRung[facts.risk];
  const verdict = assessVerdict({
    checksPassed: facts.planSound,
    evidenceRung: facts.evidenceRung,
    requiredRung: required,
  });
  const auto = mode === "evidence" && facts.risk !== "high" && verdict === "verified";
  return { decision: auto ? "auto" : "human", verdict, risk: facts.risk, requiredRung: required };
}