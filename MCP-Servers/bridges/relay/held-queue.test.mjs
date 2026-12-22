import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createAntigravityAdapter } from "./antigravity-adapter.mjs";
import { digest } from "./delivery-protocol.mjs";
import { ackByIds, createHeldQueue, pickupHeldMessages } from "./held-queue.mjs";
import { createInstalledDelivery } from "./installed-delivery.mjs";
import { registerPullTools } from "./mcp-pull.mjs";
import { normalizeCapabilities } from "./relay-leaf.mjs";

const id = "Case:One/../../Two";
const day = 86400000;

function fixture(t, verified = false) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "held-"));
  t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
  const descriptor = {
    kind: "sample", validId: value => Boolean(value),
    capabilities: { identify: verified, pull: true, unverifiedMcpPull: !verified },
    ...(verified && { identify: env => ({ id: env.SAMPLE_ID }) }),
  };
  // Whole seconds: a file time set from fractional ones can round down by less
  // than a millisecond, which moves an exact age limit.
  const time = Math.floor(Date.now() / 1000) * 1000;
  const adapter = { ...descriptor, ...createHeldQueue(descriptor, { profile, now: () => time }) };
  const root = path.join(profile, ".cross-agent-relay", "held", "queues", adapter.kind);
  const dir = path.join(root, digest(id));
  const options = { adapter, id, profile };
  return { ...options, options, time, root, dir, log: path.join(dir, ".acks.jsonl"),
    peek: () => pickupHeldMessages({ ...options, peek: true }),
    ack: ids => ackByIds({ ...options, ids }) };
}

function seed(dir, text = "notice", folder = "pending", v = 1) {
  const messageId = randomUUID();
  const file = path.join(dir, folder, "123-" + messageId + ".json");
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify({ v, id: messageId, text, sha256: digest(text) }) + "\n", { mode: 0o600 });
  return messageId;
}

test("pickup cannot consume a first submission published after observing an absent mailbox", async t => {
  const f = fixture(t);
  assert.equal((await f.ack([randomUUID()])).cause, "unknown_message");
  assert.equal(fs.existsSync(f.dir), false);
  const exists = fs.existsSync;
  let published;
  t.mock.method(fs, "existsSync", file => {
    const present = exists(file);
    if (file === f.dir && !present) published = seed(f.dir);
    return present;
  });
  const result = await pickupHeldMessages(f.options);
  assert.deepEqual(result, { ok: true, id, adapter: f.adapter.kind, peek: false, messages: [], remaining: 0 });
  assert.ok(published);
  assert.deepEqual((await f.peek()).messages.map(m => m.id), [published]);
  assert.equal(exists(f.log), false);
});

test("writer setup preserves token creation errors and retries transient lock cleanup failures", async t => {
  const f = fixture(t);
  fs.mkdirSync(f.root, { recursive: true, mode: 0o700 });
  const submit = () => f.adapter.submit({ id }, "notice");
  const failure = new Error("token creation failed");
  const open = t.mock.method(fs, "openSync", () => { throw failure; });
  await assert.rejects(submit(), error => error === failure);
  open.mock.restore();
  assert.deepEqual(fs.readdirSync(f.root), []);

  const lock = path.join(f.root, ".writer");
  fs.mkdirSync(lock);
  // Some platforms allow a rename over an empty directory.
  const rename = fs.renameSync;
  t.mock.method(fs, "renameSync", (from, to) => {
    if (to === lock && fs.existsSync(lock)) throw Object.assign(new Error("locked"), { code: "EEXIST" });
    return rename(from, to);
  });
  const remove = fs.rmdirSync;
  const codes = ["EACCES", "EBUSY"];
  t.mock.method(fs, "rmdirSync", dir => {
    if (dir === lock && codes.length) throw Object.assign(new Error("busy"), { code: codes.shift() });
    return remove(dir);
  });
  assert.equal((await submit()).ok, true);
  assert.deepEqual(codes, []);
  assert.equal(fs.existsSync(lock), false);
});

test("legacy pickup keeps UUID directories and sibling logs, other IDs are hashed literally", async t => {
  const f = fixture(t);
  const legacy = createAntigravityAdapter({ profile: f.profile });
  const uuid = randomUUID();
  const parent = path.join(f.profile, ".cross-agent-relay", "held", "antigravity");
  for (const [adapter, key, dir, log] of [
    [legacy, uuid, path.join(parent, uuid), path.join(parent, uuid + ".acks.jsonl")],
    [f.adapter, id, f.dir, f.log],
  ]) {
    const options = { adapter, id: key, profile: f.profile };
    const binding = { adapter: adapter.kind, id: key };
    const cursor = adapter.proof.capture(binding);
    assert.equal((await adapter.submit(binding, "hello")).ok, true);
    seed(dir, "invalid", "pending", 2);
    const read = () => pickupHeldMessages({ ...options, peek: true });
    const first = await read();
    assert.deepEqual(await read(), first);
    assert.deepEqual(first.messages.map(m => m.text), ["hello"]);
    assert.equal(fs.readdirSync(path.join(dir, "pending")).length, 2);
    assert.equal(fs.existsSync(log), false);
    assert.equal(adapter.proof.verify(cursor, digest("hello")), "pending");
    assert.deepEqual((await pickupHeldMessages(options)).messages, first.messages);
    assert.deepEqual(fs.readdirSync(path.join(dir, "pending")), []);
    assert.equal(JSON.parse(fs.readFileSync(log)).conversationId, key);
    assert.equal(adapter.proof.verify(cursor, digest("hello")), "delivered");
  }
});

