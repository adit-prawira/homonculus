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
 * Scan comments posted after the plan comment for an explicit human decision.
 * Factory-authored comments (marked) are ignored. Latest wins: the qualifying
 * decision with the greatest comment id supersedes earlier ones.
 */
export function findDecision(comments: IssueComment[], afterCommentId: number): ApprovalDecision | null {
  let latest: ApprovalDecision | null = null;
  for (const c of comments) {
    if (c.id <= afterCommentId) continue;
    if (c.body.includes(PLAN_MARKER) || c.body.includes(STATUS_MARKER)) continue;
    const m = c.body.match(COMMAND_RE);
    if (!m) continue;
    const verb = m[1]?.toLowerCase();
    if (verb !== "approve" && verb !== "reject") continue;
    if (!latest || c.id > latest.commentId) {
      latest = { decision: verb === "approve" ? "approved" : "rejected", reason: (m[2] ?? "").trim(), commentId: c.id };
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
}