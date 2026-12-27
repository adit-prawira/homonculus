import { z } from "zod";
import type { AgentRuntime, StationRunOptions, StationRunResult } from "../runtime/types.js";

export const specOutputSchema = z.object({
  ready: z.boolean(),
  summary: z.string(),
  spec: z.string(),
  questions: z.array(z.string()).default([]),
});
export type SpecOutput = z.infer<typeof specOutputSchema>;

export const planOutputSchema = z.object({
  title: z.string(),
  summary: z.string(),
  plan: z.string(),
  testStrategy: z.string().default(""),
  risks: z.array(z.string()).default([]),
});
export type PlanOutput = z.infer<typeof planOutputSchema>;

export const executeOutputSchema = z.object({
  summary: z.string(),
  changes: z.array(z.string()).default([]),
});
export type ExecuteOutput = z.infer<typeof executeOutputSchema>;

export const reviewOutputSchema = z.object({
  approved: z.boolean(),
  blocking: z.array(z.string()).default([]),
  notes: z.array(z.string()).default([]),
  review: z.string().default(""),
});
export type ReviewOutput = z.infer<typeof reviewOutputSchema>;

export const behaviorOutputSchema = z.object({
  verdict: z.enum(["verified", "not_verified", "inconclusive"]),
  summary: z.string(),
  featuresDriven: z.array(z.string()).default([]),
  evidence: z
    .array(
      z.object({
        feature: z.string(),
        action: z.string(),
        observed: z.string(),
        artifact: z.string().optional(),
      }),
    )
    .default([]),
  proof: z.object({ command: z.string(), output: z.string() }).optional(),
});
export type BehaviorOutput = z.infer<typeof behaviorOutputSchema>;

/** One adversary finding: a claim that must carry the exact run that proves it. */
export const findingSchema = z.object({
  title: z.string(),
  file: z.string(),
  scenario: z.string(),
  impact: z.string(),
  command: z.string(),
  output: z.string(),
  expected: z.string(),
});

export const adversaryOutputSchema = z.object({
  findings: z.array(findingSchema).max(8).default([]),
  /** One line: angles tried, what was cleared. */
  coverage: z.string().default(""),
});
export type AdversaryOutput = z.infer<typeof adversaryOutputSchema>;

export const blastRadiusOutputSchema = z.object({
  fact: z.string(),
  proven: z.boolean(),
  ladderLevel: z.number().int().min(1).max(5),
  proof: z.object({ command: z.string(), output: z.string() }).optional(),
  cleared: z.array(z.string()).default([]),
  summary: z.string(),
});
export type BlastRadiusOutput = z.infer<typeof blastRadiusOutputSchema>;

export const judgeOutputSchema = z.object({
  findings: z
    .array(
      z.object({
        index: z.number().int().min(0),
        confirmed: z.boolean(),
        kind: z.enum(["implementation", "spec_gap"]).default("implementation"),
        reason: z.string(),
      }),
    )
    .default([]),
  prior: z
    .array(
      z.object({
        index: z.number().int().min(0),
        resolved: z.boolean(),
        reason: z.string(),
      }),
    )
    .default([]),
  safetyFactHolds: z.boolean().default(false),
  safetyFactReason: z.string().default(""),
  review: z.string(),
});
export type JudgeOutput = z.infer<typeof judgeOutputSchema>;

/** Plan-judge (Phase 3): grilling + blast-radius → risk class, soundness, and probes to evidence it. */
export const planJudgeOutputSchema = z.object({
  /** Blast radius × reversibility → risk class. */
  risk: z.enum(["low", "medium", "high"]),
  /** Grilling verdict: premises hold and blind spots are addressed (no blocking concern). */
  planSound: z.boolean(),
  findings: z
    .array(
      z.object({
        title: z.string(),
        concern: z.string(),
        /** How the plan addresses it, or why it blocks. */
        resolution: z.string().default(""),
        blocking: z.boolean().default(false),
      }),
    )
    .default([]),
  /** The one fact the plan is safe because of (blast-radius), with reversibility rationale. */
  safetyFact: z
    .object({
      fact: z.string(),
      blastRadius: z.string().default(""),
      reversibility: z.string().default(""),
    })
    .optional(),
  /** Commands the FACTORY re-runs to evidence the assessment (rung 4). Empty = no run evidence. */
  probes: z.array(z.object({ command: z.string(), expected: z.string().default("") })).default([]),
  summary: z.string(),
});
export type PlanJudgeOutput = z.infer<typeof planJudgeOutputSchema>;

export class StructuredOutputError extends Error {
  constructor(message: string, public rawText: string) {
    super(message);
    this.name = "StructuredOutputError";
  }
}

/** Extract a JSON object from an agent's final message (fenced or bare). */
export function extractJson(text: string): unknown {
  const fences = [...text.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/g)];
  for (let i = fences.length - 1; i >= 0; i--) {
    const body = fences[i]?.[1]?.trim();
    if (!body) continue;
    try {
      return JSON.parse(body);
    } catch {
      /* try next */
    }
  }
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    /* fall through */
  }
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start !== -1 && end > start) {
    try {
      return JSON.parse(trimmed.slice(start, end + 1));
    } catch {
      /* fall through */
    }
  }
  throw new StructuredOutputError("No parseable JSON object in agent reply.", text);
}

export interface StructuredRun<T> {
  output: T;
  session: StationRunResult;
}

/**
 * Run a station session and parse its final message against a schema.
 * One automatic retry on malformed output: a short corrective message in the SAME
 * session (the task context is already there; no cold full-prompt resend).
 */
export async function runStructured<T>(
  runtime: AgentRuntime,
  opts: StationRunOptions,
  schema: z.ZodType<T>,
): Promise<StructuredRun<T>> {
  let lastError: Error | null = null;
  let session: StationRunResult | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const runOpts: StationRunOptions =
      attempt === 0
        ? opts
        : {
            ...opts,
            system: "",
            sessionId: session?.sessionId,
            prompt: `Your previous reply could not be parsed: ${lastError?.message}\nReply again with ONLY the JSON object described in your instructions.`,
          };
    session = await runtime.run(runOpts);
    try {
      const raw = extractJson(session.text);
      const parsed = schema.safeParse(raw);
      if (!parsed.success) {
        throw new StructuredOutputError(
          `JSON does not match schema: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
          session.text,
        );
      }
      return { output: parsed.data, session };
    } catch (err) {
      if (err instanceof StructuredOutputError) {
        lastError = err;
        continue;
      }
      throw err;
    }
  }
  throw lastError ?? new Error("Structured output failed.");
}