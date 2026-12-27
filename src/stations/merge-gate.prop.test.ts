import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { CheckRun, CombinedStatus } from "../forge/github.js";
import { waitForCi } from "./merge-gate.js";

const runArb: fc.Arbitrary<CheckRun> = fc.record({
  name: fc.constantFrom("ci", "build", "test", "guard"),
  status: fc.constantFrom("queued", "in_progress", "completed"),
  conclusion: fc.constantFrom("success", "neutral", "skipped", "failure", "cancelled", "timed_out", "action_required", null),
});
const stepArb = fc.record({
  runs: fc.array(runArb, { maxLength: 4 }),
  combined: fc.record({
    state: fc.constantFrom("pending", "success", "failure", "error"),
    totalCount: fc.integer({ min: 0, max: 3 }),
  }),
});
const seqArb = fc.array(stepArb, { minLength: 1, maxLength: 5 });

function seqForge(seq: { runs: CheckRun[]; combined: CombinedStatus }[]) {
  let calls = 0;
  return {
    async checkRuns(): Promise<CheckRun[]> {
      return seq[Math.min(calls, seq.length - 1)]!.runs;
    },
    async combinedStatus(): Promise<CombinedStatus> {
      const step = seq[Math.min(calls, seq.length - 1)]!;
      calls++;
      return step.combined;
    },
  };
}

/** Logical clock: each now() call advances 1ms, so a 3ms budget bounds the loop. */
function fastOpts() {
  let clock = 0;
  return { pollMs: 1, timeoutMs: 3, sleep: async () => {}, now: () => ++clock };
}

describe("waitForCi properties (CI registration race, live #32 finding)", () => {
  it("expectChecks: for any poll sequence, absent checks are never 'none' — wait or escalate", async () => {
    await fc.assert(
      fc.asyncProperty(seqArb, async (seq) => {
        const r = await waitForCi(seqForge(seq), "sha", { ...fastOpts(), expectChecks: true });
        expect(r.state).not.toBe("none");
        expect(["pending", "success", "failure"]).toContain(r.state);
        if (r.timedOut) expect(r.state).toBe("pending");
      }),
      { numRuns: 200, seed: 47 },
    );
  });

  it("without expectChecks: an all-empty sequence is 'none' immediately (project-agnostic)", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 5 }), async (n) => {
        const seq = Array.from({ length: n }, () => ({ runs: [], combined: { state: "pending", totalCount: 0 } }));
        const r = await waitForCi(seqForge(seq), "sha", fastOpts());
        expect(r.state).toBe("none");
        expect(r.timedOut).toBe(false);
      }),
      { numRuns: 50, seed: 47 },
    );
  });

  it("a persistently red check dooms the wait: failure, never success or timeout", async () => {
    await fc.assert(
      fc.asyncProperty(seqArb, async (seq) => {
        const poisoned = seq.map((s) => ({
          ...s,
          runs: [...s.runs, { name: "red", status: "completed", conclusion: "failure" }],
        }));
        const r = await waitForCi(seqForge(poisoned), "sha", { ...fastOpts(), expectChecks: true });
        expect(r.state).toBe("failure");
        expect(r.timedOut).toBe(false);
      }),
      { numRuns: 200, seed: 47 },
    );
  });
});