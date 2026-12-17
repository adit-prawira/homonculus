import fs from "node:fs";
import path from "node:path";

/**
 * Per-item decision trail in the show-me-your-work format: an append-only TSV,
 * one row per decision (ts / phase / decision / why / evidence / result).
 * Evidence is a pointer, not prose. This is what a human reads at PR-review time.
 */

const HEADER = ["ts", "phase", "decision", "why", "evidence", "result"];

/** Single-line cell; neutralize spreadsheet-formula prefixes. */
function cell(value: string): string {
  const flat = value.replace(/[\t\r\n]+/g, " ").trim();
  return /^[=+\-@]/.test(flat) ? `'${flat}` : flat;
}

export function trailPath(artifactsDir: string): string {
  return path.join(artifactsDir, "decisions.tsv");
}

export function trailLog(
  artifactsDir: string,
  phase: string,
  decision: string,
  why: string,
  evidence: string,
  result: string,
): void {
  const file = trailPath(artifactsDir);
  fs.mkdirSync(artifactsDir, { recursive: true });
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, HEADER.join("\t") + "\n");
  }
  const row = [new Date().toISOString(), phase, decision, why, evidence, result].map(cell).join("\t");
  fs.appendFileSync(file, row + "\n");
}