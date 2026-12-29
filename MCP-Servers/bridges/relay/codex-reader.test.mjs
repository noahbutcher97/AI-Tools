import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { codexQueueBlock } from "./codex-adapter.mjs";
import { defaultOpenDb, readCodexTargets } from "./codex-reader.mjs";
import { addIndexedSession } from "./fixtures/session-index.mjs";
import { holdWriter, releaseWriter } from "./fixtures/writer-lock.mjs";
import { GENERIC_SEND_CAUSES } from "./relay-leaf.mjs";

const { DatabaseSync } = await import("node:sqlite").catch(() => ({}));
const store = { skip: !DatabaseSync };
const id = "11111111-1111-4111-8111-111111111111";
const now = 1_600_000_000_000;

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "relay-writer-"));
  const dir = path.join(home, "thread-writer-locks");
  fs.mkdirSync(dir);
  const lock = path.join(dir, id + ".lock");
  t.after(() => {
    releaseWriter(lock);
    fs.rmSync(home, { recursive: true, force: true });
  });
  addIndexedSession(DatabaseSync, home, id, home);
  const db = new DatabaseSync(path.join(home, "thread_history_1.sqlite"));
  try {
    db.exec("CREATE TABLE thread_turns(thread_id TEXT, rollout_ordinal INTEGER, status TEXT, started_at INTEGER, completed_at INTEGER)");
    db.prepare("INSERT INTO thread_turns VALUES (?, 1, 'inProgress', ?, NULL)").run(id, now / 1000);
  } finally {
    db.close();
  }
  return {
    lock,
    read: (options, clock = now) => readCodexTargets(home, clock, defaultOpenDb, path.join(home, "registered.json"), options),
    check: options => codexQueueBlock(id, { codexHome: home, ...options }),
  };
}

test("a Windows writer disappears from discovery and queue checks on handle release alone",
  { skip: process.platform !== "win32" || !DatabaseSync }, async t => {
    const { lock, read, check } = fixture(t);
    holdWriter(lock);
    assert.equal((await read()).targets[0].status, "busy");
    assert.equal(await check(), null);
    releaseWriter(lock);
    assert.equal(fs.existsSync(lock), true);
    assert.deepEqual(await read(), { targets: [], warnings: [], complete: true });
    assert.equal((await check()).cause, GENERIC_SEND_CAUSES.DISAPPEARED);
  });

test("Windows ignores an abandoned lock even with an unfinished turn", store, async t => {
  const { lock, read, check } = fixture(t);
  fs.writeFileSync(lock, "");
  const options = { platform: "win32", isLockHeld: file => {
    assert.equal(file, lock);
    return false;
  } };
  assert.deepEqual(await read(options), { targets: [], warnings: [], complete: true });
  assert.equal((await check(options)).cause, GENERIC_SEND_CAUSES.DISAPPEARED);
});

for (const platform of ["win32", "linux"]) {
  test(`${platform} reports unknown activity only for a turn started before boot`, store, async t => {
    const { lock, read } = fixture(t);
    holdWriter(lock);
    const options = { platform, isLockHeld: () => platform === "win32" };
    const stale = await read({ ...options, bootTimeMs: now + 1 });
    assert.equal(stale.targets[0].status, "unknown");
    assert.equal(stale.targets[0].idleFor, null);
    assert.match(stale.warnings.join(" "), /inProgress.*predates host boot/);
    for (const bootTimeMs of [now - 1, now]) {
      const current = await read({ ...options, bootTimeMs });
      assert.equal(current.targets[0].status, "busy");
      assert.deepEqual(current.warnings, []);
    }
  });
}

test("host uptime applies to real clocks and leaves historical clocks alone", store, async t => {
  const { lock, read } = fixture(t);
  holdWriter(lock);
  assert.equal((await read()).targets[0].status, "busy");
  assert.equal((await read({}, Date.now())).targets[0].status, "unknown");
});

test("coordination is ignored and a failed writer probe leaves partial inventory", store, async t => {
  const { lock, read, check } = fixture(t);
  const dir = path.dirname(lock);
  fs.writeFileSync(path.join(dir, ".coordination.lock"), "");
  fs.writeFileSync(lock, "");
  const other = "22222222-2222-4222-8222-222222222222";
  fs.writeFileSync(path.join(dir, other + ".lock"), "");
  const options = { platform: "win32", isLockHeld(file) {
    if (file === lock) throw Object.assign(new Error(), { code: "EACCES" });
    assert.equal(path.basename(file), other + ".lock");
    return true;
  } };
  const result = await read(options);
  assert.deepEqual(result.targets.map(row => row.id), [other]);
  assert.equal(result.complete, false);
  assert.match(result.warnings.join(" "), /writer lock.*EACCES/);
  assert.equal((await check(options)).cause, GENERIC_SEND_CAUSES.NOT_ADDRESSABLE);
});
