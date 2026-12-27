import { describe, expect, it } from "vitest";
import type { RequiredRungPolicy } from "./confidence.js";
import { mergeGate, type MergeGateFacts } from "./merge-verdict.js";

const policy: RequiredRungPolicy = { low: 4, medium: 5, high: 5 };

const facts = (over: Partial<MergeGateFacts> = {}): MergeGateFacts => ({
  risk: "low",
  checksConfigured: true,
  verify: { rung: 4, verdict: "verified" },
  behavior: null,
  behaviorRequired: false,
  review: { rung: 2, verdict: "verified" },
  ...over,
});

describe("mergeGate", () => {
  it("low risk + factory-run checks + single review earns autonomy (the Phase 3 dogfood shape)", () => {
    const r = mergeGate(facts(), "evidence", policy);
    expect(r.decision).toBe("auto");
    expect(r.verdict).toBe("verified");
    expect(r.requiredRung).toBe(4);
    expect(r.reasons).toEqual([]);
  });

  it("human mode keeps the owner gate even with perfect evidence", () => {
    const r = mergeGate(facts({ behavior: { rung: 5, verdict: "verified" } }), "human", policy);
    expect(r.decision).toBe("human");
    expect(r.reasons.join(" ")).toContain("gates.merge is 'human'");
  });

  it("single-mode review alone never carries the bar: verify's rung 4 is what earns it", () => {
    // No verify evidence: the verify check did not pass, so the item is not_verified.
    const r = mergeGate(facts({ verify: null }), "evidence", policy);
    expect(r.decision).toBe("human");
    expect(r.verdict).toBe("not_verified");
  });

  it("medium risk needs rung 5: verify alone is inconclusive", () => {
    const r = mergeGate(facts({ risk: "medium" }), "evidence", policy);
    expect(r.decision).toBe("human");
    expect(r.verdict).toBe("inconclusive");
    expect(r.reasons.join(" ")).toContain("below required rung 5");
  });

  it("medium risk with behavioral proof earns autonomy", () => {
    const r = mergeGate(facts({ risk: "medium", behavior: { rung: 5, verdict: "verified" } }), "evidence", policy);
    expect(r.decision).toBe("auto");
  });

  it("high risk never auto-merges, even at rung 5 with everything verified", () => {
    const r = mergeGate(
      facts({ risk: "high", behavior: { rung: 5, verdict: "verified" }, behaviorRequired: true, review: { rung: 4, verdict: "verified" } }),
      "evidence",
      policy,
    );
    expect(r.decision).toBe("human");
    expect(r.reasons.join(" ")).toContain("high risk");
  });

  it("unknown risk (legacy item) routes to human", () => {
    const r = mergeGate(facts({ risk: null }), "evidence", policy);
    expect(r.decision).toBe("human");
    expect(r.reasons.join(" ")).toContain("risk class unknown");
  });

  it("checks floor: no configured commands never auto-merges", () => {
    const r = mergeGate(facts({ checksConfigured: false, verify: { rung: 1, verdict: "inconclusive" } }), "evidence", policy);
    expect(r.decision).toBe("human");
    expect(r.reasons.join(" ")).toContain("no verify commands configured");
  });

  it("review budget exhaustion (not_verified review) never auto-merges", () => {
    const r = mergeGate(facts({ review: { rung: 4, verdict: "not_verified" } }), "evidence", policy);
    expect(r.decision).toBe("human");
    expect(r.verdict).toBe("not_verified");
    expect(r.reasons.join(" ")).toContain("REVIEW not_verified");
  });

  it("required behavioral proof that came back inconclusive blocks", () => {
    const r = mergeGate(
      facts({ behaviorRequired: true, behavior: { rung: 5, verdict: "inconclusive" } }),
      "evidence",
      policy,
    );
    expect(r.decision).toBe("human");
    expect(r.reasons.join(" ")).toContain("behavioral proof required");
  });

  it("required behavioral proof with no evidence blocks", () => {
    const r = mergeGate(facts({ behaviorRequired: true, behavior: null }), "evidence", policy);
    expect(r.decision).toBe("human");
  });

  it("optional behavioral gap neither blocks nor carries a low-risk merge", () => {
    const r = mergeGate(facts({ behavior: { rung: 1, verdict: "inconclusive" } }), "evidence", policy);
    expect(r.decision).toBe("auto");
  });

  it("failed verify blocks even when review and behavior are verified", () => {
    const r = mergeGate(
      facts({ verify: { rung: 4, verdict: "not_verified" }, behavior: { rung: 5, verdict: "verified" } }),
      "evidence",
      policy,
    );
    expect(r.decision).toBe("human");
    expect(r.verdict).toBe("not_verified");
  });

  it("no evidence at all is not_verified, never a pass", () => {
    const r = mergeGate(facts({ verify: null, behavior: null, review: null }), "evidence", policy);
    expect(r.decision).toBe("human");
    expect(r.verdict).toBe("not_verified");
  });
});