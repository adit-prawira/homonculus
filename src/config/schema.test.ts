import { describe, expect, it } from "vitest";
import { parseConfig } from "./schema.js";

describe("config schema", () => {
  it("accepts an empty config and applies defaults", () => {
    const c = parseConfig({});
    expect(c.intake.label).toBe("homonculus");
    expect(c.gates.plan).toBe("human");
    expect(c.verify.maxFixCycles).toBe(3);
    expect(c.review.maxReviewCycles).toBe(1);
    expect(c.review.mode).toBe("single");
    expect(c.review.adversaries).toEqual({ count: 3, models: [] });
    expect(c.runtime.stationTimeoutMin).toBe(30);
    expect(c.conventions).toContain("AGENTS.md");
    expect(c.intake.approvers).toEqual([]);
  });

  it("accepts an intake.approvers allowlist and keeps other intake defaults", () => {
    const c = parseConfig({ intake: { approvers: ["alice", "bob"] } });
    expect(c.intake.approvers).toEqual(["alice", "bob"]);
    expect(c.intake.label).toBe("homonculus");
    expect(c.intake.pollIntervalSec).toBe(60);
  });

  it("gates.plan: human | evidence, with 'approval' as a legacy alias for human", () => {
    expect(parseConfig({ gates: { plan: "human" } }).gates.plan).toBe("human");
    expect(parseConfig({ gates: { plan: "evidence" } }).gates.plan).toBe("evidence");
    expect(parseConfig({ gates: { plan: "approval" } }).gates.plan).toBe("human");
    expect(() => parseConfig({ gates: { plan: "auto" } })).toThrow();
  });

  it("gates.merge defaults to human (off) and accepts evidence; mergeMethod defaults to squash", () => {
    const c = parseConfig({});
    expect(c.gates.merge).toBe("human");
    expect(c.gates.mergeMethod).toBe("squash");
    expect(parseConfig({ gates: { merge: "evidence" } }).gates.merge).toBe("evidence");
    expect(parseConfig({ gates: { merge: "evidence", mergeMethod: "rebase" } }).gates.mergeMethod).toBe("rebase");
    expect(() => parseConfig({ gates: { merge: "auto" } })).toThrow();
    expect(() => parseConfig({ gates: { mergeMethod: "merge" } })).toThrow();
  });

  it("keeps arbitrary language commands", () => {
    const c = parseConfig({ commands: { setup: "cargo fetch", test: "cargo test", lint: "cargo clippy" } });
    expect(c.commands.test).toBe("cargo test");
  });

  it("rejects unknown keys and bad values", () => {
    expect(() => parseConfig({ bogus: 1 })).toThrow();
    expect(() => parseConfig({ gates: { plan: "yolo" } })).toThrow();
    expect(() => parseConfig({ verify: { maxFixCycles: -1 } })).toThrow();
    expect(() => parseConfig({ repo: "not-a-repo" })).toThrow();
  });

  it("accepts per-station model overrides", () => {
    const c = parseConfig({ model: "opencode-go/gpt-6-luna", stations: { execute: { model: "opencode-go/kimi-k3.1-pro" } } });
    expect(c.stations.execute?.model).toBe("opencode-go/kimi-k3.1-pro");
  });

  it("accepts adversarial review config with a model pool", () => {
    const c = parseConfig({
      review: {
        mode: "adversarial",
        adversaries: { models: ["opencode-go/kimi-k3.1-pro#high", "opencode-go/gpt-6-luna#high"] },
      },
    });
    expect(c.review.mode).toBe("adversarial");
    expect(c.review.adversaries.models).toHaveLength(2);
    expect(c.review.adversaries.count).toBe(3);
  });

  it("rejects malformed model references at load time (fail before credits are spent)", () => {
    expect(() => parseConfig({ model: "bash" })).toThrow();
    expect(() => parseConfig({ model: "provider-only" })).toThrow();
    expect(() => parseConfig({ model: "provider/" })).toThrow();
    expect(() => parseConfig({ stations: { execute: { model: "no-slash" } } })).toThrow();
    expect(() => parseConfig({ review: { adversaries: { models: ["ok/model", "bad"] } } })).toThrow();
    expect(() => parseConfig({ review: { mode: "yolo" } })).toThrow();
    expect(() => parseConfig({ review: { adversaries: { count: 0 } } })).toThrow();
    expect(() => parseConfig({ review: { adversaries: { count: 6 } } })).toThrow();
  });
});