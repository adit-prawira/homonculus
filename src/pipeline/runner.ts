import fs from "node:fs";
import path from "node:path";
import type { LoadedConfig } from "../config/load.js";
import { itemDir, repoSlug } from "../config/paths.js";
import { findDecision, parseDecisionComment, PLAN_MARKER, STATUS_MARKER, type Forge, type IssueComment } from "../forge/github.js";
import { executeStation } from "../stations/execute.js";
import { mergeGateStation } from "../stations/merge-gate.js";
import { planJudgeStation } from "../stations/plan-judge.js";
import { planStation } from "../stations/plan.js";
import { prStation } from "../stations/pr.js";
import { reviewStation } from "../stations/review.js";
import { specStation } from "../stations/spec.js";
import type { StationContext, StationResult } from "../stations/types.js";
import { verifyStation } from "../stations/verify.js";
import { verifyBehaviorStation } from "../stations/verify-behavior.js";
import type { AgentRuntime } from "../runtime/types.js";
import { StationRunError } from "../runtime/types.js";
import type { ItemPatch, ItemRow, Store } from "../state/store.js";
import { exec } from "../util/exec.js";
import { log } from "../util/log.js";
import { ensureWorktree, pristineWorktree } from "../workspace/worktree.js";
import { exhaustionResumeTarget, PAUSED_STATES, TERMINAL_STATES, transition, type ItemState } from "./states.js";
import { trailLog, trailPath } from "./trail.js";

const STATION_MAP: Partial<Record<ItemState, (ctx: StationContext) => Promise<StationResult>>> = {
  spec: specStation,
  plan: planStation,
  plan_judge: planJudgeStation,
  execute: executeStation,
  verify: verifyStation,
  verify_behavior: verifyBehaviorStation,
  review: reviewStation,
  pr: prStation,
  merge_gate: mergeGateStation,
};

const MAX_ITERATIONS = 100;

export interface RunnerOptions {
  /** Skip the plan approval gate for this run. */
  autoApprove?: boolean;
  /** Keep polling for plan approval at the gate (default true). */
  wait?: boolean;
  pollIntervalSec?: number;
  /** Iteration budget for this run (default 100). Testability override. */
  maxIterations?: number;
  /** Progress sink for agent tool activity. */
  onEvent?: (e: import("../runtime/types.js").RuntimeEvent) => void;
}

