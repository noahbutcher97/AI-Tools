import { holdWriter } from "./fixtures/writer-lock.mjs";
import { addIndexedSession } from "./fixtures/session-index.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  createLocalInventory, discoverTargets, formatTargets, listLocalTargets,
  normalizeCwd, parseArgs, resolveReference, sendMessage,
} from "./client.mjs";
import { inventory as fleetInventory } from "./fleet.mjs";

// node:sqlite arrived in Node 22.5 and the bridge treats it as an optional
// capability, so the tests that build a real thread store skip rather than fail
// on an older runtime. The rollout-only degradation test does not need it and
// always runs — which is the point of having that path.
let DatabaseSync = null;
try {
  ({ DatabaseSync } = await import("node:sqlite"));
} catch {
  DatabaseSync = null;
}
const needsStore = { skip: DatabaseSync ? false : "node:sqlite unavailable on this runtime" };

// A fixed clock. Every idleFor assertion below is written so that confusing
// seconds for milliseconds — the two stores disagree on units, see the codex
// tests — changes the number by 1000x and fails the test.
const NOW = 1787507400000;

function tmpdir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "relay-test-"));
}

// A registry directory holding one <pid>.json per session, exactly as
// ~/.claude/sessions does.
function claudeRegistry(sessions) {
  const dir = tmpdir();
  for (const s of sessions) fs.writeFileSync(path.join(dir, `${s.pid}.json`), JSON.stringify(s));
  return dir;
}

function claudeSession(overrides = {}) {
  return {
    pid: 1000,
    sessionId: "sess-1000",
    cwd: "D:\\Work\\Alpha",
    startedAt: NOW - 3_600_000,
    version: "2.1.241",
    kind: "interactive",
    entrypoint: "cli",
    messagingSocketPath: "\\\\.\\pipe\\LOCAL\\cc-msg-abc",
    name: "alpha-one",
    status: "idle",
    updatedAt: NOW - 90_000,
    statusUpdatedAt: NOW - 90_000,
    ...overrides,
  };
}

// A codex home with an empty lock directory: no live threads, so discovery
// must not need the sqlite store at all.
function emptyCodexHome() {
  const dir = tmpdir();
  fs.mkdirSync(path.join(dir, "thread-writer-locks"));
  return dir;
}

async function discoverClaude(sessions, options = {}) {
  return discoverTargets({
    claudeSessionsDir: claudeRegistry(sessions),
    codexHome: emptyCodexHome(),
    now: NOW,
    scope: "all",
    ...options,
  });
}

// ── normalizeCwd ──
//
// Windows hands the same directory back in several spellings: the drive letter
// case varies by which process reported it, separators mix, and a trailing
// separator is optional. Scope filtering is an equality compare, so an
// un-normalized compare silently drops targets that should have matched.

test("normalizeCwd makes windows drive letter case irrelevant", () => {
  assert.equal(normalizeCwd("D:\\Work\\Alpha"), normalizeCwd("d:\\Work\\Alpha"));
});

test("normalizeCwd treats forward and back slashes as the same separator", () => {
  assert.equal(normalizeCwd("D:/Work/Alpha"), normalizeCwd("D:\\Work\\Alpha"));
});

test("normalizeCwd ignores a trailing separator", () => {
  assert.equal(normalizeCwd("D:\\Work\\Alpha\\"), normalizeCwd("D:\\Work\\Alpha"));
});

test("normalizeCwd keeps genuinely different directories different", () => {
  assert.notEqual(normalizeCwd("D:\\Work\\Alpha"), normalizeCwd("D:\\Work\\Beta"));
});

// ── Claude discovery ──

test("discovery reports a live claude session from the registry", async () => {
  const { targets } = await discoverClaude([claudeSession()]);

  assert.equal(targets.length, 1);
  assert.equal(targets[0].id, "sess-1000");
  assert.equal(targets[0].name, "alpha-one");
  assert.equal(targets[0].kind, "claude");
  assert.equal(targets[0].status, "idle");
  assert.equal(targets[0].cwd, "D:\\Work\\Alpha");
});

test("claude idleFor is milliseconds since the status last changed", async () => {
  const session = claudeSession({ statusUpdatedAt: NOW - 90_000 });

  const { targets } = await discoverClaude([session]);

  assert.equal(targets[0].idleFor, 90_000);
});

test("a busy claude session reports no idle time rather than a misleading one", async () => {
  const session = claudeSession({ status: "busy", statusUpdatedAt: NOW - 5_000 });

  const { targets } = await discoverClaude([session]);

  assert.equal(targets[0].status, "busy");
  assert.equal(targets[0].idleFor, null);
});

test("a claude session with a messaging socket is addressable", async () => {
  const { targets } = await discoverClaude([claudeSession()]);

  assert.equal(targets[0].addressable, true);
});

test("a claude session without a messaging socket is reported unaddressable, not omitted", async () => {
  // A registry entry with no socket path is a real session that cannot be
  // reached. Dropping it would make it invisible; listing it as sendable would
  // produce a confusing delivery error later.
  const { targets } = await discoverClaude([claudeSession({ messagingSocketPath: "" })]);

  assert.equal(targets.length, 1);
  assert.equal(targets[0].addressable, false);
  assert.match(targets[0].reason, /socket/i);
});

test("claude turn count is unknown, never a zero that would read as unaddressable", async () => {
  // Codex marks turns:0 as not-yet-addressable (spec 3.5). Claude turn counts
  // are not in the registry, so reporting 0 here would borrow that meaning and
  // be wrong.
  const { targets } = await discoverClaude([claudeSession()]);

  assert.equal(targets[0].turns, null);
});

