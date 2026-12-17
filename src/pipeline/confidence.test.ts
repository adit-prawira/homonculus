import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { assessVerdict, isVerified, RUNGS, type Rung } from "./confidence.js";

const rungArb = fc.constantFrom<Rung>(...RUNGS);

describe("assessVerdict", () => {
  it("verifies when checks pass and evidence meets the required rung", () => {
    expect(assessVerdict({ checksPassed: true, evidenceRung: 4, requiredRung: 4 })).toBe("verified");
    expect(assessVerdict({ checksPassed: true, evidenceRung: 5, requiredRung: 4 })).toBe("verified");
  });

  it("fails when checks fail, regardless of evidence", () => {
    expect(assessVerdict({ checksPassed: false, evidenceRung: 5, requiredRung: 4 })).toBe("not_verified");
  });

  it("is inconclusive when evidence is below the required rung", () => {
    expect(assessVerdict({ checksPassed: true, evidenceRung: 2, requiredRung: 4 })).toBe("inconclusive");
    expect(assessVerdict({ checksPassed: true, evidenceRung: null, requiredRung: 4 })).toBe("inconclusive");
  });

  it("property: insufficient evidence is never verified", () => {
    fc.assert(
      fc.property(rungArb, fc.option(rungArb, { nil: null }), fc.boolean(), (required, evidence, passed) => {
        const insufficient = evidence === null || evidence < required;
        fc.pre(insufficient);
        const verdict = assessVerdict({ checksPassed: passed, evidenceRung: evidence, requiredRung: required });
        expect(verdict).not.toBe("verified");
        expect(isVerified(verdict)).toBe(false);
      }),
      { numRuns: 300, seed: 7 },
    );
  });

  it("property: failed checks are never verified", () => {
    fc.assert(
      fc.property(rungArb, fc.option(rungArb, { nil: null }), (required, evidence) => {
        const verdict = assessVerdict({ checksPassed: false, evidenceRung: evidence, requiredRung: required });
        expect(verdict).toBe("not_verified");
      }),
      { numRuns: 200, seed: 8 },
    );
  });

  it("property: passing checks with sufficient evidence are verified", () => {
    fc.assert(
      fc.property(rungArb, rungArb, (required, evidence) => {
        fc.pre(evidence >= required);
        expect(assessVerdict({ checksPassed: true, evidenceRung: evidence, requiredRung: required })).toBe("verified");
      }),
      { numRuns: 200, seed: 9 },
    );
  });
});