import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { createAntigravityAdapter, pickupHeldMessages } from "./antigravity-adapter.mjs";
import { parseArgs } from "./client.mjs";
import { allInstalledAdapters, installedListingReaders, installedReaders } from "./installed-readers.mjs";
import { resolveCallerIdentity } from "./identity.mjs";
import { createInstalledDelivery } from "./installed-delivery.mjs";
import { createLocalAddresses } from "./local-address.mjs";
import { peerEffect } from "./ssh-peers.mjs";

let DatabaseSync = null;
try {
  ({ DatabaseSync } = await import("node:sqlite"));
} catch {
  DatabaseSync = null;
}

const windows = { skip: process.platform === "win32" && DatabaseSync ? false : "needs Windows and node:sqlite" };
const bridge = fileURLToPath(new URL(".", import.meta.url));
const LIVE = "11111111-1111-4111-8111-111111111111";
const LIVE_APP = "22222222-2222-4222-8222-222222222222";
const DEAD = "33333333-3333-4333-8333-333333333333";

function setupProfile(t, { root = "antigravity-cli", ids = [LIVE], holdIds = [LIVE], rows = [] } = {}) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "relay-agy-adapter-"));
  const gemini = path.join(profile, ".gemini");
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
  const fds = [];
  for (const id of holdIds) fds.push(fs.openSync(path.join(presence, `${id}.lock`), "r"));
  const releaseAll = () => {
    while (fds.length) {
      try { fs.closeSync(fds.pop()); } catch {}
    }
  };
  t.after(() => {
    releaseAll();
    fs.rmSync(profile, { recursive: true, force: true });
  });
  return { profile, gemini, releaseAll };
}

test("send -> peek -> pickup -> status advances from pending to delivered across multiple rounds", windows, async t => {
  const workspace = path.join(os.tmpdir(), "sample-workspace");
  const { profile, gemini } = setupProfile(t, {
    ids: [LIVE],
    holdIds: [LIVE],
    rows: [{ id: LIVE, title: "Sample session", uris: [pathToFileURL(workspace).href] }],
  });
  const installRoot = path.join(profile, "install");
  fs.mkdirSync(installRoot, { recursive: true });
  const adapter = createAntigravityAdapter({ profile, geminiHome: gemini });
  const addresses = createLocalAddresses({
    root: () => installRoot,
    additionalAdapters: [adapter],
    listingReaders: [],
    runningClients: async () => ({ noReader: [], otherAccounts: [], runningReaders: [] }),
  });
  const delivery = createInstalledDelivery({
    resolve: addresses.resolve,
    resolveAlias: addresses.resolveAlias,
    checkProofBinding: addresses.permitsProof,
    adapters: [adapter],
    profile,
    receiptWaitMs: 50,
  });

  // 1. Listing reports delivery route installed.
  const listed = await addresses.list({ scope: "all" });
  const row = listed.targets.find(x => x.kind === "antigravity" && x.id === LIVE);
  assert.ok(row);
  assert.equal(row.addressable, null);
  assert.match(row.reason, /Delivery route installed/);

  // 2. Dry-run reports eligible and creates zero files under held/.
  const dry = await delivery.sendExact({ id: LIVE, adapter: "antigravity" }, { message: "Dry check", dryRun: true });
  assert.equal(dry.ok, true);
  assert.equal(dry.state, "eligible");
  assert.equal(fs.existsSync(path.join(profile, ".cross-agent-relay", "held")), false);

  // 3. First send returns pending + local-proof handle.
  const sent1 = await delivery.sendExact({ id: LIVE, adapter: "antigravity" }, { message: "First notice" });
  assert.equal(sent1.ok, true, JSON.stringify(sent1));
  assert.equal(sent1.state, "queued");
  assert.equal(sent1.arrival, "pending");
  assert.match(sent1.handle, /^local-proof\./);

  // Confirm staging/ is empty after submit (atomic rename into pending/).
  const stagingDir = path.join(profile, ".cross-agent-relay", "held", "antigravity", LIVE, "staging");
  assert.deepEqual(fs.existsSync(stagingDir) ? fs.readdirSync(stagingDir) : [], []);

  // 4. Peek inspects without consuming or advancing proof.
  const peeked = await pickupHeldMessages({ id: LIVE, peek: true, profile });
  assert.equal(peeked.ok, true);
  assert.equal(peeked.messages.length, 1);
  assert.match(peeked.messages[0].text, /First notice/);
  assert.equal((await delivery.status(sent1.handle)).state, "pending");

  // 5. Pickup drains message once and advances status to delivered.
  const picked1 = await pickupHeldMessages({ id: LIVE, profile });
  assert.equal(picked1.ok, true);
  assert.equal(picked1.messages.length, 1);
  assert.match(picked1.messages[0].text, /First notice/);
  assert.equal(picked1.remaining, 0);
  assert.equal((await delivery.status(sent1.handle)).state, "delivered");

  // Second pickup is empty.
  const empty = await pickupHeldMessages({ id: LIVE, profile });
  assert.equal(empty.ok, true);
  assert.equal(empty.messages.length, 0);

  // 6. Second send + pickup after first drain still advances its own receipt cleanly.
  const sent2 = await delivery.sendExact({ id: LIVE, adapter: "antigravity" }, { message: "Second notice" });
  assert.equal(sent2.ok, true);
  assert.equal(sent2.arrival, "pending");
  assert.equal((await delivery.status(sent1.handle)).state, "delivered");
  assert.equal((await delivery.status(sent2.handle)).state, "pending");

  const picked2 = await pickupHeldMessages({ id: LIVE, profile });
  assert.equal(picked2.messages.length, 1);
  assert.match(picked2.messages[0].text, /Second notice/);
  assert.equal((await delivery.status(sent2.handle)).state, "delivered");
  assert.equal((await delivery.status(sent1.handle)).state, "delivered");
});

