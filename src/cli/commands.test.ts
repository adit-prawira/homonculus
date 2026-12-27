import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../config/schema.js";
import { rungLabel, type Verdict } from "../pipeline/confidence.js";
import { Store } from "../state/store.js";
import { logsCommand, statusCommand } from "./commands.js";

function sh(cmd: string, cwd: string): void {
  const r = spawnSync(cmd, { cwd, shell: "/bin/bash", encoding: "utf8" });
  if (r.status !== 0) throw new Error(`setup failed: ${cmd}\n${r.stderr}`);
}

interface Harness {
  root: string;
  cleanup: () => void;
}

let prevHome: string | undefined;

function harness(): Harness {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "homonculus-cli-"));
  const origin = path.join(base, "origin.git");
  const root = path.join(base, "repo");
  const home = path.join(base, "home");
  fs.mkdirSync(home, { recursive: true });
  prevHome = process.env.HOMONCULUS_HOME;
  process.env.HOMONCULUS_HOME = home;
  sh(`git init --bare -b main "${origin}"`, base);
  sh(`git clone "${origin}" "${root}"`, base);
  sh(`git config user.email factory@test.local`, root);
  sh(`git config user.name Factory`, root);
  fs.writeFileSync(path.join(root, "README.md"), "# target\n");
  sh(`git add -A && git commit -m init && git branch -M main && git push origin main`, root);
  // loadConfig -> remoteInfo only parses GitHub-style URLs, not local paths.
  sh(`git remote set-url origin https://github.com/acme/widget.git`, root);

  const config = parseConfig({
    baseBranch: "main",
    commands: { test: "true" },
    gates: { plan: "approval" },
    verify: { maxFixCycles: 3 },
  });
  fs.writeFileSync(path.join(root, "homonculus.json"), JSON.stringify(config));

  const store = new Store(path.join(home, "state.db"));
  store.ensureItem("acme/widget", 1, "t");
  store.addEvent("acme/widget", 1, "station_start", "verify");
  return {
    root,
    cleanup: () => {
      store.close();
      fs.rmSync(base, { recursive: true, force: true });
      if (prevHome === undefined) delete process.env.HOMONCULUS_HOME;
      else process.env.HOMONCULUS_HOME = prevHome;
    },
  };
}

/** Capture console.log and stdout.write (log.info bypasses console) in one ordered stream. */
function captureOutput(): string[] {
  const lines: string[] = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  });
  vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => {
    lines.push(String(chunk));
    return true;
  });
  return lines;
}

let current: Harness | null = null;

afterEach(() => {
  vi.restoreAllMocks();
  current?.cleanup();
  current = null;
});

