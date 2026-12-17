import os from "node:os";
import path from "node:path";

/** Central factory home: all state, artifacts, and worktrees live here, never in the target repo. */
export function factoryHome(): string {
  return process.env.HOMONCULUS_HOME ?? path.join(os.homedir(), ".homonculus");
}

export function dbPath(): string {
  return path.join(factoryHome(), "state.db");
}

export function itemDir(repoSlug: string, issue: number): string {
  return path.join(factoryHome(), "items", repoSlug, String(issue));
}

export function worktreePath(repoSlug: string, issue: number): string {
  return path.join(factoryHome(), "worktrees", repoSlug, `issue-${issue}`);
}

export function branchName(issue: number): string {
  return `homonculus/issue-${issue}`;
}

/** "owner/name" -> "owner-name" for filesystem paths. */
export function repoSlug(repo: string): string {
  return repo.replace("/", "-");
}