test("discovery never opens the session key files that sit beside the registry", async () => {
  // Spec safety discipline 4. Asserting only that the secret is absent from the
  // output would leave an implementation that reads every .key file and
  // discards it passing unchanged, so this pins the read itself.
  const dir = claudeRegistry([claudeSession()]);
  fs.writeFileSync(path.join(dir, "1000.abc123.key"), "SECRET-PIPE-AUTH");
  const opened = [];

  const { targets } = await discoverTargets({
    claudeSessionsDir: dir,
    codexHome: emptyCodexHome(),
    now: NOW,
    scope: "all",
    readFile: (file, encoding) => {
      opened.push(file);
      return fs.readFileSync(file, encoding);
    },
  });

  assert.equal(targets.length, 1);
  assert.equal(opened.some((f) => f.endsWith(".key")), false, "a .key file was opened");
  assert.equal(opened.some((f) => f.endsWith(".json")), true, "the registry read did not go through the injected reader");
});

test("session key contents never reach discovery output", async () => {
  const dir = claudeRegistry([claudeSession()]);
  fs.writeFileSync(path.join(dir, "1000.abc123.key"), "SECRET-PIPE-AUTH");

  const { targets } = await discoverTargets({
    claudeSessionsDir: dir,
    codexHome: emptyCodexHome(),
    now: NOW,
    scope: "all",
  });

  assert.equal(JSON.stringify(targets).includes("SECRET-PIPE-AUTH"), false);
});

test("one unreadable registry file does not hide the sessions beside it", async () => {
  const dir = claudeRegistry([claudeSession()]);
  fs.writeFileSync(path.join(dir, "9999.json"), "{ this is not json");

  const { targets, warnings } = await discoverTargets({
    claudeSessionsDir: dir,
    codexHome: emptyCodexHome(),
    now: NOW,
    scope: "all",
  });

  assert.equal(targets.length, 1);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /9999\.json/);
});

test("an absent claude registry degrades to a warning instead of throwing", async () => {
  const { targets, warnings } = await discoverTargets({
    claudeSessionsDir: path.join(tmpdir(), "does-not-exist"),
    codexHome: emptyCodexHome(),
    now: NOW,
    scope: "all",
  });

  assert.deepEqual(targets, []);
  assert.equal(warnings.length, 1);
});

test("a one-shot delegate session is never offered as a target", async () => {
  // Measured: `claude -p` registers with kind "interactive" and a live
  // messaging socket, indistinguishable from a real session by either — but
  // entrypoint is "sdk-cli" rather than "cli". Without this filter the relay
  // offers its own delegate spawns as targets, and a message to one is lost
  // when it exits mid-turn, seconds later.
  const { targets } = await discoverClaude([
    claudeSession(),
    claudeSession({ pid: 2000, sessionId: "sess-2000", name: "relay-32", entrypoint: "sdk-cli" }),
  ]);

  assert.deepEqual(targets.map((t) => t.name), ["alpha-one"]);
});

test("an empty codex lock directory yields no codex targets and no warning", async () => {
  // Discovery must not need the 400MB thread store when nothing is live.
  const { targets, warnings } = await discoverClaude([claudeSession()]);

  assert.deepEqual(targets.map((t) => t.kind), ["claude"]);
  assert.deepEqual(warnings, []);
});

test("installed local inventory keeps opaque IDs, colliding rows and workspace scope", async () => {
  const id = "Chat:A/B";
  const discover = createLocalInventory([{
    kind: "example",
    enumerate: async () => ({
      complete: true,
      targets: [
        { id, kind: "codex", cwd: "D:/Work/Alpha/sub", addressable: true, privateField: "omitted" },
        { id: "Outside", cwd: "D:/Work/AlphaBeta" },
        { id: "Unknown" },
      ],
    }),
  }]);
  const options = {
    claudeSessionsDir: claudeRegistry([claudeSession({ sessionId: id })]), codexHome: emptyCodexHome(),
    cwd: "D:/Work/Alpha",
  };
  const scoped = await discover(options);
  assert.equal(scoped.complete, true);
  assert.deepEqual(scoped.inventory, ["claude", "codex", "example"].map(kind => ({ kind, complete: true })));
  assert.deepEqual(scoped.targets.map(row => [row.kind, row.id]), [["claude", id], ["example", id]]);
  assert.equal(scoped.targets[1].addressable, false);
  assert.equal(Object.hasOwn(scoped.targets[1], "privateField"), false);
  assert.match(formatTargets(scoped), /Chat:A\/B\s+\[example\][\s\S]*local inventory only/);
  const all = await discover({ ...options, scope: "all" });
  assert.deepEqual(all.targets.filter(row => row.kind === "example").map(row => row.id), [id, "Outside", "Unknown"]);
});

test("listing an installed delivery operation preserves unchecked readiness without calling it", async () => {
  const calls = [];
  const reader = { kind: "example", enumerate: () => ({ complete: true, targets: [{ id: "sample", addressable: true }] }) };
  const delivery = Object.fromEntries(["validId", "ready", "submit"].map(key => [key, () => { calls.push(key); return true; }]));
  const list = async adapter => (await createLocalInventory([adapter], ["example"])({ scope: "all" })).targets[0];
  assert.equal((await list({ ...reader, submit: delivery.submit })).addressable, false);
  const row = await list({ ...reader, ...delivery });
  assert.equal(row.addressable, null);
  assert.match(row.reason, /eligibility unchecked/);
  assert.deepEqual(calls, []);
});

