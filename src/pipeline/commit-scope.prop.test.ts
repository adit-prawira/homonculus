import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../config/schema.js";
import type { LoadedConfig } from "../config/load.js";
import type { Forge } from "../forge/github.js";
import { runItem } from "./runner.js";
import type { AgentRuntime, StationRunOptions, StationRunResult } from "../runtime/types.js";
import { Store } from "../state/store.js";
import { git } from "../workspace/git.js";

function sh(cmd: string, cwd: string): void {
  const r = spawnSync(cmd, { cwd, shell: "/bin/bash", encoding: "utf8" });
  if (r.status !== 0) throw new Error(`setup failed: ${cmd}\n${r.stderr}`);
}

/** Fresh target repo + bare origin + isolated factory home. */
function makeHarness(dirtFile: string, execFile: string) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "homonculus-prop-"));
  const origin = path.join(base, "origin.git");
  const root = path.join(base, "repo");
  const home = path.join(base, "home");
  fs.mkdirSync(home, { recursive: true });
  sh(`git init --bare -b main "${origin}"`, base);
  sh(`git clone "${origin}" "${root}"`, base);
  sh(`git config user.email p@t.local`, root);
  sh(`git config user.name P`, root);
  fs.writeFileSync(path.join(root, "a.txt"), "a\n");
  fs.writeFileSync(path.join(root, "b.txt"), "b\n");
  fs.writeFileSync(path.join(root, "README.md"), "# repo\n");
  fs.writeFileSync(path.join(root, ".gitignore"), "node_modules/\n");
  sh(`git add -A && git commit -m init && git branch -M main && git push origin main`, root);
  const config = parseConfig({
    baseBranch: "main",
    commands: { setup: `echo dirt >> ${dirtFile}`, test: `test -f ${execFile}` },
    gates: { plan: "approval" },
  });
  const loaded: LoadedConfig = { config, root, repo: "acme/widget", configPath: path.join(root, "homonculus.json") };
  const store = new Store(path.join(home, "state.db"));
  return { base, root, home, store, loaded };
}

function mockRuntime(
  execFile: string,
  execContent: string,
  postDirt?: { target: string; stray: boolean },
): AgentRuntime {
  return {
    async run(o: StationRunOptions): Promise<StationRunResult> {
      const station = o.sessionTitle.split(" ").pop() ?? "";
      let out: unknown;
      if (station === "spec") out = { ready: true, summary: "s", spec: "# spec", questions: [] };
      else if (station === "plan") out = { title: "Add file", summary: "s", plan: "# plan", testStrategy: "t", risks: [] };
      else if (station === "execute") {
        const file = path.join(o.directory, execFile);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, execContent);
        out = { summary: "wrote file", changes: [execFile] };
      } else if (station === "review") {
        // Post-execute contamination: a later station dirties the worktree before approving.
        if (postDirt) {
          fs.appendFileSync(path.join(o.directory, postDirt.target), "post-dirt\n");
          if (postDirt.stray) fs.writeFileSync(path.join(o.directory, "stray-post.txt"), "junk\n");
        }
        out = { approved: true, blocking: [], notes: [], review: "ok" };
      } else out = {};
      return { sessionId: "s", messageId: "m", text: JSON.stringify(out), cost: 0, tokensIn: 0, tokensOut: 0 };
    },
    async close() {},
  };
}

function mockForge(): Forge {
  return {
    owner: "acme",
    name: "widget",
    repo: "acme/widget",
    async getIssue(n: number) {
      return { number: n, title: "Add file", body: "b", state: "open", labels: [] };
    },
    async defaultBranch() {
      return "main";
    },
    async listComments() {
      return [];
    },
    async comment() {
      return 1;
    },
    async findOpenPR() {
      return null;
    },
    async createPR() {
      return { number: 1, url: "https://github.com/acme/widget/pull/1" };
    },
  } as unknown as Forge;
}

describe("commit scope conservation (property)", () => {
  it("ships exactly the execute changes, never setup noise, for arbitrary dirt/files", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          dirtFile: fc.constantFrom("a.txt", "b.txt", "README.md"),
          execFile: fc.constantFrom("out1.txt", "out2.txt", "nested/out3.txt"),
          execContent: fc.string(),
          dirtTarget: fc.constantFrom("a.txt", "b.txt", "README.md"),
          stray: fc.boolean(),
        }),
        async ({ dirtFile, execFile, execContent, dirtTarget, stray }) => {
          const prevHome = process.env.HOMONCULUS_HOME;
          const h = makeHarness(dirtFile, execFile);
          process.env.HOMONCULUS_HOME = h.home;
          try {
            const item = await runItem(
              {
                store: h.store,
                runtime: mockRuntime(execFile, execContent, { target: dirtTarget, stray }),
                forge: mockForge(),
                loaded: h.loaded,
              },
              1,
              { autoApprove: true, wait: false },
            );
            expect(item.state).toBe("done");
            const files = git(["show", "--name-only", "--format=", "origin/homonculus/issue-1"], h.root)
              .split("\n")
              .map((s) => s.trim())
              .filter(Boolean);
            // Independent oracle: the commit's file set equals exactly the execute file set.
            expect(files).toEqual([execFile]);
            expect(files).not.toContain(dirtFile);
          } finally {
            h.store.close();
            fs.rmSync(h.base, { recursive: true, force: true });
            if (prevHome === undefined) delete process.env.HOMONCULUS_HOME;
            else process.env.HOMONCULUS_HOME = prevHome;
          }
        },
      ),
      { numRuns: 20, seed: 42 },
    );
  }, 60_000);

  it("locks the original incident: npm-style tracked-file dirt stays out of the commit", async () => {
    const prevHome = process.env.HOMONCULUS_HOME;
    const h = makeHarness("a.txt", "output.txt");
    process.env.HOMONCULUS_HOME = h.home;
    try {
      const item = await runItem(
        { store: h.store, runtime: mockRuntime("output.txt", "done\n"), forge: mockForge(), loaded: h.loaded },
        1,
        { autoApprove: true, wait: false },
      );
      expect(item.state).toBe("done");
      const files = git(["show", "--name-only", "--format=", "origin/homonculus/issue-1"], h.root).trim();
      expect(files).toBe("output.txt");
    } finally {
      h.store.close();
      fs.rmSync(h.base, { recursive: true, force: true });
      if (prevHome === undefined) delete process.env.HOMONCULUS_HOME;
      else process.env.HOMONCULUS_HOME = prevHome;
    }
  });
});