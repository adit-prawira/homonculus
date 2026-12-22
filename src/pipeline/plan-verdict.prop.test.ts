import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { RISK_CLASSES, RUNGS, type RiskClass, type Rung, type Verdict } from "./confidence.js";
import { planGate, type PlanGateMode } from "./plan-verdict.js";

const riskArb = fc.constantFrom(...RISK_CLASSES);
const rungArb = fc.constantFrom(...RUNGS);
const modeArb = fc.constantFrom<PlanGateMode>("human", "evidence");
const factsArb = fc.record({
  risk: riskArb,
  planSound: fc.boolean(),
  evidenceRung: fc.option(rungArb, { nil: null }),
});
const policyArb: fc.Arbitrary<Record<RiskClass, Rung>> = fc.record({ low: rungArb, medium: rungArb, high: rungArb });

/** Independent oracle: re-implements the verdict + gate rule without calling the implementation. */
function oracleVerdict(planSound: boolean, evidenceRung: Rung | null, required: Rung): Verdict {
  if (!planSound) return "not_verified";
  if (evidenceRung === null || evidenceRung < required) return "inconclusive";
  return "verified";
}

describe("planGate (property)", () => {
  it("inconclusive never auto-approves", () => {
    fc.assert(
      fc.property(factsArb, modeArb, policyArb, (facts, mode, policy) => {
        const r = planGate(facts, mode, policy);
        if (r.verdict === "inconclusive") expect(r.decision).toBe("human");
      }),
      { numRuns: 500, seed: 31 },
    );
  });

  it("auto implies verified at the required rung, non-high risk, evidence mode", () => {
    fc.assert(
      fc.property(factsArb, modeArb, policyArb, (facts, mode, policy) => {
        const r = planGate(facts, mode, policy);
        if (r.decision === "auto") {
          expect(mode).toBe("evidence");
          expect(r.verdict).toBe("verified");
          expect(r.risk).not.toBe("high");
          expect(facts.planSound).toBe(true);
          expect(facts.evidenceRung).not.toBeNull();
          expect(facts.evidenceRung!).toBeGreaterThanOrEqual(policy[facts.risk]);
        }
      }),
      { numRuns: 500, seed: 32 },
    );
  });

  it("high risk always retains the human gate", () => {
    fc.assert(
      fc.property(factsArb.filter((f) => f.risk === "high"), modeArb, policyArb, (facts, mode, policy) => {
        expect(planGate(facts, mode, policy).decision).toBe("human");
      }),
      { numRuns: 200, seed: 33 },
    );
  });

  it("human mode always routes to human", () => {
    fc.assert(
      fc.property(factsArb, policyArb, (facts, policy) => {
        expect(planGate(facts, "human", policy).decision).toBe("human");
      }),
      { numRuns: 200, seed: 34 },
    );
  });

  it("equals the independent oracle over arbitrary facts/mode/policy", () => {
    fc.assert(
      fc.property(factsArb, modeArb, policyArb, (facts, mode, policy) => {
        const r = planGate(facts, mode, policy);
        const required = policy[facts.risk];
        const v = oracleVerdict(facts.planSound, facts.evidenceRung, required);
        const expected = mode === "evidence" && facts.risk !== "high" && v === "verified" ? "auto" : "human";
        expect(r.verdict).toBe(v);
        expect(r.decision).toBe(expected);
        expect(r.requiredRung).toBe(required);
      }),
      { numRuns: 500, seed: 35 },
    );
  });

  it("a sound low/medium-risk plan at the required rung auto-approves in evidence mode", () => {
    fc.assert(
      fc.property(riskArb.filter((r) => r !== "high"), policyArb, (risk, policy) => {
        const facts = { risk, planSound: true, evidenceRung: policy[risk] };
        expect(planGate(facts, "evidence", policy).decision).toBe("auto");
      }),
      { numRuns: 200, seed: 36 },
    );
  });
});