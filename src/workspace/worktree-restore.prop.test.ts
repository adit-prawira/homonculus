import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { gitQuiet } from "./git.js";
import { capturePatch, restoreWorktree, worktreeSnapshot } from "./worktree.js";

function sh(cmd: string, cwd: string): void {
  const r = spawnSync(cmd, { cwd, shell: "/bin/bash", encoding: "utf8" });
  if (r.status !== 0) throw new Error(`setup failed: ${cmd}\n${r.stderr}`);
}

/** Fresh repo with a committed baseline; returns its path. */
function makeRepo(): string {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "homonculus-restore-prop-"));
  const root = path.join(base, "repo");
  sh(`git init -b main "${root}"`, base);
  sh(`git config user.email p@t.local`, root);
  sh(`git config user.name P`, root);
  fs.writeFileSync(path.join(root, "a.txt"), "a\n");
  fs.writeFileSync(path.join(root, "b.txt"), "b\n");
  sh(`git add -A && git commit -m init`, root);
  return root;
}

interface FileOp {
  name: string;
  /** Literal bytes written — the independent oracle for the round-trip. */
  bytes: Buffer;
  delete: boolean;
}

const opArb: fc.Arbitrary<FileOp> = fc.record({
  name: fc.constantFrom("new1.txt", "new2.bin", "nested/new3.txt", "a.txt", "b.txt"),
  bytes: fc.oneof(
    fc.string().map((s) => Buffer.from(s, "utf8")), // text, often without trailing newline
    fc.uint8Array({ minLength: 1, maxLength: 64 }).map((a) => Buffer.from(a)), // binary
  ),
  delete: fc.boolean(),
});

describe("worktree restore round-trip (property)", () => {
  it("for any staged change set, capture+restore reproduces the exact snapshot and file bytes", () => {
    fc.assert(
      fc.property(fc.array(opArb, { minLength: 1, maxLength: 4 }), (ops) => {
        const root = makeRepo();
        try {
          // Build the artifact: apply ops, stage everything (the factory's preamble).
          const expected = new Map<string, Buffer | null>(); // null = deleted
          for (const op of ops) {
            const file = path.join(root, op.name);
            if (op.delete) {
              fs.rmSync(file, { force: true });
              expected.set(op.name, null);
            } else {
              fs.mkdirSync(path.dirname(file), { recursive: true });
              fs.writeFileSync(file, op.bytes);
              expected.set(op.name, op.bytes);
            }
          }
          sh(`git add -A`, root);
          // Real precondition: the station captures only when EXECUTE produced changes.
          fc.pre(gitQuiet(["status", "--porcelain"], root) !== null && gitQuiet(["status", "--porcelain"], root) !== "");
          const before = worktreeSnapshot(root);
          const patchFile = path.join(root, "..", "changes.patch");
          fs.writeFileSync(patchFile, capturePatch(root));

          // Contaminate: a stray file plus an edit to a staged file.
          fs.writeFileSync(path.join(root, "stray.txt"), "junk\n");
          fs.writeFileSync(path.join(root, "a.txt"), "contaminated\n");

          restoreWorktree(root, patchFile);

          // Oracle 1: the integrity snapshot is exactly the pre-contamination one.
          expect(worktreeSnapshot(root)).toBe(before);
          // Oracle 2: file bytes equal the literal bytes the generator wrote.
          for (const [name, bytes] of expected) {
            const file = path.join(root, name);
            if (bytes === null) expect(fs.existsSync(file)).toBe(false);
            else expect(fs.readFileSync(file).equals(bytes)).toBe(true);
          }
          expect(fs.existsSync(path.join(root, "stray.txt"))).toBe(false);
        } finally {
          fs.rmSync(path.join(root, ".."), { recursive: true, force: true });
        }
      }),
      { numRuns: 25, seed: 21 },
    );
  }, 60_000);

  it("empty patch restores pristine HEAD when EXECUTE produced no changes", () => {
    const root = makeRepo();
    try {
      // No edits: the captured patch must be empty (precondition lock).
      const before = worktreeSnapshot(root);
      const patchFile = path.join(root, "..", "changes.patch");
      const patch = capturePatch(root);
      expect(patch.length).toBe(0);
      fs.writeFileSync(patchFile, patch);

      // Contaminate: stray untracked file + overwrite a tracked file.
      fs.writeFileSync(path.join(root, "stray.txt"), "junk\n");
      fs.writeFileSync(path.join(root, "a.txt"), "contaminated\n");

      restoreWorktree(root, patchFile);
      expect(worktreeSnapshot(root)).toBe(before);
      expect(fs.readFileSync(path.join(root, "a.txt"), "utf8")).toBe("a\n");
      expect(fs.existsSync(path.join(root, "stray.txt"))).toBe(false);
      expect(gitQuiet(["status", "--porcelain"], root)).toBe("");
    } finally {
      fs.rmSync(path.join(root, ".."), { recursive: true, force: true });
    }
  });

  it("removes stray files exposed by an EXECUTE .gitignore change", () => {
    const root = makeRepo();
    try {
      fs.writeFileSync(path.join(root, ".gitignore"), "snapshots/\n");
      sh(`git add .gitignore && git commit -m ignore-snapshots`, root);
      fs.writeFileSync(path.join(root, ".gitignore"), "");
      fs.writeFileSync(path.join(root, "output.txt"), "execute\n");
      sh("git add -A", root);
      const before = worktreeSnapshot(root);
      const patchFile = path.join(root, "..", "changes.patch");
      fs.writeFileSync(patchFile, capturePatch(root));

      fs.mkdirSync(path.join(root, "snapshots"), { recursive: true });
      fs.writeFileSync(path.join(root, "snapshots", "stray.txt"), "contamination\n");
      restoreWorktree(root, patchFile);

      expect(worktreeSnapshot(root)).toBe(before);
      expect(fs.readFileSync(path.join(root, "output.txt"), "utf8")).toBe("execute\n");
      expect(fs.existsSync(path.join(root, "snapshots", "stray.txt"))).toBe(false);
    } finally {
      fs.rmSync(path.join(root, ".."), { recursive: true, force: true });
    }
  });

  it("locks the original incident: a single new file round-trips (trimmed capture corrupted this patch)", () => {
    const root = makeRepo();
    try {
      fs.writeFileSync(path.join(root, "output.txt"), "hello\n");
      sh(`git add -A`, root);
      const before = worktreeSnapshot(root);
      const patchFile = path.join(root, "..", "changes.patch");
      fs.writeFileSync(patchFile, capturePatch(root));
      fs.writeFileSync(path.join(root, "stray.txt"), "junk\n");
      restoreWorktree(root, patchFile);
      expect(worktreeSnapshot(root)).toBe(before);
      expect(fs.readFileSync(path.join(root, "output.txt"), "utf8")).toBe("hello\n");
      expect(fs.existsSync(path.join(root, "stray.txt"))).toBe(false);
    } finally {
      fs.rmSync(path.join(root, ".."), { recursive: true, force: true });
    }
  });
});
