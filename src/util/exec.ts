import { spawn } from "node:child_process";

export interface ExecResult {
  command: string;
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
}

export interface ExecOptions {
  cwd: string;
  timeoutMs?: number;
  env?: Record<string, string>;
  /** Stream output chunks to this callback as they arrive. */
  onChunk?: (chunk: string) => void;
}

/** Run a command through the shell, capturing stdout/stderr. Never throws on non-zero exit. */
export function exec(command: string, opts: ExecOptions): Promise<ExecResult> {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const child = spawn(command, {
      cwd: opts.cwd,
      shell: "/bin/bash",
      env: { ...process.env, ...opts.env },
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;

    const timer =
      opts.timeoutMs && opts.timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            child.kill("SIGTERM");
            setTimeout(() => child.kill("SIGKILL"), 5_000).unref();
          }, opts.timeoutMs)
        : undefined;
    timer?.unref();

    child.stdout.on("data", (d: Buffer) => {
      const s = d.toString();
      stdout += s;
      opts.onChunk?.(s);
    });
    child.stderr.on("data", (d: Buffer) => {
      const s = d.toString();
      stderr += s;
      opts.onChunk?.(s);
    });

    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      reject(err);
    });

    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({
        command,
        exitCode: code ?? -1,
        stdout,
        stderr,
        timedOut,
        durationMs: Date.now() - start,
      });
    });
  });
}

/** Build execOk's failure message: timeout wording takes precedence over exit code. */
function failureMessage(result: ExecResult): string {
  const secs = (result.durationMs / 1000).toFixed(1);
  const tail = (result.stderr || result.stdout).trim().split("\n").slice(-15).join("\n");
  return result.timedOut
    ? `Timed out after ${secs}s: ${result.command}\n${tail}`
    : `Command failed (exit ${result.exitCode}, elapsed ${secs}s): ${result.command}\n${tail}`;
}

/** Run a command and throw if it times out or exits non-zero. */
export async function execOk(command: string, opts: ExecOptions): Promise<ExecResult> {
  const result = await exec(command, opts);
  if (result.timedOut || result.exitCode !== 0) {
    throw new Error(failureMessage(result));
  }
  return result;
}