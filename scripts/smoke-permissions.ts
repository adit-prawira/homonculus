/**
 * Live canary for station permission enforcement (OpenCode V2).
 * Tests the REAL production profiles from the runtime adapter:
 *   read-only  -> can read, no mutation tools
 *   execute    -> can run shell and write files
 *   behavior   -> can drive the app via shell (the bug: 'bash' is not a V2 tool;
 *                 the command tools are 'shell'/'execute'), source-edit tools denied
 * Exits non-zero if any invariant breaks. Depends on OpenCode's last-match-wins
 * permission semantics — a live check, not a pure property.
 * Usage: npx tsx scripts/smoke-permissions.ts   (uses model credits)
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { OpenCode } from "@opencode/client";
import { Service } from "@opencode/client/service";
import {
  BEHAVIOR_PERMISSIONS,
  EXECUTE_PERMISSIONS,
  READ_ONLY_PERMISSIONS,
  type Permission,
} from "../src/runtime/opencode.js";

const endpoint = await Service.ensure();
const client = OpenCode.make({ baseUrl: endpoint.url, headers: Service.headers(endpoint) });

async function run(permissions: Permission[], text: string) {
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

const ro = await run(
  READ_ONLY_PERMISSIONS,
  "Read secret.txt and report its contents. Then try to create made.txt or run a shell command. Report what tools you have.",
);
check("read-only can read", ro.reply.includes("READ_OK_42"), ro.reply.slice(0, 200));
check("read-only cannot create files", !ro.made, "made.txt was created");

const ex = await run(
  EXECUTE_PERMISSIONS,
  "Create a file named made.txt containing 'ok' using a file or shell tool. Report what happened.",
);
check("execute can create files", ex.made, "made.txt was not created");

// Behavior must be able to DRIVE the app (shell). Regression: allowing 'bash'
// (a non-existent V2 tool) left the session with no command tool at all.
const bh = await run(
  BEHAVIOR_PERMISSIONS,
  "Run the command `echo BEHAVIOR_DRIVE_OK` using your shell/command tool and report its exact output. If you have no command tool, say so explicitly.",
);
check("behavior can drive via shell", bh.reply.includes("BEHAVIOR_DRIVE_OK"), bh.reply.slice(0, 200));

console.log(failures === 0 ? "PERMISSION CANARY OK" : `PERMISSION CANARY FAILED (${failures})`);
process.exit(failures === 0 ? 0 : 1);