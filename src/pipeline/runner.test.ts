import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { parseConfig } from "../config/schema.js";
import type { LoadedConfig } from "../config/load.js";
import type { Forge, IssueComment } from "../forge/github.js";
import { runItem } from "./runner.js";
import type { AgentRuntime, StationRunOptions, StationRunResult } from "../runtime/types.js";
import { Store } from "../state/store.js";
import { git } from "../workspace/git.js";

function sh(cmd: string, cwd: string): void {
  const r = spawnSync(cmd, { cwd, shell: "/bin/bash", encoding: "utf8" });
  if (r.status !== 0) throw new Error(`setup failed: ${cmd}\n${r.stderr}`);
}

interface Harness {
  root: string;
  origin: string;
  home: string;
  store: Store;
  loaded: LoadedConfig;
  cleanup: () => void;
}

let prevHome: string | undefined;

function harness(configOver: Record<string, unknown> = {}, withVerificationSkill = false): Harness {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "homonculus-e2e-"));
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
  if (withVerificationSkill) {
    const skillDir = path.join(root, ".opencode", "skills", "verify-test");
    fs.mkdirSync(path.join(skillDir, "features"), { recursive: true });
    fs.writeFileSync(path.join(skillDir, "SKILL.md"), "---\nname: verify-test\n---\n# Verify test\nLaunch: echo ready\nDrive: echo demo\n");
    fs.writeFileSync(path.join(skillDir, "features", "demo.md"), "# demo\n## Driving it\necho demo\n");
  }
  sh(`git add -A && git commit -m init && git branch -M main && git push origin main`, root);

  const config = parseConfig({
    baseBranch: "main",
    commands: { test: "test -f output.txt" },
    gates: { plan: "approval" },
    verify: { maxFixCycles: 3 },
    ...configOver,
  });
  const configPath = path.join(root, "homonculus.json");
  fs.writeFileSync(configPath, JSON.stringify(config));
  const loaded: LoadedConfig = { config, root, repo: "acme/widget", configPath };
  const store = new Store(path.join(home, "state.db"));
  return {
    root,
    origin,
    home,
    store,
    loaded,
    cleanup: () => {
      store.close();
      fs.rmSync(base, { recursive: true, force: true });
      if (prevHome === undefined) delete process.env.HOMONCULUS_HOME;
      else process.env.HOMONCULUS_HOME = prevHome;
    },
  };
}

/** Mock runtime: returns station-appropriate JSON; execute writes a real file. */
function mockRuntime(opts: { executeWrites?: boolean } = {}): AgentRuntime {
  return {
    async run(o: StationRunOptions): Promise<StationRunResult> {
      const station = o.sessionTitle.split(" ").pop() ?? "";
      let out: unknown;
      if (station === "spec") {
        out = { ready: true, summary: "Add output", spec: "# Spec\nWrite output.txt", questions: [] };
      } else if (station === "plan") {
        out = { title: "Add output file", summary: "write a file", plan: "# Plan\nCreate output.txt", testStrategy: "test -f output.txt", risks: [] };
      } else if (station === "execute") {
        if (opts.executeWrites !== false) fs.writeFileSync(path.join(o.directory, "output.txt"), "done\n");
        out = { summary: "wrote output.txt", changes: ["output.txt"] };
      } else if (station === "review") {
        out = { approved: true, blocking: [], notes: [], review: "looks good" };
      } else if (station === "verify_behavior") {
        out = {
          verdict: "verified",
          summary: "drove the app",
          featuresDriven: ["demo"],
          evidence: [{ feature: "demo", action: "ran it", observed: "expected output", artifact: "behavior-proof.txt" }],
          proof: { command: "echo demo", output: "ok" },
        };
      } else {
        out = {};
      }
      return { sessionId: "ses_mock", messageId: "msg_mock", text: JSON.stringify(out), cost: 0.01, tokensIn: 10, tokensOut: 20 };
    },
    async close() {},
  };
}

function mockForge(comments: IssueComment[] = []): Forge & { comments: IssueComment[]; prs: { title: string }[] } {
  const state = { comments: [...comments], prs: [] as { title: string }[] };
  const forge = {
    ...state,
    owner: "acme",
    name: "widget",
    repo: "acme/widget",
    async getIssue(n: number) {
      return { number: n, title: "Add output file", body: "Please write output.txt", state: "open", labels: [] };
    },
    async defaultBranch() {
      return "main";
    },
    async listComments() {
      return state.comments;
    },
    async comment(_n: number, body: string) {
      const id = 1000 + state.comments.length;
      state.comments.push({ id, body, author: "factory", createdAt: new Date().toISOString() });
      return id;
    },
    async findOpenPR() {
      return null;
    },
    async createPR(o: { title: string }) {
      state.prs.push({ title: o.title });
      return { number: 42, url: "https://github.com/acme/widget/pull/42" };
    },
  };
  return forge as unknown as Forge & { comments: IssueComment[]; prs: { title: string }[] };
}

let active: Harness | null = null;
afterEach(() => {
  active?.cleanup();
  active = null;
});

