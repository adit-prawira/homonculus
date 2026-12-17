import { describe, expect, it } from "vitest";
import { findDecision, PLAN_MARKER, STATUS_MARKER, type IssueComment } from "./github.js";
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