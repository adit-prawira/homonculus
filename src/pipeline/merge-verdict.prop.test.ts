import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { assessVerdict, type RequiredRungPolicy, type RiskClass, type Rung, type Verdict } from "./confidence.js";
import { mergeGate, type MergeGateFacts, type MergeGateMode, type StationEvidenceFact } from "./merge-verdict.js";

const rungArb = fc.constantFrom<Rung>(1, 2, 3, 4, 5);
const verdictArb = fc.constantFrom<Verdict>("verified", "not_verified", "inconclusive");
const factArb: fc.Arbitrary<StationEvidenceFact> = fc.record({ rung: rungArb, verdict: verdictArb });
const nullableFactArb = fc.option(factArb, { nil: null });
const riskArb = fc.constantFrom<RiskClass | null>("low", "medium", "high", null);
const modeArb = fc.constantFrom<MergeGateMode>("human", "evidence");
const policyArb: fc.Arbitrary<RequiredRungPolicy> = fc.record({ low: rungArb, medium: rungArb, high: rungArb });
const factsArb: fc.Arbitrary<MergeGateFacts> = fc.record({
  risk: riskArb,
  checksConfigured: fc.boolean(),
  verify: nullableFactArb,
  behavior: nullableFactArb,
  behaviorRequired: fc.boolean(),
  review: nullableFactArb,
});

/** Independent oracle: the strongest rung across the latest station evidence. */
function maxRung(facts: MergeGateFacts): Rung | null {
  const rungs = [facts.verify, facts.behavior, facts.review]
    .filter((f): f is StationEvidenceFact => f !== null)
    .map((f) => f.rung);
  return rungs.length > 0 ? (Math.max(...rungs) as Rung) : null;
}

/** Independent oracle: every required station check passed. */
function checksPassed(facts: MergeGateFacts): boolean {
  const verifyOk = facts.verify !== null && facts.verify.verdict === "verified";
  const reviewOk = facts.review !== null && facts.review.verdict === "verified";
  const behaviorOk =
    !facts.behaviorRequired || (facts.behavior !== null && facts.behavior.verdict === "verified");
  return verifyOk && reviewOk && behaviorOk;
}

describe("mergeGate properties", () => {
  it("toggle: human mode never auto-merges, whatever the evidence", () => {
    fc.assert(
      fc.property(factsArb, policyArb, (facts, policy) => {
        expect(mergeGate(facts, "human", policy).decision).toBe("human");
      }),
    );
  });

  it("rung floor: auto-merge implies verified at the risk-required rung, never verdict alone", () => {
    fc.assert(
      fc.property(factsArb, modeArb, policyArb, (facts, mode, policy) => {
        const r = mergeGate(facts, mode, policy);
        if (r.decision !== "auto") return;
        expect(r.verdict).toBe("verified");
        const rung = maxRung(facts);
        expect(rung).not.toBeNull();
        expect(rung!).toBeGreaterThanOrEqual(policy[facts.risk as RiskClass]);
      }),
    );
  });

  it("checks floor: no configured checks never auto-merges", () => {
    fc.assert(
      fc.property(factsArb, modeArb, policyArb, (facts, mode, policy) => {
        const r = mergeGate({ ...facts, checksConfigured: false }, mode, policy);
        expect(r.decision).toBe("human");
      }),
    );
  });

  it("risk floor: high or unknown risk never auto-merges", () => {
    fc.assert(
      fc.property(factsArb, modeArb, policyArb, (facts, mode, policy) => {
        for (const risk of ["high", null] as const) {
          expect(mergeGate({ ...facts, risk }, mode, policy).decision).toBe("human");
        }
      }),
    );
  });

  it("a maybe never earns autonomy: auto-merge requires every required check verified", () => {
    fc.assert(
      fc.property(factsArb, modeArb, policyArb, (facts, mode, policy) => {
        const r = mergeGate(facts, mode, policy);
        if (r.decision !== "auto") return;
        expect(facts.verify?.verdict).toBe("verified");
        expect(facts.review?.verdict).toBe("verified");
        if (facts.behaviorRequired) expect(facts.behavior?.verdict).toBe("verified");
        expect(r.reasons).toEqual([]);
      }),
    );
  });

  it("verdict consistency: the gate's verdict is assessVerdict on the aggregated facts", () => {
    fc.assert(
      fc.property(factsArb, modeArb, policyArb, (facts, mode, policy) => {
        const r = mergeGate(facts, mode, policy);
        const expected = assessVerdict({
          checksPassed: checksPassed(facts),
          evidenceRung: maxRung(facts),
          requiredRung: policy[facts.risk ?? "high"],
        });
        expect(r.verdict).toBe(expected);
        expect(r.requiredRung).toBe(policy[facts.risk ?? "high"]);
      }),
    );
  });

  it("completeness: all floors met in evidence mode earns autonomy (no over-blocking)", () => {
    fc.assert(
      fc.property(factsArb, policyArb, (facts, policy) => {
        const risk = facts.risk === "high" || facts.risk === null ? "low" : facts.risk;
        const strong: MergeGateFacts = {
          ...facts,
          risk,
          checksConfigured: true,
          verify: { rung: 5, verdict: "verified" },
          review: { rung: 5, verdict: "verified" },
          behavior: { rung: 5, verdict: "verified" },
        };
        const r = mergeGate(strong, "evidence", policy);
        expect(r.decision).toBe("auto");
        expect(r.reasons).toEqual([]);
      }),
    );
  });

  it("human decision always carries at least one reason; auto never does", () => {
    fc.assert(
      fc.property(factsArb, modeArb, policyArb, (facts, mode, policy) => {
        const r = mergeGate(facts, mode, policy);
        if (r.decision === "auto") expect(r.reasons).toEqual([]);
        else expect(r.reasons.length).toBeGreaterThan(0);
      }),
    );
  });

  it("freshness oracle: stale low-rung evidence cannot certify when the required rung is higher", () => {
    // The gate reads only the facts it is fed (latest-per-station upstream); a
    // below-bar strongest rung is inconclusive even when every check passed.
    fc.assert(
      fc.property(rungArb, rungArb, (actual, required) => {
        fc.pre(actual < required);
        const facts: MergeGateFacts = {
          risk: "low",
          checksConfigured: true,
          verify: { rung: actual, verdict: "verified" },
          behavior: null,
          behaviorRequired: false,
          review: { rung: actual, verdict: "verified" },
        };
        const policy: RequiredRungPolicy = { low: required, medium: required, high: required };
        const r = mergeGate(facts, "evidence", policy);
        expect(r.verdict).toBe("inconclusive");
        expect(r.decision).toBe("human");
      }),
    );
  });
});