import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { statusCommand } from "./commands.js";
import { Store } from "../state/store.js";

let home: string;
let prevHome: string | undefined;
let writes: string[];

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "homonculus-status-test-"));
  prevHome = process.env.HOMONCULUS_HOME;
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
  if (prevHome === undefined) delete process.env.HOMONCULUS_HOME;
  else process.env.HOMONCULUS_HOME = prevHome;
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

describe("statusCommand", () => {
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