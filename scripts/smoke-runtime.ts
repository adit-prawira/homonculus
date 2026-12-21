/**
 * Live smoke test for the OpenCode runtime adapter.
 * Spawns a real server, runs two legs:
 *   1. a fresh session that plants a memory canary and replies FACTORY_ONLINE;
 *   2. a same-session continuation (the structured-output retry shape: system ""
 *      + sessionId) that must recall the canary — live proof of the V2
 *      prompt → wait → context invariant on a reused idle session.
 * Usage: npx tsx scripts/smoke-runtime.ts [directory]
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { OpenCodeRuntime } from "../src/runtime/opencode.js";
import type { StationRunResult } from "../src/runtime/types.js";
import { setLogLevel } from "../src/util/log.js";

setLogLevel("debug");

const CODEWORD = "CANARY_7QX";
const dir = process.argv[2] ?? fs.mkdtempSync(path.join(os.tmpdir(), "homonculus-smoke-"));
const runtime = new OpenCodeRuntime();
const start = Date.now();
let ok = true;
try {
  // Leg 1: fresh session, plant the canary.
  let leg1: StationRunResult | undefined;
  try {
    leg1 = await runtime.run({
      directory: dir,
      sessionTitle: "homonculus smoke test",
      system: "You are a smoke test. Reply with exactly the requested text and nothing else.",
      prompt: `Remember this codeword: ${CODEWORD}. Reply with exactly: FACTORY_ONLINE`,
      readOnly: true,
      timeoutMs: 120_000,
      onEvent: (e) => console.log("event:", JSON.stringify(e)),
    });
    console.log("---");
    console.log("sessionId:", leg1.sessionId);
    console.log("text:", JSON.stringify(leg1.text));
    console.log("cost:", leg1.cost, "tokens:", leg1.tokensIn, "/", leg1.tokensOut);
    console.log("elapsed:", ((Date.now() - start) / 1000).toFixed(1) + "s");
    if (!leg1.text.includes("FACTORY_ONLINE")) {
      console.error("SMOKE FAILED: unexpected reply");
      ok = false;
    }
  } catch (err) {
    console.error("SMOKE FAILED: leg 1 threw:", (err as Error).message);
    ok = false;
  }

  // Leg 2: same-session continuation, mirroring runStructured's retry shape.
  if (leg1) {
    const leg2Start = Date.now();
    try {
      const leg2 = await runtime.run({
        directory: dir,
        sessionTitle: "homonculus smoke test (same-session leg)",
        system: "",
        sessionId: leg1.sessionId,
        prompt: "Reply with exactly the codeword I asked you to remember, nothing else.",
        readOnly: true,
        timeoutMs: 120_000,
        onEvent: (e) => console.log("event:", JSON.stringify(e)),
      });
      console.log("---");
      console.log("sessionId:", leg2.sessionId);
      console.log("text:", JSON.stringify(leg2.text));
      console.log("cost:", leg2.cost, "tokens:", leg2.tokensIn, "/", leg2.tokensOut);
      console.log("elapsed:", ((Date.now() - leg2Start) / 1000).toFixed(1) + "s");
      if (leg2.sessionId !== leg1.sessionId) {
        console.error("SMOKE FAILED: leg 2 created a new session instead of reusing leg 1's");
        ok = false;
      }
      if (leg2.messageId === leg1.messageId) {
        console.error("SMOKE FAILED: leg 2 returned leg 1's assistant message (no new response)");
        ok = false;
      }
      if (!leg2.text.includes(CODEWORD)) {
        console.error("SMOKE FAILED: leg 2 lost session context (codeword not recalled)");
        ok = false;
      }
    } catch (err) {
      console.error("SMOKE FAILED: leg 2 threw:", (err as Error).message);
      ok = false;
    }
  }

  if (ok) console.log("SMOKE OK");
  else process.exitCode = 1;
} finally {
  await runtime.close();
}
