import { describe, expect, it } from "vitest";
import type { CheckRun, CombinedStatus } from "../forge/github.js";
import { waitForCi } from "./merge-gate.js";

function fakeForge(seq: { runs: CheckRun[]; combined?: CombinedStatus }[]) {
  let calls = 0;
  return {
    calls: () => calls,
    async checkRuns(): Promise<CheckRun[]> {
      const step = seq[Math.min(calls, seq.length - 1)]!;
      calls++;
      return step.runs;
    },
    async combinedStatus(): Promise<CombinedStatus> {
      return seq[Math.min(calls - 1, seq.length - 1)]!.combined ?? { state: "pending", totalCount: 0 };
    },
  };
}

const fast = { pollMs: 1, timeoutMs: 1000, sleep: async () => {} };
const run = (status: string, conclusion: string | null): CheckRun => ({ name: "ci", status, conclusion });

describe("waitForCi", () => {
  it("no checks at all returns none immediately (local floor carries)", async () => {
    const forge = fakeForge([{ runs: [] }]);
    const r = await waitForCi(forge, "sha", fast);
    expect(r.state).toBe("none");
    expect(r.timedOut).toBe(false);
    expect(forge.calls()).toBe(1);
  });

  it("green checks return success immediately", async () => {
    const forge = fakeForge([{ runs: [run("completed", "success")] }]);
    const r = await waitForCi(forge, "sha", fast);
    expect(r.state).toBe("success");
    expect(forge.calls()).toBe(1);
  });

  it("red checks return failure immediately, naming the check", async () => {
    const forge = fakeForge([{ runs: [run("completed", "failure")] }]);
    const r = await waitForCi(forge, "sha", fast);
    expect(r.state).toBe("failure");
    expect(r.detail).toContain("ci");
    expect(forge.calls()).toBe(1);
  });

  it("failure wins over pending: no waiting on the rest", async () => {
    const forge = fakeForge([{ runs: [run("completed", "failure"), run("in_progress", null)] }]);
    const r = await waitForCi(forge, "sha", fast);
    expect(r.state).toBe("failure");
    expect(forge.calls()).toBe(1);
  });

  it("pending polls until green", async () => {
    const forge = fakeForge([{ runs: [run("in_progress", null)] }, { runs: [run("completed", "success")] }]);
    const r = await waitForCi(forge, "sha", fast);
    expect(r.state).toBe("success");
    expect(forge.calls()).toBe(2);
  });

  it("pending at the budget limit times out — never a silent pass", async () => {
    const forge = fakeForge([{ runs: [run("in_progress", null)] }]);
    const r = await waitForCi(forge, "sha", { ...fast, timeoutMs: 0 });
    expect(r.state).toBe("pending");
    expect(r.timedOut).toBe(true);
    expect(forge.calls()).toBe(1);
  });

  it("commit statuses participate: pending status waits, failure dooms", async () => {
    const waiting = fakeForge([
      { runs: [], combined: { state: "pending", totalCount: 1 } },
      { runs: [], combined: { state: "success", totalCount: 1 } },
    ]);
    expect((await waitForCi(waiting, "sha", fast)).state).toBe("success");
    const red = fakeForge([{ runs: [], combined: { state: "failure", totalCount: 1 } }]);
    expect((await waitForCi(red, "sha", fast)).state).toBe("failure");
  });

  // The live dogfood (#32 → PR #34) exposed a registration race: GitHub Actions
  // had not registered check runs yet when the gate first polled, so "none"
  // (no CI) let the merge through before CI ran. When the repo declares CI,
  // "no checks YET" must wait, never pass.
  it("expectChecks: absent checks are pending, never 'none' — waits for registration", async () => {
    const forge = fakeForge([{ runs: [] }]);
    const r = await waitForCi(forge, "sha", { ...fast, timeoutMs: 20, expectChecks: true });
    expect(r.state).toBe("pending");
    expect(r.timedOut).toBe(true);
    expect(forge.calls()).toBeGreaterThan(1);
  });

  it("expectChecks: checks that register late still reach success", async () => {
    const forge = fakeForge([{ runs: [] }, { runs: [] }, { runs: [run("completed", "success")] }]);
    const r = await waitForCi(forge, "sha", { ...fast, expectChecks: true });
    expect(r.state).toBe("success");
    expect(forge.calls()).toBe(3);
  });

  it("without expectChecks, absent checks remain 'none' (project-agnostic)", async () => {
    const forge = fakeForge([{ runs: [] }]);
    const r = await waitForCi(forge, "sha", fast);
    expect(r.state).toBe("none");
    expect(forge.calls()).toBe(1);
  });
});