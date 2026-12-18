import { describe, expect, it } from "vitest";
import { OpenCodeRuntime } from "./opencode.js";
import { StationRunError, type StationRunOptions } from "./types.js";

const assistant = {
  type: "assistant",
  id: "msg_1",
  content: [{ type: "text", text: "FACTORY_ONLINE" }],
  cost: 0.02,
  tokens: { input: 5, output: 7 },
};

/** Minimal V2 server surface; wait can be scripted to fail with undici-style transport errors. */
function fakeFetch(opts: { waitFailures?: number; waitAlwaysFail?: boolean; waitStatus?: number } = {}) {
  let waitCalls = 0;
  const calls: string[] = [];
  const impl = async (url: URL | RequestInfo, init?: RequestInit): Promise<Response> => {
    const u = new URL(String(url));
    calls.push(`${init?.method ?? "GET"} ${u.pathname}`);
    if (u.pathname === "/api/event") {
      return new Response("", { status: 200, headers: { "content-type": "text/event-stream" } });
    }
    if (u.pathname === "/api/session" && init?.method === "POST") {
      return Response.json({ data: { id: "ses_1" } });
    }
    if (u.pathname.endsWith("/prompt")) {
      return Response.json({});
    }
    if (u.pathname.endsWith("/wait")) {
      waitCalls++;
      if (opts.waitStatus) return new Response(null, { status: opts.waitStatus });
      if (opts.waitAlwaysFail || waitCalls <= (opts.waitFailures ?? 0)) {
        throw new TypeError("fetch failed");
      }
      return new Response(null, { status: 204 });
    }
    if (u.pathname.endsWith("/context")) {
      return Response.json({ data: [assistant] });
    }
    return new Response(null, { status: 204 });
  };
  return { fetch: impl as typeof globalThis.fetch, calls, waitCalls: () => waitCalls };
}

const opts: StationRunOptions = {
  directory: "/tmp/wt",
  sessionTitle: "homonculus #1 spec",
  system: "SYSTEM",
  prompt: "TASK",
  timeoutMs: 60_000,
};

describe("OpenCodeRuntime transport resilience", () => {
  it("retries session.wait after a transport drop and completes the station", async () => {
    const f = fakeFetch({ waitFailures: 1 });
    const runtime = new OpenCodeRuntime({ serverUrl: "http://127.0.0.1:9", fetch: f.fetch });
    try {
      const result = await runtime.run(opts);
      expect(result.text).toBe("FACTORY_ONLINE");
      expect(result.sessionId).toBe("ses_1");
      expect(f.waitCalls()).toBe(2);
    } finally {
      await runtime.close();
    }
  });

  it("gives up after bounded retries and reports the failed session's partial cost", async () => {
    const f = fakeFetch({ waitAlwaysFail: true });
    const runtime = new OpenCodeRuntime({ serverUrl: "http://127.0.0.1:9", fetch: f.fetch });
    try {
      const err = await runtime.run(opts).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(StationRunError);
      const partial = (err as StationRunError).partial;
      expect(partial?.sessionId).toBe("ses_1");
      expect(partial?.cost).toBe(0.02);
      expect(partial?.tokensIn).toBe(5);
      expect(f.waitCalls()).toBe(4); // initial + 3 retries
    } finally {
      await runtime.close();
    }
  }, 15_000);

  it("does not retry non-transport failures", async () => {
    const f = fakeFetch({ waitStatus: 503 });
    const runtime = new OpenCodeRuntime({ serverUrl: "http://127.0.0.1:9", fetch: f.fetch });
    try {
      await expect(runtime.run(opts)).rejects.toThrow();
      expect(f.waitCalls()).toBe(1);
    } finally {
      await runtime.close();
    }
  });
});
