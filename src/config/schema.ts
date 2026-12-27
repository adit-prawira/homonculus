import { z } from "zod";

export const STATIONS = ["spec", "plan", "execute", "verify", "review", "pr"] as const;
export type StationName = (typeof STATIONS)[number];

/** "provider/model" or "provider/model#variant"; validated at load so a typo fails before credits are spent. */
const modelRef = z
  .string()
  .regex(/^[^/\s#]+\/[^#\s]+(#[^#\s]+)?$/, "model must be 'provider/model' or 'provider/model#variant'");

const stationOverride = z
  .object({
    model: modelRef.optional(),
  })
  .strict();

const rungSchema = z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5)]);

export const configSchema = z
  .object({
    /** owner/name override; otherwise derived from git remote origin. */
    repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/, "repo must be owner/name").optional(),
    /** Base branch for worktrees and PRs. Defaults to the GitHub default branch. */
    baseBranch: z.string().optional(),
    intake: z
      .object({
        label: z.string().default("homonculus"),
        pollIntervalSec: z.number().int().positive().default(60),
        /**
         * Explicit allowlist of GitHub logins authorized to approve/reject plans.
         * When non-empty it REPLACES the repo-collaborator check; when empty,
         * decisions are honored only from repo collaborators.
         */
        approvers: z.array(z.string()).default([]),
      })
      .strict()
      .default({ label: "homonculus", pollIntervalSec: 60, approvers: [] }),
    /** Language-agnostic project commands. The factory runs these itself during verify. */
    commands: z
      .object({
        setup: z.string().optional(),
        build: z.string().optional(),
        test: z.string().optional(),
        lint: z.string().optional(),
        typecheck: z.string().optional(),
      })
      .strict()
      .default({}),
    gates: z
      .object({
        /**
         * human: always route the plan to human approval (the judge still assigns risk).
         * evidence: auto-approve when the plan-judge verifies at the risk-required rung.
         * "approval" is accepted as a legacy alias for "human".
         */
        plan: z
          .enum(["human", "evidence", "approval"])
          .transform((v): "human" | "evidence" => (v === "approval" ? "human" : v))
          .default("human"),
        /**
         * human: open the PR and wait for the owner to review and merge (default).
         * evidence: the factory merges itself only when evidence clearly meets the
         * risk-scaled bar; unsure/inconclusive escalates to the owner. Never merges
         * on a maybe. Enabling this for a repo is the owner's explicit choice.
         */
        merge: z.enum(["human", "evidence"]).default("human"),
        /** Merge method when gates.merge=evidence. Repo rules may restrict the allowed methods. */
        mergeMethod: z.enum(["squash", "rebase"]).default("squash"),
      })
      .strict()
      .default({ plan: "human", merge: "human", mergeMethod: "squash" }),
    verify: z
      .object({
        maxFixCycles: z.number().int().min(0).max(10).default(3),
        commandTimeoutMin: z.number().positive().default(20),
      })
      .strict()
      .default({ maxFixCycles: 3, commandTimeoutMin: 20 }),
    review: z
      .object({
        maxReviewCycles: z.number().int().min(0).max(5).default(1),
        /** single: one read-only reviewer (rung 2). adversarial: run-proven review (rung 4). */
        mode: z.enum(["single", "adversarial"]).default("single"),
        adversaries: z
          .object({
            /** Seat count when models is empty. */
            count: z.number().int().min(1).max(5).default(3),
            /** One model per seat; overrides count when non-empty. Diversity catches different bugs. */
            models: z.array(modelRef).default([]),
          })
          .strict()
          .default({ count: 3, models: [] }),
      })
      .strict()
      .default({ maxReviewCycles: 1, mode: "single", adversaries: { count: 3, models: [] } }),
    /** Behavioral verification: drive the real app via a per-repo verification skill. */
    verification: z
      .object({
        /** Path to the verification skill dir, relative to repo root. Auto-discovered if omitted. */
        skill: z.string().optional(),
        /** When true, an inconclusive behavioral check escalates instead of proceeding. */
        required: z.boolean().default(false),
        /** Restrict to these features; otherwise infer from the change. */
        features: z.array(z.string()).default([]),
      })
      .strict()
      .default({ required: false, features: [] }),
    /** Evidence bar per risk class. Risk classification arrives with the plan-judge (Phase 3). */
    confidence: z
      .object({
        requiredRung: z
          .object({
            low: rungSchema.default(4),
            medium: rungSchema.default(5),
            high: rungSchema.default(5),
          })
          .strict()
          .default({ low: 4, medium: 5, high: 5 }),
      })
      .strict()
      .default({ requiredRung: { low: 4, medium: 5, high: 5 } }),
    /** Default model for all stations, as "provider/model". Omit to use OpenCode's default. */
    model: modelRef.optional(),
    stations: z
      .object({
        spec: stationOverride.optional(),
        plan: stationOverride.optional(),
        plan_judge: stationOverride.optional(),
        execute: stationOverride.optional(),
        verify_behavior: stationOverride.optional(),
        review: stationOverride.optional(),
      })
      .strict()
      .default({}),
    runtime: z
      .object({
        /** Connect to an existing OpenCode server instead of spawning one. */
        serverUrl: z.string().url().optional(),
        stationTimeoutMin: z.number().positive().default(30),
      })
      .strict()
      .default({ stationTimeoutMin: 30 }),
    /** Convention files station agents should read first (relative to repo root). */
    conventions: z.array(z.string()).default(["AGENTS.md", "CLAUDE.md"]),
  })
  .strict();

export type HomonculusConfig = z.infer<typeof configSchema>;

export function parseConfig(raw: unknown): HomonculusConfig {
  return configSchema.parse(raw);
}