test("dead lock is refused as unaddressable with zero writes; desktop app root is accepted when live", windows, async t => {
  const { profile, gemini, releaseAll } = setupProfile(t, {
    root: "antigravity",
    ids: [LIVE_APP, DEAD],
    holdIds: [LIVE_APP],
  });
  const adapter = createAntigravityAdapter({ profile, geminiHome: gemini });
  assert.equal(await adapter.ready({ host: null, adapter: "antigravity", id: LIVE_APP }), true);
  assert.equal(await adapter.ready({ host: null, adapter: "antigravity", id: DEAD }), false);
  releaseAll();
  assert.equal(await adapter.ready({ host: null, adapter: "antigravity", id: LIVE_APP }), false);
  assert.equal(fs.existsSync(path.join(profile, ".cross-agent-relay", "held")), false);
});

test("concurrent pickups claim each message at most once", windows, async t => {
  const { profile, gemini } = setupProfile(t, { ids: [LIVE], holdIds: [LIVE] });
  const adapter = createAntigravityAdapter({ profile, geminiHome: gemini });
  for (let i = 0; i < 6; i++) {
    const res = await adapter.submit({ host: null, adapter: "antigravity", id: LIVE }, `msg-${i}`);
    assert.equal(res.ok, true);
  }
  const [a, b] = await Promise.all([
    pickupHeldMessages({ id: LIVE, profile }),
    pickupHeldMessages({ id: LIVE, profile }),
  ]);
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  const all = [...a.messages, ...b.messages].map(m => m.text).sort();
  assert.deepEqual(all, ["msg-0", "msg-1", "msg-2", "msg-3", "msg-4", "msg-5"]);
});

test("invalid IDs, uppercase UUIDs, path traversal, and symlinked held storage are refused", async t => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "relay-agy-safety-"));
  t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
  const adapter = createAntigravityAdapter({ profile, geminiHome: path.join(profile, ".gemini") });
  for (const bad of ["../escape", "AAAAAAAA-1111-4111-8111-111111111111", "--leading-dash", "not-a-uuid", ""]) {
    assert.equal(adapter.validId(bad), false, bad);
    const res = await pickupHeldMessages({ id: bad, profile });
    assert.equal(res.ok, false);
    assert.equal(res.cause, "invalid_target");
  }
  const unsupported = await pickupHeldMessages({ id: LIVE, adapter: "codex", profile });
  assert.equal(unsupported.ok, false);
  assert.equal(unsupported.cause, "unsupported_adapter");

  // Symlink/junction under held/antigravity/<id> is refused.
  const decoy = path.join(profile, "decoy");
  fs.mkdirSync(decoy, { recursive: true });
  const heldParent = path.join(profile, ".cross-agent-relay", "held", "antigravity");
  fs.mkdirSync(heldParent, { recursive: true });
  fs.symlinkSync(decoy, path.join(heldParent, LIVE), process.platform === "win32" ? "junction" : "dir");
  const unsafe = await pickupHeldMessages({ id: LIVE, profile });
  assert.equal(unsafe.ok, false);
  assert.equal(unsafe.cause, "storage_unsafe");
});

