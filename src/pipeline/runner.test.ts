import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { parseConfig } from "../config/schema.js";
import { worktreePath } from "../config/paths.js";
import type { LoadedConfig } from "../config/load.js";
import type { Forge, IssueComment } from "../forge/github.js";
import { STATUS_MARKER } from "../forge/github.js";
import { runItem } from "./runner.js";
import { mergeGateTiming } from "../stations/merge-gate.js";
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
function mockRuntime(
  opts: {
    executeWrites?: boolean;
    proofInWorktree?: boolean;
    onBehavior?: (worktree: string, artifactsDir: string) => void;
    onReview?: (worktree: string) => void;
    planJudgeRisk?: "low" | "medium" | "high";
    reviewApproved?: boolean;
  } = {},
): AgentRuntime {
  return {
    async run(o: StationRunOptions): Promise<StationRunResult> {
      const station = o.sessionTitle.split(" ").pop() ?? "";
      let out: unknown;
      if (station === "spec") {
        out = { ready: true, summary: "Add output", spec: "# Spec\nWrite output.txt", questions: [] };
      } else if (station === "plan") {
        out = { title: "Add output file", summary: "write a file", plan: "# Plan\nCreate output.txt", testStrategy: "test -f output.txt", risks: [] };
      } else if (station === "plan_judge") {
        out = { risk: opts.planJudgeRisk ?? "low", planSound: true, findings: [], probes: [], summary: "plan sound" };
      } else if (station === "execute") {
        if (opts.executeWrites !== false) fs.writeFileSync(path.join(o.directory, "output.txt"), "done\n");
        out = { summary: "wrote output.txt", changes: ["output.txt"] };
      } else if (station === "review") {
        opts.onReview?.(o.directory);
        const approved = opts.reviewApproved ?? true;
        out = { approved, blocking: approved ? [] : ["blocking bug"], notes: [], review: approved ? "looks good" : "found a bug" };
      } else if (station === "verify_behavior") {
        // The artifact-existence floor requires the claimed proof file to really exist.
        const dir = o.prompt.match(/Write proof artifacts into: (.+)/)?.[1]?.trim();
        if (!dir) throw new Error("mock: behavior prompt lacks artifacts dir line");
        const proofDir = opts.proofInWorktree ? o.directory : dir;
        fs.mkdirSync(proofDir, { recursive: true });
        fs.writeFileSync(path.join(proofDir, "behavior-proof.txt"), "proof\n");
        opts.onBehavior?.(o.directory, dir);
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

interface MockMergeOpts {
  /** Lazy PR head sha; defaults to a sentinel. Evidence-mode tests bind the real worktree HEAD. */
  headSha?: () => string;
  /** CI behavior on the PR head. "pendingOnce" flips to success after the first poll. */
  ci?: "none" | "success" | "failure" | "pending" | "pendingOnce";
  /** HTTP status mergePR throws (GitHub refusal). */
  refuse?: number;
}

function mockForge(
  comments: IssueComment[] = [],
  onListComments?: () => void,
  collaborators?: Set<string>,
  mergeOpts: MockMergeOpts = {},
): Forge & {
  comments: IssueComment[];
  prs: { title: string }[];
  merges: { number: number; method: string; sha: string }[];
  prState: { state: string; merged: boolean; mergeCommitSha: string | null };
  ciCalls: number;
} {
  const state = {
    comments: [...comments],
    prs: [] as { title: string }[],
    merges: [] as { number: number; method: string; sha: string }[],
    prState: { state: "open", merged: false, mergeCommitSha: null as string | null },
    ciCalls: 0,
  };
  const ci = mergeOpts.ci ?? "none";
  const forge = {
    ...state,
    // Getter: ciCalls is a number, so the spread above copies it by value; the
    // live counter must be read through state.
    get ciCalls() {
      return state.ciCalls;
    },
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
      onListComments?.();
      return state.comments;
    },
    async comment(_n: number, body: string) {
      const id = 1000 + state.comments.length;
      state.comments.push({ id, body, author: "factory", createdAt: new Date().toISOString() });
      return id;
    },
    async isCollaborator(username: string) {
      // Permissive by default so pre-authorization tests stay green; pass a set to restrict.
      return collaborators ? collaborators.has(username.toLowerCase()) : true;
    },
    async findOpenPR() {
      return null;
    },
    async createPR(o: { title: string }) {
      state.prs.push({ title: o.title });
      return { number: 42, url: "https://github.com/acme/widget/pull/42" };
    },
    async getPR(n: number) {
      return {
        number: n,
        url: "https://github.com/acme/widget/pull/42",
        state: state.prState.state,
        merged: state.prState.merged,
        headSha: mergeOpts.headSha ? mergeOpts.headSha() : "mock-head-sha",
        mergeCommitSha: state.prState.mergeCommitSha,
        mergeable: true,
        mergeableState: "clean",
      };
    },
    async checkRuns() {
      state.ciCalls++;
      if (ci === "success") return [{ name: "ci", status: "completed", conclusion: "success" }];
      if (ci === "failure") return [{ name: "ci", status: "completed", conclusion: "failure" }];
      if (ci === "pending") return [{ name: "ci", status: "in_progress", conclusion: null }];
      if (ci === "pendingOnce") {
        return state.ciCalls === 1
          ? [{ name: "ci", status: "in_progress", conclusion: null }]
          : [{ name: "ci", status: "completed", conclusion: "success" }];
      }
      return [];
    },
    async combinedStatus() {
      return { state: "pending", totalCount: 0 };
    },
    async mergePR(n: number, o: { method: string; sha: string }) {
      if (mergeOpts.refuse) {
        const err = new Error("GitHub refused the merge") as Error & { status: number };
        err.status = mergeOpts.refuse;
        throw err;
      }
      state.merges.push({ number: n, method: o.method, sha: o.sha });
      state.prState.merged = true;
      state.prState.mergeCommitSha = "merge-commit-sha";
      return { sha: "merge-commit-sha" };
    },
  };
  return forge as unknown as Forge & {
    comments: IssueComment[];
    prs: { title: string }[];
    merges: { number: number; method: string; sha: string }[];
    prState: { state: string; merged: boolean; mergeCommitSha: string | null };
    ciCalls: number;
  };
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
    // An intentional --no-wait pause is not an escalation.
    expect(forge.comments.some((c) => c.body.includes("needs human attention"))).toBe(false);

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

  it("acceptance: behavior-station dirt is restored out; the commit ships exactly the execute changes", async () => {
    const h = harness({}, true);
    active = h;
    const forge = mockForge();
    const item = await runItem(
      {
        store: h.store,
        runtime: mockRuntime({
          onBehavior: (worktree) => {
            fs.appendFileSync(path.join(worktree, "README.md"), "behavior-dirt\n");
            fs.writeFileSync(path.join(worktree, "stray.txt"), "junk\n");
          },
        }),
        forge,
        loaded: h.loaded,
      },
      60,
      { autoApprove: true, wait: false },
    );
    expect(item.state, item.error ?? "no error detail").toBe("done");
    const files = git(["show", "--name-only", "--format=", "origin/homonculus/issue-60"], h.root).trim();
    expect(files).toBe("output.txt");
    expect(fs.existsSync(path.join(item.worktree!, "stray.txt"))).toBe(false);
    expect(fs.readFileSync(path.join(item.worktree!, "README.md"), "utf8")).toBe("# target\n");
    const behavior = h.store.evidence("acme/widget", 60).find((e) => e.station === "verify_behavior");
    expect(behavior?.rung).toBe(5);
    expect(behavior?.verdict).toBe("verified");
  });

  it("preserves verified worktree-relative proof files outside the restored worktree", async () => {
    const h = harness({}, true);
    active = h;
    const item = await runItem(
      { store: h.store, runtime: mockRuntime({ proofInWorktree: true }), forge: mockForge(), loaded: h.loaded },
      65,
      { autoApprove: true, wait: false },
    );
    expect(item.state, item.error ?? "no error detail").toBe("done");
    expect(fs.existsSync(path.join(item.worktree!, "behavior-proof.txt"))).toBe(false);
    // Preserved into a dedicated subdir (never clobbering factory artifacts), outside the worktree.
    const proofDir = path.join(h.home, "items", "acme-widget", "65", "behavior-proof");
    const preserved = fs.readdirSync(proofDir).map((f) => path.join(proofDir, f));
    expect(preserved.some((f) => fs.readFileSync(f, "utf8") === "proof\n")).toBe(true);
    const behavior = h.store.evidence("acme/widget", 65).find((e) => e.station === "verify_behavior");
    expect(behavior?.verdict).toBe("verified");
  });

  it("VERIFY-station dirt is restored out; commit scope is conserved", async () => {
    const h = harness({
      commands: { test: "test -f output.txt && echo verify-dirt >> README.md && echo stray > stray-verify.txt" },
    });
    active = h;
    const forge = mockForge();
    const item = await runItem(
      { store: h.store, runtime: mockRuntime(), forge, loaded: h.loaded },
      61,
      { autoApprove: true, wait: false },
    );
    expect(item.state, item.error ?? "no error detail").toBe("done");
    const files = git(["show", "--name-only", "--format=", "origin/homonculus/issue-61"], h.root).trim();
    expect(files).toBe("output.txt");
    expect(fs.existsSync(path.join(item.worktree!, "stray-verify.txt"))).toBe(false);
    expect(fs.readFileSync(path.join(item.worktree!, "README.md"), "utf8")).toBe("# target\n");
  });

  it("fix-cycle EXECUTE starts from its prior baseline, not earlier VERIFY contamination", async () => {
    const h = harness();
    active = h;
    const marker = path.join(h.home, "verify-ran-once");
    const item = await runItem(
      {
        store: h.store,
        runtime: mockRuntime(),
        forge: mockForge(),
        loaded: {
          ...h.loaded,
          config: parseConfig({
            ...h.loaded.config,
            commands: {
              test: `if [ ! -f "${marker}" ]; then touch "${marker}"; echo verify-dirt >> README.md; echo stray > stray-fix.txt; exit 1; fi; test -f output.txt`,
            },
            verify: { maxFixCycles: 1 },
          }),
        },
      },
      68,
      { autoApprove: true, wait: false },
    );
    expect(item.state, item.error ?? "no error detail").toBe("done");
    expect(git(["show", "--name-only", "--format=", "origin/homonculus/issue-68"], h.root).trim()).toBe("output.txt");
    expect(fs.readFileSync(path.join(item.worktree!, "README.md"), "utf8")).toBe("# target\n");
    expect(fs.existsSync(path.join(item.worktree!, "stray-fix.txt"))).toBe(false);
  });

  it("empty execute plus later dirt fails with 'No changes to ship', never commits dirt", async () => {
    const h = harness({ commands: { test: "echo verify-dirt >> README.md" } });
    active = h;
    const forge = mockForge();
    const item = await runItem(
      { store: h.store, runtime: mockRuntime({ executeWrites: false }), forge, loaded: h.loaded },
      62,
      { autoApprove: true, wait: false },
    );
    expect(item.state).toBe("failed");
    expect(item.error).toMatch(/No changes to ship/);
    expect(forge.prs).toHaveLength(0);
    expect(fs.readFileSync(path.join(item.worktree!, "README.md"), "utf8")).toBe("# target\n");
  });

  it("later station commits are removed before the PR commit", async () => {
    const h = harness({}, true);
    active = h;
    const item = await runItem(
      {
        store: h.store,
        runtime: mockRuntime({
          onReview: (worktree) => {
            fs.appendFileSync(path.join(worktree, "README.md"), "committed verify dirt\n");
            fs.writeFileSync(path.join(worktree, "stray-commit.txt"), "junk\n");
            git(["add", "README.md", "stray-commit.txt"], worktree);
            git(["commit", "-m", "verify contamination"], worktree);
          },
        }),
        forge: mockForge(),
        loaded: h.loaded,
      },
      66,
      { autoApprove: true, wait: false },
    );
    expect(item.state, item.error ?? "no error detail").toBe("done");
    expect(git(["show", "--name-only", "--format=", "origin/homonculus/issue-66"], h.root).trim()).toBe("output.txt");
    expect(fs.readFileSync(path.join(item.worktree!, "README.md"), "utf8")).toBe("# target\n");
    expect(fs.existsSync(path.join(item.worktree!, "stray-commit.txt"))).toBe(false);
  });

  it("does not push changes introduced by a pre-commit hook", async () => {
    const h = harness({}, true);
    active = h;
    const hook = path.join(h.root, ".git", "hooks", "pre-commit");
    fs.writeFileSync(
      hook,
      "#!/bin/sh\nprintf 'hook dirt\\n' >> README.md\nprintf 'junk\\n' > stray-hook.txt\ngit add README.md stray-hook.txt\n",
    );
    fs.chmodSync(hook, 0o755);
    const forge = mockForge();
    const item = await runItem(
      { store: h.store, runtime: mockRuntime(), forge, loaded: h.loaded },
      67,
      { autoApprove: true, wait: false },
    );
    expect(item.state).toBe("failed");
    expect(item.error).toMatch(/changed during PR commit/);
    expect(forge.prs).toHaveLength(0);
    expect(git(["branch", "-r"], h.root)).not.toContain("homonculus/issue-67");
  });

  it("a corrupted execute.patch fails the item instead of shipping unrestored dirt", async () => {
    const h = harness({}, true);
    active = h;
    const forge = mockForge();
    const item = await runItem(
      {
        store: h.store,
        runtime: mockRuntime({
          onBehavior: (worktree, artifactsDir) => {
            fs.appendFileSync(path.join(worktree, "README.md"), "behavior-dirt\n");
            fs.writeFileSync(path.join(artifactsDir, "execute.patch"), "not a patch");
          },
        }),
        forge,
        loaded: h.loaded,
      },
      63,
      { autoApprove: true, wait: false },
    );
    expect(item.state).toBe("failed");
    expect(item.error).toMatch(/worktree restore failed before PR commit/);
    expect(forge.prs).toHaveLength(0);
    expect(git(["branch", "-r"], h.root)).not.toContain("homonculus/issue-63");
  });

  it.each(["execute.snapshot", "execute.patch", "execute.base", "execute.tree"])(
    "fails closed when the %s baseline artifact is missing",
    async (baselineFile) => {
      const h = harness({}, true);
      active = h;
      const forge = mockForge();
      const item = await runItem(
        {
          store: h.store,
          runtime: mockRuntime({
            onBehavior: (_worktree, artifactsDir) => {
              fs.rmSync(path.join(artifactsDir, baselineFile), { force: true });
            },
          }),
          forge,
          loaded: h.loaded,
        },
        64,
        { autoApprove: true, wait: false },
      );
      expect(item.state).toBe("failed");
      expect(item.error).toMatch(/execute baseline missing or incomplete/);
      expect(forge.prs).toHaveLength(0);
      expect(git(["branch", "-r"], h.root)).not.toContain("homonculus/issue-64");
    },
  );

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

describe("approval gate precedence (latest comment > stored flag, auto-approve beats all)", () => {
  it("approve then newer reject, both before the gate acts, cancels the item", async () => {
    const h = harness();
    active = h;
    const forge = mockForge();
    const deps = { store: h.store, runtime: mockRuntime(), forge, loaded: h.loaded };
    const paused = await runItem(deps, 31, { wait: false });
    expect(paused.state).toBe("awaiting_approval");
    forge.comments.push({ id: paused.planCommentId! + 1, body: "/homonculus approve", author: "human", createdAt: new Date().toISOString() });
    forge.comments.push({ id: paused.planCommentId! + 2, body: "/homonculus reject changed my mind", author: "human", createdAt: new Date().toISOString() });
    const resumed = await runItem(deps, 31, { wait: false });
    expect(resumed.state).toBe("cancelled");
    expect(forge.prs).toHaveLength(0);
  });

  it("reject then newer approve while still awaiting_approval proceeds (latest-wins, not revival)", async () => {
    const h = harness();
    active = h;
    const forge = mockForge();
    const deps = { store: h.store, runtime: mockRuntime(), forge, loaded: h.loaded };
    const paused = await runItem(deps, 32, { wait: false });
    expect(paused.state).toBe("awaiting_approval");
    forge.comments.push({ id: paused.planCommentId! + 1, body: "/homonculus reject too broad", author: "human", createdAt: new Date().toISOString() });
    forge.comments.push({ id: paused.planCommentId! + 2, body: "/homonculus approve narrowed scope", author: "human", createdAt: new Date().toISOString() });
    const resumed = await runItem(deps, 32, { wait: false });
    expect(resumed.state).toBe("done");
    expect(forge.prs).toHaveLength(1);
  });

  it("a newer reject comment retracts a stored local approval at the gate", async () => {
    const h = harness();
    active = h;
    const forge = mockForge();
    const deps = { store: h.store, runtime: mockRuntime(), forge, loaded: h.loaded };
    const paused = await runItem(deps, 33, { wait: false });
    h.store.patchItem("acme/widget", 33, { planApproved: true });
    forge.comments.push({ id: paused.planCommentId! + 1, body: "/homonculus reject on second thought", author: "human", createdAt: new Date().toISOString() });
    const resumed = await runItem(deps, 33, { wait: false });
    expect(resumed.state).toBe("cancelled");
    expect(forge.prs).toHaveLength(0);
  });

  it("stored local approval plus a newer approve comment still ships", async () => {
    const h = harness();
    active = h;
    const forge = mockForge();
    const deps = { store: h.store, runtime: mockRuntime(), forge, loaded: h.loaded };
    const paused = await runItem(deps, 34, { wait: false });
    h.store.patchItem("acme/widget", 34, { planApproved: true });
    forge.comments.push({ id: paused.planCommentId! + 1, body: "/homonculus approve", author: "human", createdAt: new Date().toISOString() });
    const resumed = await runItem(deps, 34, { wait: false });
    expect(resumed.state).toBe("done");
    expect(forge.prs).toHaveLength(1);
  });

  it("--auto-approve beats a reject comment at the gate", async () => {
    const h = harness();
    active = h;
    const forge = mockForge();
    const deps = { store: h.store, runtime: mockRuntime(), forge, loaded: h.loaded };
    const paused = await runItem(deps, 35, { wait: false });
    forge.comments.push({ id: paused.planCommentId! + 1, body: "/homonculus reject no", author: "human", createdAt: new Date().toISOString() });
    const resumed = await runItem(deps, 35, { autoApprove: true, wait: false });
    expect(resumed.state).toBe("done");
    expect(forge.prs).toHaveLength(1);
  });

  it("a cancelled item is never revived by a later approve comment", async () => {
    const h = harness();
    active = h;
    const forge = mockForge();
    const deps = { store: h.store, runtime: mockRuntime(), forge, loaded: h.loaded };
    const paused = await runItem(deps, 36, { wait: false });
    forge.comments.push({ id: paused.planCommentId! + 1, body: "/homonculus reject too broad", author: "human", createdAt: new Date().toISOString() });
    const cancelled = await runItem(deps, 36, { wait: false });
    expect(cancelled.state).toBe("cancelled");
    const sessionsBefore = h.store.sessions("acme/widget", 36).length;
    const commentsBefore = forge.comments.length;
    forge.comments.push({ id: paused.planCommentId! + 3, body: "/homonculus approve actually go ahead", author: "human", createdAt: new Date().toISOString() });
    const rerun = await runItem(deps, 36, { wait: false });
    expect(rerun.state).toBe("cancelled");
    expect(forge.prs).toHaveLength(0);
    expect(h.store.sessions("acme/widget", 36)).toHaveLength(sessionsBefore);
    expect(forge.comments).toHaveLength(commentsBefore + 1); // only the human comment, no factory activity
  });
});

describe("iteration budget exhaustion escalates", () => {
  it("mid-flight exhaustion lands in needs_human with an escalation comment, never a silent stop", async () => {
    const h = harness();
    active = h;
    const forge = mockForge();
    const item = await runItem(
      { store: h.store, runtime: mockRuntime(), forge, loaded: h.loaded },
      41,
      { autoApprove: true, wait: false, maxIterations: 2 },
    );
    expect(item.state).toBe("needs_human");
    expect(item.error).toMatch(/Iteration budget exhausted \(2 iterations\) while in state 'plan'/);
    expect(forge.comments.some((c) => c.body.includes(STATUS_MARKER) && c.body.includes("needs human attention"))).toBe(true);
    expect(forge.prs).toHaveLength(0);
  });

  it("exhaustion while polling at the gate escalates instead of stopping silently", async () => {
    const h = harness();
    active = h;
    const forge = mockForge();
    const deps = { store: h.store, runtime: mockRuntime(), forge, loaded: h.loaded };
    const paused = await runItem(deps, 42, { wait: false });
    expect(paused.state).toBe("awaiting_approval");
    const item = await runItem(deps, 42, { wait: true, maxIterations: 2, pollIntervalSec: 0.001 });
    expect(item.state).toBe("needs_human");
    expect(item.error).toMatch(/Iteration budget exhausted \(2 iterations\) while in state 'awaiting_approval'/);
    expect(forge.comments.some((c) => c.body.includes(STATUS_MARKER) && c.body.includes("needs human attention"))).toBe(true);
    expect(forge.prs).toHaveLength(0);
  });

  it("an intentional --no-wait pause under a small cap does not escalate", async () => {
    const h = harness();
    active = h;
    const forge = mockForge();
    const item = await runItem(
      { store: h.store, runtime: mockRuntime(), forge, loaded: h.loaded },
      43,
      { wait: false, maxIterations: 4 },
    );
    expect(item.state).toBe("awaiting_approval");
    expect(forge.comments.some((c) => c.body.includes("needs human attention"))).toBe(false);
    expect(forge.prs).toHaveLength(0);
  });

  it("resumes from the next state when exhaustion happens before the first station", async () => {
    const h = harness();
    active = h;
    const forge = mockForge();
    const deps = { store: h.store, runtime: mockRuntime(), forge, loaded: h.loaded };
    const exhausted = await runItem(deps, 44, { autoApprove: true, wait: false, maxIterations: 1 });
    expect(exhausted.state).toBe("needs_human");
    expect(exhausted.lastStation).toBe("spec");

    const resumed = await runItem(deps, 44, { autoApprove: true, wait: false });
    expect(resumed.state).toBe("done");
    expect(h.store.sessions("acme/widget", 44).some((session) => session.station === "spec")).toBe(true);
    expect(forge.prs).toHaveLength(1);
  });

  it("resumes at execute after gate approval exhaustion without regenerating the approved plan", async () => {
    const h = harness();
    active = h;
    const forge = mockForge();
    const deps = { store: h.store, runtime: mockRuntime(), forge, loaded: h.loaded };
    const paused = await runItem(deps, 45, { wait: false });
    forge.comments.push({
      id: paused.planCommentId! + 1,
      body: "/homonculus approve",
      author: "human",
      createdAt: new Date().toISOString(),
    });

    const exhausted = await runItem(deps, 45, { wait: false, maxIterations: 1 });
    expect(exhausted.state).toBe("needs_human");
    expect(exhausted.lastStation).toBe("execute");
    const plansBeforeResume = h.store.sessions("acme/widget", 45).filter((session) => session.station === "plan").length;

    const resumed = await runItem(deps, 45, { wait: false });
    expect(resumed.state).toBe("done");
    expect(h.store.sessions("acme/widget", 45).filter((session) => session.station === "plan")).toHaveLength(plansBeforeResume);
    expect(forge.prs).toHaveLength(1);
  });

  it("resumes the execute fix transition instead of skipping to review", async () => {
    const h = adversarialHarness();
    active = h;
    const forge = mockForge();
    const runtime = adversarialMockRuntime();
    const deps = { store: h.store, runtime, forge, loaded: h.loaded };

    const exhausted = await runItem(deps, 46, { autoApprove: true, wait: false, maxIterations: 8 });
    expect(exhausted.state).toBe("needs_human");
    expect(exhausted.lastStation).toBe("execute");
    expect(exhausted.reviewCycles).toBe(1);

    const resumed = await runItem(deps, 46, { autoApprove: true, wait: false });
    expect(resumed.state).toBe("done");
    expect(h.store.sessions("acme/widget", 46).filter((session) => session.station === "execute")).toHaveLength(2);
    expect(contentOf(resumed.worktree!)).toBe("hello");
    expect(forge.prs).toHaveLength(1);
  });

  it("a concurrent failure at the exhaustion boundary never wedges resume (lastStation stays runnable)", async () => {
    const h = harness();
    active = h;
    const issue = 47;
    // Another runner fails the item during the final approval-gate poll, leaving a
    // runnable resume target (execute). Exhaustion must not clobber it with `failed`.
    let armed = false;
    let injected = false;
    const forge = mockForge([], () => {
      if (armed && !injected && h.store.getItem("acme/widget", issue)?.state === "awaiting_approval") {
        injected = true;
        h.store.patchItem("acme/widget", issue, { state: "failed", error: "concurrent runner failure", lastStation: "execute" });
      }
    });
    const deps = { store: h.store, runtime: mockRuntime(), forge, loaded: h.loaded };

    const paused = await runItem(deps, issue, { wait: false });
    expect(paused.state).toBe("awaiting_approval");

    armed = true;
    const exhausted = await runItem(deps, issue, { wait: true, maxIterations: 1, pollIntervalSec: 0.001 });
    expect(injected).toBe(true);
    // The runnable resume target must survive exhaustion — never the paused `failed`.
    expect(exhausted.lastStation).toBe("execute");

    // After approval, re-running must resume execute and reach done — not wedge.
    forge.comments.push({ id: paused.planCommentId! + 1, body: "/homonculus approve", author: "human", createdAt: new Date().toISOString() });
    const sessionsBefore = h.store.sessions("acme/widget", issue).length;
    const resumed = await runItem(deps, issue, { wait: false });
    expect(resumed.state).toBe("done");
    expect(h.store.sessions("acme/widget", issue).length).toBeGreaterThan(sessionsBefore);
    expect(forge.prs).toHaveLength(1);
  });
});

describe("plan decision authorization (collaborator check + allowlist)", () => {
  const decisionComment = (id: number, author: string, verb: "approve" | "reject") => ({
    id,
    body: `/homonculus ${verb}`,
    author,
    createdAt: new Date().toISOString(),
  });

  it("a collaborator's approve is honored", async () => {
    const h = harness();
    active = h;
    const forge = mockForge([], undefined, new Set(["alice"]));
    const deps = { store: h.store, runtime: mockRuntime(), forge, loaded: h.loaded };
    const paused = await runItem(deps, 50, { wait: false });
    forge.comments.push(decisionComment(paused.planCommentId! + 1, "alice", "approve"));
    const resumed = await runItem(deps, 50, { wait: false });
    expect(resumed.state).toBe("done");
    expect(forge.prs).toHaveLength(1);
  });

  it("a non-collaborator's approve is ignored (gate stays open)", async () => {
    const h = harness();
    active = h;
    const forge = mockForge([], undefined, new Set(["alice"]));
    const deps = { store: h.store, runtime: mockRuntime(), forge, loaded: h.loaded };
    const paused = await runItem(deps, 51, { wait: false });
    forge.comments.push(decisionComment(paused.planCommentId! + 1, "mallory", "approve"));
    const resumed = await runItem(deps, 51, { wait: false });
    expect(resumed.state).toBe("awaiting_approval");
    expect(forge.prs).toHaveLength(0);
  });

  it("a non-collaborator's reject is ignored (item not cancelled)", async () => {
    const h = harness();
    active = h;
    const forge = mockForge([], undefined, new Set(["alice"]));
    const deps = { store: h.store, runtime: mockRuntime(), forge, loaded: h.loaded };
    const paused = await runItem(deps, 52, { wait: false });
    forge.comments.push(decisionComment(paused.planCommentId! + 1, "mallory", "reject"));
    const resumed = await runItem(deps, 52, { wait: false });
    expect(resumed.state).toBe("awaiting_approval");
    expect(forge.prs).toHaveLength(0);
  });

  it("an unauthorized latest decision never supersedes an authorized one", async () => {
    const h = harness();
    active = h;
    const forge = mockForge([], undefined, new Set(["alice"]));
    const deps = { store: h.store, runtime: mockRuntime(), forge, loaded: h.loaded };
    const paused = await runItem(deps, 53, { wait: false });
    forge.comments.push(decisionComment(paused.planCommentId! + 1, "alice", "approve"));
    forge.comments.push(decisionComment(paused.planCommentId! + 2, "mallory", "reject"));
    const resumed = await runItem(deps, 53, { wait: false });
    expect(resumed.state).toBe("done");
    expect(forge.prs).toHaveLength(1);
  });

  it("allowlist replaces the collaborator check (listed non-collaborator is honored)", async () => {
    const h = harness({ intake: { approvers: ["bob"] } });
    active = h;
    const forge = mockForge([], undefined, new Set(["alice"]));
    const deps = { store: h.store, runtime: mockRuntime(), forge, loaded: h.loaded };
    const paused = await runItem(deps, 54, { wait: false });
    forge.comments.push(decisionComment(paused.planCommentId! + 1, "bob", "approve"));
    const resumed = await runItem(deps, 54, { wait: false });
    expect(resumed.state).toBe("done");
    expect(forge.prs).toHaveLength(1);
  });

  it("allowlist excludes a collaborator who is not listed", async () => {
    const h = harness({ intake: { approvers: ["bob"] } });
    active = h;
    const forge = mockForge([], undefined, new Set(["alice"]));
    const deps = { store: h.store, runtime: mockRuntime(), forge, loaded: h.loaded };
    const paused = await runItem(deps, 55, { wait: false });
    forge.comments.push(decisionComment(paused.planCommentId! + 1, "alice", "approve"));
    const resumed = await runItem(deps, 55, { wait: false });
    expect(resumed.state).toBe("awaiting_approval");
    expect(forge.prs).toHaveLength(0);
  });
});

/** Mock runtime that delegates to mockRuntime but returns a scripted plan-judge verdict. */
function judgeRuntime(judge: Record<string, unknown>): AgentRuntime {
  const base = mockRuntime();
  return {
    async run(o: StationRunOptions): Promise<StationRunResult> {
      const station = o.sessionTitle.split(" ").pop() ?? "";
      if (station === "plan_judge") {
        return { sessionId: "s", messageId: "m", text: JSON.stringify(judge), cost: 0, tokensIn: 0, tokensOut: 0 };
      }
      return base.run(o);
    },
    async close() {},
  };
}

describe("plan-judge evidence gate (Phase 3)", () => {
  // A probe that actually executes is run evidence (rung 4), meeting the low-risk bar.
  const soundLow = { risk: "low", planSound: true, findings: [], probes: [{ command: "true", expected: "exit 0" }], summary: "sound" };

  it("evidence mode: a low-risk plan verified at rung 4 auto-approves with no human gate", async () => {
    const h = harness({ gates: { plan: "evidence" } });
    active = h;
    const forge = mockForge();
    const item = await runItem({ store: h.store, runtime: judgeRuntime(soundLow), forge, loaded: h.loaded }, 70, { wait: false });
    expect(item.state, item.error ?? "no error detail").toBe("done");
    expect(item.riskClass).toBe("low");
    expect(item.planApproved).toBe(true);
    expect(forge.prs).toHaveLength(1);
    expect(forge.comments.some((c) => c.body.includes("implementation plan for approval"))).toBe(false);
    const judgeRows = h.store.evidence("acme/widget", 70).filter((e) => e.station === "plan_judge");
    // The runner records station evidence exactly once (the station must not also record it).
    expect(judgeRows).toHaveLength(1);
    expect(judgeRows[0]?.verdict).toBe("verified");
    expect(judgeRows[0]?.rung).toBe(4);
  });

  it("evidence mode: a high-risk plan routes to human approval", async () => {
    const h = harness({ gates: { plan: "evidence" } });
    active = h;
    const forge = mockForge();
    const item = await runItem({ store: h.store, runtime: judgeRuntime({ ...soundLow, risk: "high" }), forge, loaded: h.loaded }, 71, { wait: false });
    expect(item.state).toBe("awaiting_approval");
    expect(item.riskClass).toBe("high");
    expect(forge.prs).toHaveLength(0);
  });

  it("evidence mode: an inconclusive plan (no run evidence) routes to human approval", async () => {
    const h = harness({ gates: { plan: "evidence" } });
    active = h;
    const forge = mockForge();
    const item = await runItem({ store: h.store, runtime: judgeRuntime({ ...soundLow, probes: [] }), forge, loaded: h.loaded }, 72, { wait: false });
    expect(item.state).toBe("awaiting_approval");
    expect(forge.prs).toHaveLength(0);
    const judgeEvidence = h.store.evidence("acme/widget", 72).find((e) => e.station === "plan_judge");
    expect(judgeEvidence?.verdict).toBe("inconclusive");
  });

  it("human mode: even a verified low-risk plan retains the human gate", async () => {
    const h = harness({ gates: { plan: "human" } });
    active = h;
    const forge = mockForge();
    const item = await runItem({ store: h.store, runtime: judgeRuntime(soundLow), forge, loaded: h.loaded }, 73, { wait: false });
    expect(item.state).toBe("awaiting_approval");
    expect(forge.prs).toHaveLength(0);
  });
});

/** Scripted adversarial-review mock: seats read the real worktree; the factory re-runs are real exec. */
interface AdversarialScenario {
  executeContent?: string[];
  adversary?: (seat: number, worktree: string) => Record<string, unknown> | "throw" | "contaminate";
  blast?: (worktree: string) => Record<string, unknown> | "throw";
  judge?: (worktree: string) => Record<string, unknown>;
}

function contentOf(worktree: string): string {
  return fs.readFileSync(path.join(worktree, "output.txt"), "utf8").trim();
}

function adversarialMockRuntime(scenario: AdversarialScenario = {}): AgentRuntime {
  let executeCalls = 0;
  let call = 0;
  const defaultAdversary = (wt: string) =>
    contentOf(wt) !== "hello"
      ? {
          findings: [
            {
              title: "wrong content",
              file: "output.txt:1",
              scenario: "spec requires hello",
              impact: "wrong result",
              command: "cat output.txt",
              output: contentOf(wt),
              expected: "hello",
            },
          ],
          coverage: "probed file content",
        }
      : { findings: [], coverage: "probed file content; clean" };
  const defaultBlast = (wt: string) => {
    const proven = contentOf(wt) === "hello";
    return {
      fact: "output.txt contains the required greeting",
      proven,
      ladderLevel: proven ? 4 : 3,
      ...(proven ? { proof: { command: "grep -q hello output.txt", output: "(exit 0)" } } : {}),
      cleared: [],
      summary: proven ? "proved by grep" : "could not prove",
    };
  };
  const defaultJudge = (wt: string) => {
    const wrong = contentOf(wt) !== "hello";
    return {
      findings: wrong ? [{ index: 0, confirmed: true, kind: "implementation", reason: "re-run shows wrong content" }] : [],
      prior: [{ index: 0, resolved: !wrong, reason: wrong ? "still wrong" : "content now hello" }],
      safetyFactHolds: !wrong,
      safetyFactReason: wrong ? "file lacks hello" : "grep exit 0 proves hello",
      review: wrong ? "## Review\nConfirmed: wrong content." : "## Review\nNo verified findings; safety fact proven.",
    };
  };
  return {
    async run(o: StationRunOptions): Promise<StationRunResult> {
      call++;
      const station = o.sessionTitle.split(" ").pop() ?? "";
      const wt = o.directory;
      let out: unknown;
      if (station === "spec") {
        out = { ready: true, summary: "Write output.txt with hello", spec: "# Spec\nWrite output.txt containing hello", questions: [] };
      } else if (station === "plan") {
        out = { title: "Add output file", summary: "write a file", plan: "# Plan\nCreate output.txt with hello", testStrategy: "test -f output.txt", risks: [] };
      } else if (station === "plan_judge") {
        out = { risk: "low", planSound: true, findings: [], probes: [], summary: "plan sound" };
      } else if (station === "execute") {
        const contents = scenario.executeContent ?? ["done", "hello"];
        const content = contents[Math.min(executeCalls, contents.length - 1)]!;
        executeCalls++;
        fs.writeFileSync(path.join(wt, "output.txt"), content + "\n");
        out = { summary: "wrote output.txt", changes: ["output.txt"] };
      } else if (station.startsWith("adversary-")) {
        const seat = Number(station.split("-")[1]);
        const behavior = scenario.adversary?.(seat, wt) ?? defaultAdversary(wt);
        if (behavior === "throw") throw new Error(`adversary ${seat} crashed`);
        if (behavior === "contaminate") {
          fs.writeFileSync(path.join(wt, "stray.txt"), "junk\n");
          out = { findings: [{ title: "t", file: "f:1", scenario: "s", impact: "i", command: "cat output.txt", output: "x", expected: "y" }], coverage: "" };
        } else {
          out = behavior;
        }
      } else if (station === "blast-radius") {
        const behavior = scenario.blast?.(wt) ?? defaultBlast(wt);
        if (behavior === "throw") throw new Error("blast-radius crashed");
        out = behavior;
      } else if (station === "review") {
        out = scenario.judge?.(wt) ?? defaultJudge(wt);
      } else {
        out = {};
      }
      return { sessionId: `ses_${station}_${call}`, messageId: `msg_${call}`, text: JSON.stringify(out), cost: 0.01, tokensIn: 10, tokensOut: 20 };
    },
    async close() {},
  };
}

function adversarialHarness(): Harness {
  return harness({ review: { mode: "adversarial", adversaries: { count: 3 } } });
}

function reviewReport(home: string, issue: number): Record<string, any> {
  return JSON.parse(fs.readFileSync(path.join(home, "items", "acme-widget", String(issue), "review-adversarial.json"), "utf8"));
}

describe("adversarial review end-to-end (local git, mock seats, REAL factory re-runs)", () => {
  it("confirmed finding loops to a fix; re-review proves resolution and ships at rung 4", async () => {
    const h = adversarialHarness();
    active = h;
    const forge = mockForge();
    const item = await runItem(
      { store: h.store, runtime: adversarialMockRuntime(), forge, loaded: h.loaded },
      21,
      { autoApprove: true, wait: false },
    );
    expect(item.state).toBe("done");
    expect(item.reviewCycles).toBe(1);
    const evidence = h.store.evidence("acme/widget", 21).filter((e) => e.station === "review");
    expect(evidence[0]?.verdict).toBe("not_verified"); // cycle 0: confirmed finding
    expect(evidence[1]?.verdict).toBe("verified"); // cycle 1: resolved + safety proven
    expect(evidence[1]?.rung).toBe(4);
    const report = reviewReport(h.home, 21);
    expect(report.cycle).toBe(1);
    expect(report.prior[0].resolved).toBe(true);
    expect(report.safetyFact.holds).toBe(true);
    // Every seat session is recorded: 3 adversaries + blast-radius + judge, per cycle.
    const reviewSessions = h.store.sessions("acme/widget", 21).filter((s) => s.station === "review");
    expect(reviewSessions).toHaveLength(10);
    // Re-run logs are real artifacts.
    const artDir = path.join(h.home, "items", "acme-widget", "21");
    expect(fs.existsSync(path.join(artDir, "review-rerun-0", "finding-0.log"))).toBe(true);
    expect(fs.existsSync(path.join(artDir, "review-rerun-1", "safety-proof.log"))).toBe(true);
  });

  it("acceptance: unproven findings are dropped; 'no verified findings' + proven safety ships", async () => {
    const h = adversarialHarness();
    active = h;
    const forge = mockForge();
    const bogus = { title: "spurious file", file: "output.txt:1", scenario: "file should not exist", impact: "wrong result", command: "test -f output.txt", output: "", expected: "file absent" };
    const unrun = { ...bogus, title: "unrun claim", command: "" };
    const item = await runItem(
      {
        store: h.store,
        runtime: adversarialMockRuntime({
          executeContent: ["hello"],
          adversary: (seat) => (seat === 1 ? { findings: [bogus, unrun], coverage: "probed" } : { findings: [], coverage: "clean" }),
          judge: () => ({
            findings: [{ index: 0, confirmed: false, kind: "implementation", reason: "re-run exit 0; claimed failure absent" }],
            prior: [],
            safetyFactHolds: true,
            safetyFactReason: "grep exit 0",
            review: "## Review\nNo verified findings.",
          }),
        }),
        forge,
        loaded: h.loaded,
      },
      22,
      { autoApprove: true, wait: false },
    );
    expect(item.state).toBe("done");
    expect(forge.prs).toHaveLength(1);
    const report = reviewReport(h.home, 22);
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].confirmed).toBe(false); // did not reproduce -> dropped
    expect(report.dropped).toHaveLength(1); // unrun claim dropped mechanically
    expect(report.dropped[0].reason).toContain("no command");
    expect(report.seats[0].dropped).toBe(2);
    expect(report.summary).toContain("no verified findings");
    const evidence = h.store.evidence("acme/widget", 22).find((e) => e.station === "review");
    expect(evidence?.verdict).toBe("verified");
    expect(evidence?.rung).toBe(4);
  });

  it("unproven safety fact with no findings escalates; inconclusive never ships", async () => {
    const h = adversarialHarness();
    active = h;
    const forge = mockForge();
    const item = await runItem(
      {
        store: h.store,
        runtime: adversarialMockRuntime({
          executeContent: ["hello"],
          blast: () => ({ fact: "something", proven: false, ladderLevel: 3, cleared: [], summary: "could not prove" }),
        }),
        forge,
        loaded: h.loaded,
      },
      23,
      { autoApprove: true, wait: false },
    );
    expect(item.state).toBe("needs_human");
    expect(forge.prs).toHaveLength(0);
    const evidence = h.store.evidence("acme/widget", 23).find((e) => e.station === "review");
    expect(evidence?.verdict).toBe("inconclusive");
  });

  it("a confirmed spec gap escalates instead of burning a doomed fix cycle", async () => {
    const h = adversarialHarness();
    active = h;
    const forge = mockForge();
    const item = await runItem(
      {
        store: h.store,
        runtime: adversarialMockRuntime({
          judge: (wt) => ({
            findings: [{ index: 0, confirmed: contentOf(wt) !== "hello", kind: "spec_gap", reason: "the spec itself is wrong" }],
            prior: [],
            safetyFactHolds: false,
            safetyFactReason: "",
            review: "## Review\nSpec gap.",
          }),
        }),
        forge,
        loaded: h.loaded,
      },
      24,
      { autoApprove: true, wait: false },
    );
    expect(item.state).toBe("needs_human");
    expect(item.reviewCycles).toBe(0); // no fix cycle
    expect(h.store.sessions("acme/widget", 24).filter((s) => s.station === "execute")).toHaveLength(1);
    expect(forge.prs).toHaveLength(0);
  });

  it("a contaminating seat is restored from the patch; its findings drop; commit scope holds", async () => {
    const h = adversarialHarness();
    active = h;
    const forge = mockForge();
    const item = await runItem(
      {
        store: h.store,
        runtime: adversarialMockRuntime({
          executeContent: ["hello"],
          adversary: (seat) => (seat === 1 ? "contaminate" : { findings: [], coverage: "clean" }),
        }),
        forge,
        loaded: h.loaded,
      },
      25,
      { autoApprove: true, wait: false },
    );
    expect(item.state, item.error ?? "no error detail").toBe("done");
    const report = reviewReport(h.home, 25);
    expect(report.seats[0].status).toBe("contaminated");
    expect(report.findings).toHaveLength(0); // contaminated seat's claims dropped
    // The shipped commit contains exactly the execute change; the stray file is gone.
    const files = git(["show", "--name-only", "--format=", "origin/homonculus/issue-25"], h.root).trim();
    expect(files).toBe("output.txt");
    expect(fs.existsSync(path.join(item.worktree!, "stray.txt"))).toBe(false);
    expect(contentOf(item.worktree!)).toBe("hello");
  });

  it("all adversary seats failing is inconclusive, never a pass", async () => {
    const h = adversarialHarness();
    active = h;
    const forge = mockForge();
    const item = await runItem(
      {
        store: h.store,
        runtime: adversarialMockRuntime({ executeContent: ["hello"], adversary: () => "throw" }),
        forge,
        loaded: h.loaded,
      },
      26,
      { autoApprove: true, wait: false },
    );
    expect(item.state).toBe("needs_human");
    expect(forge.prs).toHaveLength(0);
    const report = reviewReport(h.home, 26);
    expect(report.seats.every((s: any) => s.status === "failed")).toBe(true);
    const evidence = h.store.evidence("acme/widget", 26).find((e) => e.station === "review");
    expect(evidence?.verdict).toBe("inconclusive");
  });
});

describe("merge gate (Phase 4, local git, mock runtime/forge)", () => {
  /** Bind the mock PR head to the real pushed commit in the item worktree. */
  const headOf = (h: Harness, issue: number) => () => git(["rev-parse", "HEAD"], worktreePath("acme-widget", issue));
  const evidenceMode = { gates: { plan: "approval", merge: "evidence" } };
  const artifact = (h: Harness, issue: number, name: string) => path.join(h.home, "items", "acme-widget", String(issue), name);

  it("mode off (default): behavior unchanged — PR opens, nothing merges", async () => {
    const h = harness();
    active = h;
    const forge = mockForge();
    const item = await runItem(
      { store: h.store, runtime: mockRuntime(), forge, loaded: h.loaded },
      40,
      { autoApprove: true, wait: false },
    );
    expect(item.state).toBe("done");
    expect(forge.merges).toHaveLength(0);
    expect(item.mergedSha).toBeNull();
    expect(fs.existsSync(artifact(h, 40, "merge-gate.json"))).toBe(false);
    expect(h.store.evidence("acme/widget", 40).some((e) => e.station === "merge_gate")).toBe(false);
  });

  it("mode on + low risk + checks + CI none: the factory actually merges", async () => {
    const h = harness(evidenceMode);
    active = h;
    const forge = mockForge([], undefined, undefined, { headSha: headOf(h, 41) });
    const item = await runItem(
      { store: h.store, runtime: mockRuntime(), forge, loaded: h.loaded },
      41,
      { autoApprove: true, wait: false },
    );
    expect(item.state, item.error ?? "no error detail").toBe("done");
    expect(forge.merges).toHaveLength(1);
    expect(forge.merges[0]!.method).toBe("squash");
    expect(forge.merges[0]!.sha).toBe(git(["rev-parse", "HEAD"], worktreePath("acme-widget", 41)));
    expect(item.mergedSha).toBe("merge-commit-sha");
    expect(item.mergeMethod).toBe("squash");
    expect(fs.existsSync(artifact(h, 41, "merge.json"))).toBe(true);
    expect(forge.comments.some((c) => c.body.includes("merged autonomously"))).toBe(true);
    const evidence = h.store.evidence("acme/widget", 41).find((e) => e.station === "merge_gate");
    expect(evidence?.verdict).toBe("verified");
  });

  it("mode on + CI green: merges after the checks pass", async () => {
    const h = harness(evidenceMode);
    active = h;
    const forge = mockForge([], undefined, undefined, { headSha: headOf(h, 42), ci: "success" });
    const item = await runItem(
      { store: h.store, runtime: mockRuntime(), forge, loaded: h.loaded },
      42,
      { autoApprove: true, wait: false },
    );
    expect(item.state, item.error ?? "no error detail").toBe("done");
    expect(forge.ciCalls).toBeGreaterThan(0);
    expect(forge.merges).toHaveLength(1);
  });

  it("checks floor: no configured commands never auto-merges", async () => {
    const h = harness({ ...evidenceMode, commands: {} });
    active = h;
    const forge = mockForge([], undefined, undefined, { headSha: headOf(h, 43) });
    const item = await runItem(
      { store: h.store, runtime: mockRuntime(), forge, loaded: h.loaded },
      43,
      { autoApprove: true, wait: false },
    );
    expect(item.state).toBe("awaiting_merge");
    expect(forge.merges).toHaveLength(0);
    expect(forge.comments.some((c) => c.body.includes("no verify commands configured"))).toBe(true);
  });

  it("rung floor: medium risk without behavioral proof is inconclusive, never a merge", async () => {
    const h = harness(evidenceMode);
    active = h;
    const forge = mockForge([], undefined, undefined, { headSha: headOf(h, 44) });
    const item = await runItem(
      { store: h.store, runtime: mockRuntime({ planJudgeRisk: "medium" }), forge, loaded: h.loaded },
      44,
      { autoApprove: true, wait: false },
    );
    expect(item.state).toBe("awaiting_merge");
    expect(forge.merges).toHaveLength(0);
    expect(forge.comments.some((c) => c.body.includes("below required rung 5"))).toBe(true);
  });

  it("high risk never auto-merges, even with behavioral proof — and --auto-approve cannot skip it", async () => {
    const h = harness(evidenceMode, true);
    active = h;
    const forge = mockForge([], undefined, undefined, { headSha: headOf(h, 45) });
    const item = await runItem(
      { store: h.store, runtime: mockRuntime({ planJudgeRisk: "high" }), forge, loaded: h.loaded },
      45,
      { autoApprove: true, wait: false },
    );
    expect(item.state).toBe("awaiting_merge");
    expect(forge.merges).toHaveLength(0);
    expect(forge.comments.some((c) => c.body.includes("high risk"))).toBe(true);
  });

  it("review budget exhaustion ships findings but never auto-merges", async () => {
    const h = harness({ ...evidenceMode, review: { maxReviewCycles: 0 } });
    active = h;
    const forge = mockForge([], undefined, undefined, { headSha: headOf(h, 46) });
    const item = await runItem(
      { store: h.store, runtime: mockRuntime({ reviewApproved: false }), forge, loaded: h.loaded },
      46,
      { autoApprove: true, wait: false },
    );
    expect(item.state).toBe("awaiting_merge");
    expect(forge.merges).toHaveLength(0);
    expect(forge.comments.some((c) => c.body.includes("REVIEW not_verified"))).toBe(true);
  });

  it("CI failure escalates; the factory never merges red", async () => {
    const h = harness(evidenceMode);
    active = h;
    const forge = mockForge([], undefined, undefined, { headSha: headOf(h, 47), ci: "failure" });
    const item = await runItem(
      { store: h.store, runtime: mockRuntime(), forge, loaded: h.loaded },
      47,
      { autoApprove: true, wait: false },
    );
    expect(item.state).toBe("awaiting_merge");
    expect(forge.merges).toHaveLength(0);
    expect(forge.comments.some((c) => c.body.includes("CI:"))).toBe(true);
  });

  it("head mismatch: a moving PR head is never merged", async () => {
    const h = harness(evidenceMode);
    active = h;
    const forge = mockForge([], undefined, undefined, { headSha: () => "someone-elses-sha" });
    const item = await runItem(
      { store: h.store, runtime: mockRuntime(), forge, loaded: h.loaded },
      48,
      { autoApprove: true, wait: false },
    );
    expect(item.state).toBe("awaiting_merge");
    expect(forge.merges).toHaveLength(0);
    expect(forge.comments.some((c) => c.body.includes("differs from the shipped commit"))).toBe(true);
  });

  it("GitHub refusal escalates instead of crashing or retrying", async () => {
    const h = harness(evidenceMode);
    active = h;
    const forge = mockForge([], undefined, undefined, { headSha: headOf(h, 49), refuse: 405 });
    const item = await runItem(
      { store: h.store, runtime: mockRuntime(), forge, loaded: h.loaded },
      49,
      { autoApprove: true, wait: false },
    );
    expect(item.state).toBe("awaiting_merge");
    expect(forge.merges).toHaveLength(0);
    expect(forge.comments.some((c) => c.body.includes("GitHub refused the merge"))).toBe(true);
  });

  it("mergeMethod rebase is honored", async () => {
    const h = harness({ gates: { plan: "approval", merge: "evidence", mergeMethod: "rebase" } });
    active = h;
    const forge = mockForge([], undefined, undefined, { headSha: headOf(h, 50) });
    const item = await runItem(
      { store: h.store, runtime: mockRuntime(), forge, loaded: h.loaded },
      50,
      { autoApprove: true, wait: false },
    );
    expect(item.state, item.error ?? "no error detail").toBe("done");
    expect(forge.merges[0]!.method).toBe("rebase");
    expect(item.mergeMethod).toBe("rebase");
  });

  it("awaiting_merge reconciles a human merge to done", async () => {
    const h = harness(evidenceMode);
    active = h;
    const forge = mockForge([], undefined, undefined, { headSha: headOf(h, 51), ci: "failure" });
    const deps = { store: h.store, runtime: mockRuntime(), forge, loaded: h.loaded };
    const paused = await runItem(deps, 51, { autoApprove: true, wait: false });
    expect(paused.state).toBe("awaiting_merge");
    // The human merges on GitHub.
    forge.prState.merged = true;
    forge.prState.mergeCommitSha = "human-merge-sha";
    const resumed = await runItem(deps, 51, { wait: false });
    expect(resumed.state).toBe("done");
    expect(forge.merges).toHaveLength(0); // the factory never merged
    expect(forge.comments.some((c) => c.body.includes("PR merged by human"))).toBe(true);
  });

  it("awaiting_merge reconciles a closed PR to cancelled", async () => {
    const h = harness(evidenceMode);
    active = h;
    const forge = mockForge([], undefined, undefined, { headSha: headOf(h, 52), ci: "failure" });
    const deps = { store: h.store, runtime: mockRuntime(), forge, loaded: h.loaded };
    const paused = await runItem(deps, 52, { autoApprove: true, wait: false });
    expect(paused.state).toBe("awaiting_merge");
    forge.prState.state = "closed";
    const resumed = await runItem(deps, 52, { wait: false });
    expect(resumed.state).toBe("cancelled");
    expect(forge.merges).toHaveLength(0);
  });

  it("resume at merge_gate after an external merge reconciles without double-merging", async () => {
    const h = harness(evidenceMode);
    active = h;
    const forge = mockForge([], undefined, undefined, { headSha: headOf(h, 53), ci: "failure" });
    const deps = { store: h.store, runtime: mockRuntime(), forge, loaded: h.loaded };
    const paused = await runItem(deps, 53, { autoApprove: true, wait: false });
    expect(paused.state).toBe("awaiting_merge");
    // Simulate a crash-resume back at the gate with the PR already merged.
    forge.prState.merged = true;
    forge.prState.mergeCommitSha = "external-merge-sha";
    h.store.patchItem("acme/widget", 53, { state: "merge_gate" });
    const resumed = await runItem(deps, 53, { wait: false });
    expect(resumed.state).toBe("done");
    expect(forge.merges).toHaveLength(0);
    expect(resumed.mergedSha).toBe("external-merge-sha");
  });

  it("legacy pr.json without a pushed sha escalates; the merge cannot be bound", async () => {
    const h = harness(evidenceMode);
    active = h;
    const forge = mockForge([], undefined, undefined, { headSha: headOf(h, 54), ci: "failure" });
    const deps = { store: h.store, runtime: mockRuntime(), forge, loaded: h.loaded };
    const paused = await runItem(deps, 54, { autoApprove: true, wait: false });
    expect(paused.state).toBe("awaiting_merge");
    fs.writeFileSync(artifact(h, 54, "pr.json"), JSON.stringify({ number: 42, url: "https://github.com/acme/widget/pull/42" }));
    h.store.patchItem("acme/widget", 54, { state: "merge_gate" });
    const resumed = await runItem(deps, 54, { wait: false });
    expect(resumed.state).toBe("awaiting_merge");
    expect(forge.merges).toHaveLength(0);
    expect(forge.comments.some((c) => c.body.includes("pushed commit sha not recorded"))).toBe(true);
  });
});

describe("merge gate CI registration race (live #32 finding)", () => {
  const savedTiming = { ...mergeGateTiming };
  afterEach(() => {
    Object.assign(mergeGateTiming, savedTiming);
  });

  /** Commit a GitHub Actions workflow into the harness origin so the shipped tree declares CI. */
  function addWorkflows(h: Harness): void {
    const dir = path.join(h.root, ".github", "workflows");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "ci.yml"), "name: CI\non: [push, pull_request]\njobs: {}\n");
    sh("git add -A && git commit -m ci && git push origin main", h.root);
  }
  const headOf = (h: Harness, issue: number) => () => git(["rev-parse", "HEAD"], worktreePath("acme-widget", issue));
  const evidenceMode = { gates: { plan: "approval", merge: "evidence" } };

  it("repo declares CI but no checks registered yet: wait, then escalate — never merge on 'none'", async () => {
    mergeGateTiming.ciPollMs = 1;
    mergeGateTiming.ciTimeoutMs = 30;
    const h = harness(evidenceMode);
    active = h;
    addWorkflows(h);
    const forge = mockForge([], undefined, undefined, { headSha: headOf(h, 55), ci: "none" });
    const item = await runItem(
      { store: h.store, runtime: mockRuntime(), forge, loaded: h.loaded },
      55,
      { autoApprove: true, wait: false },
    );
    expect(item.state).toBe("awaiting_merge");
    expect(forge.merges).toHaveLength(0);
    expect(forge.ciCalls).toBeGreaterThan(1);
    expect(forge.comments.some((c) => c.body.includes("have not registered"))).toBe(true);
  });

  it("repo declares CI and checks register late: the gate waits and merges on green", async () => {
    mergeGateTiming.ciPollMs = 1;
    mergeGateTiming.ciTimeoutMs = 1000;
    const h = harness(evidenceMode);
    active = h;
    addWorkflows(h);
    const forge = mockForge([], undefined, undefined, { headSha: headOf(h, 56), ci: "pendingOnce" });
    const item = await runItem(
      { store: h.store, runtime: mockRuntime(), forge, loaded: h.loaded },
      56,
      { autoApprove: true, wait: false },
    );
    expect(item.state, item.error ?? "no error detail").toBe("done");
    expect(forge.ciCalls).toBeGreaterThanOrEqual(2);
    expect(forge.merges).toHaveLength(1);
  });
});
