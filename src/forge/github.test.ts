import { describe, expect, it } from "vitest";
import { aggregateCi, findDecision, PLAN_MARKER, STATUS_MARKER, type CheckRun, type IssueComment } from "./github.js";
import { parseRemoteUrl } from "../workspace/git.js";

const comment = (id: number, body: string): IssueComment => ({
  id,
  body,
  author: "human",
  createdAt: new Date().toISOString(),
});

describe("findDecision", () => {
  it("ignores comments at or before the plan comment", () => {
    expect(findDecision([comment(10, "/homonculus approve")], 10)).toBeNull();
  });

  it("finds an approve command after the plan", () => {
    const d = findDecision([comment(11, "looks good\n/homonculus approve")], 10);
    expect(d?.decision).toBe("approved");
    expect(d?.commentId).toBe(11);
  });

  it("finds a reject command with reason", () => {
    const d = findDecision([comment(12, "/homonculus reject too broad in scope")], 10);
    expect(d?.decision).toBe("rejected");
    expect(d?.reason).toBe("too broad in scope");
  });

  it("ignores factory-authored comments", () => {
    const comments = [
      comment(11, `${PLAN_MARKER}\n/homonculus approve`),
      comment(12, `${STATUS_MARKER}\n/homonculus approve`),
    ];
    expect(findDecision(comments, 10)).toBeNull();
  });

  it("ignores plain prose", () => {
    expect(findDecision([comment(11, "I approve of this generally")], 10)).toBeNull();
  });
});

describe("findDecision latest-wins", () => {
  it("a later approve supersedes an earlier reject", () => {
    const comments = [
      comment(11, "/homonculus reject too broad"),
      comment(12, "/homonculus approve narrowed scope"),
    ];
    const d = findDecision(comments, 10);
    expect(d).toEqual({ decision: "approved", reason: "narrowed scope", commentId: 12 });
  });

  it("a later reject supersedes an earlier approve", () => {
    const comments = [
      comment(11, "/homonculus approve"),
      comment(12, "/homonculus reject changed my mind"),
    ];
    const d = findDecision(comments, 10);
    expect(d).toEqual({ decision: "rejected", reason: "changed my mind", commentId: 12 });
  });

  it("the greatest id wins regardless of array order", () => {
    const comments = [
      comment(12, "/homonculus reject changed my mind"),
      comment(11, "/homonculus approve"),
    ];
    const d = findDecision(comments, 10);
    expect(d).toEqual({ decision: "rejected", reason: "changed my mind", commentId: 12 });
  });

  it("interleaved prose and factory-marked comments do not change the outcome", () => {
    const comments = [
      comment(11, "/homonculus reject too broad"),
      comment(12, "still thinking about it"),
      comment(13, `${STATUS_MARKER}\n/homonculus approve`),
      comment(14, "/homonculus approve narrowed scope"),
      comment(15, `${PLAN_MARKER}\n/homonculus approve`),
      comment(16, "just chatting"),
    ];
    const d = findDecision(comments, 10);
    expect(d).toEqual({ decision: "approved", reason: "narrowed scope", commentId: 14 });
  });

  it("a decision at or before the plan id never wins, even if it is the only one", () => {
    expect(findDecision([comment(10, "/homonculus approve")], 10)).toBeNull();
    expect(findDecision([comment(9, "/homonculus reject")], 10)).toBeNull();
    expect(findDecision([comment(9, "/homonculus reject"), comment(12, "/homonculus approve")], 10)).toEqual({
      decision: "approved",
      reason: "",
      commentId: 12,
    });
  });
});

