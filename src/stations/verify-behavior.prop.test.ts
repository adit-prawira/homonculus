import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../config/schema.js";
import type { AgentRuntime, StationRunOptions, StationRunResult } from "../runtime/types.js";
import type { StationContext } from "./types.js";
import { verifyBehaviorStation } from "./verify-behavior.js";

/** Tagged artifact kinds, materialized per run so presence is controlled, not accidental. */
const artifactKindArb = fc.constantFrom(
  "rel-artifacts-present",
  "rel-artifacts-nested-present",
  "rel-worktree-present",
  "abs-present",
  "rel-directory",
  "abs-directory",
  "rel-missing",
  "abs-missing",
  "empty-string",
  "none",
);

const evidenceArb = fc.array(fc.record({ kind: artifactKindArb }), { minLength: 0, maxLength: 5 });

interface Harness {
  base: string;
  worktree: string;
  artifacts: string;
  ctx: StationContext;
}

/** Temp worktree with a discoverable skill + artifacts dir; no git needed (station never calls git). */
function makeHarness(configOver: Record<string, unknown> = {}): Harness {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "homonculus-behavior-prop-"));
  const worktree = path.join(base, "wt");
  const artifacts = path.join(base, "artifacts");
  const skillDir = path.join(worktree, ".opencode", "skills", "verify-x");
  fs.mkdirSync(skillDir, { recursive: true });
  fs.writeFileSync(path.join(skillDir, "SKILL.md"), "---\nname: verify-x\n---\n# Verify x\nLaunch: echo ready\n");
  fs.mkdirSync(artifacts, { recursive: true });
  const ctx = {
    repo: "acme/widget",
    issue: 1,
    issueTitle: "t",
    issueBody: "b",
    worktree,
    artifacts,
    config: parseConfig(configOver),
    item: { riskClass: null },
  } as unknown as StationContext;
  return { base, worktree, artifacts, ctx };
}

/** Materialize a kind into a concrete claimed path, pre-writing files for present kinds. */
function materialize(kind: string, h: Harness): string | undefined {
  switch (kind) {
    case "rel-artifacts-present":
      fs.writeFileSync(path.join(h.artifacts, "proof-a.txt"), "proof\n");
      return "proof-a.txt";
    case "rel-artifacts-nested-present":
      fs.mkdirSync(path.join(h.artifacts, "sub"), { recursive: true });
      fs.writeFileSync(path.join(h.artifacts, "sub", "proof-b.txt"), "proof\n");
      return "sub/proof-b.txt";
    case "rel-worktree-present":
      fs.writeFileSync(path.join(h.worktree, "wt-proof.txt"), "proof\n");
      return "wt-proof.txt";
    case "abs-present": {
      const p = path.join(h.artifacts, "abs-proof.txt");
      fs.writeFileSync(p, "proof\n");
      return p;
    }
    case "rel-directory":
      return ".";
    case "abs-directory":
      return h.artifacts;
    case "rel-missing":
      return "ghost/none.png";
    case "abs-missing":
      return path.join(h.base, "no-such-dir", "none.png");
    case "empty-string":
      return "";
    default:
      return undefined;
  }
}

function mockRuntime(output: Record<string, unknown>): AgentRuntime {
  return {
    async run(_o: StationRunOptions): Promise<StationRunResult> {
      return { sessionId: "s", messageId: "m", text: JSON.stringify(output), cost: 0, tokensIn: 0, tokensOut: 0 };
    },
    async close() {},
  };
}

