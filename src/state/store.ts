import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import type { ItemState } from "../pipeline/states.js";
import type { Evidence, RiskClass } from "../pipeline/confidence.js";

export interface ItemRow {
  repo: string;
  issue: number;
  state: ItemState;
  title: string;
  branch: string | null;
  worktree: string | null;
  prNumber: number | null;
  prUrl: string | null;
  fixCycles: number;
  reviewCycles: number;
  planApproved: boolean;
  planCommentId: number | null;
  setupDone: boolean;
  lastStation: string | null;
  error: string | null;
  /** Risk class assigned by the plan-judge (Phase 3); null for legacy items. */
  riskClass: RiskClass | null;
  /** SHA of the merge commit when the evidence gate merged the PR (Phase 4); null otherwise. */
  mergedSha: string | null;
  /** Method used for the autonomous merge (squash/rebase); null when not auto-merged. */
  mergeMethod: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface EventRow {
  id: number;
  repo: string;
  issue: number;
  at: string;
  kind: string;
  station: string | null;
  detail: string | null;
}

export interface SessionRow {
  id: number;
  repo: string;
  issue: number;
  station: string;
  sessionId: string;
  messageId: string | null;
  cost: number;
  tokensIn: number;
  tokensOut: number;
  at: string;
}

export interface EvidenceRow {
  id: number;
  repo: string;
  issue: number;
  station: string;
  rung: number;
  verdict: string;
  summary: string;
  artifacts: string[];
  at: string;
}

type RawItem = {
  repo: string;
  issue: number;
  state: string;
  title: string;
  branch: string | null;
  worktree: string | null;
  pr_number: number | null;
  pr_url: string | null;
  fix_cycles: number;
  review_cycles: number;
  plan_approved: number;
  plan_comment_id: number | null;
  setup_done: number;
  last_station: string | null;
  error: string | null;
  risk_class: string | null;
  merged_sha: string | null;
  merge_method: string | null;
  created_at: string;
  updated_at: string;
};

function toItem(r: RawItem): ItemRow {
  return {
    repo: r.repo,
    issue: r.issue,
    state: r.state as ItemState,
    title: r.title,
    branch: r.branch,
    worktree: r.worktree,
    prNumber: r.pr_number,
    prUrl: r.pr_url,
    fixCycles: r.fix_cycles,
    reviewCycles: r.review_cycles,
    planApproved: r.plan_approved === 1,
    planCommentId: r.plan_comment_id,
    setupDone: r.setup_done === 1,
    lastStation: r.last_station,
    error: r.error,
    riskClass: (r.risk_class as RiskClass | null) ?? null,
    mergedSha: r.merged_sha ?? null,
    mergeMethod: r.merge_method ?? null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS items (
  repo TEXT NOT NULL,
  issue INTEGER NOT NULL,
  state TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  branch TEXT,
  worktree TEXT,
  pr_number INTEGER,
  pr_url TEXT,
  fix_cycles INTEGER NOT NULL DEFAULT 0,
  review_cycles INTEGER NOT NULL DEFAULT 0,
  plan_approved INTEGER NOT NULL DEFAULT 0,
  plan_comment_id INTEGER,
  setup_done INTEGER NOT NULL DEFAULT 0,
  last_station TEXT,
  error TEXT,
  risk_class TEXT,
  merged_sha TEXT,
  merge_method TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (repo, issue)
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  repo TEXT NOT NULL,
  issue INTEGER NOT NULL,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  station TEXT,
  detail TEXT
);
CREATE INDEX IF NOT EXISTS events_item ON events (repo, issue, id);
CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  repo TEXT NOT NULL,
  issue INTEGER NOT NULL,
  station TEXT NOT NULL,
  session_id TEXT NOT NULL,
  message_id TEXT,
  cost REAL NOT NULL DEFAULT 0,
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS evidence (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  repo TEXT NOT NULL,
  issue INTEGER NOT NULL,
  station TEXT NOT NULL,
  rung INTEGER NOT NULL,
  verdict TEXT NOT NULL,
  summary TEXT NOT NULL,
  artifacts TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS evidence_item ON evidence (repo, issue, id);
`;

export type ItemPatch = Partial<
  Pick<
    ItemRow,
    | "state"
    | "title"
    | "branch"
    | "worktree"
    | "prNumber"
    | "prUrl"
    | "fixCycles"
    | "reviewCycles"
    | "planApproved"
    | "planCommentId"
    | "setupDone"
    | "lastStation"
    | "error"
    | "riskClass"
    | "mergedSha"
    | "mergeMethod"
  >
>;

const PATCH_COLUMNS: Record<keyof ItemPatch, string> = {
  state: "state",
  title: "title",
  branch: "branch",
  worktree: "worktree",
  prNumber: "pr_number",
  prUrl: "pr_url",
  fixCycles: "fix_cycles",
  reviewCycles: "review_cycles",
  planApproved: "plan_approved",
  planCommentId: "plan_comment_id",
  setupDone: "setup_done",
  lastStation: "last_station",
  error: "error",
  riskClass: "risk_class",
  mergedSha: "merged_sha",
  mergeMethod: "merge_method",
};

export class Store {
  private db: Database.Database;

  constructor(dbFile: string) {
    fs.mkdirSync(path.dirname(dbFile), { recursive: true });
    this.db = new Database(dbFile);
    this.db.pragma("journal_mode = WAL");
    this.db.exec(SCHEMA);
    const cols = this.db.prepare("PRAGMA table_info(items)").all() as { name: string }[];
    if (!cols.some((c) => c.name === "last_station")) {
      this.db.exec("ALTER TABLE items ADD COLUMN last_station TEXT");
    }
    if (!cols.some((c) => c.name === "risk_class")) {
      this.db.exec("ALTER TABLE items ADD COLUMN risk_class TEXT");
    }
    if (!cols.some((c) => c.name === "merged_sha")) {
      this.db.exec("ALTER TABLE items ADD COLUMN merged_sha TEXT");
    }
    if (!cols.some((c) => c.name === "merge_method")) {
      this.db.exec("ALTER TABLE items ADD COLUMN merge_method TEXT");
    }
  }

  /** Create the item if missing; refresh title; never reset progress. */
  ensureItem(repo: string, issue: number, title: string): ItemRow {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO items (repo, issue, state, title, created_at, updated_at)
         VALUES (?, ?, 'queued', ?, ?, ?)
         ON CONFLICT(repo, issue) DO UPDATE SET title = excluded.title, updated_at = excluded.updated_at`,
      )
      .run(repo, issue, title, now, now);
    return this.getItem(repo, issue)!;
  }

  getItem(repo: string, issue: number): ItemRow | null {
    const row = this.db.prepare(`SELECT * FROM items WHERE repo = ? AND issue = ?`).get(repo, issue) as
      | RawItem
      | undefined;
    return row ? toItem(row) : null;
  }

  listItems(repo?: string): ItemRow[] {
    const rows = repo
      ? this.db.prepare(`SELECT * FROM items WHERE repo = ? ORDER BY updated_at DESC`).all(repo)
      : this.db.prepare(`SELECT * FROM items ORDER BY updated_at DESC`).all();
    return (rows as RawItem[]).map(toItem);
  }

  patchItem(repo: string, issue: number, patch: ItemPatch): void {
    const entries = Object.entries(patch).filter(([, v]) => v !== undefined) as [keyof ItemPatch, unknown][];
    if (entries.length === 0) return;
    const sets: string[] = [];
    const values: unknown[] = [];
    for (const [key, value] of entries) {
      sets.push(`${PATCH_COLUMNS[key]} = ?`);
      values.push(typeof value === "boolean" ? (value ? 1 : 0) : value);
    }
    sets.push("updated_at = ?");
    values.push(new Date().toISOString(), repo, issue);
    this.db.prepare(`UPDATE items SET ${sets.join(", ")} WHERE repo = ? AND issue = ?`).run(...values);
  }

  addEvent(repo: string, issue: number, kind: string, station?: string, detail?: unknown): void {
    this.db
      .prepare(`INSERT INTO events (repo, issue, at, kind, station, detail) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(
        repo,
        issue,
        new Date().toISOString(),
        kind,
        station ?? null,
        detail === undefined ? null : JSON.stringify(detail),
      );
  }

  events(repo: string, issue: number, limit = 200): EventRow[] {
    return this.db
      .prepare(`SELECT * FROM events WHERE repo = ? AND issue = ? ORDER BY id DESC LIMIT ?`)
      .all(repo, issue, limit) as EventRow[];
  }

  recordSession(
    repo: string,
    issue: number,
    station: string,
    sessionId: string,
    messageId: string | null,
    cost: number,
    tokensIn: number,
    tokensOut: number,
  ): void {
    this.db
      .prepare(
        `INSERT INTO sessions (repo, issue, station, session_id, message_id, cost, tokens_in, tokens_out, at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(repo, issue, station, sessionId, messageId, cost, tokensIn, tokensOut, new Date().toISOString());
  }

  sessions(repo: string, issue: number): SessionRow[] {
    const rows = this.db
      .prepare(`SELECT * FROM sessions WHERE repo = ? AND issue = ? ORDER BY id`)
      .all(repo, issue) as {
      id: number;
      repo: string;
      issue: number;
      station: string;
      session_id: string;
      message_id: string | null;
      cost: number;
      tokens_in: number;
      tokens_out: number;
      at: string;
    }[];
    return rows.map((r) => ({
      id: r.id,
      repo: r.repo,
      issue: r.issue,
      station: r.station,
      sessionId: r.session_id,
      messageId: r.message_id,
      cost: r.cost,
      tokensIn: r.tokens_in,
      tokensOut: r.tokens_out,
      at: r.at,
    }));
  }

  recordEvidence(repo: string, issue: number, station: string, evidence: Evidence): void {
    this.db
      .prepare(
        `INSERT INTO evidence (repo, issue, station, rung, verdict, summary, artifacts, at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        repo, issue, station, evidence.rung, evidence.verdict, evidence.summary,
        JSON.stringify(evidence.artifacts), new Date().toISOString(),
      );
  }

  evidence(repo: string, issue: number): EvidenceRow[] {
    const rows = this.db
      .prepare(`SELECT * FROM evidence WHERE repo = ? AND issue = ? ORDER BY id`)
      .all(repo, issue) as {
      id: number; repo: string; issue: number; station: string; rung: number;
      verdict: string; summary: string; artifacts: string; at: string;
    }[];
    return rows.map((r) => ({
      id: r.id, repo: r.repo, issue: r.issue, station: r.station, rung: r.rung,
      verdict: r.verdict, summary: r.summary,
      artifacts: JSON.parse(r.artifacts) as string[], at: r.at,
    }));
  }

  close(): void {
    this.db.close();
  }
}