test("partial enumeration retains available rows and healthy adapters", async () => {
  const discover = createLocalInventory([
    { kind: "timed-out", enumerate() { throw new Error("diagnostic detail"); } },
    { kind: "truncated", enumerate: () => ({ complete: false, targets: [{ id: "Partial" }] }) },
    { kind: "healthy", enumerate: () => ({ complete: true, targets: [{ id: "Found" }], warnings: ["timing unknown"] }) },
  ]);
  const options = { claudeSessionsDir: tmpdir(), codexHome: emptyCodexHome() };
  const all = await discover({ ...options, scope: "all" });
  assert.equal(all.complete, false);
  assert.deepEqual(all.targets.map(row => row.id), ["Partial", "Found"]);
  assert.deepEqual(all.inventory.filter(row => !row.complete).map(row => row.kind), ["timed-out", "truncated"]);
  assert.match(formatTargets(all), /incomplete local inventory: timed-out, truncated/);
  assert.match(formatTargets(all), /healthy: timing unknown/);
  assert.doesNotMatch(formatTargets(all), /diagnostic detail/);
  const empty = await discover(options);
  assert.match(formatTargets(empty), /no sessions found in the available inventory/);
});

test("missing coverage, unsafe IDs and failed native registry reads cannot report complete inventory", async () => {
  const dir = tmpdir();
  fs.writeFileSync(path.join(dir, "1000.json"), "null");
  const discover = createLocalInventory([
    { kind: "invalid", enumerate: () => ({ targets: [] }) },
    { kind: "mixed", enumerate: () => ({ complete: true, targets: [{ id: "Line\nBreak" }, { id: "Good" }] }) },
  ]);
  const partial = await discover({ claudeSessionsDir: dir, codexHome: tmpdir(), scope: "all" });
  assert.equal(partial.complete, false);
  assert.deepEqual(partial.inventory.filter(row => !row.complete).map(row => row.kind), ["claude", "codex", "invalid", "mixed"]);
  assert.deepEqual(partial.targets.map(row => row.id), ["Good"]);
  assert.match(formatTargets(partial), /omitted an invalid session ID/);
});

test("list can recover available rows while legacy send and reference selection propagate unexpected registry failures", async () => {
  const dir = claudeRegistry([claudeSession()]);
  fs.writeFileSync(path.join(dir, "2000.json"), "null");
  const options = { claudeSessionsDir: dir, codexHome: emptyCodexHome(), scope: "all", to: "sess-1000" };
  const listed = await listLocalTargets(options);
  assert.equal(listed.complete, false);
  assert.deepEqual(listed.targets.map(row => row.id), [options.to]);
  await assert.rejects(sendMessage({ ...options, dryRun: true, allowDelegate: true, message: "fixture" }), /no usable session identity/);
  await assert.rejects(resolveReference({ ...options, re: "turn" }), /no usable session identity/);
});

test("Claude inventory refuses malformed native IDs and preserves valid legacy PID addresses", async () => {
  const registry = tmpdir();
  const records = [
    { sessionId: "broken\nrecord", pid: 42 }, { sessionId: "x".repeat(257) },
    { pid: {} }, { pid: "invalid" }, { name: "incomplete", messagingSocketPath: "fixture" },
    { pid: 1234 }, { pid: "1235" },
  ];
  for (const [index, record] of records.entries()) {
    fs.writeFileSync(path.join(registry, index + ".json"), JSON.stringify(record));
  }
  const options = { claudeSessionsDir: registry, codexHome: emptyCodexHome(), scope: "all" };
  const listed = await listLocalTargets(options);
  assert.equal(listed.complete, false);
  assert.deepEqual(listed.targets.map(row => row.id).sort(), ["1234", "1235"]);
  assert.equal(listed.warnings.length, 5);
  await assert.rejects(sendMessage({ ...options, to: "undefined", dryRun: true, message: "fixture" }), /no usable session identity/);
  await assert.rejects(resolveReference({ ...options, to: "undefined", re: "turn" }), /no usable session identity/);
  await assert.rejects(fleetInventory(options), /no usable session identity/);
});

test("Codex's lock inventory is complete when index and timing metadata are unavailable", async () => {
  const home = codexHome();
  addLock(home, USER_THREAD);
  const listed = await listLocalTargets({ claudeSessionsDir: tmpdir(), codexHome: home, scope: "all" });
  assert.deepEqual(listed.targets.map(row => row.id), [USER_THREAD]);
  assert.equal(listed.complete, true);
  assert.match(formatTargets(listed), /turn counts unavailable/);
  assert.match(formatTargets(listed), /unknown index provenance/);
  assert.doesNotMatch(formatTargets(listed), /incomplete local inventory/);
  const partiallyInstalled = { claudeSessionsDir: path.join(home, "absent"), codexHome: home };
  assert.deepEqual(await listLocalTargets.resolve({ id: USER_THREAD }, partiallyInstalled), {
    ok: false, state: "incomplete_inventory", adapters: ["claude"],
  });
  assert.deepEqual(await listLocalTargets.resolve({ adapter: "codex", id: USER_THREAD }, partiallyInstalled), {
    ok: true, state: "resolved", target: { adapter: "codex", id: USER_THREAD },
  });
});

