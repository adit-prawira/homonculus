import { describe, expect, it } from "vitest";
import { parseConfig } from "./schema.js";

describe("config schema", () => {
  it("accepts an empty config and applies defaults", () => {
    const c = parseConfig({});
    expect(c.intake.label).toBe("homonculus");
    expect(c.gates.plan).toBe("approval");
    expect(c.verify.maxFixCycles).toBe(3);
    expect(c.review.maxReviewCycles).toBe(1);
    expect(c.runtime.stationTimeoutMin).toBe(30);
    expect(c.conventions).toContain("AGENTS.md");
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
});