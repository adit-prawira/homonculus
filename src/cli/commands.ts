import fs from "node:fs";
import path from "node:path";
import pc from "picocolors";
import { CONFIG_FILENAME, loadConfig } from "../config/load.js";
import { dbPath, factoryHome, itemDir, repoSlug } from "../config/paths.js";
import { Forge } from "../forge/github.js";
import { rungLabel, type Rung } from "../pipeline/confidence.js";
import { runItem } from "../pipeline/runner.js";
import { OpenCodeRuntime } from "../runtime/opencode.js";
import { VERIFY_INIT_SYSTEM, verifyInitPrompt } from "../stations/prompts.js";
import { Store, type ItemRow } from "../state/store.js";
import { log } from "../util/log.js";
import { repoRoot } from "../workspace/git.js";

export interface GlobalOpts {
  cwd?: string;
  verbose?: boolean;
}

function cwd(opts: GlobalOpts): string {
  return opts.cwd ?? process.cwd();
}

/** Detect sensible verify commands from the target repo's manifests. */
function detectCommands(root: string): Record<string, string> {
  const commands: Record<string, string> = {};
  const pkgPath = path.join(root, "package.json");
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { scripts?: Record<string, string> };
      const scripts = pkg.scripts ?? {};
      const pm = fs.existsSync(path.join(root, "pnpm-lock.yaml"))
        ? "pnpm"
        : fs.existsSync(path.join(root, "yarn.lock"))
          ? "yarn"
          : fs.existsSync(path.join(root, "bun.lockb")) || fs.existsSync(path.join(root, "bun.lock"))
            ? "bun"
            : "npm run";
      const run = (name: string) => (pm === "npm run" ? `npm run ${name}` : `${pm} ${name}`);
      if (scripts.test) commands.test = run("test");
      if (scripts.lint) commands.lint = run("lint");
      if (scripts.typecheck) commands.typecheck = run("typecheck");
      if (scripts.build) commands.build = run("build");
      const install = pm === "npm run" ? "npm install" : `${pm} install`;
      commands.setup = install;
    } catch {
      /* leave empty */
    }
  } else if (fs.existsSync(path.join(root, "Cargo.toml"))) {
    commands.setup = "cargo fetch";
    commands.test = "cargo test";
    commands.lint = "cargo clippy -- -D warnings";
    commands.build = "cargo build";
  } else if (fs.existsSync(path.join(root, "go.mod"))) {
    commands.setup = "go mod download";
    commands.test = "go test ./...";
    commands.build = "go build ./...";
  } else if (fs.existsSync(path.join(root, "pyproject.toml"))) {
    commands.test = "pytest";
  }
  return commands;
}

export function initCommand(opts: GlobalOpts & { force?: boolean }): void {
  const root = repoRoot(cwd(opts));
  const file = path.join(root, CONFIG_FILENAME);
  if (fs.existsSync(file) && !opts.force) {
    throw new Error(`${CONFIG_FILENAME} already exists. Use --force to overwrite.`);
  }
  const commands = detectCommands(root);
  const config = {
    intake: { label: "homonculus", pollIntervalSec: 60 },
    commands,
    gates: { plan: "human", merge: "human" },
    verify: { maxFixCycles: 3, commandTimeoutMin: 20 },
    review: { maxReviewCycles: 1 },
    conventions: ["AGENTS.md", "CLAUDE.md"],
  };
  fs.writeFileSync(file, JSON.stringify(config, null, 2) + "\n");
  log.ok(`created ${file}`);
  if (Object.keys(commands).length === 0) {
    log.warn("no commands detected — edit commands.test/lint/typecheck so VERIFY can check the work");
  } else {
    log.info(`detected commands: ${Object.keys(commands).join(", ")} — review them before the first run`);
  }
  log.info(`next: label an issue '${config.intake.label}' (or pick any issue) and run: homonculus do <issue#>`);
}

