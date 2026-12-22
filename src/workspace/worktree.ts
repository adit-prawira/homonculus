import fs from "node:fs";
import { createHash } from "node:crypto";
import nodePath from "node:path";
import { git, gitBuffer, gitQuiet } from "./git.js";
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

/**
 * Integrity snapshot of the item's artifact: tracked changes vs HEAD plus the
 * untracked-file list. Review seats run in this worktree; the factory compares
 * snapshots to detect (and recover from) source contamination.
 */
export function worktreeSnapshot(worktree: string): string {
  // Raw bytes: UTF-8 decoding would map distinct non-UTF-8 bytes to the same replacement char.
  const diff = gitBuffer(["diff", "HEAD"], worktree);
  const status = git(["status", "--porcelain"], worktree);
  return createHash("sha256").update(diff).update("\u0000").update(status).digest("hex");
}

/**
 * Capture the staged artifact as a binary-safe patch. Byte-exact Buffer: trimming
 * the final newline corrupts the patch for git apply, and UTF-8 decoding corrupts
 * non-UTF-8 content that git diff emits in text mode.
 */
export function capturePatch(worktree: string): Buffer {
  return gitBuffer(["diff", "--cached", "--binary"], worktree);
}

/**
 * Restore the worktree to exactly the saved patch (factory-owned recovery).
 * The patch must be a full `git diff --cached --binary` against the same HEAD.
 */
export function restoreWorktree(worktree: string, patchFile: string, baseCommit = "HEAD"): void {
  git(["reset", "--hard", baseCommit], worktree);
  // -ffd (double force) also removes nested git repositories left by contamination,
  // which a single -f would skip; gitignored artifacts like node_modules are preserved.
  git(["clean", "-ffd"], worktree);
  // An empty patch (EXECUTE produced no changes) is not valid git-apply input;
  // reset+clean already restored pristine HEAD.
  if (fs.statSync(patchFile).size > 0) {
    git(["apply", "--index", "--whitespace=nowarn", patchFile], worktree);
  }
  // Applying an execute patch can change .gitignore. Clean again under the
  // restored ignore rules; --index keeps intended patch additions tracked.
  git(["clean", "-ffd"], worktree);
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
