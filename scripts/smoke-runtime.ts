/**
 * Live smoke test for the OpenCode runtime adapter.
 * Spawns a real server, runs one tiny session, prints the result.
 * Usage: npx tsx scripts/smoke-runtime.ts [directory]
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { OpenCodeRuntime } from "../src/runtime/opencode.js";
import { setLogLevel } from "../src/util/log.js";

setLogLevel("debug");

const dir = process.argv[2] ?? fs.mkdtempSync(path.join(os.tmpdir(), "homonculus-smoke-"));
const runtime = new OpenCodeRuntime();
const start = Date.now();
try {
  const result = await runtime.run({
    directory: dir,
    sessionTitle: "homonculus smoke test",
    system: "You are a smoke test. Reply with exactly the requested text and nothing else.",
    prompt: "Reply with exactly: FACTORY_ONLINE",
    readOnly: true,
    timeoutMs: 120_000,
    onEvent: (e) => console.log("event:", JSON.stringify(e)),
  });
  console.log("---");
  console.log("sessionId:", result.sessionId);
  console.log("text:", JSON.stringify(result.text));
  console.log("cost:", result.cost, "tokens:", result.tokensIn, "/", result.tokensOut);
  console.log("elapsed:", ((Date.now() - start) / 1000).toFixed(1) + "s");
  if (!result.text.includes("FACTORY_ONLINE")) {
    console.error("SMOKE FAILED: unexpected reply");
    process.exitCode = 1;
  } else {
    console.log("SMOKE OK");
  }
} finally {
  await runtime.close();
}