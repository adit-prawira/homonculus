import { describe, expect, it } from "vitest";
import { transition, type CycleBudget } from "./states.js";

const budget = (over: Partial<CycleBudget> = {}): CycleBudget => ({
  fixCycles: 0,
  maxFixCycles: 3,
  reviewCycles: 0,
  maxReviewCycles: 1,
  ...over,
});

describe("pipeline state machine", () => {
  it("walks the happy path to done", () => {
    expect(transition("queued", "ok", budget()).state).toBe("spec");
    expect(transition("spec", "ok", budget()).state).toBe("plan");
    expect(transition("plan", "ok", budget()).state).toBe("plan_judge");
    expect(transition("plan_judge", "ok", budget()).state).toBe("execute");
    expect(transition("execute", "ok", budget()).state).toBe("verify");
    expect(transition("verify", "ok", budget()).state).toBe("verify_behavior");
    expect(transition("verify_behavior", "ok", budget()).state).toBe("review");
    expect(transition("review", "ok", budget()).state).toBe("pr");
    const end = transition("pr", "ok", budget());
    expect(end.state).toBe("done");
    expect(end.stop).toBe(true);
  });

  it("stops at the approval gate and resumes on approval", () => {
    const gate = transition("plan_judge", "gate", budget());
    expect(gate.state).toBe("awaiting_approval");
    expect(gate.stop).toBe(true);
    expect(transition("awaiting_approval", "approved", budget()).state).toBe("execute");
    const rejected = transition("awaiting_approval", "rejected", budget());
    expect(rejected.state).toBe("cancelled");
    expect(rejected.stop).toBe(true);
  });

  it("an auto-approved plan skips the approval gate", () => {
    const t = transition("plan_judge", "ok", budget());
    expect(t.state).toBe("execute");
    expect(t.stop).toBe(false);
  });

  it("loops verify failures back to execute within budget", () => {
    const t = transition("verify", "fix", budget({ fixCycles: 1 }));
    expect(t.state).toBe("execute");
    expect(t.countCycle).toBe("fix");
    expect(t.stop).toBe(false);
  });

  it("escalates when the fix budget is exhausted", () => {
    const t = transition("verify", "fix", budget({ fixCycles: 3, maxFixCycles: 3 }));
    expect(t.state).toBe("needs_human");
    expect(t.stop).toBe(true);
  });

  it("behavioral verify: ok proceeds, fix loops, required-inconclusive escalates", () => {
    expect(transition("verify_behavior", "ok", budget()).state).toBe("review");
    const fix = transition("verify_behavior", "fix", budget({ fixCycles: 0 }));
    expect(fix.state).toBe("execute");
    expect(fix.countCycle).toBe("fix");
    const inc = transition("verify_behavior", "inconclusive", budget());
    expect(inc.state).toBe("needs_human");
    expect(inc.stop).toBe(true);
  });

  it("loops blocking review back once, then ships with findings", () => {
    const first = transition("review", "fix", budget({ reviewCycles: 0, maxReviewCycles: 1 }));
    expect(first.state).toBe("execute");
    expect(first.countCycle).toBe("review");
    const exhausted = transition("review", "fix", budget({ reviewCycles: 1, maxReviewCycles: 1 }));
    expect(exhausted.state).toBe("pr");
    expect(exhausted.stop).toBe(false);
  });

  it("inconclusive review escalates; it never auto-proceeds", () => {
    const t = transition("review", "inconclusive", budget());
    expect(t.state).toBe("needs_human");
    expect(t.stop).toBe(true);
  });

  it("blocks spec with open questions", () => {
    const t = transition("spec", "blocked", budget());
    expect(t.state).toBe("needs_human");
    expect(t.stop).toBe(true);
  });

  it("fails on station errors", () => {
    for (const s of ["spec", "plan", "plan_judge", "execute", "verify", "review", "pr", "merge_gate"] as const) {
      const t = transition(s, "error", budget());
      expect(t.state).toBe("failed");
      expect(t.stop).toBe(true);
    }
  });

  it("evidence mode routes the shipped PR to the merge gate; human mode ends at done", () => {
    const evidence = transition("pr", "merge", budget());
    expect(evidence.state).toBe("merge_gate");
    expect(evidence.stop).toBe(false);
    const human = transition("pr", "ok", budget());
    expect(human.state).toBe("done");
    expect(human.stop).toBe(true);
  });

  it("merge gate: auto-merge ends done; insufficient evidence pauses at awaiting_merge", () => {
    const merged = transition("merge_gate", "ok", budget());
    expect(merged.state).toBe("done");
    expect(merged.stop).toBe(true);
    const gate = transition("merge_gate", "gate", budget());
    expect(gate.state).toBe("awaiting_merge");
    expect(gate.stop).toBe(true);
  });

  it("awaiting_merge reconciles the human action: merged ends done, closed cancels", () => {
    const merged = transition("awaiting_merge", "merged", budget());
    expect(merged.state).toBe("done");
    expect(merged.stop).toBe(true);
    const closed = transition("awaiting_merge", "closed", budget());
    expect(closed.state).toBe("cancelled");
    expect(closed.stop).toBe(true);
    const waiting = transition("awaiting_merge", "ok", budget());
    expect(waiting.state).toBe("awaiting_merge");
    expect(waiting.stop).toBe(true);
  });
});