test("local inventory refuses duplicate adapter registrations and keeps request options out of registration", async () => {
  const to = "ExtraSession";
  let calls = 0;
  const adapter = { kind: "example", enumerate() { calls++; return { complete: true, targets: [{ id: to }] }; } };
  assert.throws(() => createLocalInventory([adapter, adapter]), /duplicate/);
  assert.throws(() => createLocalInventory([{ ...adapter, kind: "codex" }]), /duplicate/);
  const options = { scope: "all", claudeSessionsDir: tmpdir(), codexHome: emptyCodexHome() };
  assert.deepEqual((await createLocalInventory([adapter])(options)).targets.map(row => row.id), [to]);
  const request = { ...options, additionalAdapters: [adapter], to };
  assert.deepEqual((await discoverTargets(request)).targets, []);
  assert.equal((await sendMessage({ ...request, message: "fixture", dryRun: true })).cause, "target_not_found");
  assert.match((await resolveReference({ ...request, re: "turn" })).detail, /no live agent session/);
  const fleet = await fleetInventory({ ...options, additionalAdapters: [{ kind: "example", targets: [{ id: to }] }] });
  assert.deepEqual(fleet.targets, []);
  assert.equal(calls, 1);
});

test("only the trusted installation selects inventory readers for listing and exact lookup", async () => {
  const calls = [];
  class Reader {
    constructor(kind) { this.kind = kind; }
    enumerate() {
      calls.push(this.kind);
      return { complete: true, targets: [{ id: "-Chat:A/B", cwd: "D:/Other" }] };
    }
  }
  const enabledKinds = ["first"];
  const readers = [new Reader("first"), new Reader("second")];
  for (const invalid of [[], null, "first", ["first", "first"], ["unknown"], [12], [undefined]]) {
    assert.throws(() => createLocalInventory(readers, invalid), /enabled.*adapter/i);
  }
  const list = createLocalInventory(readers, enabledKinds);
  enabledKinds.push("second");
  const options = {
    cwd: "D:/Mine", enabledKinds: ["second"], claudeSessionsDir: tmpdir(), codexHome: emptyCodexHome(),
  };
  const scoped = await list(options);
  assert.deepEqual(scoped.inventory, [{ kind: "first", complete: true }]);
  assert.deepEqual(scoped.targets, []);
  assert.deepEqual(await list.resolve({ id: "-Chat:A/B" }, options), {
    ok: true, state: "resolved", target: { adapter: "first", id: "-Chat:A/B" },
  });
  assert.deepEqual(await list.resolve({ adapter: "second", id: "-Chat:A/B" }, options), {
    ok: false, state: "unknown_adapter",
  });
  assert.deepEqual(calls, ["first", "first"]);
});

test("exact lookup checks every applicable reader and refuses partial or colliding IDs", async () => {
  const calls = [];
  const id = "Chat:A/B";
  let secondComplete = false;
  const secondRows = [{ id }];
  const list = createLocalInventory([
    { kind: "first", enumerate() {
      calls.push("first");
      return { complete: true, targets: [{ id, privateField: "omitted" }] };
    } },
    { kind: "second", enumerate() {
      calls.push("second");
      return { complete: secondComplete, targets: secondRows, warnings: ["private reader detail"] };
    } },
  ], ["first", "second"]);
  assert.deepEqual(await list.resolve({ id }, { enabledKinds: ["first"] }), {
    ok: false, state: "incomplete_inventory", adapters: ["second"],
  });
  assert.deepEqual(calls.splice(0), ["first", "second"]);
  assert.deepEqual(await list.resolve({ adapter: "first", id }), {
    ok: true, state: "resolved", target: { adapter: "first", id },
  });
  assert.deepEqual(calls.splice(0), ["first"]);
  secondComplete = true;
  assert.deepEqual(await list.resolve({ id }), { ok: false, state: "ambiguous", adapters: ["first", "second"] });
  secondRows.push({ id });
  assert.deepEqual(await list.resolve({ id, adapter: "second" }), { ok: false, state: "ambiguous", adapters: ["second"] });
  assert.deepEqual(await list.resolve({ id: id.toLowerCase() }), { ok: false, state: "missing" });
});

test("invalid exact selectors enumerate nothing and built-in lookup compares native IDs only", async () => {
  let reads = 0;
  const options = {
    claudeSessionsDir: claudeRegistry([claudeSession()]), codexHome: emptyCodexHome(),
    readFile(file, encoding) { reads++; return fs.readFileSync(file, encoding); },
  };
  const list = createLocalInventory([], ["claude"]);
  for (const selector of [null, [], {}, { id: "" }, { id: "a\nb" }, { id: "x".repeat(257) },
    { id: 1234 }, { id: ["sess-1000"] }, { id: "sess-1000", adapter: 42 },
    { id: "sess-1000", adapter: null }, { id: "sess-1000", host: "other" }]) {
    assert.deepEqual(await list.resolve(selector, options), { ok: false, state: "invalid_selector" });
  }
  assert.equal(reads, 0);
  assert.deepEqual(await list.resolve({ id: "alpha-one" }, options), { ok: false, state: "missing" });
  assert.deepEqual(await list.resolve({ id: "sess-1000" }, options), {
    ok: true, state: "resolved", target: { adapter: "claude", id: "sess-1000" },
  });
  assert.equal(reads, 2);
});

// ── Codex discovery ──
//
// A Codex target is assembled from three places, because no single one carries
// enough. thread-writer-locks says which threads are live; thread_turns says
// how many turns they have taken and what the last one did; only the rollout's
// session_meta record carries cwd and thread_source, which are the two fields
// scope filtering and subagent filtering need.

