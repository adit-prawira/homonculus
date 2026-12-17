import { z } from "zod";

export const STATIONS = ["spec", "plan", "execute", "verify", "review", "pr"] as const;
export type StationName = (typeof STATIONS)[number];

const stationOverride = z
  .object({
    model: z.string().optional(),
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
      })
      .strict()
      .default({ label: "homonculus", pollIntervalSec: 60 }),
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
        plan: z.enum(["approval", "auto"]).default("approval"),
      })
      .strict()
      .default({ plan: "approval" }),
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
      })
      .strict()
      .default({ maxReviewCycles: 1 }),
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
    model: z.string().optional(),
    stations: z
      .object({
        spec: stationOverride.optional(),
        plan: stationOverride.optional(),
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