import { spawnSync } from "node:child_process";
import { Octokit } from "@octokit/rest";

export const PLAN_MARKER = "<!-- homonculus:plan -->";
export const STATUS_MARKER = "<!-- homonculus:status -->";
const COMMAND_RE = /^\/homonculus\s+(approve|reject)\b\s*(.*)$/im;
const COMMENT_LIMIT = 60_000;

export interface IssueInfo {
  number: number;
  title: string;
  body: string;
  state: string;
  labels: string[];
}

export interface IssueComment {
  id: number;
  body: string;
  author: string;
  createdAt: string;
}

export interface ApprovalDecision {
  decision: "approved" | "rejected";
  reason: string;
  commentId: number;
}

/**
 * Parse an explicit `/homonculus approve|reject` command from a comment body.
 * Returns null for prose or anything that is not a decision command. Excluding
 * factory-authored (marked) comments is the caller's concern.
 */
export function parseDecisionComment(body: string): { verb: "approve" | "reject"; reason: string } | null {
  const m = body.match(COMMAND_RE);
  if (!m) return null;
  const verb = m[1]?.toLowerCase();
  if (verb !== "approve" && verb !== "reject") return null;
  return { verb, reason: (m[2] ?? "").trim() };
}

/**
 * Scan comments posted after the plan comment for an explicit human decision.
 * Factory-authored comments (marked) are ignored. Latest wins: the qualifying
 * decision with the greatest comment id supersedes earlier ones. When
 * `isAuthorized` is provided, comments whose author fails it are ignored, so an
 * unauthorized author can never produce — or supersede — a decision.
 */
export function findDecision(
  comments: IssueComment[],
  afterCommentId: number,
  isAuthorized?: (author: string) => boolean,
): ApprovalDecision | null {
  let latest: ApprovalDecision | null = null;
  for (const c of comments) {
    if (c.id <= afterCommentId) continue;
    if (c.body.includes(PLAN_MARKER) || c.body.includes(STATUS_MARKER)) continue;
    const parsed = parseDecisionComment(c.body);
    if (!parsed) continue;
    if (isAuthorized && !isAuthorized(c.author)) continue;
    if (!latest || c.id > latest.commentId) {
      latest = { decision: parsed.verb === "approve" ? "approved" : "rejected", reason: parsed.reason, commentId: c.id };
    }
  }
  return latest;
}

export function resolveGitHubToken(): string {
  const fromEnv = process.env.HOMONCULUS_GITHUB_TOKEN ?? process.env.GITHUB_TOKEN;
  if (fromEnv) return fromEnv;
  const gh = spawnSync("gh", ["auth", "token"], { encoding: "utf8" });
  if (gh.status === 0 && gh.stdout.trim()) return gh.stdout.trim();
  throw new Error(
    "No GitHub token. Set HOMONCULUS_GITHUB_TOKEN or GITHUB_TOKEN, or run 'gh auth login'.",
  );
}

export class Forge {
  private octokit: Octokit;
  private collaboratorCache = new Map<string, boolean>();

  constructor(
    public owner: string,
    public name: string,
    token?: string,
  ) {
    this.octokit = new Octokit({ auth: token ?? resolveGitHubToken() });
  }

  get repo(): string {
    return `${this.owner}/${this.name}`;
  }

  async getIssue(issue: number): Promise<IssueInfo> {
    const res = await this.octokit.issues.get({ owner: this.owner, repo: this.name, issue_number: issue });
    const d = res.data;
    return {
      number: d.number,
      title: d.title,
      body: d.body ?? "",
      state: d.state,
      labels: d.labels.map((l) => (typeof l === "string" ? l : (l.name ?? ""))),
    };
  }

  async defaultBranch(): Promise<string> {
    const res = await this.octokit.repos.get({ owner: this.owner, repo: this.name });
    return res.data.default_branch;
  }

  async listComments(issue: number): Promise<IssueComment[]> {
    const data = await this.octokit.paginate(this.octokit.issues.listComments, {
      owner: this.owner,
      repo: this.name,
      issue_number: issue,
      per_page: 100,
    });
    return data.map((c) => ({
      id: c.id,
      body: c.body ?? "",
      author: c.user?.login ?? "unknown",
      createdAt: c.created_at,
    }));
  }

  /**
   * Whether `username` is a repo collaborator (GitHub API). Definitive results
   * (204 collaborator / 404 not) are cached per login; indeterminate errors
   * (auth/network/server) fail closed — not authorized — and are not cached.
   */
  async isCollaborator(username: string): Promise<boolean> {
    const key = username.toLowerCase();
    const cached = this.collaboratorCache.get(key);
    if (cached !== undefined) return cached;
    try {
      await this.octokit.repos.checkCollaborator({ owner: this.owner, repo: this.name, username });
      this.collaboratorCache.set(key, true);
      return true;
    } catch (err) {
      if ((err as { status?: number }).status === 404) {
        this.collaboratorCache.set(key, false);
        return false;
      }
      return false;
    }
  }