const TURNS_DDL = `CREATE TABLE IF NOT EXISTS thread_turns (
    thread_id TEXT NOT NULL,
    turn_id TEXT NOT NULL,
    rollout_ordinal INTEGER NOT NULL,
    status TEXT NOT NULL,
    error_json TEXT,
    started_at INTEGER,
    completed_at INTEGER,
    duration_ms INTEGER,
    first_user_item_id TEXT,
    final_agent_item_id TEXT, rollout_byte_offset INTEGER, rollout_end_ordinal INTEGER, rollout_end_byte_offset INTEGER,
    PRIMARY KEY (thread_id, turn_id)
)`;

// Codex stores turn timestamps in unix SECONDS while the Claude registry uses
// milliseconds. NOW_S is the fixed clock expressed the way Codex writes it.
const NOW_S = Math.floor(NOW / 1000);

function codexHome() {
  const dir = tmpdir();
  fs.mkdirSync(path.join(dir, "thread-writer-locks"));
  fs.mkdirSync(path.join(dir, "sessions", "2026", "08", "23"), { recursive: true });
  return dir;
}

function addLock(home, id) {
  holdWriter(path.join(home, "thread-writer-locks", `${id}.lock`));
}

// The rollout's first record. Only the handful of fields discovery reads are
// written here; the real record also carries the full base instructions, which
// is why the reader must not slurp the whole line-one payload blindly.
function addIndexedThread(home, id, meta = {}) {
  if (DatabaseSync) addIndexedSession(DatabaseSync, home, id, meta.cwd ?? "D:\\Work\\Alpha", meta.thread_source ?? "user");
}

function addTurns(home, rows) {
  const db = new DatabaseSync(path.join(home, "thread_history_1.sqlite"));
  db.exec(TURNS_DDL);
  const insert = db.prepare(
    "insert into thread_turns (thread_id, turn_id, rollout_ordinal, status, started_at, completed_at) values (?, ?, ?, ?, ?, ?)",
  );
  for (const r of rows) {
    insert.run(r.threadId, r.turnId, r.ordinal, r.status, r.startedAt ?? null, r.completedAt ?? null);
  }
  db.close();
}

const USER_THREAD = "01a02f2a-5dca-7a23-a7f2-e45b985059f3";
const SUBAGENT_THREAD = "01a02f38-aea9-7fe1-9aa7-e8f246fb1dfa";

// A live user thread that has taken one completed turn, two minutes ago.
function liveUserThread(home, id = USER_THREAD, meta = {}) {
  addLock(home, id);
  addIndexedThread(home, id, meta);
  addTurns(home, [
    { threadId: id, turnId: "turn-1", ordinal: 1, status: "completed", startedAt: NOW_S - 180, completedAt: NOW_S - 120 },
  ]);
}

async function discoverCodex(home, options = {}) {
  return discoverTargets({
    // An existing but empty registry, so these assertions see only the
    // warnings the codex side produced.
    claudeSessionsDir: tmpdir(),
    codexHome: home,
    now: NOW,
    scope: "all",
    ...options,
  });
}

test("discovery reports a live codex user thread", needsStore, async () => {
  const home = codexHome();
  liveUserThread(home);

  const { targets } = await discoverCodex(home);

  const codex = targets.filter((t) => t.kind === "codex");
  assert.equal(codex.length, 1);
  assert.equal(codex[0].id, USER_THREAD);
  assert.equal(codex[0].cwd, "D:\\Work\\Alpha");
  assert.equal(codex[0].turns, 1);
  assert.equal(codex[0].addressable, true);
});

test("codex idleFor converts the store's seconds into milliseconds", needsStore, async () => {
  // thread_turns.completed_at is unix seconds; the Claude registry is
  // milliseconds. Getting this backwards is off by 1000x, which this fixed
  // clock catches.
  const home = codexHome();
  liveUserThread(home);

  const { targets } = await discoverCodex(home);

  assert.equal(targets.find((t) => t.kind === "codex").idleFor, 120_000);
});

test("a codex thread whose latest turn is still running reports busy", needsStore, async () => {
  const home = codexHome();
  addLock(home, USER_THREAD);
  addIndexedThread(home, USER_THREAD);
  addTurns(home, [
    { threadId: USER_THREAD, turnId: "t1", ordinal: 1, status: "completed", startedAt: NOW_S - 600, completedAt: NOW_S - 500 },
    { threadId: USER_THREAD, turnId: "t2", ordinal: 2, status: "inProgress", startedAt: NOW_S - 30 },
  ]);

  const { targets } = await discoverCodex(home);
  const codex = targets.find((t) => t.kind === "codex");

  assert.equal(codex.status, "busy");
  assert.equal(codex.idleFor, null);
});

test("an interrupted codex turn leaves the thread idle, not failed", needsStore, async () => {
  // interrupted is the second most common status in the live store. It means
  // the human stopped the turn, which leaves an ordinary idle thread.
  const home = codexHome();
  addLock(home, USER_THREAD);
  addIndexedThread(home, USER_THREAD);
  addTurns(home, [
    { threadId: USER_THREAD, turnId: "t1", ordinal: 1, status: "interrupted", startedAt: NOW_S - 300, completedAt: NOW_S - 240 },
  ]);

  const { targets } = await discoverCodex(home);
  const codex = targets.find((t) => t.kind === "codex");

  assert.equal(codex.status, "idle");
  assert.equal(codex.addressable, true);
});

