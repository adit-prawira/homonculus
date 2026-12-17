import { OpenCode, type OpenCodeClient } from "@opencode/client";
import { Service } from "@opencode/client/service";
import { log } from "../util/log.js";
import {
  parseModel,
  type AgentRuntime,
  type RuntimeEvent,
  type StationRunOptions,
  type StationRunResult,
} from "./types.js";

export type Permission = { action: string; resource: string; effect: "allow" | "deny" | "ask" };

const rule = (action: string, effect: "allow" | "deny"): Permission => ({ action, resource: "*", effect });

// V2 permission rules are last-match-wins, and a denied tool is removed from the
// agent's toolset entirely. So: lay down a catch-all, then override specifics after it.

/** Full autonomy inside the disposable worktree; humans gate at plan approval and PR review. */
export const EXECUTE_PERMISSIONS: Permission[] = [
  rule("*", "allow"),
  rule("question", "deny"), // headless: a form would hang the session
  rule("subagent", "deny"), // v1 determinism: no nested agents
];

/** Read-only stations: a strict allowlist of inspection tools; everything else removed. */
export const READ_ONLY_PERMISSIONS: Permission[] = [
  rule("*", "deny"),
  rule("read", "allow"),
  rule("glob", "allow"),
  rule("grep", "allow"),
  rule("list", "allow"),
  rule("codesearch", "allow"),
  rule("webfetch", "allow"),
];

/** Behavioral verification: drive the app (shell/execute) and inspect, but never edit source. */
export const BEHAVIOR_PERMISSIONS: Permission[] = [
  rule("*", "allow"),
  rule("write", "deny"),
  rule("edit", "deny"),
  rule("patch", "deny"),
  rule("question", "deny"),
  rule("subagent", "deny"),
];

function permissionsFor(opts: StationRunOptions): Permission[] {
  const profile = opts.profile ?? (opts.readOnly ? "read" : "execute");
  if (profile === "read") return READ_ONLY_PERMISSIONS;
  if (profile === "behavior") return BEHAVIOR_PERMISSIONS;
  return EXECUTE_PERMISSIONS;
}

export interface OpenCodeRuntimeOptions {
  /** Connect to an explicit server URL instead of the local background service. */
  serverUrl?: string;
}

/**
 * OpenCode V2 runtime. Uses the shared background service (discovered or started
 * via @opencode/client/service) and drives one session per station:
 * create (with per-session permissions) → prompt → wait → read context.
 */
export class OpenCodeRuntime implements AgentRuntime {
  private client: OpenCodeClient | null = null;
  private starting: Promise<OpenCodeClient> | null = null;
  private listeners = new Map<string, (e: RuntimeEvent) => void>();
  private eventAbort: AbortController | null = null;
  private eventPump: Promise<void> | null = null;

  constructor(private opts: OpenCodeRuntimeOptions = {}) {}

  private async ensureClient(): Promise<OpenCodeClient> {
    if (this.client) return this.client;
    if (!this.starting) {
      this.starting = this.start().catch((err) => {
        this.starting = null;
        throw err;
      });
    }
    return this.starting;
  }

  private async start(): Promise<OpenCodeClient> {
    let baseUrl = this.opts.serverUrl;
    let headers: Record<string, string> | undefined;
    if (!baseUrl) {
      const endpoint = await Service.ensure();
      baseUrl = endpoint.url;
      headers = Service.headers(endpoint);
      log.debug(`openCode service at ${baseUrl}`);
    }
    this.client = OpenCode.make({ baseUrl, headers });
    this.eventAbort = new AbortController();
    this.eventPump = this.pumpEvents(this.client, this.eventAbort.signal);
    return this.client;
  }

  /** Best-effort progress: forward tool activity for sessions we're watching. */
  private async pumpEvents(client: OpenCodeClient, signal: AbortSignal): Promise<void> {
    try {
      for await (const ev of client.event.subscribe({
        types: ["session.tool.called", "session.tool.success", "session.tool.failed"],
      })) {
        if (signal.aborted) break;
        const data = (ev as { data?: { sessionID?: string; input?: Record<string, unknown> } }).data;
        if (!data?.sessionID) continue;
        const listener = this.listeners.get(data.sessionID);
        if (!listener) continue;
        const status =
          ev.type === "session.tool.called" ? "running" : ev.type === "session.tool.success" ? "completed" : "error";
        listener({ kind: "tool", tool: inferTool(data.input), status, title: toolTitle(data.input) });
      }
    } catch (err) {
      if (!signal.aborted) log.debug(`event stream ended: ${(err as Error).message}`);
    }
  }