describe("verify-behavior artifact-existence floor (property)", () => {
  it("verified survives only when every claimed artifact exists and at least one exists", async () => {
    await fc.assert(
      fc.asyncProperty(evidenceArb, async (entries) => {
        const h = makeHarness();
        try {
          const evidence = entries.map(({ kind }) => {
            const artifact = materialize(kind, h);
            return {
              feature: "demo",
              action: "ran it",
              observed: "expected output",
              ...(artifact !== undefined ? { artifact } : {}),
            };
          });
          const output = { verdict: "verified", summary: "drove the app", featuresDriven: ["demo"], evidence };
          h.ctx.runtime = mockRuntime(output);

          // Independent oracle: re-implement the resolution rule with existsSync.
          const claimed = evidence.map((e) => e.artifact).filter((a): a is string => !!a);
          const isFile = (file: string): boolean => {
            try {
              return fs.statSync(file).isFile();
            } catch {
              return false;
            }
          };
          const present = (a: string): boolean =>
            path.isAbsolute(a)
              ? isFile(a)
              : isFile(path.join(h.artifacts, a)) || isFile(path.join(h.worktree, a));
          const missing = claimed.filter((a) => !present(a));
          const expectedVerified = claimed.length > 0 && missing.length === 0;

          const result = await verifyBehaviorStation(h.ctx);
          expect(result.evidence!.verdict).toBe(expectedVerified ? "verified" : "inconclusive");
          if (!expectedVerified) {
            expect(result.evidence!.summary).toContain("downgraded");
            for (const m of missing) expect(result.evidence!.summary).toContain(m);
            expect(result.detail).toContain("downgraded");
          } else {
            expect(result.evidence!.summary).not.toContain("downgraded");
          }
          // behavior.json on disk stays the raw model claim.
          const raw = JSON.parse(fs.readFileSync(path.join(h.artifacts, "behavior.json"), "utf8"));
          expect(raw.verdict).toBe("verified");
          expect(raw.evidence).toEqual(evidence);
        } finally {
          fs.rmSync(h.base, { recursive: true, force: true });
        }
      }),
      { numRuns: 50, seed: 12 },
    );
  }, 60_000);

  it("verification.required: a downgraded claim yields inconclusive, a genuine one ok", async () => {
    const missing = makeHarness({ verification: { required: true } });
    try {
      missing.ctx.runtime = mockRuntime({
        verdict: "verified",
        summary: "drove the app",
        featuresDriven: ["demo"],
        evidence: [{ feature: "demo", action: "ran it", observed: "ok", artifact: "ghost/none.png" }],
      });
      const result = await verifyBehaviorStation(missing.ctx);
      expect(result.outcome).toBe("inconclusive");
      expect(result.evidence!.verdict).toBe("inconclusive");
    } finally {
      fs.rmSync(missing.base, { recursive: true, force: true });
    }

    const genuine = makeHarness({ verification: { required: true } });
    try {
      fs.writeFileSync(path.join(genuine.artifacts, "proof.txt"), "proof\n");
      genuine.ctx.runtime = mockRuntime({
        verdict: "verified",
        summary: "drove the app",
        featuresDriven: ["demo"],
        evidence: [{ feature: "demo", action: "ran it", observed: "ok", artifact: "proof.txt" }],
      });
      const result = await verifyBehaviorStation(genuine.ctx);
      expect(result.outcome).toBe("ok");
      expect(result.evidence!.verdict).toBe("verified");
    } finally {
      fs.rmSync(genuine.base, { recursive: true, force: true });
    }
  });

  it("pass-through: not_verified with missing artifacts stays fix, verdict untouched", async () => {
    const h = makeHarness();
    try {
      h.ctx.runtime = mockRuntime({
        verdict: "not_verified",
        summary: "feature broken",
        featuresDriven: ["demo"],
        evidence: [{ feature: "demo", action: "ran it", observed: "wrong output", artifact: "ghost/none.png" }],
      });
      const result = await verifyBehaviorStation(h.ctx);
      expect(result.outcome).toBe("fix");
      expect(result.evidence!.verdict).toBe("not_verified");
      expect(result.evidence!.summary).not.toContain("downgraded");
    } finally {
      fs.rmSync(h.base, { recursive: true, force: true });
    }
  });
});

describe("verify-behavior proof preservation", () => {
  const verifiedOutput = (artifact: string) => ({
    verdict: "verified",
    summary: "drove the app",
    featuresDriven: ["demo"],
    evidence: [{ feature: "demo", action: "ran it", observed: "ok", artifact }],
  });

  it("never clobbers factory artifacts: a worktree proof named execute.patch is preserved aside", async () => {
    const h = makeHarness();
    try {
      fs.writeFileSync(path.join(h.artifacts, "execute.patch"), "FACTORY BASELINE\n");
      fs.writeFileSync(path.join(h.worktree, "execute.patch"), "WORKTREE PROOF\n");
      h.ctx.runtime = mockRuntime(verifiedOutput("execute.patch"));
      const result = await verifyBehaviorStation(h.ctx);
      expect(result.evidence!.verdict).toBe("verified");
      // The factory recovery baseline is untouched.
      expect(fs.readFileSync(path.join(h.artifacts, "execute.patch"), "utf8")).toBe("FACTORY BASELINE\n");
      // Every referenced artifact exists; the worktree proof was copied out of the worktree.
      for (const a of result.evidence!.artifacts) expect(fs.existsSync(a)).toBe(true);
      const preserved = result.evidence!.artifacts.find((a) => a.includes("behavior-proof"));
      expect(preserved).toBeDefined();
      expect(fs.readFileSync(preserved!, "utf8")).toBe("WORKTREE PROOF\n");
    } finally {
      fs.rmSync(h.base, { recursive: true, force: true });
    }
  });

  it("preserves absolute/realpath worktree proofs so they survive PR restoration", async () => {
    const h = makeHarness();
    try {
      const proof = path.join(h.worktree, "proof.txt");
      fs.writeFileSync(proof, "PROOF\n");
      const real = fs.realpathSync(proof); // canonical path, as under a symlinked home
      h.ctx.runtime = mockRuntime(verifiedOutput(real));
      const result = await verifyBehaviorStation(h.ctx);
      expect(result.evidence!.verdict).toBe("verified");
      for (const a of result.evidence!.artifacts) expect(fs.existsSync(a)).toBe(true);
      const preserved = result.evidence!.artifacts.find((a) => a.includes("behavior-proof"));
      expect(preserved).toBeDefined();
      expect(fs.readFileSync(preserved!, "utf8")).toBe("PROOF\n");
    } finally {
      fs.rmSync(h.base, { recursive: true, force: true });
    }
  });

  it("no EISDIR when a proof basename collides with an existing artifact directory", async () => {
    const h = makeHarness();
    try {
      // A directory whose name matches the proof basename: the old copy target would EISDIR.
      fs.mkdirSync(path.join(h.artifacts, "proof.txt"), { recursive: true });
      fs.writeFileSync(path.join(h.worktree, "proof.txt"), "PROOF\n");
      h.ctx.runtime = mockRuntime(verifiedOutput("proof.txt"));
      const result = await verifyBehaviorStation(h.ctx);
      expect(result.evidence!.verdict).toBe("verified");
      for (const a of result.evidence!.artifacts) expect(fs.existsSync(a)).toBe(true);
    } finally {
      fs.rmSync(h.base, { recursive: true, force: true });
    }
  });
});