test("a codex subagent thread is not offered as a target", needsStore, async () => {
  // Over three days this machine held 132 threads of which 3 were root chats.
  // Without this filter the list is mostly other agents' internals.
  const home = codexHome();
  liveUserThread(home);
  addLock(home, SUBAGENT_THREAD);
  addIndexedThread(home, SUBAGENT_THREAD, {
    thread_source: "subagent",
    session_id: USER_THREAD,
    parent_thread_id: USER_THREAD,
    agent_nickname: "Dirac the 2nd",
  });
  addTurns(home, [
    { threadId: SUBAGENT_THREAD, turnId: "t1", ordinal: 1, status: "completed", startedAt: NOW_S - 60, completedAt: NOW_S - 30 },
  ]);

  const { targets } = await discoverCodex(home);

  assert.deepEqual(targets.filter((t) => t.kind === "codex").map((t) => t.id), [USER_THREAD]);
});

test("a codex thread is keyed by its own id, not the root id its session_id carries", needsStore, async () => {
  // Measured: thread 01a02f2a-5dca carried session_id 01a020bf-943f, the id of
  // the thread it forked from. Keying on session_id collapses distinct threads
  // onto their parent.
  const home = codexHome();
  liveUserThread(home, USER_THREAD, { session_id: "01a020bf-943f-7ee0-a01f-f97875fd23d4" });

  const { targets } = await discoverCodex(home);

  assert.equal(targets.find((t) => t.kind === "codex").id, USER_THREAD);
});

test("a lock file that is not a thread id is ignored", needsStore, async () => {
  // .coordination.lock shares the directory and comes and goes.
  const home = codexHome();
  liveUserThread(home);
  fs.writeFileSync(path.join(home, "thread-writer-locks", ".coordination.lock"), "");

  const { targets, warnings } = await discoverCodex(home);

  assert.deepEqual(targets.filter((t) => t.kind === "codex").map((t) => t.id), [USER_THREAD]);
  assert.deepEqual(warnings, []);
});

test("a codex thread with zero turns is listed as not yet addressable, not as sendable", needsStore, async () => {
  // Spec 3.5: `codex queue` rejects a zero-turn thread with "no rollout found
  // for thread id". Listing it as sendable turns a knowable state into a
  // confusing delivery error.
  const home = codexHome();
  addLock(home, USER_THREAD);
  addIndexedThread(home, USER_THREAD);
  addTurns(home, []);

  const { targets } = await discoverCodex(home);
  const codex = targets.find((t) => t.kind === "codex");

  assert.equal(codex.turns, 0);
  assert.equal(codex.addressable, false);
  assert.match(codex.reason, /turn/i);
});

test("a live lock with no rollout is reported unaddressable rather than dropped", needsStore, async () => {
  const home = codexHome();
  addLock(home, USER_THREAD);
  addTurns(home, []);

  const { targets, warnings } = await discoverCodex(home);
  const codex = targets.find((t) => t.kind === "codex");

  assert.equal(codex.id, USER_THREAD);
  assert.equal(codex.addressable, false);
  assert.equal(codex.cwd, null);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /provenance/i);
});

test("unreadable provider databases leave a visible ID with unknown workspace and provenance", async () => {
  const home = codexHome();
  addLock(home, USER_THREAD);
  addIndexedThread(home, USER_THREAD);
  // The store file is present; what is missing is the runtime's ability to open
  // it, which is the Node 18 case the engines field allows.
  fs.writeFileSync(path.join(home, "thread_history_1.sqlite"), "");

  const { targets, warnings } = await discoverCodex(home, {
    openDb: () => {
      throw new Error("node:sqlite unavailable");
    },
  });
  const codex = targets.find((t) => t.kind === "codex");

  assert.equal(codex.id, USER_THREAD);
  assert.equal(codex.cwd, null);
  assert.equal(codex.turns, null);
  assert.equal(codex.addressable, false);
  assert.ok(warnings.some(w => w.includes("node:sqlite unavailable")));
});

test("a claude registry and a codex store are read in the same pass", needsStore, async () => {
  const home = codexHome();
  liveUserThread(home);

  const { targets } = await discoverTargets({
    claudeSessionsDir: claudeRegistry([claudeSession()]),
    codexHome: home,
    now: NOW,
    scope: "all",
  });

  assert.deepEqual(targets.map((t) => t.kind).sort(), ["claude", "codex"]);
});

// ── Scope ──
//
// Spec 4.2: the default scope is the caller's cwd, and --scope all widens it
// deliberately. Workspace is a default filter, never a boundary, so nothing is
// unreachable — it just is not listed by default.

async function discoverBothWorkspaces(options = {}) {
  const home = codexHome();
  liveUserThread(home, USER_THREAD, { cwd: "D:\\Work\\Beta" });
  return discoverTargets({
    claudeSessionsDir: claudeRegistry([
      claudeSession({ pid: 1000, sessionId: "sess-1000", name: "alpha-one", cwd: "D:\\Work\\Alpha" }),
      claudeSession({ pid: 2000, sessionId: "sess-2000", name: "beta-one", cwd: "D:\\Work\\Beta" }),
    ]),
    codexHome: home,
    now: NOW,
    ...options,
  });
}

test("scope defaults to the caller's own workspace", needsStore, async () => {
  // From a subdirectory, because that is where commands actually get typed. An
  // exact-cwd match would report that the caller's own session does not exist.
  const { targets } = await discoverBothWorkspaces({ cwd: "D:\\Work\\Alpha\\src\\bridges" });

  assert.deepEqual(targets.map((t) => t.name), ["alpha-one"]);
});

