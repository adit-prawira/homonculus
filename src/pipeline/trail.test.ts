import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { trailLog, trailPath } from "./trail.js";

describe("decision trail", () => {
  it("writes the header once and appends sanitized rows", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "homonculus-trail-"));
    try {
      trailLog(dir, "verify", "ran checks", "all pass", "a.log", "verified");
      trailLog(dir, "execute", "=cmd", "why\twith\ttabs", "b.log", "ok");
      const content = fs.readFileSync(trailPath(dir), "utf8");
      const lines = content.trim().split("\n");
      expect(lines[0]).toBe("ts\tphase\tdecision\twhy\tevidence\tresult");
      expect(lines).toHaveLength(3);
      // Formula prefix neutralized; tabs flattened to spaces.
      expect(lines[2]).toContain("'=cmd");
      expect(lines[2]).toContain("why with tabs");
      // Each row has exactly 6 columns.
      for (const line of lines) expect(line.split("\t")).toHaveLength(6);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});