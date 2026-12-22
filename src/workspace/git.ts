import { spawnSync } from "node:child_process";

export interface RemoteInfo {
  owner: string;
  name: string;
}

/** Parse https or ssh GitHub remote URLs into owner/name. */
export function parseRemoteUrl(url: string): RemoteInfo | null {
  const trimmed = url.trim();
  const patterns = [
    /^https?:\/\/[^/]+\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/,
    /^git@[^:]+:([^/]+)\/([^/]+?)(?:\.git)?$/,
    /^ssh:\/\/git@[^/]+\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/,
  ];
  for (const re of patterns) {
    const m = trimmed.match(re);
    if (m && m[1] && m[2]) return { owner: m[1], name: m[2] };
  }
  return null;
}

export function git(args: string[], cwd: string): string {
  const res = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (res.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed in ${cwd}: ${(res.stderr || res.stdout || "").trim()}`);
  }
  return (res.stdout ?? "").trim();
}

/** Byte-exact stdout as a Buffer: patches and binary diffs must never be UTF-8 decoded. */
export function gitBuffer(args: string[], cwd: string): Buffer {
  const res = spawnSync("git", args, { cwd, maxBuffer: 1024 * 1024 * 1024 });
  if (res.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed in ${cwd}: ${(res.stderr?.toString() || "").trim()}`);
  }
  return res.stdout ?? Buffer.alloc(0);
}

export function gitQuiet(args: string[], cwd: string): string | null {
  const res = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (res.status !== 0) return null;
  return (res.stdout ?? "").trim();
}

export function repoRoot(cwd: string): string {
  const root = gitQuiet(["rev-parse", "--show-toplevel"], cwd);
  if (!root) throw new Error(`Not a git repository: ${cwd}`);
  return root;
}

export function remoteInfo(root: string): RemoteInfo {
  const url = gitQuiet(["remote", "get-url", "origin"], root);
  if (!url) throw new Error("No git remote 'origin' found; set config.repo explicitly.");
  const info = parseRemoteUrl(url);
  if (!info) throw new Error(`Could not parse GitHub remote URL: ${url}`);
  return info;
}