test("a session rooted below the caller's workspace is in scope", needsStore, async () => {
  // The other direction: standing at the repo root while a session works in a
  // subfolder of it. A workspace is a tree, not a point.
  const { targets } = await discoverTargets({
    claudeSessionsDir: claudeRegistry([claudeSession({ cwd: "D:\\Work\\Alpha\\packages\\api" })]),
    codexHome: emptyCodexHome(),
    now: NOW,
    cwd: "D:\\Work\\Alpha",
  });

  assert.deepEqual(targets.map((t) => t.name), ["alpha-one"]);
});

test("a sibling workspace sharing a name prefix is not in scope", needsStore, async () => {
  // Prefix matching has to respect path segments: D:\Work\Alpha and
  // D:\Work\AlphaBeta are unrelated directories.
  const { targets } = await discoverTargets({
    claudeSessionsDir: claudeRegistry([claudeSession({ cwd: "D:\\Work\\Alpha" })]),
    codexHome: emptyCodexHome(),
    now: NOW,
    cwd: "D:\\Work\\AlphaBeta",
  });

  assert.deepEqual(targets, []);
});

test("scope all reaches sessions in other workspaces", needsStore, async () => {
  const { targets } = await discoverBothWorkspaces({ cwd: "D:\\Work\\Alpha", scope: "all" });

  assert.deepEqual(targets.map((t) => t.name).sort(), [USER_THREAD, "alpha-one", "beta-one"]);
});

test("scope matches a workspace across both agent kinds", needsStore, async () => {
  const { targets } = await discoverBothWorkspaces({ cwd: "D:\\Work\\Beta" });

  assert.deepEqual(targets.map((t) => t.kind).sort(), ["claude", "codex"]);
});

test("scope matching survives a differently spelled but identical path", needsStore, async () => {
  // The registry records whatever spelling the session was launched with, so a
  // caller in d:/Work/Alpha/ must still match a session in D:\Work\Alpha.
  const { targets } = await discoverBothWorkspaces({ cwd: "d:/Work/Alpha/" });

  assert.deepEqual(targets.map((t) => t.name), ["alpha-one"]);
});

test("a target whose workspace is unknown is withheld from a scoped list, not guessed into it", needsStore, async () => {
  // A locked codex thread with no rollout has no cwd. Assuming it belongs to
  // the caller's workspace would be a guess; --scope all still finds it.
  const home = codexHome();
  addLock(home, USER_THREAD);
  addTurns(home, []);
  const common = { claudeSessionsDir: tmpdir(), codexHome: home, now: NOW, cwd: "D:\\Work\\Alpha" };

  const scoped = await discoverTargets(common);
  const all = await discoverTargets({ ...common, scope: "all" });

  assert.deepEqual(scoped.targets, []);
  assert.deepEqual(all.targets.map((t) => t.id), [USER_THREAD]);
});

// ── list rendering ──

const CLAUDE_TARGET = {
  id: "sess-1000",
  name: "alpha-one",
  kind: "claude",
  status: "idle",
  idleFor: 90_000,
  cwd: "D:\\Work\\Alpha",
  turns: null,
  addressable: true,
  reason: null,
};

test("list renders a target's name, kind, status and idle time", () => {
  const out = formatTargets({ targets: [CLAUDE_TARGET], warnings: [] });

  assert.match(out, /alpha-one/);
  assert.match(out, /claude/);
  assert.match(out, /idle/);
  assert.match(out, /1m 30s/);
});

test("list keeps the largest unit of a long idle time", () => {
  // A session idle since yesterday must not read as though it just went idle.
  // Peers idle for 23h and for more than a day were live on this machine while
  // Unit 1 was being built, and idleFor is the field an orchestrator reads to
  // decide whether a peer is stuck.
  const out = formatTargets({ targets: [{ ...CLAUDE_TARGET, idleFor: 90_000_000 }], warnings: [] });

  assert.match(out, /1d 1h/);
});

test("list renders a sub-minute idle time without inventing larger units", () => {
  const out = formatTargets({ targets: [{ ...CLAUDE_TARGET, idleFor: 12_000 }], warnings: [] });

  assert.match(out, /idle 12s/);
});

test("list marks an unaddressable target and gives the reason", () => {
  // The whole point of listing a not-yet-addressable target is that the caller
  // learns why instead of discovering it as a delivery error.
  const out = formatTargets({
    targets: [{ ...CLAUDE_TARGET, kind: "codex", name: "01a02f2a", turns: 0, addressable: false, reason: "thread has taken 0 turns; not yet addressable" }],
    warnings: [],
  });

  assert.match(out, /not addressable/i);
  assert.match(out, /0 turns/);
});

test("list surfaces warnings rather than presenting a degraded read as complete", () => {
  const out = formatTargets({ targets: [CLAUDE_TARGET], warnings: ["codex turn counts unavailable (node:sqlite unavailable)"] });

  assert.match(out, /node:sqlite unavailable/);
});

test("list says the scope was empty instead of printing nothing", () => {
  const out = formatTargets({ targets: [], warnings: [] });

  assert.match(out, /no .*(target|session)/i);
});

test("unavailable installation inventory explains why the session list is empty", () => {
  const out = formatTargets({ complete: false, inventory: [], targets: [], warnings: ["installation settings invalid"] });
  assert.match(out, /local inventory unavailable/);
  assert.match(out, /installation settings invalid/);
  assert.doesNotMatch(out, /no agent sessions in scope/);
});

// ── CLI argument parsing ──
//
// The CLI face is the hand-debugging path and the escape hatch when the MCP
// server is not loaded in a session (spec 4.1), so its parsing is the part
// worth testing; printing is not.