test("ack validates before claiming, leaves failed appends recoverable and commits one batch across retries", async t => {
  const f = fixture(t);
  const ids = [seed(f.dir), seed(f.dir, "other", "claimed")];
  const left = seed(f.dir, "keep");
  assert.equal((await f.ack(Array(257).fill(ids[0]))).cause, "invalid_ack_batch");
  assert.equal((await f.ack([...ids, randomUUID()])).cause, "unknown_message");
  const claimed = () => fs.readdirSync(path.join(f.dir, "claimed"));
  assert.equal(claimed().length, 1);
  const write = fs.writeFileSync;
  let attempts = 0;
  t.mock.method(fs, "writeFileSync", (fd, data, ...args) => {
    if (typeof fd === "number" && String(data).includes("pickedUpAt")) {
      attempts++;
      if (attempts === 1) throw new Error("interrupted");
    }
    return write(fd, data, ...args);
  });
  assert.equal((await f.ack(ids)).cause, "storage_unavailable");
  assert.equal(claimed().length, 2);
  const results = await Promise.all([f.ack(ids), f.ack(ids)]);
  assert.deepEqual(results.map(r => r.acknowledged), [ids, ids]);
  assert.equal(attempts, 2);
  assert.equal(claimed().length, 0);
  assert.deepEqual((await f.peek()).messages.map(m => m.id), [left]);
  const rows = fs.readFileSync(f.log, "utf8").trim().split("\n").map(JSON.parse);
  assert.deepEqual(rows.map(r => r.messageId).sort(), ids.sort());
});

test("ack retries recognize only complete recent records in the same mailbox", async t => {
  const f = fixture(t);
  fs.mkdirSync(f.dir, { recursive: true, mode: 0o700 });
  const messageId = randomUUID();
  const row = JSON.stringify({ v: 1, conversationId: id, messageId }) + "\n";
  for (const [data, accepted] of [
    [row + "{}\n".repeat(4095), true],
    [row + "{}\n".repeat(4096), false],
    [row.padEnd(512 * 1024 - 1) + "\n", true],
    [row.padEnd(512 * 1024) + "\n", false],
    [row.replace(id, "other"), false],
    [row.trimEnd(), false],
  ]) {
    fs.writeFileSync(f.log, data);
    assert.equal((await f.ack(Array(256).fill(messageId))).ok, accepted);
    assert.equal(fs.readFileSync(f.log, "utf8"), data);
  }
});

test("proof bounds the entire delta even when a matching line appears first", t => {
  const f = fixture(t);
  const proof = f.adapter.proof;
  const cursor = proof.capture({ id });
  fs.mkdirSync(f.dir, { recursive: true });
  const expected = digest("text");
  const row = JSON.stringify({ v: 1, conversationId: id, sha256: expected }) + "\n";
  for (const [data, state] of [
    ["{}\n".repeat(4095) + row, "delivered"],
    [row + "{}\n".repeat(4096), "proof_unavailable"],
    [row.padEnd(2 * 1024 * 1024 - 1) + "\n", "delivered"],
    [row.padEnd(2 * 1024 * 1024) + "\n", "proof_unavailable"],
    [row.trimEnd(), "pending"], [row + "invalid\n", "proof_unavailable"],
  ]) {
    fs.writeFileSync(f.log, data);
    assert.equal(proof.verify(cursor, expected), state);
  }
  fs.writeFileSync(f.log, row);
  const next = proof.capture({ id });
  fs.writeFileSync(f.log, "{}\n" + row);
  assert.equal(proof.verify(next, expected), "proof_unavailable");
});

test("self-declared admission evicts only past seven days before checking the adapter limit", async t => {
  const f = fixture(t);
  const oldest = path.join(f.root, digest("old"));
  for (let n = 0; n < 64; n++) {
    const dir = n ? path.join(f.root, digest(String(n))) : oldest;
    seed(dir);
  }
  const age = ms => fs.utimesSync(oldest, new Date(f.time - ms), new Date(f.time - ms));
  age(7 * day);
  assert.equal((await f.adapter.submit({ id }, "blocked")).cause, "mailbox_limit");
  age(7 * day + 1);
  assert.equal((await f.adapter.submit({ id }, "accepted")).ok, true);
  assert.equal(fs.existsSync(oldest), false);
  assert.equal(fs.readdirSync(f.root).length, 64);
});