describe("findDecision authorization", () => {
  const by = (id: number, author: string, body: string): IssueComment => ({
    id,
    body,
    author,
    createdAt: new Date().toISOString(),
  });
  const authorized = (a: string) => a === "alice";

  it("honors a decision from an authorized author", () => {
    expect(findDecision([by(11, "alice", "/homonculus approve")], 10, authorized)).toEqual({
      decision: "approved",
      reason: "",
      commentId: 11,
    });
  });

  it("ignores a decision from an unauthorized author", () => {
    expect(findDecision([by(11, "mallory", "/homonculus approve")], 10, authorized)).toBeNull();
  });

  it("an unauthorized latest decision does not supersede an authorized one", () => {
    const comments = [by(11, "alice", "/homonculus approve"), by(12, "mallory", "/homonculus reject")];
    expect(findDecision(comments, 10, authorized)).toEqual({ decision: "approved", reason: "", commentId: 11 });
  });

  it("without a predicate all authors are accepted (backward compatible)", () => {
    expect(findDecision([by(11, "anyone", "/homonculus approve")], 10)?.commentId).toBe(11);
  });
});

describe("parseRemoteUrl", () => {
  it("parses https URLs", () => {
    expect(parseRemoteUrl("https://github.com/adit-prawira/homonculus.git")).toEqual({
      owner: "adit-prawira",
      name: "homonculus",
    });
    expect(parseRemoteUrl("https://github.com/adit-prawira/homonculus")).toEqual({
      owner: "adit-prawira",
      name: "homonculus",
    });
  });

  it("parses ssh URLs", () => {
    expect(parseRemoteUrl("git@github.com:adit-prawira/homonculus.git")).toEqual({
      owner: "adit-prawira",
      name: "homonculus",
    });
    expect(parseRemoteUrl("ssh://git@github.com/adit-prawira/homonculus.git")).toEqual({
      owner: "adit-prawira",
      name: "homonculus",
    });
  });

  it("returns null for non-github-style URLs", () => {
    expect(parseRemoteUrl("not a url")).toBeNull();
  });
});

const run = (name: string, status: string, conclusion: string | null): CheckRun => ({ name, status, conclusion });

describe("aggregateCi", () => {
  it("no check runs and no commit statuses means no CI", () => {
    expect(aggregateCi([], { state: "pending", totalCount: 0 })).toBe("none");
  });

  it("all green check runs succeed", () => {
    expect(
      aggregateCi([run("a", "completed", "success"), run("b", "completed", "neutral"), run("c", "completed", "skipped")], { state: "pending", totalCount: 0 }),
    ).toBe("success");
  });

  it("any queued or in-progress run is pending", () => {
    expect(aggregateCi([run("a", "completed", "success"), run("b", "in_progress", null)], { state: "pending", totalCount: 0 })).toBe("pending");
    expect(aggregateCi([run("a", "queued", null)], { state: "pending", totalCount: 0 })).toBe("pending");
  });

  it("failure wins over pending: one red check dooms the merge", () => {
    expect(
      aggregateCi([run("a", "completed", "failure"), run("b", "in_progress", null)], { state: "pending", totalCount: 0 }),
    ).toBe("failure");
  });

  it("non-green conclusions on completed runs are failures", () => {
    for (const conclusion of ["failure", "cancelled", "timed_out", "action_required", null]) {
      expect(aggregateCi([run("a", "completed", conclusion)], { state: "pending", totalCount: 0 })).toBe("failure");
    }
  });

  it("combined commit status participates: success, pending, failure", () => {
    expect(aggregateCi([], { state: "success", totalCount: 2 })).toBe("success");
    expect(aggregateCi([], { state: "pending", totalCount: 2 })).toBe("pending");
    expect(aggregateCi([], { state: "failure", totalCount: 2 })).toBe("failure");
    expect(aggregateCi([], { state: "error", totalCount: 2 })).toBe("failure");
  });

  it("a red commit status dooms green check runs", () => {
    expect(aggregateCi([run("a", "completed", "success")], { state: "failure", totalCount: 1 })).toBe("failure");
  });

  it("green check runs with pending commit status wait", () => {
    expect(aggregateCi([run("a", "completed", "success")], { state: "pending", totalCount: 1 })).toBe("pending");
  });
});