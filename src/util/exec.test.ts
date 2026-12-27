import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { exec, execOk } from "./exec.js";

describe("execOk", () => {
  it("reports timeout wording and elapsed seconds for a timed-out command", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "homonculus-exec-"));
    try {
      let caught: unknown;
      try {
        await execOk("sleep 5", { cwd: dir, timeoutMs: 300 });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(Error);
      const message = (caught as Error).message;
      expect(message).toMatch(/^Timed out after \d+(\.\d+)?s: sleep 5/);
      expect(message).not.toContain("Command failed");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reports exit code, elapsed seconds and output tail on non-zero exit", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "homonculus-exec-"));
    try {
      let caught: unknown;
      try {
        await execOk("echo boom >&2; exit 3", { cwd: dir });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(Error);
      const message = (caught as Error).message;
      expect(message).toMatch(/Command failed \(exit 3, elapsed \d+(\.\d+)?s\)/);
      expect(message).toContain("echo boom >&2; exit 3");
      expect(message).toContain("boom");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns the ExecResult unchanged on success", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "homonculus-exec-"));
    try {
      const result = await execOk("echo hi", { cwd: dir });
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toBe("hi\n");
      expect(result.timedOut).toBe(false);
      expect(result.command).toBe("echo hi");
      expect(result.durationMs).toBeGreaterThanOrEqual(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("exec", () => {
  it("marks timed-out results with timedOut and elapsed duration", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "homonculus-exec-"));
    try {
      const result = await exec("sleep 5", { cwd: dir, timeoutMs: 200 });
      expect(result.timedOut).toBe(true);
      expect(result.durationMs).toBeGreaterThanOrEqual(200);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
