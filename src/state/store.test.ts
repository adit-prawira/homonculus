import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Store } from "./store.js";

let dir: string | null = null;

function tempStore(): Store {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "homonculus-test-"));
  return new Store(path.join(dir, "state.db"));
}

afterEach(() => {
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
  dir = null;
});

describe("Store", () => {
  it("creates items once and preserves progress on re-ensure", () => {
    const store = tempStore();
    const item = store.ensureItem("o/r", 1, "first title");
    expect(item.state).toBe("queued");
    store.patchItem("o/r", 1, { state: "execute", fixCycles: 2 });
    const again = store.ensureItem("o/r", 1, "new title");
    expect(again.state).toBe("execute");
    expect(again.fixCycles).toBe(2);
    expect(again.title).toBe("new title");
    store.close();
  });

  it("records events and sessions", () => {
    const store = tempStore();
    store.ensureItem("o/r", 7, "t");
    store.addEvent("o/r", 7, "station_start", "spec");
    store.addEvent("o/r", 7, "state_change", "spec", { from: "spec", to: "plan" });
    store.recordSession("o/r", 7, "spec", "ses_1", "msg_1", 0.01, 100, 200);
    const events = store.events("o/r", 7);
    expect(events).toHaveLength(2);
    expect(events[0]?.kind).toBe("state_change"); // newest first
    const sessions = store.sessions("o/r", 7);
    expect(sessions[0]?.sessionId).toBe("ses_1");
    expect(sessions[0]?.cost).toBeCloseTo(0.01);
    store.close();
  });

  it("records evidence round-trip", () => {
    const store = tempStore();
    store.ensureItem("o/r", 1, "t");
    store.recordEvidence("o/r", 1, "verify", { rung: 4, verdict: "verified", summary: "ok", artifacts: ["a.log", "b.log"] });
    store.recordEvidence("o/r", 1, "verify_behavior", { rung: 5, verdict: "inconclusive", summary: "no skill", artifacts: [] });
    const ev = store.evidence("o/r", 1);
    expect(ev).toHaveLength(2);
    expect(ev[0]?.rung).toBe(4);
    expect(ev[0]?.artifacts).toEqual(["a.log", "b.log"]);
    expect(ev[1]?.verdict).toBe("inconclusive");
    store.close();
  });

  it("survives reopen (persistence)", () => {
    const store = tempStore();
    store.ensureItem("o/r", 3, "persisted");
    store.patchItem("o/r", 3, { state: "awaiting_approval", planApproved: true });
    store.close();
    const reopened = new Store(path.join(dir!, "state.db"));
    const item = reopened.getItem("o/r", 3);
    expect(item?.state).toBe("awaiting_approval");
    expect(item?.planApproved).toBe(true);
    reopened.close();
  });

  it("lists items filtered by repo", () => {
    const store = tempStore();
    store.ensureItem("o/r", 1, "a");
    store.ensureItem("o/r", 2, "b");
    store.ensureItem("x/y", 1, "c");
    expect(store.listItems("o/r")).toHaveLength(2);
    expect(store.listItems()).toHaveLength(3);
    store.close();
  });
});