export async function verifyInitCommand(opts: GlobalOpts): Promise<void> {
  const loaded = loadConfig(cwd(opts));
  const runtime = new OpenCodeRuntime({ serverUrl: loaded.config.runtime.serverUrl });
  log.info(`generating verification skill for ${loaded.repo} (this drives the real app; uses model credits)`);
  try {
    const result = await runtime.run({
      directory: loaded.root,
      sessionTitle: "homonculus verify init",
      system: VERIFY_INIT_SYSTEM,
      prompt: verifyInitPrompt(loaded.repo),
      profile: "execute",
      timeoutMs: loaded.config.runtime.stationTimeoutMin * 60_000,
      onEvent: (e) => {
        if (e.kind === "tool" && e.status === "running") log.debug(`${e.tool ?? "tool"}: ${e.title ?? ""}`);
      },
    });
    console.log("");
    log.ok("verification skill generation finished");
    console.log(result.text);
    log.info(`next: set verification.required=true in homonculus.json to make behavioral proof a gate`);
  } finally {
    await runtime.close();
  }
}

export async function doCommand(
  issueStr: string,
  opts: GlobalOpts & { autoApprove?: boolean; wait?: boolean },
): Promise<void> {
  const issue = Number(issueStr);
  if (!Number.isInteger(issue) || issue <= 0) throw new Error(`Invalid issue number: ${issueStr}`);
  const loaded = loadConfig(cwd(opts));
  const [owner, name] = loaded.repo.split("/");
  const store = new Store(dbPath());
  const forge = new Forge(owner!, name!);
  const runtime = new OpenCodeRuntime({ serverUrl: loaded.config.runtime.serverUrl });

  log.info(`factory run: ${loaded.repo}#${issue} (plan gate: ${opts.autoApprove ? "auto-approve" : loaded.config.gates.plan} · merge gate: ${loaded.config.gates.merge})`);
  try {
    const item = await runItem(
      { store, runtime, forge, loaded },
      issue,
      {
        autoApprove: opts.autoApprove,
        wait: opts.wait,
        onEvent: (e) => {
          if (e.kind === "tool" && e.status === "running") {
            log.debug(`${e.tool}${e.title ? `: ${e.title}` : ""}`);
          }
        },
      },
    );
    console.log("");
    log.ok(`#${issue} ${item.title}`);
    log.info(`state: ${pc.bold(item.state)}${item.prUrl ? ` · PR: ${item.prUrl}` : ""}`);
    log.info(`artifacts: ${itemDir(repoSlug(loaded.repo), issue)}`);
    if (item.state === "failed" || item.state === "needs_human") {
      if (item.error) log.error(item.error);
      process.exitCode = 1;
    } else if (item.state === "awaiting_approval") {
      log.info(`approve with: homonculus approve ${issue}  (or '/homonculus approve' on the issue)`);
    } else if (item.state === "awaiting_merge") {
      log.info(`merge gate escalated — review and merge: ${item.prUrl ?? "(PR pending)"} (a waiting 'do' detects the merge)`);
    }
  } finally {
    await runtime.close();
    store.close();
  }
}

export function approveCommand(issueStr: string, opts: GlobalOpts): void {
  const issue = Number(issueStr);
  const loaded = loadConfig(cwd(opts));
  const store = new Store(dbPath());
  try {
    const item = store.getItem(loaded.repo, issue);
    if (!item) throw new Error(`No factory item for #${issue}. Run 'homonculus do ${issue}' first.`);
    store.patchItem(loaded.repo, issue, { planApproved: true });
    store.addEvent(loaded.repo, issue, "plan_approved_locally");
    log.ok(`plan for #${issue} approved`);
    log.info(`a waiting 'homonculus do ${issue}' will continue; otherwise re-run it`);
  } finally {
    store.close();
  }
}

export function rejectCommand(issueStr: string, opts: GlobalOpts & { reason?: string }): void {
  const issue = Number(issueStr);
  const loaded = loadConfig(cwd(opts));
  const store = new Store(dbPath());
  try {
    const item = store.getItem(loaded.repo, issue);
    if (!item) throw new Error(`No factory item for #${issue}.`);
    store.patchItem(loaded.repo, issue, { state: "cancelled", error: opts.reason ?? "rejected locally" });
    store.addEvent(loaded.repo, issue, "plan_rejected_locally", undefined, { reason: opts.reason });
    log.ok(`#${issue} cancelled`);
  } finally {
    store.close();
  }
}