test("orphaned files in claimed/ from an interrupted pickup are recovered on next pickup", windows, async t => {
  const { profile, gemini } = setupProfile(t, { ids: [LIVE], holdIds: [LIVE] });
  const adapter = createAntigravityAdapter({ profile, geminiHome: gemini });
  const cursor = adapter.proof.capture({ host: null, adapter: "antigravity", id: LIVE }, { profile });
  assert.equal((await adapter.submit({ host: null, adapter: "antigravity", id: LIVE }, "Recovered notice")).ok, true);
  const base = path.join(profile, ".cross-agent-relay", "held", "antigravity", LIVE);
  const pendingDir = path.join(base, "pending");
  const claimedDir = path.join(base, "claimed");
  const [name] = fs.readdirSync(pendingDir);
  fs.mkdirSync(claimedDir, { recursive: true });
  fs.renameSync(path.join(pendingDir, name), path.join(claimedDir, name));

  const picked = await pickupHeldMessages({ id: LIVE, profile });
  assert.equal(picked.ok, true);
  assert.equal(picked.messages.length, 1);
  assert.equal(picked.messages[0].text, "Recovered notice");
  assert.deepEqual(fs.readdirSync(claimedDir), []);
  assert.equal(adapter.proof.verify(cursor, picked.messages[0].sha256, { profile }), "delivered");
});

test("ANTIGRAVITY_CONVERSATION_ID resolves verified caller identity without accessing ANTIGRAVITY_CSRF_TOKEN", () => {
  const env = new Proxy(
    { ANTIGRAVITY_CONVERSATION_ID: LIVE, ANTIGRAVITY_CSRF_TOKEN: "secret-should-never-be-read" },
    {
      get(target, prop) {
        if (prop === "ANTIGRAVITY_CSRF_TOKEN") throw new Error("ANTIGRAVITY_CSRF_TOKEN must never be accessed");
        return target[prop];
      },
    },
  );
  assert.equal(resolveCallerIdentity({ env }), null);
  const id = resolveCallerIdentity({ env, adapters: allInstalledAdapters });
  assert.deepEqual(id, { id: LIVE, provider: "antigravity", channel: "environment", host: {} });
});

test("listing retains launcher coverage on either platform", () => {
  const listing = [...installedReaders, ...installedListingReaders].find(a => a.kind === "antigravity");
  assert.deepEqual(listing.capabilities.processSignatures.executables, ["agy"]);
});

function cliEnvironment(fields) {
  const env = { ...process.env };
  for (const key of ["CODEX_SESSION_ID", "CODEX_THREAD_ID", "CLAUDE_CODE_SESSION_ID", "ANTIGRAVITY_CONVERSATION_ID", "RELAY_SHARED_GATEWAY"]) {
    delete env[key];
  }
  return { ...env, ...fields };
}

test("CLI pickup refuses a conflicting or mismatched shell identity", () => {
  for (const extra of [{ ANTIGRAVITY_CONVERSATION_ID: LIVE }, {}]) {
    const env = cliEnvironment({ CODEX_THREAD_ID: LIVE, ...extra });
    assert.equal(resolveCallerIdentity({ env, adapters: allInstalledAdapters })?.provider, extra.ANTIGRAVITY_CONVERSATION_ID ? undefined : "codex");
    const result = spawnSync(process.execPath, ["cli.mjs", "pickup", "--peek"], { cwd: bridge, env, encoding: "utf8" });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /pickup needs --id/);
  }
});

