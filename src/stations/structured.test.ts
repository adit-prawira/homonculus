import { describe, expect, it } from "vitest";
import type { AgentRuntime, StationRunOptions, StationRunResult } from "../runtime/types.js";
import { extractJson, planOutputSchema, runStructured, StructuredOutputError } from "./structured.js";

describe("extractJson", () => {
  it("parses a bare JSON object", () => {
    expect(extractJson('{"ready": true}')).toEqual({ ready: true });
  });

  it("parses a fenced JSON block", () => {
    const text = 'Here is the result:\n```json\n{"ready": false, "questions": ["why?"]}\n```\nDone.';
    expect(extractJson(text)).toEqual({ ready: false, questions: ["why?"] });
  });

  it("prefers the last fenced block", () => {
    const text = '```json\n{"a": 1}\n```\nthen\n```json\n{"a": 2}\n```';
    expect(extractJson(text)).toEqual({ a: 2 });
  });

  it("extracts JSON embedded in prose", () => {
    expect(extractJson('Sure! {"approved": true} hope that helps')).toEqual({ approved: true });
  });

  it("throws StructuredOutputError when no JSON exists", () => {
    expect(() => extractJson("I cannot do that")).toThrow(StructuredOutputError);
  });
});

describe("output schemas", () => {
  it("applies defaults for optional plan fields", () => {
    const parsed = planOutputSchema.parse({ title: "t", summary: "s", plan: "p" });
    expect(parsed.risks).toEqual([]);
    expect(parsed.testStrategy).toBe("");
  });

  it("rejects missing required fields", () => {
    expect(planOutputSchema.safeParse({ title: "t" }).success).toBe(false);
  });
});

describe("runStructured retry", () => {
  const opts: StationRunOptions = {
    directory: "/tmp/wt",
    sessionTitle: "homonculus #1 plan",
    system: "STATION INSTRUCTIONS",
    prompt: "THE FULL TASK PROMPT",
  };

  it("retries malformed output in the SAME session with a short corrective prompt", async () => {
    const calls: StationRunOptions[] = [];
    const runtime: AgentRuntime = {
      async run(o) {
        calls.push(o);
        const text = calls.length === 1 ? "not json at all" : '{"title":"t","summary":"s","plan":"p"}';
        return { sessionId: "ses_1", messageId: `msg_${calls.length}`, text, cost: 0.01, tokensIn: 10, tokensOut: 20 };
      },
      async close() {},
    };
    const { output } = await runStructured(runtime, opts, planOutputSchema);
    expect(output.title).toBe("t");
    expect(calls).toHaveLength(2);
    // Retry keeps the session, drops the system preamble, and does not resend the task.
    expect(calls[1]?.sessionId).toBe("ses_1");
    expect(calls[1]?.system).toBe("");
    expect(calls[1]?.prompt).not.toContain("THE FULL TASK PROMPT");
    expect(calls[1]?.prompt).toContain("could not be parsed");
  });

  it("throws after the second malformed reply", async () => {
    const runtime: AgentRuntime = {
      async run() {
        return { sessionId: "ses_1", messageId: "m", text: "still not json", cost: 0, tokensIn: 0, tokensOut: 0 };
      },
      async close() {},
    };
    await expect(runStructured(runtime, opts, planOutputSchema)).rejects.toThrow(StructuredOutputError);
  });
});