export interface RunnerDeps {
  store: Store;
  runtime: AgentRuntime;
  forge: Forge;
  loaded: LoadedConfig;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function escalate(deps: RunnerDeps, issue: number, state: ItemState, reason: string): Promise<void> {
  const { store, forge } = deps;
  const item = store.getItem(deps.loaded.repo, issue);
  const detail = item?.error ? `\n\nError: ${item.error}` : "";
  try {
    await forge.comment(
      issue,
      `${STATUS_MARKER}\n**homonculus — needs human attention** (${state})\n\n${reason}${detail}\n\nArtifacts: \`${itemDir(repoSlug(deps.loaded.repo), issue)}\`\nAfter addressing this, re-run \`homonculus do ${issue}\`.`,
    );
  } catch (err) {
    log.warn(`could not post escalation comment: ${(err as Error).message}`);
  }
}

/**
 * Author filter for plan decisions. A non-empty `intake.approvers` allowlist
 * replaces the repo-collaborator check; otherwise a decision is honored only from
 * a collaborator. Unauthorized decision comments are debug-logged and ignored.
 * Local CLI approval is unaffected (it is an authenticated local action, handled
 * separately via `planApproved`). Logins are compared case-insensitively.
 */
async function decisionAuthorizer(
  forge: Forge,
  approvers: string[],
  comments: IssueComment[],
  afterCommentId: number,
): Promise<(author: string) => boolean> {
  if (approvers.length > 0) {
    const allowed = new Set(approvers.map((a) => a.toLowerCase()));
    return (author) => allowed.has(author.toLowerCase());
  }
  const allowed = new Set<string>();
  for (const c of comments) {
    if (c.id <= afterCommentId) continue;
    if (c.body.includes(PLAN_MARKER) || c.body.includes(STATUS_MARKER)) continue;
    if (!parseDecisionComment(c.body)) continue;
    if (await forge.isCollaborator(c.author)) allowed.add(c.author.toLowerCase());
    else log.debug(`ignoring plan decision from '${c.author}' (not a collaborator)`);
  }
  return (author) => allowed.has(author.toLowerCase());
}

/** Drive one work item through the factory until it ships, pauses, or fails. Resumable. */
export async function runItem(deps: RunnerDeps, issue: number, opts: RunnerOptions = {}): Promise<ItemRow> {
  const { store, forge, loaded } = deps;
  const { config, root, repo } = loaded;
  const slug = repoSlug(repo);
  const wait = opts.wait ?? true;
  const pollMs = (opts.pollIntervalSec ?? config.intake.pollIntervalSec) * 1000;
  const maxIterations = opts.maxIterations ?? MAX_ITERATIONS;
  if (!Number.isInteger(maxIterations) || maxIterations < 1) {
    throw new Error(`maxIterations must be a positive integer, got ${opts.maxIterations}`);
  }

  const issueInfo = await forge.getIssue(issue);
  if (issueInfo.state !== "open") log.warn(`issue #${issue} is ${issueInfo.state}; proceeding anyway`);
  let item = store.ensureItem(repo, issue, issueInfo.title);
  store.addEvent(repo, issue, "run_start", undefined, { state: item.state });

  if (TERMINAL_STATES.has(item.state)) {
    log.info(`item #${issue} already ${item.state}`);
    return item;
  }

  // Resume from a paused failure by retrying the station that was running.
  if ((item.state === "failed" || item.state === "needs_human") && item.lastStation) {
    log.info(`resuming #${issue} at ${item.lastStation} (was ${item.state})`);
    store.patchItem(repo, issue, { state: item.lastStation as ItemState, error: null });
    item = store.getItem(repo, issue)!;
  }

  const baseBranch = config.baseBranch ?? (await forge.defaultBranch());
  const wt = await ensureWorktree(root, slug, issue, baseBranch);
  store.patchItem(repo, issue, { branch: wt.branch, worktree: wt.path });
  const artifacts = itemDir(slug, issue);

  if (!item.setupDone && config.commands.setup) {
    log.step("setup", config.commands.setup);
    const result = await exec(config.commands.setup, { cwd: wt.path, timeoutMs: 30 * 60_000 });
    fs.mkdirSync(artifacts, { recursive: true });
    fs.writeFileSync(
      path.join(artifacts, "setup.log"),
      `$ ${config.commands.setup}\nexit ${result.exitCode}\n\n${result.stdout}\n${result.stderr}`,
    );
    if (result.exitCode !== 0) {
      store.patchItem(repo, issue, { state: "failed", error: `setup command failed (exit ${result.exitCode})`, lastStation: "spec" });
      await escalate(deps, issue, "failed", "The configured setup command failed in the worktree.");
      return store.getItem(repo, issue)!;
    }
    // Setup can dirty tracked files (e.g. npm's lockfile annotation); start EXECUTE clean.
    pristineWorktree(wt.path);
    store.patchItem(repo, issue, { setupDone: true });
  } else if (!item.setupDone) {
    store.patchItem(repo, issue, { setupDone: true });
  }

  let announcedWaiting = false;

  let i = 0;
  for (; i < maxIterations; i++) {
    item = store.getItem(repo, issue)!;
    const state = item.state;

    if (TERMINAL_STATES.has(state) || (PAUSED_STATES.has(state) && state !== "awaiting_approval" && state !== "awaiting_merge")) {
      break;
    }

    const budget = {
      fixCycles: item.fixCycles,
      maxFixCycles: config.verify.maxFixCycles,
      reviewCycles: item.reviewCycles,
      maxReviewCycles: config.review.maxReviewCycles,
    };

    if (state === "queued") {
      const t = transition(state, "ok", budget);
      store.patchItem(repo, issue, { state: t.state });
      continue;
    }

    if (state === "awaiting_approval") {
      let outcome: "approved" | "rejected" | null = null;
      if (opts.autoApprove) {
        outcome = "approved";
      } else {
        const comments = await forge.listComments(issue);
        const isAuthorized = await decisionAuthorizer(forge, config.intake.approvers, comments, item.planCommentId ?? 0);
        const decision = findDecision(comments, item.planCommentId ?? 0, isAuthorized);
        if (decision) {
          outcome = decision.decision === "approved" ? "approved" : "rejected";
          if (decision.decision === "rejected") {
            await forge.comment(issue, `${STATUS_MARKER}\n**homonculus — plan rejected.** ${decision.reason || ""} Item cancelled.`).catch(() => {});
          }
        } else if (item.planApproved) {
          outcome = "approved";
        }
      }
      if (!outcome) {
        if (!wait) {
          log.info(`# ${issue}: plan awaiting approval; exiting (--no-wait)`);
          break;
        }
        if (!announcedWaiting) {
          log.info(`#${issue}: waiting for plan approval — reply '/homonculus approve' on the issue, or run 'homonculus approve ${issue}'`);
          announcedWaiting = true;
        }
        await sleep(pollMs);
        continue;
      }
      if (outcome === "approved") store.patchItem(repo, issue, { planApproved: true });
      const t = transition(state, outcome, budget);
      store.addEvent(repo, issue, "state_change", undefined, { from: state, to: t.state, outcome });
      store.patchItem(repo, issue, { state: t.state });
      if (t.stop) break;
      continue;
    }

    if (state === "awaiting_merge") {
      // The human's action is merging (or closing) the PR on GitHub; reconcile by
      // polling PR state, mirroring the awaiting_approval decision poll.
      if (!item.prNumber) {
        store.patchItem(repo, issue, { state: "needs_human", error: "awaiting_merge without a PR number." });
        await escalate(deps, issue, "needs_human", "Item is awaiting merge but has no PR number.");
        break;
      }
      let outcome: "merged" | "closed" | null = null;
      try {
        const pr = await forge.getPR(item.prNumber);
        outcome = pr.merged ? "merged" : pr.state === "closed" ? "closed" : null;
      } catch (err) {
        log.warn(`could not read PR #${item.prNumber}: ${(err as Error).message}; retrying`);
      }
      if (!outcome) {
        if (!wait) {
          log.info(`#${issue}: awaiting human merge of ${item.prUrl ?? `PR #${item.prNumber}`}; exiting (--no-wait)`);
          break;
        }
        if (!announcedWaiting) {
          log.info(`#${issue}: merge gate escalated — review and merge ${item.prUrl ?? `PR #${item.prNumber}`}; the factory detects the merge`);
          announcedWaiting = true;
        }
        await sleep(pollMs);
        continue;
      }
      const t = transition(state, outcome, budget);
      store.addEvent(repo, issue, "state_change", undefined, { from: state, to: t.state, outcome });
      store.patchItem(repo, issue, { state: t.state, error: null });
      await forge
        .comment(
          issue,
          `${STATUS_MARKER}\n**homonculus — ${outcome === "merged" ? "PR merged by human; item done." : "PR closed without merging; item cancelled."}** ${item.prUrl ?? ""}`,
        )
        .catch(() => {});
      if (t.stop) break;
      continue;
    }

    const station = STATION_MAP[state];
    if (!station) break;

    const ctx: StationContext = {
      repo,
      issue,
      issueTitle: issueInfo.title,
      issueBody: issueInfo.body,
      root,
      worktree: wt.path,
      branch: wt.branch,
      baseBranch,
      artifacts,
      config,
      store,
      runtime: deps.runtime,
      forge,
      item,
      autoApprove: opts.autoApprove ?? false,
      onEvent: opts.onEvent,
    };

    log.step(state, "starting");
    store.addEvent(repo, issue, "station_start", state);
    store.patchItem(repo, issue, { lastStation: state });

    let result: StationResult;
    try {
      result = await station(ctx);
    } catch (err) {
      result = { outcome: "error", detail: (err as Error).message };
      log.error(`${state}: ${(err as Error).message}`);
      if (err instanceof StationRunError && err.partial) {
        store.recordSession(repo, issue, state, err.partial.sessionId, null, err.partial.cost, err.partial.tokensIn, err.partial.tokensOut);
      }
    }
    if (result.session) {
      store.recordSession(
        repo, issue, state,
        result.session.sessionId, result.session.messageId,
        result.session.cost, result.session.tokensIn, result.session.tokensOut,
      );
    }
    for (const s of result.sessions ?? []) {
      store.recordSession(repo, issue, state, s.sessionId, s.messageId, s.cost, s.tokensIn, s.tokensOut);
    }
    store.addEvent(repo, issue, "station_end", state, { outcome: result.outcome, detail: result.detail });
    if (result.evidence) {
      store.recordEvidence(repo, issue, state, result.evidence);
    }
    trailLog(
      artifacts,
      state,
      `${state} station ran`,
      result.detail ?? result.outcome,
      result.evidence?.artifacts[0] ?? trailPath(artifacts),
      result.evidence ? `${result.evidence.verdict} (rung ${result.evidence.rung})` : result.outcome,
    );

    const t = transition(state, result.outcome, budget);
    const patch: ItemPatch = { state: t.state };
    if (t.countCycle === "fix") patch.fixCycles = item.fixCycles + 1;
    if (t.countCycle === "review") patch.reviewCycles = item.reviewCycles + 1;
    if (t.state === "failed" || t.state === "needs_human") patch.error = result.detail ?? t.reason ?? null;
    else patch.error = null;
    store.patchItem(repo, issue, patch);
    store.addEvent(repo, issue, "state_change", state, { from: state, to: t.state, reason: t.reason, detail: result.detail });

    if (t.state === "needs_human" || t.state === "failed") {
      await escalate(deps, issue, t.state, t.reason ?? result.detail ?? "Station failed.");
    }
    if (t.stop) break;
  }

  item = store.getItem(repo, issue)!;
  const resumeTarget = exhaustionResumeTarget(item.state);
  if (i >= maxIterations && resumeTarget !== null) {
    const reason = `Iteration budget exhausted (${maxIterations} iterations) while in state '${item.state}'.`;
    store.patchItem(repo, issue, { state: "needs_human", error: reason, lastStation: resumeTarget });
    store.addEvent(repo, issue, "state_change", item.state, { from: item.state, to: "needs_human", reason });
    await escalate(deps, issue, "needs_human", reason);
    item = store.getItem(repo, issue)!;
  }
  store.addEvent(repo, issue, "run_end", undefined, { state: item.state });
  return item;
}
