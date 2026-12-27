/**
 * The confidence model: every station emits a verdict at a confidence rung,
 * backed by artifacts. Autonomy is earned by evidence, not asserted.
 *
 * Rung ladder (from blast-radius):
 *   1 "I said so"  2 "I pointed at the line"  3 "I walked why it can't fail"
 *   4 "I ran it against real code"  5 "I reproduced it in the running app"
 */

export type Verdict = "verified" | "not_verified" | "inconclusive";
export type Rung = 1 | 2 | 3 | 4 | 5;

export const RUNGS: readonly Rung[] = [1, 2, 3, 4, 5];

/**
 * Risk class from blast-radius (blast radius × reversibility). Scales the evidence
 * bar: autonomy is earned per gate by evidence scaled to risk.
 */
export type RiskClass = "low" | "medium" | "high";
export const RISK_CLASSES: readonly RiskClass[] = ["low", "medium", "high"];
export type RequiredRungPolicy = Record<RiskClass, Rung>;

export interface EvidenceProof {
  command: string;
  output: string;
}

export interface Evidence {
  rung: Rung;
  verdict: Verdict;
  summary: string;
  /** Paths to logs, transcripts, screenshots, response bodies that prove it. */
  artifacts: string[];
  proof?: EvidenceProof;
}

export const RUNG_LABELS: Record<Rung, string> = {
  1: "asserted",
  2: "pointed at code",
  3: "reasoned",
  4: "ran against real code",
  5: "reproduced in running app",
};

export interface VerdictInput {
  /** Did the station's checks pass? */
  checksPassed: boolean;
  /** The rung the evidence actually reached, or null when no evidence exists. */
  evidenceRung: Rung | null;
  /** The rung the risk class demands. */
  requiredRung: Rung;
}

/**
 * Pure verdict rule. A station is `verified` only when its checks pass AND its
 * evidence reaches the required rung. Failed checks are `not_verified`;
 * insufficient evidence is `inconclusive` — never a silent pass.
 */
export function assessVerdict(input: VerdictInput): Verdict {
  if (!input.checksPassed) return "not_verified";
  if (input.evidenceRung === null || input.evidenceRung < input.requiredRung) return "inconclusive";
  return "verified";
}

/** True only for a genuine pass; inconclusive and not_verified both block autonomy. */
export function isVerified(verdict: Verdict): boolean {
  return verdict === "verified";
}

export function rungLabel(rung: Rung): string {
  return `${rung} (${RUNG_LABELS[rung]})`;
}