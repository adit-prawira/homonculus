import fs from "node:fs";
import nodePath from "node:path";
import { git, gitQuiet } from "./git.js";
import { branchName, worktreePath } from "../config/paths.js";
import { execOk } from "../util/exec.js";

export interface Worktree {
  path: string;
  branch: string;
  created: boolean;
}

/**
 * Create (or reuse) the item's isolated worktree, branched from origin/<base>.
 * Worktrees live under the factory home, never inside the target repo.
 */
export async function ensureWorktree(
  root: string,
  slug: string,
  issue: number,
  baseBranch: string,
): Promise<Worktree> {
  const wtPath = worktreePath(slug, issue);
  const branch = branchName(issue);

  if (fs.existsSync(wtPath) && gitQuiet(["rev-parse", "--git-dir"], wtPath)) {
    return { path: wtPath, branch, created: false };
  }

  await execOk(`git fetch origin ${baseBranch}`, { cwd: root, timeoutMs: 120_000 });
  git(["worktree", "prune"], root);

  const branchExists = gitQuiet(["rev-parse", "--verify", `refs/heads/${branch}`], root) !== null;
  // git worktree add requires the target dir to not exist; ensure its parent does.
  fs.mkdirSync(nodePath.dirname(wtPath), { recursive: true });
  fs.rmSync(wtPath, { recursive: true, force: true });

  if (branchExists) {
    git(["worktree", "add", wtPath, branch], root);
  } else {
    git(["worktree", "add", "-b", branch, wtPath, `origin/${baseBranch}`], root);
  }
  return { path: wtPath, branch, created: true };
}

export function removeWorktree(root: string, path: string): void {
  git(["worktree", "remove", "--force", path], root);
  git(["worktree", "prune"], root);
}

/**
 * Discard setup-induced noise so EXECUTE starts from a pristine baseline.
 * Setup (e.g. `npm install`) can modify tracked files (lockfile annotations) or
 * create untracked files; none of that belongs in the item's PR. Gitignored
 * artifacts like node_modules are preserved.
 */
export function pristineWorktree(worktree: string): void {
  git(["checkout", "--", "."], worktree);
  git(["clean", "-fd"], worktree);
}

export function hasChanges(worktree: string): boolean {
  return git(["status", "--porcelain"], worktree).length > 0;
}

/** Stage everything and return the staged diff against HEAD (includes new files). */
export function stagedDiff(worktree: string): string {
  git(["add", "-A"], worktree);
  return git(["diff", "--cached", "--stat"], worktree) + "\n\n" + git(["diff", "--cached"], worktree);
}

/** Commit all staged changes. Returns the sha, or null when there was nothing to commit. */
export function commitAll(worktree: string, message: string): string | null {
  git(["add", "-A"], worktree);
  if (!hasChanges(worktree)) return null;
  git(["commit", "-m", message], worktree);
  return git(["rev-parse", "HEAD"], worktree);
}

export async function pushBranch(worktree: string, branch: string): Promise<void> {
  await execOk(`git push --force-with-lease -u origin ${branch}`, { cwd: worktree, timeoutMs: 120_000 });
}