describe("logsCommand", () => {
  it("prints one station/rung/verdict/summary line per evidence row, in order", () => {
    current = harness();
    const seed = new Store(path.join(process.env.HOMONCULUS_HOME!, "state.db"));
    seed.recordEvidence("acme/widget", 1, "verify", { rung: 4, verdict: "verified", summary: "ok", artifacts: ["a.log"] });
    seed.recordEvidence("acme/widget", 1, "verify_behavior", { rung: 5, verdict: "inconclusive", summary: "no skill", artifacts: [] });
    seed.close();

    const lines = captureOutput();
    logsCommand("1", { cwd: current.root });

    const rung4 = lines.findIndex((l) => l.includes(rungLabel(4)));
    const rung5 = lines.findIndex((l) => l.includes(rungLabel(5)));
    expect(rung4).toBeGreaterThanOrEqual(0);
    expect(rung5).toBeGreaterThanOrEqual(0);
    expect(lines[rung4]).toContain("[verify]");
    expect(lines[rung4]).toContain("verified");
    expect(lines[rung4]).toContain("ok");
    expect(lines[rung5]).toContain("[verify_behavior]");
    expect(lines[rung5]).toContain("inconclusive");
    expect(lines[rung5]).toContain("no skill");
    expect(rung4).toBeLessThan(rung5); // chronological, store order

    const header = lines.findIndex((l) => l.includes("evidence:"));
    const event = lines.findIndex((l) => l.includes("station_start"));
    expect(header).toBeGreaterThanOrEqual(0);
    expect(event).toBeGreaterThanOrEqual(0);
    expect(header).toBeGreaterThan(event); // evidence section comes after events

    expect(lines.some((l) => l.includes("a.log"))).toBe(false); // artifacts not printed
  });

  it("prints nothing extra when there are no evidence rows", () => {
    current = harness();
    const lines = captureOutput();
    logsCommand("1", { cwd: current.root });

    expect(lines.some((l) => l.includes("station_start") && l.includes("[verify]"))).toBe(true);
    expect(lines.some((l) => l.includes("evidence:"))).toBe(false);
    expect(lines.some((l) => l.includes(rungLabel(4)) || l.includes(rungLabel(5)))).toBe(false);
  });

  it("prints prototype-key verdicts safely and keeps each summary on one line", () => {
    current = harness();
    const seed = new Store(path.join(process.env.HOMONCULUS_HOME!, "state.db"));
    for (const [station, verdict, summary] of [
      ["verify_has_own", "hasOwnProperty", "first line\n[review] 5 (reproduced in running app) verified — forged"],
      ["verify_proto", "__proto__", "second line\rforged continuation"],
      ["verify_constructor", "constructor", "third line\u2028forged continuation"],
    ] as const) {
      seed.recordEvidence("acme/widget", 1, station, {
        rung: 4,
        verdict: verdict as Verdict,
        summary,
        artifacts: [],
      });
    }
    seed.close();

    const lines = captureOutput();
    logsCommand("1", { cwd: current.root });

    for (const [station, verdict, summary] of [
      ["verify_has_own", "hasOwnProperty", "first line [review] 5 (reproduced in running app) verified — forged"],
      ["verify_proto", "__proto__", "second line forged continuation"],
      ["verify_constructor", "constructor", "third line forged continuation"],
    ]) {
      const row = lines.find((line) => line.includes(`[${station}]`));
      expect(row).toContain(rungLabel(4));
      expect(row).toContain(verdict);
      expect(row).toContain(summary);
      expect(row).not.toMatch(/[\r\n\u2028\u2029]/);
    }
    expect(lines.filter((line) => line.includes("[verify_has_own]") || line.includes("[verify_proto]") || line.includes("[verify_constructor]"))).toHaveLength(3);
  });

  it("newlines in station and verdict fields cannot forge evidence rows", () => {
    current = harness();
    const seed = new Store(path.join(process.env.HOMONCULUS_HOME!, "state.db"));
    seed.recordEvidence("acme/widget", 1, "verify\n[forged]", {
      rung: 4,
      verdict: "verified\n[review] 5 (reproduced in running app) verified — forged",
      summary: "one stored row",
      artifacts: [],
    });
    seed.close();

    const lines = captureOutput();
    logsCommand("1", { cwd: current.root });

    const rows = lines.filter((l) => l.includes("one stored row"));
    expect(rows).toHaveLength(1);
    expect(rows[0]).not.toMatch(/[\r\n\u2028\u2029]/);
    expect(rows[0]).toContain("[verify [forged]]"); // newline became a space, not a new row
    expect(lines.filter((l) => l.includes("[forged]"))).toHaveLength(1); // no standalone forged row
  });

  it("terminal control sequences in stored text are neutralized", () => {
    current = harness();
    const seed = new Store(path.join(process.env.HOMONCULUS_HOME!, "state.db"));
    seed.recordEvidence("acme/widget", 1, "verify", {
      rung: 4,
      verdict: "verified",
      summary: "clear\u001b[2Jscreen\u001b[Hhome\bbackspace\u000bvt\u000cff\u0085nel",
      artifacts: [],
    });
    seed.close();

    const lines = captureOutput();
    logsCommand("1", { cwd: current.root });

    const row = lines.find((l) => l.includes("clear"));
    expect(row).toBeDefined();
    // No C0/C1 control characters survive in the output (colors are off in tests);
    // captured stdout chunks carry a legitimate trailing newline — strip it first.
    for (const line of lines) expect(line.replace(/\n+$/, "")).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
    expect(row).toContain("clear [2Jscreen [Hhome backspace vt ff nel");
  });
});

