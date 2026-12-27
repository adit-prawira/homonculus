import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { aggregateCi, findDecision, PLAN_MARKER, STATUS_MARKER, type ApprovalDecision, type CheckRun, type IssueComment } from "./github.js";

const PLAN_ID = 100;

type Kind = "approve" | "reject" | "prose" | "marked";

interface GenComment {
  id: number;
  kind: Kind;
  reason: string;
  prose: string;
  marker: string;
  author: string;
}

const AUTHORS = ["alice", "bob", "carol", "human"] as const;

// Reasons must stay single-line: COMMAND_RE's (.*)$ with the m flag stops at JS
// line terminators. Markers are excluded so a decision body is never skipped as
// factory-authored. Prose must never embed the command prefix (case-insensitive).
const reasonArb = fc
  .string()
  .filter((s) => !/[\r\n\u2028\u2029]/.test(s) && !s.includes(PLAN_MARKER) && !s.includes(STATUS_MARKER));
const proseArb = fc.string().filter((s) => !/\/homonculus/i.test(s));

const commentArb: fc.Arbitrary<GenComment> = fc.record({
  id: fc.integer({ min: 0, max: 300 }),
  kind: fc.constantFrom<Kind>("approve", "reject", "prose", "marked"),
  reason: reasonArb,
  prose: proseArb,
  marker: fc.constantFrom(PLAN_MARKER, STATUS_MARKER),
  author: fc.constantFrom(...AUTHORS),
});

// Unique ids are required for permutation invariance.
const commentsArb = fc.uniqueArray(commentArb, { selector: (c) => c.id, maxLength: 40 });

function render(c: GenComment): IssueComment {
  let body: string;
  if (c.kind === "approve") body = `/homonculus approve ${c.reason}`;
  else if (c.kind === "reject") body = `/homonculus reject ${c.reason}`;
  else if (c.kind === "marked") body = `${c.marker}\n/homonculus approve ${c.reason}`;
  else body = c.prose;
  return { id: c.id, body, author: c.author, createdAt: new Date().toISOString() };
}

function renderAll(cs: GenComment[]): IssueComment[] {
  return cs.map(render);
}

/** Qualification is known by construction; the oracle never re-implements COMMAND_RE. */
function oracle(cs: GenComment[]): ApprovalDecision | null {
  let best: GenComment | null = null;
  for (const c of cs) {
    if ((c.kind === "approve" || c.kind === "reject") && c.id > PLAN_ID) {
      if (!best || c.id > best.id) best = c;
    }
  }
  if (!best) return null;
  return {
    decision: best.kind === "approve" ? "approved" : "rejected",
    reason: best.reason.trim(),
    commentId: best.id,
  };
}

describe("findDecision (property)", () => {
  it("equals the max-id oracle over arbitrary comment sequences", () => {
    fc.assert(
      fc.property(commentsArb, (cs) => {
        expect(findDecision(renderAll(cs), PLAN_ID)).toEqual(oracle(cs));
      }),
      { numRuns: 500, seed: 41 },
    );
  });

  it("is invariant under permutation of the input array", () => {
    const shuffledArb = commentsArb.chain((cs) =>
      fc.tuple(fc.constant(cs), fc.shuffledSubarray(cs, { minLength: cs.length, maxLength: cs.length })),
    );
    fc.assert(
      fc.property(shuffledArb, ([cs, shuffled]) => {
        expect(findDecision(renderAll(shuffled), PLAN_ID)).toEqual(findDecision(renderAll(cs), PLAN_ID));
      }),
      { numRuns: 500, seed: 42 },
    );
  });

  it("a qualifying decision with a higher id always supersedes the result", () => {
    fc.assert(
      fc.property(commentsArb, fc.constantFrom<"approve" | "reject">("approve", "reject"), (cs, verb) => {
        const newId = Math.max(PLAN_ID, ...cs.map((c) => c.id)) + 1;
        const extra: GenComment = { id: newId, kind: verb, reason: "final say", prose: "", marker: PLAN_MARKER, author: "human" };
        const expected: ApprovalDecision = {
          decision: verb === "approve" ? "approved" : "rejected",
          reason: "final say",
          commentId: newId,
        };
        expect(findDecision([...renderAll(cs), render(extra)], PLAN_ID)).toEqual(expected);
      }),
      { numRuns: 500, seed: 43 },
    );
  });

  it("appending lower-id comments never changes the result", () => {
    const withExtraArb = commentsArb.chain((cs) => {
      const base = oracle(cs);
      const cap = base ? base.commentId : PLAN_ID;
      return fc.tuple(fc.constant(cs), commentArb.map((c) => ({ ...c, id: Math.min(c.id, cap) })));
    });
    fc.assert(
      fc.property(withExtraArb, ([cs, extra]) => {
        const before = findDecision(renderAll(cs), PLAN_ID);
        const after = findDecision([...renderAll(cs), render(extra)], PLAN_ID);
        expect(after).toEqual(before);
      }),
      { numRuns: 500, seed: 44 },
    );
  });
});

