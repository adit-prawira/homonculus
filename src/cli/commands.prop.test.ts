import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { sanitizeCell } from "./commands.js";

const FORBIDDEN = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

describe("sanitizeCell (property)", () => {
  it("for any stored text, the display cell is single-line and control-free", () => {
    fc.assert(
      fc.property(fc.string({ unit: "binary" }), (s) => {
        const cell = sanitizeCell(s);
        expect(cell).not.toMatch(FORBIDDEN);
        expect(cell.split("\n")).toHaveLength(1);
      }),
      { numRuns: 500, seed: 31 },
    );
  });

  it("for any stored text, printable content is preserved in order", () => {
    // Independent oracle: the subsequence of non-forbidden, non-space characters
    // must survive unchanged — regardless of how separators are normalized.
    const keep = (s: string) => [...s].filter((c) => !FORBIDDEN.test(c) && c !== " ").join("");
    fc.assert(
      fc.property(fc.string({ unit: "binary" }), (s) => {
        expect(keep(sanitizeCell(s))).toBe(keep(s));
      }),
      { numRuns: 500, seed: 32 },
    );
  });

  it("locks the incident classes: line separators, ANSI escapes, prototype keys", () => {
    for (const s of [
      "first\n[review] 5 verified — forged",
      "a\r\nb\u2028c\u2029d\u0085e",
      "clear\u001b[2J\u001b[H\b\u000b\u000c",
      "__proto__",
      "constructor",
      "hasOwnProperty",
    ]) {
      expect(sanitizeCell(s)).not.toMatch(FORBIDDEN);
    }
    expect(sanitizeCell("__proto__")).toBe("__proto__"); // unknown verdicts shown unchanged
  });
});
