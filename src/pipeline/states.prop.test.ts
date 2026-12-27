import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { exhaustionResumeTarget, ITEM_STATES, PAUSED_STATES, TERMINAL_STATES, type ItemState } from "./states.js";

// Independent oracle: the states the runner can resume from. This mirrors the
// resume break rule in runner.ts (terminal, or paused other than the polling
// gates awaiting_approval/awaiting_merge, breaks immediately) — NOT the escalation
// implementation. A resume target outside this set wedges resume: the runner
// restores it and breaks without progress.
function resumable(s: ItemState): boolean {
  return !TERMINAL_STATES.has(s) && !(PAUSED_STATES.has(s) && s !== "awaiting_approval" && s !== "awaiting_merge");
}

const stateArb = fc.constantFrom(...ITEM_STATES);

describe("exhaustionResumeTarget", () => {
  it("for every state at exhaustion, the stored resume target is null or resumable — never a wedge state", () => {
    fc.assert(
      fc.property(stateArb, (state) => {
        const target = exhaustionResumeTarget(state);
        // null = leave the item unchanged, preserving its existing runnable target.
        if (target === null) return;
        expect(resumable(target)).toBe(true);
      }),
    );
  });

  it("a paused-failure state at exhaustion is left unchanged, never stored as lastStation", () => {
    fc.assert(
      fc.property(fc.constantFrom<ItemState>("failed", "needs_human"), (state) => {
        expect(exhaustionResumeTarget(state)).toBeNull();
      }),
    );
  });

  it("resumable states (active stations, queued, gate) remain their own resume target", () => {
    fc.assert(
      fc.property(stateArb.filter((s) => resumable(s)), (state) => {
        expect(exhaustionResumeTarget(state)).toBe(state);
      }),
    );
  });
});