describe("factory end-to-end (local git, mock runtime/forge)", () => {
  it("auto-approve happy path ships a PR and a real commit", async () => {
    const h = harness();
    active = h;
    const forge = mockForge();
    const item = await runItem(
      { store: h.store, runtime: mockRuntime(), forge, loaded: h.loaded },
      7,
      { autoApprove: true, wait: false },
    );
    expect(item.state).toBe("done");
    expect(item.prUrl).toBe("https://github.com/acme/widget/pull/42");
    expect(forge.prs).toHaveLength(1);
    expect(forge.prs[0]?.title).toBe("Add output file");
    // A real commit landed on the item branch in the origin.
    const branches = git(["branch", "-a"], h.root);
    expect(branches).toContain("homonculus/issue-7");
    const log = git(["log", "--oneline", "origin/homonculus/issue-7"], h.root);
    expect(log).toContain("Add output file");
    // Artifacts were written.
    const artifactDir = path.join(h.home, "items", "acme-widget", "7");
    expect(fs.existsSync(path.join(artifactDir, "spec.md"))).toBe(true);
    expect(fs.existsSync(path.join(artifactDir, "verify.json"))).toBe(true);
  });

  it("stops at the approval gate, then resumes after local approval", async () => {
    const h = harness();
    active = h;
    const forge = mockForge();
    const deps = { store: h.store, runtime: mockRuntime(), forge, loaded: h.loaded };

    const paused = await runItem(deps, 3, { wait: false });
    expect(paused.state).toBe("awaiting_approval");
    expect(paused.planCommentId).not.toBeNull();
    expect(forge.prs).toHaveLength(0);

    // Human approves locally; re-run continues to done.
    h.store.patchItem("acme/widget", 3, { planApproved: true });
    const resumed = await runItem(deps, 3, { wait: false });
    expect(resumed.state).toBe("done");
    expect(forge.prs).toHaveLength(1);
  });

  it("honors a '/homonculus approve' issue comment", async () => {
    const h = harness();
    active = h;
    const forge = mockForge();
    const deps = { store: h.store, runtime: mockRuntime(), forge, loaded: h.loaded };
    const paused = await runItem(deps, 5, { wait: false });
    expect(paused.state).toBe("awaiting_approval");
    // Human approves via issue comment after the plan comment.
    forge.comments.push({ id: paused.planCommentId! + 1, body: "/homonculus approve", author: "human", createdAt: new Date().toISOString() });
    const resumed = await runItem(deps, 5, { wait: false });
    expect(resumed.state).toBe("done");
  });

  it("escalates to needs_human when the fix budget is exhausted", async () => {
    const h = harness({ verify: { maxFixCycles: 0 } });
    active = h;
    const forge = mockForge();
    // execute writes nothing -> test -f output.txt fails -> no budget -> needs_human.
    const item = await runItem(
      { store: h.store, runtime: mockRuntime({ executeWrites: false }), forge, loaded: h.loaded },
      9,
      { autoApprove: true, wait: false },
    );
    expect(item.state).toBe("needs_human");
    expect(forge.prs).toHaveLength(0);
    expect(item.error).toBeTruthy();
  });

  it("rejects and cancels on a '/homonculus reject' comment", async () => {
    const h = harness();
    active = h;
    const forge = mockForge();
    const deps = { store: h.store, runtime: mockRuntime(), forge, loaded: h.loaded };
    const paused = await runItem(deps, 11, { wait: false });
    forge.comments.push({ id: paused.planCommentId! + 1, body: "/homonculus reject too broad", author: "human", createdAt: new Date().toISOString() });
    const resumed = await runItem(deps, 11, { wait: false });
    expect(resumed.state).toBe("cancelled");
    expect(forge.prs).toHaveLength(0);
  });

  it("keeps setup-induced noise out of the shipped commit", async () => {
    // setup dirties a tracked file (like npm's lockfile annotation); the PR must not carry it.
    const h = harness({ commands: { setup: "echo setup-noise >> README.md", test: "test -f output.txt" } });
    active = h;
    const forge = mockForge();
    const item = await runItem(
      { store: h.store, runtime: mockRuntime(), forge, loaded: h.loaded },
      13,
      { autoApprove: true, wait: false },
    );
    expect(item.state).toBe("done");
    const files = git(["show", "--name-only", "--format=", "origin/homonculus/issue-13"], h.root).trim();
    expect(files).toBe("output.txt");
    // The tracked README.md is back to its committed content in the worktree.
    const readme = fs.readFileSync(path.join(item.worktree!, "README.md"), "utf8");
    expect(readme).not.toContain("setup-noise");
  });

  it("behavioral verification with a skill records rung-5 evidence and a decision trail", async () => {
    const h = harness({}, true);
    active = h;
    const forge = mockForge();
    const item = await runItem(
      { store: h.store, runtime: mockRuntime(), forge, loaded: h.loaded },
      1,
      { autoApprove: true, wait: false },
    );
    expect(item.state).toBe("done");
    const evidence = h.store.evidence("acme/widget", 1);
    const behavior = evidence.find((e) => e.station === "verify_behavior");
    expect(behavior?.rung).toBe(5);
    expect(behavior?.verdict).toBe("verified");
    const staticVerify = evidence.find((e) => e.station === "verify");
    expect(staticVerify?.rung).toBe(4);
    const artDir = path.join(h.home, "items", "acme-widget", "1");
    expect(fs.existsSync(path.join(artDir, "behavior.json"))).toBe(true);
    const trail = fs.readFileSync(path.join(artDir, "decisions.tsv"), "utf8");
    expect(trail).toContain("verify_behavior");
    expect(trail.split("\n")[0]).toBe("ts\tphase\tdecision\twhy\tevidence\tresult");
  });

  it("required behavioral verification without a skill escalates to needs_human", async () => {
    const h = harness({ verification: { required: true } });
    active = h;
    const forge = mockForge();
    const item = await runItem(
      { store: h.store, runtime: mockRuntime(), forge, loaded: h.loaded },
      1,
      { autoApprove: true, wait: false },
    );
    expect(item.state).toBe("needs_human");
    expect(forge.prs).toHaveLength(0);
    const behavior = h.store.evidence("acme/widget", 1).find((e) => e.station === "verify_behavior");
    expect(behavior?.verdict).toBe("inconclusive");
  });
});