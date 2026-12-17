import { describe, expect, it } from "vitest";
import { extractJson, planOutputSchema, StructuredOutputError } from "./structured.js";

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