/** Independent oracle: the latest qualifying decision from an authorized author. */
function authorizedOracle(cs: GenComment[], authorized: Set<string>): ApprovalDecision | null {
  let best: GenComment | null = null;
  for (const c of cs) {
    if ((c.kind === "approve" || c.kind === "reject") && c.id > PLAN_ID && authorized.has(c.author)) {
      if (!best || c.id > best.id) best = c;
    }
  }
  if (!best) return null;
  return { decision: best.kind === "approve" ? "approved" : "rejected", reason: best.reason.trim(), commentId: best.id };
}

describe("findDecision authorization (property)", () => {
  const authorizedArb = fc.subarray([...AUTHORS]).map((as) => new Set(as));

  it("equals the latest authorized decision over arbitrary comments and author sets", () => {
    fc.assert(
      fc.property(commentsArb, authorizedArb, (cs, authorized) => {
        expect(findDecision(renderAll(cs), PLAN_ID, (a) => authorized.has(a))).toEqual(authorizedOracle(cs, authorized));
      }),
      { numRuns: 500, seed: 45 },
    );
  });

  it("no unauthorized author ever produces the winning decision", () => {
    fc.assert(
      fc.property(commentsArb, authorizedArb, (cs, authorized) => {
        const d = findDecision(renderAll(cs), PLAN_ID, (a) => authorized.has(a));
        if (!d) return;
        const winner = cs.find((c) => c.id === d.commentId);
        expect(winner !== undefined && authorized.has(winner.author)).toBe(true);
      }),
      { numRuns: 500, seed: 46 },
    );
  });

  it("an empty authorized set never yields a decision", () => {
    fc.assert(
      fc.property(commentsArb, (cs) => {
        expect(findDecision(renderAll(cs), PLAN_ID, () => false)).toBeNull();
      }),
      { numRuns: 200, seed: 47 },
    );
  });
});

const runArb: fc.Arbitrary<CheckRun> = fc.record({
  name: fc.string(),
  status: fc.constantFrom("queued", "in_progress", "completed"),
  conclusion: fc.constantFrom("success", "neutral", "skipped", "failure", "cancelled", "timed_out", "action_required", null),
});
const combinedArb = fc.record({
  state: fc.constantFrom("pending", "success", "failure", "error"),
  totalCount: fc.integer({ min: 0, max: 5 }),
});
const GREEN = new Set(["success", "neutral", "skipped"]);

describe("aggregateCi properties (merge-gate CI floor)", () => {
  it("'none' iff there is no CI signal at all: empty runs and zero statuses", () => {
    fc.assert(
      fc.property(fc.array(runArb, { maxLength: 8 }), combinedArb, (runs, combined) => {
        const noSignal = runs.length === 0 && combined.totalCount === 0;
        expect(aggregateCi(runs, combined) === "none").toBe(noSignal);
      }),
      { numRuns: 300, seed: 47 },
    );
  });

  it("red dooms: any completed non-green run or failed status forces failure, whatever else is pending/green", () => {
    fc.assert(
      fc.property(fc.array(runArb, { maxLength: 8 }), combinedArb, (runs, combined) => {
        const runRed = runs.some((r) => r.status === "completed" && !GREEN.has(r.conclusion ?? ""));
        const statusRed = combined.totalCount > 0 && (combined.state === "failure" || combined.state === "error");
        if (runRed || statusRed) expect(aggregateCi(runs, combined)).toBe("failure");
      }),
      { numRuns: 300, seed: 47 },
    );
  });

  it("adding a red run never improves the verdict (failure is monotone)", () => {
    fc.assert(
      fc.property(fc.array(runArb, { maxLength: 8 }), combinedArb, (runs, combined) => {
        const before = aggregateCi(runs, combined);
        const after = aggregateCi([...runs, { name: "red", status: "completed", conclusion: "failure" }], combined);
        expect(after).toBe("failure");
        if (before === "failure") expect(after).toBe("failure");
      }),
      { numRuns: 300, seed: 47 },
    );
  });
});