test("parseArgs supports pickup and rejects host, unknown flags, or --peek on other commands", () => {
  assert.deepEqual(parseArgs(["pickup", "--id", LIVE, "--peek", "--json"]), {
    command: "pickup", id: LIVE, adapter: undefined, peek: true, json: true,
  });
  assert.deepEqual(parseArgs(["pickup", "--adapter=antigravity"]), {
    command: "pickup", id: undefined, adapter: "antigravity", peek: false, json: false,
  });
  assert.equal(parseArgs(["pickup", "--wait"]).wait, true);
  assert.throws(() => parseArgs(["pickup", "--wait", "--wait"]), /duplicate pickup option/);
  assert.throws(() => parseArgs(["pickup", "--wait", "--peek"]), /--peek or --wait/);
  assert.throws(() => parseArgs(["pickup", "--host", "host-b"]), /unknown pickup option/);
  assert.throws(() => parseArgs(["pickup", "--message", "hi"]), /unknown pickup option/);
  assert.throws(() => parseArgs(["pickup", "--peek", "--peek"]), /duplicate pickup option/);
  assert.throws(() => parseArgs(["send", LIVE, "--message", "hi", "--peek"]), /unknown flag "--peek"/);
  assert.throws(() => parseArgs(["list", "--peek"]), /unknown flag "--peek"/);
});

test("CLI send -> pickup -> ping --status works end-to-end in a disposable profile", windows, t => {
  const { profile } = setupProfile(t, { ids: [LIVE], holdIds: [LIVE] });
  const env = cliEnvironment({ HOME: profile, USERPROFILE: profile, ProgramFiles: profile, ANTIGRAVITY_CONVERSATION_ID: LIVE });
  const cli = (...args) => {
    const r = spawnSync(process.execPath, ["cli.mjs", ...args], { cwd: bridge, env, encoding: "utf8", timeout: 20000 });
    assert.equal(r.status, 0, `cli ${args.join(" ")} failed:\nSTDOUT: ${r.stdout}\nSTDERR: ${r.stderr}`);
    return r;
  };
  const sent = JSON.parse(cli("send", "--id", LIVE, "--adapter", "antigravity", "--message", "Hello from CLI", "--json").stdout);
  assert.equal(sent.ok, true);
  assert.equal(sent.arrival, "pending");
  assert.match(sent.handle, /^local-proof\./);

  const conflict = spawnSync(process.execPath, ["cli.mjs", "pickup"], {
    cwd: bridge, env: { ...env, CODEX_THREAD_ID: LIVE }, encoding: "utf8",
  });
  assert.equal(conflict.status, 2);
  assert.match(conflict.stderr, /pickup needs --id/);

  // Omit --id to test ANTIGRAVITY_CONVERSATION_ID fallback.
  const picked = JSON.parse(cli("pickup", "--json").stdout);
  assert.equal(picked.ok, true);
  assert.equal(picked.messages.length, 1);
  assert.match(picked.messages[0].text, /Hello from CLI/);

  const status = JSON.parse(cli("ping", "--status", sent.handle, "--json").stdout);
  assert.equal(status.ok, true);
  assert.equal(status.state, "delivered");
  assert.equal(status.proofVerified, true);
  assert.match(status.detail, /Pickup proof/);
});

test("SSH peerEffect forwards exact Antigravity send and returns qualified receipt handle", async () => {
  const handle = "local-proof.abc_123-XYZ";
  let seenPayload = null;
  const run = async (_cmd, _args, input) => {
    seenPayload = JSON.parse(input);
    return {
      code: 0, timedOut: false, stderr: `relay receipt ${handle}\n`,
      stdout: JSON.stringify({ ok: true, state: "queued", arrival: "pending", kind: "send", handle, target: { adapter: "antigravity", id: LIVE } }),
    };
  };
  const config = { local: "host-a", peers: [{ host: "host-b", ssh: "host-b-ssh", cli: "C:/relay/cli.mjs" }] };
  const result = await peerEffect(config, "send", { host: "host-b", adapter: "antigravity", id: LIVE }, { message: "Cross-host hello" }, { run });
  assert.equal(result.ok, true);
  assert.equal(result.arrival, "pending");
  assert.equal(result.handle, `host-b:${handle}`);
  assert.deepEqual(seenPayload.argv, ["send", `--id=${LIVE}`, "--adapter=antigravity", "--json"]);
  assert.equal(seenPayload.input, "Cross-host hello");
});