  async comment(issue: number, body: string): Promise<number> {
    const truncated =
      body.length > COMMENT_LIMIT ? body.slice(0, COMMENT_LIMIT) + "\n\n…(truncated by homonculus)" : body;
    const res = await this.octokit.issues.createComment({
      owner: this.owner,
      repo: this.name,
      issue_number: issue,
      body: truncated,
    });
    return res.data.id;
  }

  async findOpenPR(branch: string): Promise<{ number: number; url: string } | null> {
    const res = await this.octokit.pulls.list({
      owner: this.owner,
      repo: this.name,
      head: `${this.owner}:${branch}`,
      state: "open",
    });
    const pr = res.data[0];
    return pr ? { number: pr.number, url: pr.html_url } : null;
  }

  async createPR(opts: { title: string; head: string; base: string; body: string }): Promise<{ number: number; url: string }> {
    const res = await this.octokit.pulls.create({
      owner: this.owner,
      repo: this.name,
      title: opts.title,
      head: opts.head,
      base: opts.base,
      body: opts.body,
    });
    return { number: res.data.number, url: res.data.html_url };
  }

  async getPR(number: number): Promise<PullRequestInfo> {
    const res = await this.octokit.pulls.get({ owner: this.owner, repo: this.name, pull_number: number });
    const d = res.data;
    return {
      number: d.number,
      url: d.html_url,
      state: d.state,
      merged: d.merged,
      headSha: d.head.sha,
      mergeCommitSha: d.merge_commit_sha,
      mergeable: d.mergeable,
      mergeableState: d.mergeable_state,
    };
  }

  /** Check runs (GitHub Actions etc.) on a ref. */
  async checkRuns(ref: string): Promise<CheckRun[]> {
    const data = await this.octokit.paginate(this.octokit.checks.listForRef, {
      owner: this.owner,
      repo: this.name,
      ref,
      per_page: 100,
    });
    return data.map((c) => ({ name: c.name, status: c.status, conclusion: c.conclusion }));
  }

  /** Combined commit status (external CI) on a ref. */
  async combinedStatus(ref: string): Promise<CombinedStatus> {
    const res = await this.octokit.repos.getCombinedStatusForRef({ owner: this.owner, repo: this.name, ref });
    return { state: res.data.state, totalCount: res.data.total_count };
  }

  /**
   * Merge a PR. `sha` binds the merge to the expected head: GitHub refuses if the
   * head moved (history conservation at merge time). Refusals (405 not mergeable /
   * method disallowed, 409 conflict or head mismatch) throw for the caller to
   * escalate — the factory never blind-retries a merge.
   */
  async mergePR(number: number, opts: { method: "squash" | "rebase"; sha: string }): Promise<{ sha: string }> {
    const res = await this.octokit.pulls.merge({
      owner: this.owner,
      repo: this.name,
      pull_number: number,
      merge_method: opts.method,
      sha: opts.sha,
    });
    return { sha: res.data.sha };
  }
}

export interface PullRequestInfo {
  number: number;
  url: string;
  state: string;
  merged: boolean;
  headSha: string;
  mergeCommitSha: string | null;
  mergeable: boolean | null;
  mergeableState: string | null;
}

export interface CheckRun {
  name: string;
  status: string;
  conclusion: string | null;
}

export interface CombinedStatus {
  state: string;
  totalCount: number;
}

export type CiState = "none" | "pending" | "success" | "failure";

/** Conclusions that count as green; anything else on a completed run is not green. */
export const GREEN_CONCLUSIONS = new Set(["success", "neutral", "skipped"]);

/**
 * Pure CI aggregation for the merge gate's checks floor. Failure wins over
 * pending (one red check dooms the merge — no waiting on the rest). No check
 * runs and no commit statuses means the repo has no CI: "none", and the local
 * configured-checks floor carries (project-agnostic).
 */
export function aggregateCi(runs: CheckRun[], combined: CombinedStatus): CiState {
  if (runs.length === 0 && combined.totalCount === 0) return "none";
  const runFailed = runs.some((r) => r.status === "completed" && !GREEN_CONCLUSIONS.has(r.conclusion ?? ""));
  const statusFailed = combined.totalCount > 0 && (combined.state === "failure" || combined.state === "error");
  if (runFailed || statusFailed) return "failure";
  const runPending = runs.some((r) => r.status !== "completed");
  const statusPending = combined.totalCount > 0 && combined.state === "pending";
  if (runPending || statusPending) return "pending";
  return "success";
}