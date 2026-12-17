import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { RUNGS, type Rung } from "./confidence.js";
import {
  aggregateReview,
  prepareFindings,
  type ReviewAggInput,
  type SeatedFinding,
} from "./review-verdict.js";

const rungArb = fc.constantFrom<Rung>(...RUNGS);

const claim = (over: Partial<SeatedFinding> = {}): SeatedFinding => ({
  seat: 1,
  title: "wrong result",
  file: "src/a.ts:10",
  scenario: "empty input",
  impact: "wrong result",
  command: "cat output.txt",
  output: "done",
  expected: "hello",
  ...over,
});

const aggInput = (over: Partial<ReviewAggInput> = {}): ReviewAggInput => ({
  confirmedImplementation: 0,
  confirmedSpecGap: 0,
  safetyFactProven: true,
  seatsRun: 3,
  rerunCount: 1,
  requiredRung: 4,
  ...over,
});

describe("prepareFindings", () => {
  it("drops claims without a command (unrun claims never reach the judge)", () => {
    const { unique, dropped } = prepareFindings([claim(), claim({ command: "  " })]);
    expect(unique).toHaveLength(1);
    expect(dropped).toHaveLength(1);
    expect(dropped[0]?.reason).toContain("no command");
  });

  it("dedupes identical commands, keeping every reporting seat", () => {
    const { unique, dropped } = prepareFindings([
      claim({ seat: 1 }),
      claim({ seat: 2, title: "same bug, different words" }),
      claim({ seat: 3, command: "grep -q hello output.txt" }),
    ]);
    expect(unique).toHaveLength(2);
    expect(unique[0]?.seats).toEqual([1, 2]);
    expect(dropped).toHaveLength(1);
    expect(dropped[0]?.reason).toContain("duplicate");
  });

  it("accepts exit-code-only repros (empty claimed output is legitimate)", () => {
    const { unique, dropped } = prepareFindings([claim({ command: "test -f expected.txt", output: "" })]);
    expect(unique).toHaveLength(1);
    expect(dropped).toHaveLength(0);
  });

  it("property: every claim is accounted for exactly once; unique claims are runnable and distinct", () => {
    const claimArb = fc.record({
      seat: fc.integer({ min: 1, max: 5 }),
      title: fc.string(),
      file: fc.string(),
      scenario: fc.string(),
      impact: fc.string(),
      command: fc.oneof(fc.constant(""), fc.constant("cat a.txt"), fc.constant("test -f b"), fc.string()),
      output: fc.string(),
      expected: fc.string(),
    });
    fc.assert(
      fc.property(fc.array(claimArb, { maxLength: 30 }), (claims) => {
        const { unique, dropped } = prepareFindings(claims);
        expect(unique.length + dropped.length).toBe(claims.length);
        const commands = unique.map((u) => u.finding.command);
        expect(new Set(commands).size).toBe(commands.length);
        for (const u of unique) expect(u.finding.command.trim().length).toBeGreaterThan(0);
      }),
      { numRuns: 300, seed: 11 },
    );
  });
});

describe("aggregateReview", () => {
  it("confirmed implementation findings loop back to fix", () => {
    const r = aggregateReview(aggInput({ confirmedImplementation: 2 }));
    expect(r.verdict).toBe("not_verified");
    expect(r.outcome).toBe("fix");
    expect(r.rung).toBe(4);
  });

  it("a spec gap escalates instead of burning a doomed fix cycle", () => {
    const r = aggregateReview(aggInput({ confirmedSpecGap: 1, confirmedImplementation: 2 }));
    expect(r.outcome).toBe("inconclusive");
    expect(r.verdict).toBe("not_verified");
  });

  it("no findings + proven safety fact passes at rung 4", () => {
    const r = aggregateReview(aggInput());
    expect(r.verdict).toBe("verified");
    expect(r.outcome).toBe("ok");
    expect(r.rung).toBe(4);
  });

  it("no findings + unproven safety fact is inconclusive, never a pass", () => {
    const r = aggregateReview(aggInput({ safetyFactProven: false }));
    expect(r.verdict).toBe("inconclusive");
    expect(r.outcome).toBe("inconclusive");
  });

  it("zero adversary coverage is inconclusive even with a proven safety fact", () => {
    const r = aggregateReview(aggInput({ seatsRun: 0 }));
    expect(r.outcome).toBe("inconclusive");
  });

  it("a required rung above 4 cannot be met by review evidence", () => {
    const r = aggregateReview(aggInput({ requiredRung: 5 }));
    expect(r.verdict).toBe("inconclusive");
    expect(r.outcome).toBe("inconclusive");
  });

  it("nothing ran: evidence stays at rung 2", () => {
    const r = aggregateReview(aggInput({ rerunCount: 0, safetyFactProven: false }));
    expect(r.rung).toBe(2);
  });

  const aggArb = fc.record({
    confirmedImplementation: fc.integer({ min: 0, max: 8 }),
    confirmedSpecGap: fc.integer({ min: 0, max: 8 }),
    safetyFactProven: fc.boolean(),
    seatsRun: fc.integer({ min: 0, max: 5 }),
    rerunCount: fc.integer({ min: 0, max: 30 }),
    requiredRung: rungArb,
  });

  it("property: ok only when verified with a proven safety fact and real coverage", () => {
    fc.assert(
      fc.property(aggArb, (input) => {
        const r = aggregateReview(input);
        if (r.outcome === "ok") {
          expect(r.verdict).toBe("verified");
          expect(input.safetyFactProven).toBe(true);
          expect(input.confirmedImplementation).toBe(0);
          expect(input.confirmedSpecGap).toBe(0);
          expect(input.seatsRun).toBeGreaterThan(0);
          expect(input.requiredRung).toBeLessThanOrEqual(4);
        }
      }),
      { numRuns: 500, seed: 12 },
    );
  });

  it("property: inconclusive never auto-proceeds; unproven safety never passes", () => {
    fc.assert(
      fc.property(aggArb, (input) => {
        const r = aggregateReview(input);
        if (!input.safetyFactProven || input.seatsRun === 0) expect(r.outcome).not.toBe("ok");
        if (r.verdict === "inconclusive") expect(r.outcome).not.toBe("ok");
        if (input.confirmedSpecGap > 0) expect(r.outcome).toBe("inconclusive");
        if (input.confirmedSpecGap === 0 && input.confirmedImplementation > 0) {
          expect(r.outcome).toBe("fix");
          expect(r.verdict).toBe("not_verified");
        }
      }),
      { numRuns: 500, seed: 13 },
    );
  });

  it("property: evidence rung is 4 exactly when something ran against real code", () => {
    fc.assert(
      fc.property(aggArb, (input) => {
        const r = aggregateReview(input);
        expect(r.rung).toBe(input.rerunCount > 0 ? 4 : 2);
      }),
      { numRuns: 300, seed: 14 },
    );
  });
});
