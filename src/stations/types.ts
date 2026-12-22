import fs from "node:fs";
import path from "node:path";
import type { HomonculusConfig } from "../config/schema.js";
import type { Forge } from "../forge/github.js";
import type { StationOutcome } from "../pipeline/states.js";
import type { Evidence } from "../pipeline/confidence.js";
import type { AgentRuntime, RuntimeEvent, StationRunResult } from "../runtime/types.js";
import type { ItemRow, Store } from "../state/store.js";

export interface StationContext {
  repo: string;
  issue: number;
  issueTitle: string;
  issueBody: string;
  /** Target repo root (main checkout). */
  root: string;
  /** Item's isolated worktree; agent sessions run here. */
  worktree: string;
  branch: string;
  baseBranch: string;
  /** Directory for this item's artifacts (spec.md, plan.md, logs, ...). */
  artifacts: string;
  config: HomonculusConfig;
  store: Store;
  runtime: AgentRuntime;
  forge: Forge;
  item: ItemRow;
  /** CLI override: skip the plan approval gate for this run. */
  autoApprove: boolean;
  /** Progress sink for agent tool activity. */
  onEvent?: (e: RuntimeEvent) => void;
}

export interface StationResult {
  outcome: StationOutcome;
  detail?: string;
  /** Primary session (for review: the judge). */
  session?: StationRunResult;
  /** Additional seat sessions (adversarial review: adversaries + blast-radius). */
  sessions?: StationRunResult[];
  /** Confidence evidence this station produced (rung + verdict + artifacts). */
  evidence?: Evidence;
}

export function artifactPath(ctx: StationContext, name: string): string {
  return path.join(ctx.artifacts, name);
}

export function writeArtifact(ctx: StationContext, name: string, content: string): string {
  const file = artifactPath(ctx, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
}

export function readArtifact(ctx: StationContext, name: string): string | null {
  const file = artifactPath(ctx, name);
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
}

export function readArtifactJson<T>(ctx: StationContext, name: string): T | null {
  const raw = readArtifact(ctx, name);
  if (raw === null) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function stationModel(
  ctx: StationContext,
  station: "spec" | "plan" | "plan_judge" | "execute" | "verify_behavior" | "review",
): string | undefined {
  return ctx.config.stations[station]?.model ?? ctx.config.model;
}

export function stationTimeoutMs(ctx: StationContext): number {
  return ctx.config.runtime.stationTimeoutMin * 60_000;
}