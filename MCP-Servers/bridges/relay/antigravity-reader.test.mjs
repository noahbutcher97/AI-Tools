import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { createAntigravityReader } from "./antigravity-reader.mjs";
import { createLocalInventory, formatTargets } from "./client.mjs";

let DatabaseSync = null;
try {
  ({ DatabaseSync } = await import("node:sqlite"));
} catch {
  DatabaseSync = null;
}
// Liveness is a Windows sharing violation, so these run against real handles.
const windows = { skip: process.platform === "win32" && DatabaseSync ? false : "needs Windows and node:sqlite" };

const LIVE = "11111111-1111-4111-8111-111111111111";
const STALE = "22222222-2222-4222-8222-222222222222";
const CHILD = "33333333-3333-4333-8333-333333333333";

function home(t, { root = "antigravity-cli", ids = [LIVE], rows = [] } = {}) {
  const gemini = fs.mkdtempSync(path.join(os.tmpdir(), "relay-agy-"));
  const presence = path.join(gemini, root, "presence");
  fs.mkdirSync(presence, { recursive: true });
  for (const id of ids) fs.writeFileSync(path.join(presence, `${id}.lock`), "");
  if (rows.length) {
    const db = new DatabaseSync(path.join(gemini, root, "conversation_summaries.db"));
    db.exec("create table conversation_summaries (conversation_id text primary key, title text, status text, not_fully_idle numeric, workspace_uris text, parent_conversation_id text)");
    const add = db.prepare("insert into conversation_summaries values (?, ?, ?, ?, ?, ?)");
    for (const r of rows) add.run(r.id, r.title ?? "", r.status ?? "CASCADE_RUN_STATUS_IDLE", r.busy ? 1 : 0, JSON.stringify(r.uris ?? []), r.parent ?? "");
    db.close();
  }
  const held = [];
  t.after(() => {
    for (const fd of held) fs.closeSync(fd);
    fs.rmSync(gemini, { recursive: true, force: true });
  });
  return { gemini, hold: (id) => held.push(fs.openSync(path.join(presence, `${id}.lock`), "r")) };
}

test("only a conversation whose presence lock is held is listed, with its workspace and title", windows, async (t) => {
  const workspace = path.join(os.tmpdir(), "some workspace");
  const { gemini, hold } = home(t, {
    ids: [LIVE, STALE],
    rows: [{ id: LIVE, title: "Fix the hub", uris: [pathToFileURL(workspace).href] }, { id: STALE, title: "Old" }],
  });
  hold(LIVE);
  const result = await createAntigravityReader({ geminiHome: gemini }).enumerate();
  assert.deepEqual(result, {
    targets: [{ id: LIVE, cwd: workspace, status: "idle", title: "Fix the hub" }],
    warnings: [], complete: true,
  });
});

test("the desktop app's presence directory is read too, and subagent conversations are left out", windows, async (t) => {
  const { gemini, hold } = home(t, {
    root: "antigravity",
    ids: [LIVE, CHILD],
    rows: [{ id: LIVE, busy: true }, { id: CHILD, parent: LIVE }],
  });
  hold(LIVE);
  hold(CHILD);
  const { targets } = await createAntigravityReader({ geminiHome: gemini }).enumerate();
  assert.deepEqual(targets, [{ id: LIVE, cwd: null, status: "busy", title: null }]);
});

test("a live conversation is still listed when the summary store cannot be read", windows, async (t) => {
  const { gemini, hold } = home(t);
  fs.writeFileSync(path.join(gemini, "antigravity-cli", "conversation_summaries.db"), "not a database");
  hold(LIVE);
  const result = await createAntigravityReader({ geminiHome: gemini }).enumerate();
  assert.deepEqual(result.targets, [{ id: LIVE, cwd: null, status: "unknown", title: null }]);
  assert.equal(result.complete, true);
  assert.match(result.warnings.join("\n"), /summaries unreadable/);
});

test("a machine without Antigravity is a complete empty inventory", async () => {
  const gemini = path.join(os.tmpdir(), "relay-agy-absent", "never-created");
  assert.deepEqual(await createAntigravityReader({ geminiHome: gemini }).enumerate(),
    { targets: [], warnings: [], complete: true });
});

test("where liveness cannot be tested the inventory says so instead of reporting nothing", windows, async (t) => {
  const { gemini } = home(t);
  const result = await createAntigravityReader({ geminiHome: gemini, platform: "linux" }).enumerate();
  assert.equal(result.complete, false);
  assert.match(result.warnings.join("\n"), /Windows/);
});

test("the listing keeps an adapter's title for display without turning it into a send name", async () => {
  const list = createLocalInventory([{
    kind: "example",
    enumerate: async () => ({ targets: [{ id: "one", cwd: null, status: "idle", title: "Fix the hub" }, { id: "two", title: "bad\u001b[2J" }], warnings: [], complete: true }),
  }], ["example"]);
  const result = await list({ scope: "all" });
  assert.equal(result.targets[0].title, "Fix the hub");
  assert.equal(result.targets[0].name, null);
  assert.equal(Object.hasOwn(result.targets[1], "title"), false);
  assert.match(formatTargets(result), /one {2}\[example\] {2}idle {2}"Fix the hub"/);
});