test("list is the command when none is given", () => {
  assert.equal(parseArgs([]).command, "list");
});

test("scope defaults to the caller's workspace at the command line too", () => {
  assert.equal(parseArgs(["list"]).scope, "cwd");
});

test("--scope all widens the listing", () => {
  assert.equal(parseArgs(["list", "--scope", "all"]).scope, "all");
});

test("--json asks for the machine-readable form", () => {
  assert.equal(parseArgs(["list", "--json"]).json, true);
});

test("--cwd overrides the workspace being scoped to", () => {
  assert.equal(parseArgs(["list", "--cwd", "D:\\Work\\Beta"]).cwd, "D:\\Work\\Beta");
});

test("an unknown flag is refused rather than silently ignored", () => {
  // Silently ignoring --scop=all would return the caller's own workspace and
  // look like an empty machine.
  assert.throws(() => parseArgs(["list", "--scop", "all"]), /unknown/i);
});

test("an unknown command is refused", () => {
  assert.throws(() => parseArgs(["sned", "alpha-one"]), /unknown/i);
});

test("a scope other than cwd or all is refused", () => {
  assert.throws(() => parseArgs(["list", "--scope", "everything"]), /scope/i);
});

test("a flag that needs a value is refused when the value is missing", () => {
  assert.throws(() => parseArgs(["list", "--scope"]), /--scope/);
});

test("send takes the target as a positional argument", () => {
  const args = parseArgs(["send", "01a02f2a-5dca-7a23-a7f2-e45b985059f3", "--message", "hello"]);

  assert.equal(args.command, "send");
  assert.equal(args.to, "01a02f2a-5dca-7a23-a7f2-e45b985059f3");
  assert.equal(args.message, "hello");
});

test("send without a target is refused", () => {
  assert.throws(() => parseArgs(["send", "--message", "hello"]), /target/i);
});

test("send leaves the message unset when none is given, so the caller can pipe one", () => {
  // Shell quoting corrupts multi-line prose, which is why stdin exists as the
  // other way in.
  assert.equal(parseArgs(["send", "some-target"]).message, undefined);
});

test("--dry-run resolves the target without queueing anything", () => {
  assert.equal(parseArgs(["send", "some-target", "--dry-run"]).dryRun, true);
});

test("the delegate is off at the command line unless asked for", () => {
  // The delegate contains a model call. From a Claude session it is also
  // pointless, since SendMessage is right there. It exists on the CLI as the
  // hand-debugging path for the MCP face (spec 4.1).
  assert.equal(parseArgs(["send", "peer", "--message", "hi"]).viaDelegate, false);
});

test("--via-delegate opts in to the claude relay path", () => {
  assert.equal(parseArgs(["send", "peer", "--message", "hi", "--via-delegate"]).viaDelegate, true);
});

test("--from declares a claimed origin for the delegate to stamp", () => {
  assert.equal(parseArgs(["send", "peer", "--message", "hi", "--from", "ai-tools-dd"]).from, "ai-tools-dd");
});

test("list does not accept a positional target", () => {
  assert.throws(() => parseArgs(["list", "some-target"]), /unknown|list/i);
});

// -- Typed-message flags (typed-messages Task 7) --

test("--conversation continues an existing conversation", () => {
  assert.equal(
    parseArgs(["send", "peer", "--message", "hi", "--conversation", "c-1111aaaa@x"]).conversation,
    "c-1111aaaa@x",
  );
});

test("--kind sets the message intent", () => {
  assert.equal(parseArgs(["send", "peer", "--message", "hi", "--kind", "request"]).kind, "request");
});

test("kind defaults to notice", () => {
  // Every existing caller keeps working: a send with none of these flags is a
  // notice and still carries a parseable header.
  assert.equal(parseArgs(["send", "peer", "--message", "hi"]).kind, "notice");
});

test("--in-reply-to names the message being answered", () => {
  assert.equal(parseArgs(["send", "peer", "--message", "hi", "--in-reply-to", "m-6f21a0"]).inReplyTo, "m-6f21a0");
});

test("an unknown kind is refused where the caller can still fix it", () => {
  // Rejected at the boundary rather than stamped into a message. A recipient
  // reading kind "shout" has no way to act on it and no way to ask.
  // Matched against the enum message, not /kind/i: before --kind existed at all
  // this threw `unknown flag "--kind"`, which satisfies a loose pattern and
  // says nothing about validation.
  assert.throws(
    () => parseArgs(["send", "peer", "--message", "hi", "--kind", "shout"]),
    /must be "request", "reply" or "notice"/,
  );
});

test("additional readers retain their late eligibility requirement", async () => {
  const calls = [];
  const inventory = createLocalInventory(["late", "early"].map(kind => ({
    kind, capabilities: { lateEligibilitySample: kind === "late" },
    enumerate() {
      calls.push(kind);
      return { complete: true, targets: kind === "late" ? [{ id: "sample" }] : [] };
    },
  })), ["late", "early"]);
  assert.equal((await inventory.resolve({ id: "sample" }, { requireLateEligibility: true })).state, "target_not_addressable");
  assert.deepEqual(calls, ["early", "late"]);
});

test("doctor with a machine name points to the check that covers other machines", () => {
  assert.throws(() => parseArgs(["doctor", "desk-b"]), /doctor takes no machine name; use relay doctor --all-hosts/);
  assert.throws(() => parseArgs(["doctor", "--host"]), /invalid doctor option/);
});
