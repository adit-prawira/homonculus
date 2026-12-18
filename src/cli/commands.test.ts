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
});
