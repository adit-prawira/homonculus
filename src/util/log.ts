import pc from "picocolors";

export type LogLevel = "debug" | "info" | "warn" | "error";

let currentLevel: LogLevel = "info";

const order: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };

export function setLogLevel(level: LogLevel): void {
  currentLevel = level;
}

function emit(level: LogLevel, prefix: string, args: unknown[]): void {
  if (order[level] < order[currentLevel]) return;
  const line = args
    .map((a) => (typeof a === "string" ? a : a instanceof Error ? a.message : JSON.stringify(a)))
    .join(" ");
  const out = level === "error" || level === "warn" ? process.stderr : process.stdout;
  out.write(`${prefix} ${line}\n`);
}

export const log = {
  debug: (...args: unknown[]) => emit("debug", pc.dim("·"), args),
  info: (...args: unknown[]) => emit("info", pc.cyan("›"), args),
  ok: (...args: unknown[]) => emit("info", pc.green("✓"), args),
  warn: (...args: unknown[]) => emit("warn", pc.yellow("!"), args),
  error: (...args: unknown[]) => emit("error", pc.red("✗"), args),
  step: (station: string, ...args: unknown[]) => emit("info", pc.magenta(`[${station}]`), args),
};