export function statusCommand(issueStr: string | undefined, opts: GlobalOpts & { json?: boolean }): void {
  const store = new Store(dbPath());
  try {
    if (!opts.json) log.info(`factory home: ${factoryHome()}`);
    let repo: string | undefined;
    try {
      repo = loadConfig(cwd(opts)).repo;
    } catch {
      /* outside a configured repo: show everything */
    }
    const items = issueStr
      ? repo
        ? [store.getItem(repo, Number(issueStr))].filter(Boolean)
        : store.listItems().filter((i) => i.issue === Number(issueStr))
      : store.listItems(repo);
    if (opts.json) {
      console.log(
        JSON.stringify(
          items
            .filter((item): item is ItemRow => item !== null)
            .map((item) => ({
              repo: item.repo,
              issue: item.issue,
              state: item.state,
              title: item.title,
              prUrl: item.prUrl,
              fixCycles: item.fixCycles,
              reviewCycles: item.reviewCycles,
              riskClass: item.riskClass,
              mergedSha: item.mergedSha,
              mergeMethod: item.mergeMethod,
            })),
        ),
      );
      return;
    }
    if (items.length === 0) {
      log.info("no items yet");
      return;
    }
    for (const item of items) {
      if (!item) continue;
      const cycles = item.fixCycles + item.reviewCycles > 0 ? ` · fix:${item.fixCycles} review:${item.reviewCycles}` : "";
      const risk = item.riskClass ? ` · risk:${item.riskClass}` : "";
      const pr = item.prUrl ? ` · ${item.prUrl}` : "";
      const merged = item.mergedSha ? ` · merged ${item.mergedSha.slice(0, 7)}` : "";
      console.log(
        `${pc.bold(`${item.repo}#${item.issue}`)} ${pc.cyan(item.state)}${cycles}${risk}${pr}${merged}\n  ${item.title}\n  updated ${item.updatedAt}`,
      );
    }
  } finally {
    store.close();
  }
}

const VERDICT_COLORS: Record<string, (s: string) => string> = {
  verified: pc.green,
  not_verified: pc.red,
  inconclusive: pc.yellow,
};

/**
 * Single-line, terminal-safe display cell. Stored evidence/event text can contain
 * anything an agent wrote: line separators forge extra rows, C0/C1 controls (ESC,
 * backspace, VT, FF, NEL) spoof the terminal. Replace them all with spaces.
 */
export function sanitizeCell(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ").trim();
}

export function logsCommand(issueStr: string, opts: GlobalOpts & { tail?: string }): void {
  const issue = Number(issueStr);
  const loaded = loadConfig(cwd(opts));
  const store = new Store(dbPath());
  try {
    const limit = Number(opts.tail ?? 50);
    const events = store.events(loaded.repo, issue, limit).reverse();
    if (events.length === 0) {
      log.info(`no events for #${issue}`);
      return;
    }
    for (const e of events) {
      const station = e.station ? pc.magenta(`[${sanitizeCell(e.station)}]`) : "";
      const detail = e.detail ? pc.dim(` ${sanitizeCell(e.detail)}`) : "";
      console.log(`${pc.dim(e.at)} ${e.kind} ${station}${detail}`);
    }
    const sessions = store.sessions(loaded.repo, issue);
    if (sessions.length > 0) {
      const cost = sessions.reduce((s, x) => s + x.cost, 0);
      log.info(`${sessions.length} agent session(s), total cost $${cost.toFixed(4)}`);
    }
    const evidence = store.evidence(loaded.repo, issue);
    if (evidence.length > 0) {
      log.info("evidence:");
      for (const row of evidence) {
        const rung = pc.cyan(rungLabel(row.rung as Rung));
        const verdictText = sanitizeCell(row.verdict);
        const color = Object.hasOwn(VERDICT_COLORS, verdictText) ? VERDICT_COLORS[verdictText] : undefined;
        const verdict = color ? color(verdictText) : verdictText;
        const summary = sanitizeCell(row.summary);
        console.log(`${pc.magenta(`[${sanitizeCell(row.station)}]`)} ${rung} ${verdict}${pc.dim(` — ${summary}`)}`);
      }
    }
  } finally {
    store.close();
  }
}