test("self-declared admission counts pending and claimed records and their encoded bytes", async t => {
  const f = fixture(t);
  for (let n = 0; n < 63; n++) seed(f.dir, "item", n ? "pending" : "claimed");
  const submit = () => f.adapter.submit({ id }, "item");
  const results = await Promise.all([submit(), submit()]);
  assert.equal(results.filter(r => r.ok).length, 1);
  assert.equal(results.find(r => !r.ok).cause, "mailbox_full");
  const g = fixture(t);
  for (let n = 0; n < 8; n++) seed(g.dir, "é".repeat(65500), n ? "pending" : "claimed");
  assert.equal((await g.adapter.submit({ id }, "item")).cause, "mailbox_full");
});

async function connect(t, f, env = {}) {
  const server = new McpServer({ name: "test", version: "1" });
  const disabled = { kind: "disabled", capabilities: { pull: false }, identify: e => ({ id: e.OTHER_ID }) };
  registerPullTools(server, { adapters: [f.adapter, disabled], env, root: () => f.profile, profile: f.profile });
  const client = new Client({ name: "reader", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  t.after(() => client.close());
  const { tools } = await client.listTools();
  assert.equal(tools.find(tool => tool.name === "relay_inbox").annotations.readOnlyHint, true);
  assert.equal(tools.find(tool => tool.name === "relay_ack").annotations.destructiveHint, true);
  return async (args = {}) => {
    const name = args.ids ? "relay_ack" : "relay_inbox";
    const result = await client.callTool({ name, arguments: args });
    const value = JSON.parse(result.content[0].text);
    assert.equal(Boolean(result.isError), !value.ok);
    return value;
  };
}

test("MCP requires matching verified identity for both read and acknowledgement", async t => {
  const f = fixture(t, true);
  const env = {};
  const call = await connect(t, f, env);
  const ids = [seed(f.dir)];
  for (const args of [{}, { ids }]) {
    assert.equal((await call({ ...args, adapter: "disabled", id })).cause, "pull_not_supported");
    assert.equal((await call({ ...args, adapter: "sample", id })).cause, "identity_required");
    env.SAMPLE_ID = id;
    assert.equal((await call({ ...args, id: "other" })).cause, "identity_required");
    env.OTHER_ID = id;
    assert.equal((await call({ ...args, adapter: "sample", id })).cause, "identity_required");
    delete env.OTHER_ID;
    delete env.SAMPLE_ID;
  }
  env.SAMPLE_ID = id;
  const inbox = await call();
  assert.equal(inbox.proofVerified, true);
  assert.deepEqual(inbox.messages.map(m => m.id), ids);
  assert.equal((await call({ ids })).proofVerified, true);
  assert.deepEqual((await call()).messages, []);
});

test("self-declared MCP pickup rechecks explicit enablement and labels sender receipts", async t => {
  const f = fixture(t);
  const call = await connect(t, f);
  const selector = { adapter: f.adapter.kind, id };
  const config = enabled => fs.writeFileSync(path.join(f.profile, "inventory-adapters.json"), JSON.stringify({ enabled }));
  assert.equal(normalizeCapabilities(f.adapter).remoteBoundEffect, false);
  assert.equal((await call(selector)).cause, "pull_not_supported");
  config(["sample", "unknown"]);
  assert.equal((await call(selector)).cause, "pull_not_supported");
  config(["sample"]);
  assert.equal((await call({ adapter: "sample" })).cause, "identity_required");
  const delivery = createInstalledDelivery({
    resolve: async () => ({ ok: true, target: { ...selector, host: null } }),
    adapters: [f.adapter], profile: f.profile, checkProofBinding: () => true, receiptWaitMs: 0,
  });
  const sent = await delivery.sendExact(selector, { message: "sample notice" });
  assert.equal(sent.arrival, "pending", JSON.stringify(sent));
  const inbox = await call(selector);
  assert.equal(inbox.proofVerified, false);
  assert.match(inbox.messages[0].text, /sample notice/);
  const args = { ...selector, ids: inbox.messages.map(m => m.id) };
  config(["disabled"]);
  assert.equal((await call(args)).cause, "pull_not_supported");
  assert.equal((await delivery.status(sent.handle)).state, "pending");
  config(["sample"]);
  const ack = await call(args);
  const status = await delivery.status(sent.handle);
  assert.equal(status.state, "delivered");
  for (const result of [ack, await call(args), status]) {
    assert.equal(result.proofVerified, false);
    assert.equal(result.detail, "Pickup receipt proof (self-declared MCP caller): delivered");
  }
  assert.deepEqual((await call(selector)).messages, []);
});
