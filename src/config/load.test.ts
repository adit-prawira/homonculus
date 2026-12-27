import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { CONFIG_FILENAME, loadConfig } from "./load.js";

function sh(cmd: string, cwd: string): void {
  const r = spawnSync(cmd, { cwd, shell: "/bin/bash", encoding: "utf8" });
  if (r.status !== 0) throw new Error(`setup failed: ${cmd}\n${r.stderr}`);
}

interface Harness {
  base: string;
  root: string;
  cleanup: () => void;
}

function harness(): Harness {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "homonculus-load-"));
  const root = path.join(base, "repo");
  fs.mkdirSync(root);
  sh(`git init -b main "${root}"`, base);
  sh(`git config user.email factory@test.local`, root);
  sh(`git config user.name Factory`, root);
  fs.writeFileSync(path.join(root, "README.md"), "# target\n");
  sh(`git add -A && git commit -m init`, root);
  return {
    base,
    root,
    cleanup: () => fs.rmSync(base, { recursive: true, force: true }),
  };
}

function writeConfig(root: string, raw: Record<string, unknown>): void {
  fs.writeFileSync(path.join(root, "homonculus.json"), JSON.stringify(raw));
}

let active: Harness | null = null;
afterEach(() => {
  active?.cleanup();
  active = null;
});

describe("loadConfig repo resolution", () => {
  it("uses config.repo without touching the remote when origin is missing", () => {
    const h = harness();
    active = h;
    writeConfig(h.root, { repo: "acme/widget" });
    const loaded = loadConfig(h.root);
    expect(loaded.repo).toBe("acme/widget");
    expect(loaded.root).toBe(fs.realpathSync(h.root));
  });

  it("uses config.repo even when origin is a non-parseable local path", () => {
    const h = harness();
    active = h;
    const bare = path.join(h.base, "origin.git");
    sh(`git init --bare "${bare}"`, h.base);
    sh(`git remote add origin "${bare}"`, h.root);
    writeConfig(h.root, { repo: "acme/widget" });
    const loaded = loadConfig(h.root);
    expect(loaded.repo).toBe("acme/widget");
  });

  it("throws the helpful error when origin is missing and config.repo is absent", () => {
    const h = harness();
    active = h;
    writeConfig(h.root, {});
    expect(() => loadConfig(h.root)).toThrow(/No git remote 'origin' found; set config\.repo explicitly/);
  });

  it("throws the parse error for a local-path origin when config.repo is absent", () => {
    const h = harness();
    active = h;
    const bare = path.join(h.base, "origin.git");
    sh(`git init --bare "${bare}"`, h.base);
    sh(`git remote add origin "${bare}"`, h.root);
    writeConfig(h.root, {});
    expect(() => loadConfig(h.root)).toThrow(/Could not parse GitHub remote URL/);
  });

  it("derives owner/name from a GitHub-style origin when config.repo is absent", () => {
    const h = harness();
    active = h;
    sh(`git remote add origin https://github.com/acme/widget.git`, h.root);
    writeConfig(h.root, {});
    const loaded = loadConfig(h.root);
    expect(loaded.repo).toBe("acme/widget");
  });
});

describe("loadConfig schema validation", () => {
  it("names the config file and offending field when gates.plan is invalid", () => {
    const h = harness();
    active = h;
    writeConfig(h.root, { repo: "acme/widget", gates: { plan: "auto" } });
    const expectedPath = path.join(fs.realpathSync(h.root), CONFIG_FILENAME);
    let message = "";
    try {
      loadConfig(h.root);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain(`Invalid config in ${expectedPath}`);
    expect(message).toContain("gates");
    expect(message).toContain("plan");
  });

  it("still loads a valid config with an explicit gates.plan", () => {
    const h = harness();
    active = h;
    writeConfig(h.root, { repo: "acme/widget", gates: { plan: "evidence" } });
    const loaded = loadConfig(h.root);
    expect(loaded.config.gates.plan).toBe("evidence");
    expect(loaded.repo).toBe("acme/widget");
  });
});