  async run(opts: StationRunOptions): Promise<StationRunResult> {
    const client = await this.ensureClient();
    const model = opts.model ? parseModel(opts.model) : null;

    let sessionId = opts.sessionId;
    if (!sessionId) {
      const session = await client.session.create({
        title: opts.sessionTitle,
        location: { directory: opts.directory },
        permissions: permissionsFor(opts),
        ...(model ? { model: { providerID: model.providerID, id: model.modelID, ...(model.variant ? { variant: model.variant } : {}) } } : {}),
      });
      sessionId = session.id;
    }
    if (opts.onEvent) this.listeners.set(sessionId, opts.onEvent);

    const timeoutMs = opts.timeoutMs ?? 30 * 60_000;
    try {
      // V2 prompts carry no system field; station instructions lead the message.
      // A same-session retry sends only the corrective prompt (context is already there).
      await client.session.prompt({
        sessionID: sessionId,
        text: opts.system ? `${opts.system}\n\n---\n\n${opts.prompt}` : opts.prompt,
      });

      await this.waitWithTimeout(client, sessionId, timeoutMs);

      const messages = await client.session.context({ sessionID: sessionId });
      return summarize(sessionId, messages);
    } finally {
      this.listeners.delete(sessionId);
    }
  }

  private async waitWithTimeout(client: OpenCodeClient, sessionId: string, timeoutMs: number): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        void client.session.interrupt({ sessionID: sessionId }).catch(() => {});
        reject(new Error(`Station timed out after ${Math.round(timeoutMs / 60_000)} minutes.`));
      }, timeoutMs);
      timer.unref();
    });
    try {
      await Promise.race([client.session.wait({ sessionID: sessionId }), timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async close(): Promise<void> {
    // The background service is shared; leave it running. Just drop our connection.
    this.eventAbort?.abort();
    if (this.eventPump) await this.eventPump.catch(() => {});
    this.client = null;
    this.starting = null;
  }
}

/** Infer a tool name from its input (V2 tool events don't carry the name). */
function inferTool(input?: Record<string, unknown>): string {
  if (!input) return "tool";
  if (typeof input.command === "string") return "bash";
  if (typeof input.filePath === "string") return "edit";
  if (typeof input.pattern === "string") return "grep";
  if (typeof input.query === "string") return "codesearch";
  if (typeof input.url === "string") return "webfetch";
  if (typeof input.path === "string") return "list";
  return "tool";
}

/** Derive a short progress label from a tool's input. */
function toolTitle(input?: Record<string, unknown>): string | undefined {
  if (!input) return undefined;
  for (const key of ["command", "filePath", "path", "pattern", "url", "description"]) {
    const v = input[key];
    if (typeof v === "string" && v.length > 0) return v.length > 120 ? v.slice(0, 120) + "…" : v;
  }
  return undefined;
}

interface AssistantLike {
  type?: string;
  content?: Array<{ type: string; text?: string }>;
  cost?: number;
  tokens?: { input: number; output: number };
  error?: { type: string; message: string };
}

/** Pull the final reply, total cost/tokens, and any error from a session's messages. */
function summarize(sessionId: string, messages: unknown[]): StationRunResult {
  const assistants = (messages as AssistantLike[]).filter((m) => m.type === "assistant");
  let text = "";
  let cost = 0;
  let tokensIn = 0;
  let tokensOut = 0;
  let error: string | null = null;
  let messageId = "";
  for (const a of assistants) {
    cost += a.cost ?? 0;
    tokensIn += a.tokens?.input ?? 0;
    tokensOut += a.tokens?.output ?? 0;
    if (a.error) error = `${a.error.type}: ${a.error.message}`;
    const joined = (a.content ?? [])
      .filter((c) => c.type === "text" && typeof c.text === "string")
      .map((c) => c.text)
      .join("\n");
    if (joined.trim().length > 0) {
      text = joined; // keep the last non-empty assistant text (the final reply)
      messageId = (a as { id?: string }).id ?? messageId;
    }
  }
  if (error) throw new Error(`Agent error: ${error}`);
  return { sessionId, messageId, text, cost, tokensIn, tokensOut };
}