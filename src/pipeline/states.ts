export const ITEM_STATES = [
  "queued",
  "spec",
  "plan",
  "plan_judge",
  "awaiting_approval",
  "execute",
  "verify",
  "verify_behavior",
  "review",
  "pr",
  "merge_gate",
  "awaiting_merge",
  "done",
  "needs_human",
  "failed",
  "cancelled",
] as const;

export type ItemState = (typeof ITEM_STATES)[number];

export const TERMINAL_STATES: ReadonlySet<ItemState> = new Set(["done", "cancelled"]);
/** States where the factory stops but a human can act and resume. */
export const PAUSED_STATES: ReadonlySet<ItemState> = new Set(["awaiting_approval", "awaiting_merge", "needs_human", "failed"]);

export type StationOutcome =
  | "ok" // station succeeded, move forward
  | "gate" // human decision required (plan approval, or review + merge)
  | "approved" // human approved the plan
  | "rejected" // human rejected the plan
  | "merge" // PR shipped in evidence mode; the merge gate decides
  | "merged" // the PR was merged (by the human, while awaiting_merge)
  | "closed" // the PR was closed without merging
  | "blocked" // spec has open questions only a human can answer
  | "fix" // verify/review found problems; loop back to execute
  | "inconclusive" // behavioral verification lacks evidence and is required
  | "error"; // station crashed

export interface CycleBudget {
  fixCycles: number;
  maxFixCycles: number;
  reviewCycles: number;
  maxReviewCycles: number;
}

export interface Transition {
  state: ItemState;
  /** True when the runner should stop and hand back to the human/CLI. */
  stop: boolean;
  /** True when the fix/review cycle counter should increment. */
  countCycle?: "fix" | "review";
  reason?: string;
}

/**
 * Pure state machine. `state` is the station that just ran (or awaiting_approval
 * when an approval decision arrived). Returns the next state and whether to stop.
 */
export function transition(state: ItemState, outcome: StationOutcome, budget: CycleBudget): Transition {
  switch (state) {
    case "queued":
      return { state: "spec", stop: false };

    case "spec":
      if (outcome === "ok") return { state: "plan", stop: false };
      if (outcome === "blocked")
        return { state: "needs_human", stop: true, reason: "Spec has open questions for a human." };
      return { state: "failed", stop: true, reason: "Spec station errored." };

    case "plan":
      if (outcome === "ok") return { state: "plan_judge", stop: false };
      return { state: "failed", stop: true, reason: "Plan station errored." };

    case "plan_judge":
      if (outcome === "ok") return { state: "execute", stop: false };
      if (outcome === "gate") return { state: "awaiting_approval", stop: true, reason: "Plan judged; awaiting human approval." };
      return { state: "failed", stop: true, reason: "Plan-judge station errored." };

    case "awaiting_approval":
      if (outcome === "approved") return { state: "execute", stop: false };
      if (outcome === "rejected") return { state: "cancelled", stop: true, reason: "Plan rejected by human." };
      return { state: "awaiting_approval", stop: true };

    case "execute":
      if (outcome === "ok") return { state: "verify", stop: false };
      return { state: "failed", stop: true, reason: "Execute station errored." };

    case "verify":
      if (outcome === "ok") return { state: "verify_behavior", stop: false };
      if (outcome === "fix") {
        if (budget.fixCycles < budget.maxFixCycles)
          return { state: "execute", stop: false, countCycle: "fix", reason: "Verification failed; fixing." };
        return { state: "needs_human", stop: true, reason: "Verification failed; fix budget exhausted." };
      }
      return { state: "failed", stop: true, reason: "Verify station errored." };

    case "verify_behavior":
      if (outcome === "ok") return { state: "review", stop: false };
      if (outcome === "fix") {
        if (budget.fixCycles < budget.maxFixCycles)
          return { state: "execute", stop: false, countCycle: "fix", reason: "Behavioral verification failed; fixing." };
        return { state: "needs_human", stop: true, reason: "Behavioral verification failed; fix budget exhausted." };
      }
      if (outcome === "inconclusive")
        return { state: "needs_human", stop: true, reason: "Behavioral verification inconclusive and required." };
      return { state: "failed", stop: true, reason: "Behavioral verify station errored." };

    case "review":
      if (outcome === "ok") return { state: "pr", stop: false };
      if (outcome === "inconclusive")
        return { state: "needs_human", stop: true, reason: "Review inconclusive; evidence bar not met." };
      if (outcome === "fix") {
        if (budget.reviewCycles < budget.maxReviewCycles)
          return { state: "execute", stop: false, countCycle: "review", reason: "Review found blocking issues; fixing." };
        // Budget exhausted: ship the PR anyway with findings attached; human is the final gate.
        return { state: "pr", stop: false, reason: "Review budget exhausted; PR will carry findings." };
      }
      return { state: "failed", stop: true, reason: "Review station errored." };

    case "pr":
      if (outcome === "ok") return { state: "done", stop: true, reason: "PR opened." };
      if (outcome === "merge") return { state: "merge_gate", stop: false };
      return { state: "failed", stop: true, reason: "PR station errored." };

    case "merge_gate":
      if (outcome === "ok") return { state: "done", stop: true, reason: "PR merged by the evidence gate." };
      if (outcome === "gate")
        return { state: "awaiting_merge", stop: true, reason: "Merge gate: evidence insufficient; human review + merge required." };
      return { state: "failed", stop: true, reason: "Merge-gate station errored." };

    case "awaiting_merge":
      if (outcome === "merged") return { state: "done", stop: true, reason: "PR merged by human." };
      if (outcome === "closed") return { state: "cancelled", stop: true, reason: "PR closed without merging." };
      return { state: "awaiting_merge", stop: true };

    default:
      return { state, stop: true };
  }
}

/**
 * Resume target to store as `lastStation` when the iteration budget exhausts, or
 * null to leave the item unchanged. Never a state that wedges resume: terminal
 * states are already finished, and an item already in a paused failure
 * (`failed`/`needs_human`) keeps its existing runnable resume target instead of
 * being re-escalated (which would overwrite it with a state the runner breaks on).
 */
export function exhaustionResumeTarget(state: ItemState): ItemState | null {
  if (TERMINAL_STATES.has(state)) return null;
  if (state === "failed" || state === "needs_human") return null;
  return state;
}