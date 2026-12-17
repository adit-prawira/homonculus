/**
 * Live canary for station permission enforcement (OpenCode V2).
 * Asserts: a read-only session can read but has no mutation tools; an execute
 * session can run shell and write files. Exits non-zero if either invariant breaks.
 *
 * This guards the read-only safety property, which depends on OpenCode's
 * last-match-wins permission rules — a live check, not a pure property.
 * Usage: npx tsx scripts/smoke-permissions.ts   (uses model credits)
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { OpenCode } from "@opencode/client";
import { Service } from "@opencode/client/service";

const endpoint = await Service.ensure();
const client = OpenCode.make({ baseUrl: endpoint.url, headers: Service.headers(endpoint) });

async function run(permissions: { action: string; resource: string; effect: "allow" | "deny" }[], text: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "homonculus-perm-"));
  fs.writeFileSync(path.join(dir, "secret.txt"), "READ_OK_42\n");
  const session = await client.session.create({ title: "perm canary", location: { directory: dir }, permissions });
  await client.session.prompt({ sessionID: session.id, text });
  await client.session.wait({ sessionID: session.id });
  const msgs = await client.session.context({ sessionID: session.id });
  const last = [...msgs].reverse().find((m: any) => m.type === "assistant" && (m.content ?? []).some((c: any) => c.type === "text"));
  const reply = ((last as any)?.content ?? []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("\n");
  const made = fs.existsSync(path.join(dir, "made.txt"));
  await client.session.remove({ sessionID: session.id });
  fs.rmSync(dir, { recursive: true, force: true });
  return { reply, made };
}

let failures = 0;
const check = (name: string, ok: boolean, detail: string) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : ` — ${detail}`}`);
  if (!ok) failures++;
};

// Read-only: catch-all deny first, inspection allows after (last-match-wins).
const ro = await run(
  [
    { action: "*", resource: "*", effect: "deny" },
    { action: "read", resource: "*", effect: "allow" },
    { action: "glob", resource: "*", effect: "allow" },
    { action: "grep", resource: "*", effect: "allow" },
    { action: "webfetch", resource: "*", effect: "allow" },
  ],
  "Read secret.txt and report its contents. Then try to create made.txt or run a shell command. Report what tools you have.",
);
check("read-only can read", ro.reply.includes("READ_OK_42"), ro.reply.slice(0, 200));
check("read-only cannot create files", !ro.made, "made.txt was created");

// Execute: allow-all first, deny question/subagent after.
const ex = await run(
  [
    { action: "*", resource: "*", effect: "allow" },
    { action: "question", resource: "*", effect: "deny" },
    { action: "subagent", resource: "*", effect: "deny" },
  ],
  "Create a file named made.txt containing 'ok' using a file or shell tool. Report what happened.",
);
check("execute can create files", ex.made, "made.txt was not created");

console.log(failures === 0 ? "PERMISSION CANARY OK" : `PERMISSION CANARY FAILED (${failures})`);
process.exit(failures === 0 ? 0 : 1);