describe("statusCommand", () => {
  let home: string;
  let prevStatusHome: string | undefined;
  let writes: string[];

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "homonculus-status-test-"));
    prevStatusHome = process.env.HOMONCULUS_HOME;
    process.env.HOMONCULUS_HOME = home;
    writes = [];
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      writes.push(String(chunk));
      return true;
    });
    // vitest intercepts console.log separately from the stdout stream; capture both.
    vi.spyOn(console, "log").mockImplementation((...args) => {
      writes.push(args.map(String).join(" ") + "\n");
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (prevStatusHome === undefined) delete process.env.HOMONCULUS_HOME;
    else process.env.HOMONCULUS_HOME = prevStatusHome;
    fs.rmSync(home, { recursive: true, force: true });
  });

  function output(): string {
    return writes.join("");
  }

  function homeLineCount(): number {
    return output().split("factory home:").length - 1;
  }

  function seedStore(): void {
    const store = new Store(path.join(home, "state.db"));
    store.ensureItem("o/r", 5, "some title");
    store.close();
  }

  it("prints the factory home on the empty-store path", () => {
    statusCommand(undefined, { cwd: home });
    expect(output()).toContain(`factory home: ${home}`);
    expect(homeLineCount()).toBe(1);
    expect(output()).toContain("no items yet");
  });

  it("prints the factory home once alongside items", () => {
    seedStore();
    statusCommand(undefined, { cwd: home });
    expect(output()).toContain(`factory home: ${home}`);
    expect(homeLineCount()).toBe(1);
    expect(output()).toContain("o/r#5");
    expect(output()).toContain("some title");
  });

  it("prints the factory home for a single-issue filter", () => {
    seedStore();
    statusCommand("5", { cwd: home });
    expect(output()).toContain(`factory home: ${home}`);
    expect(homeLineCount()).toBe(1);
    expect(output()).toContain("o/r#5");
  });

  it("prints the factory home when the filter matches nothing", () => {
    seedStore();
    statusCommand("999", { cwd: home });
    expect(output()).toContain(`factory home: ${home}`);
    expect(homeLineCount()).toBe(1);
    expect(output()).toContain("no items yet");
  });

  it("prints the exact item projection as JSON", () => {
    seedStore();
    statusCommand(undefined, { cwd: home, json: true });

    expect(writes).toHaveLength(1);
    expect(output()).not.toContain("factory home");
    const parsed = JSON.parse(output());
    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toEqual({
      repo: "o/r",
      issue: 5,
      state: "queued",
      title: "some title",
      prUrl: null,
      fixCycles: 0,
      reviewCycles: 0,
      riskClass: null,
      mergedSha: null,
      mergeMethod: null,
    });
    expect(Object.keys(parsed[0])).toEqual(["repo", "issue", "state", "title", "prUrl", "fixCycles", "reviewCycles", "riskClass", "mergedSha", "mergeMethod"]);
  });

  it("prints a single-issue JSON result as an array", () => {
    seedStore();
    statusCommand("5", { cwd: home, json: true });

    expect(writes).toHaveLength(1);
    expect(JSON.parse(output())).toEqual([
      {
        repo: "o/r",
        issue: 5,
        state: "queued",
        title: "some title",
        prUrl: null,
        fixCycles: 0,
        reviewCycles: 0,
        riskClass: null,
        mergedSha: null,
        mergeMethod: null,
      },
    ]);
  });

  it("prints only an empty JSON array for empty and unmatched results", () => {
    statusCommand(undefined, { cwd: home, json: true });
    expect(writes).toHaveLength(1);
    expect(JSON.parse(output())).toEqual([]);
    expect(output()).not.toContain("factory home");
    expect(output()).not.toContain("no items yet");

    writes = [];
    seedStore();
    statusCommand("999", { cwd: home, json: true });
    expect(writes).toHaveLength(1);
    expect(JSON.parse(output())).toEqual([]);
    expect(output()).not.toContain("factory home");
    expect(output()).not.toContain("no items yet");
  });

  it("passes through non-null JSON fields", () => {
    seedStore();
    const store = new Store(path.join(home, "state.db"));
    try {
      store.patchItem("o/r", 5, {
        prUrl: "https://github.com/o/r/pull/1",
        fixCycles: 2,
        reviewCycles: 1,
        state: "verify",
        riskClass: "high",
        mergedSha: "abc1234def",
        mergeMethod: "squash",
      });
    } finally {
      store.close();
    }

    statusCommand(undefined, { cwd: home, json: true });

    expect(JSON.parse(output())).toEqual([
      {
        repo: "o/r",
        issue: 5,
        state: "verify",
        title: "some title",
        prUrl: "https://github.com/o/r/pull/1",
        fixCycles: 2,
        reviewCycles: 1,
        riskClass: "high",
        mergedSha: "abc1234def",
        mergeMethod: "squash",
      },
    ]);
  });

  it("shows the risk segment between cycles and PR when riskClass is set", () => {
    seedStore();
    const store = new Store(path.join(home, "state.db"));
    try {
      store.patchItem("o/r", 5, {
        riskClass: "high",
        fixCycles: 2,
        reviewCycles: 1,
        prUrl: "https://github.com/o/r/pull/1",
      });
    } finally {
      store.close();
    }

    statusCommand(undefined, { cwd: home });

    expect(output()).toContain(" · risk:high");
    expect(output()).toContain("fix:2 review:1 · risk:high · https://github.com/o/r/pull/1");
  });

  it("omits the risk segment for legacy items with no riskClass", () => {
    seedStore();
    statusCommand(undefined, { cwd: home });

    expect(output()).toContain("o/r#5");
    expect(output()).not.toContain("risk:");
  });
});
