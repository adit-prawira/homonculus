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
 * One automatic retry with a corrective prompt on malformed output.
 */
export async function runStructured<T>(
  runtime: AgentRuntime,
  opts: StationRunOptions,
  schema: z.ZodType<T>,
): Promise<StructuredRun<T>> {
  let lastError: Error | null = null;
  let session: StationRunResult | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const prompt =
      attempt === 0
        ? opts.prompt
        : `${opts.prompt}\n\nYour previous reply could not be parsed: ${lastError?.message}\nReply again with ONLY the JSON object described in your instructions.`;
    session = await runtime.run({ ...opts, prompt });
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