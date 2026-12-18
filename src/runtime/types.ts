/** Progress events emitted while a station session runs. */
export interface RuntimeEvent {
  kind: "tool" | "status";
  tool?: string;
  status?: "running" | "completed" | "error";
  title?: string;
}

export interface StationRunOptions {
  /** Working directory for the session (the item's worktree). */
  directory: string;
  sessionTitle: string;
  /** Station instructions, injected as the session's system prompt. Empty to skip (same-session retry). */
  system: string;
  /** The task prompt. */
  prompt: string;
  /** Continue an existing session instead of creating one (structured-output retry keeps context). */
  sessionId?: string;
  /** Disable mutating tools (bash/edit/write/patch) for read-only stations. */
  readOnly?: boolean;
  /** Tool profile override: execute (full), read (inspection), behavior (drive app, no source edits). */
  profile?: "execute" | "read" | "behavior";
  /** "provider/model"; omit for the runtime default. */
  model?: string;
  timeoutMs?: number;
  onEvent?: (e: RuntimeEvent) => void;
}

export interface StationRunResult {
  sessionId: string;
  messageId: string;
  /** Concatenated assistant text parts. */
  text: string;
  cost: number;
  tokensIn: number;
  tokensOut: number;
}

/**
 * A station session failed, but the session existed and may have spent credits.
 * `partial` carries the best-effort cost accounting so failed runs stay observable.
 */
export class StationRunError extends Error {
  constructor(
    message: string,
    public partial?: { sessionId: string; cost: number; tokensIn: number; tokensOut: number },
  ) {
    super(message);
    this.name = "StationRunError";
  }
}

/**
 * The seam between the factory and whatever executes agent work.
 * v1 ships one implementation: OpenCode.
 */
export interface AgentRuntime {
  run(opts: StationRunOptions): Promise<StationRunResult>;
  close(): Promise<void>;
}

export function parseModel(ref: string): { providerID: string; modelID: string; variant?: string } {
  const [base, variant] = ref.split("#");
  const ref2 = base ?? ref;
  const idx = ref2.indexOf("/");
  if (idx <= 0 || idx === ref2.length - 1) {
    throw new Error(`Invalid model reference "${ref}"; expected "provider/model" or "provider/model#variant".`);
  }
  return {
    providerID: ref2.slice(0, idx),
    modelID: ref2.slice(idx + 1),
    ...(variant ? { variant } : {}),
  };
}