import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { encodeProjectDir } from "./claude-reader.mjs";
import { sendMessage } from "./client.mjs";
import { digest } from "./delivery-protocol.mjs";
import { createInstalledDelivery } from "./installed-delivery.mjs";
import { SEND_PENDING, sendAddressed, sendStatus } from "./addressed-send.mjs";
import { createBoundDelivery } from "./bound-delivery.mjs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ID = "00000000-0000-4000-8000-0000000000a1";

// A profile holding one Claude Code session named "notes", its registry row
// and its transcript, as the real local route reads them.
function claudeProfile(t, { transcript = true } = {}) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "relay-send-receipt-"));
  t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
  const sessions = path.join(profile, ".claude", "sessions");
  fs.mkdirSync(sessions, { recursive: true });
  const cwd = path.join(profile, "work");
  fs.writeFileSync(path.join(sessions, "1000.json"), JSON.stringify({ pid: 1000, sessionId: ID, name: "notes", cwd,
    startedAt: 1, status: "idle", messagingSocketPath: "endpoint" }));
  const folder = path.join(profile, ".claude", "projects", encodeProjectDir(cwd));
  const file = path.join(folder, ID + ".jsonl");
  if (transcript) {
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ type: "permission-mode", permissionMode: "bypassPermissions", sessionId: ID }) + "\n");
  }
  return { profile, sessions, file };
}

// The record Claude Code writes when a peer message reaches a session.
const peerRecord = text => JSON.stringify({ type: "user", isMeta: true, isSidechain: false, sessionId: ID,
  message: { role: "user", content: text }, origin: { kind: "peer", verifiedLocal: true, body: text } }) + "\n";

function installed({ profile, sessions }, runDelegate, extra = {}) {
  const calls = [];
  const delivery = createInstalledDelivery({
    profile, receiptWaitMs: 0, ...extra,
    resolve: async () => ({ ok: true, target: { host: null, adapter: "claude", id: ID } }),
    resolveAlias: async () => ({ ok: true, target: { host: null, adapter: "claude", id: ID } }),
    sendLegacy: options => sendMessage({ ...options, claudeSessionsDir: sessions, codexHome: path.join(profile, ".codex"),
      readPermissionClass: async () => "bypass",
      runDelegate: async invocation => { calls.push(invocation); return runDelegate(invocation); } }),
  });
  return { delivery, calls };
}

const send = (delivery, events, extra = {}) => delivery.sendLocal({ to: "notes", message: "Synthetic notice.",
  allowDelegate: true, onHandle: handle => events.push(["receipt", handle]), ...extra });

test("a local Claude send shows its receipt before submission and proves arrival without another wake", async t => {
  const fixture = claudeProfile(t);
  const events = [];
  const { delivery, calls } = installed(fixture, invocation => {
    events.push(["submitted"]);
    fs.appendFileSync(fixture.file, peerRecord(invocation.delivered));
    return { code: 0, stdout: "RELAY-OK", stderr: "" };
  }, { receiptWaitMs: 2000 });
  const result = await send(delivery, events);
  assert.equal(result.ok, true);
  assert.equal(calls.length, 1);
  assert.deepEqual(events.map(([kind]) => kind), ["receipt", "submitted"]);
  assert.equal(result.handle, events[0][1]);
  assert.match(result.handle, /^local-proof\./);
  assert.equal(result.arrival, "delivered");
  assert.match(result.detail, /submitted this to notes\. Arrival proved in the recipient's transcript\.$/);
  // A later check reads the transcript only.
  assert.equal((await delivery.status(result.handle)).state, "delivered");
  assert.equal(calls.length, 1);
});

test("a send whose arrival lands later is pending, and only its own text then proves it", async t => {
  const fixture = claudeProfile(t);
  let delivered;
  const { delivery } = installed(fixture, invocation => {
    delivered = invocation.delivered;
    return { code: 0, stdout: "RELAY-OK", stderr: "" };
  });
  const result = await send(delivery, []);
  assert.equal(result.ok, true);
  assert.equal(result.arrival, "pending");
  assert.match(result.detail, /Arrival not confirmed yet\.$/);
  assert.doesNotMatch(result.detail, /Arrival is not confirmed\. Arrival/);
  fs.appendFileSync(fixture.file, peerRecord(delivered + " edited"));
  assert.equal((await delivery.status(result.handle)).state, "pending");
  fs.appendFileSync(fixture.file, peerRecord(delivered));
  assert.equal((await delivery.status(result.handle)).state, "delivered");
});

test("a receipt that cannot be reserved never stops the send", async t => {
  const fixture = claudeProfile(t, { transcript: false });
  const events = [];
  const { delivery, calls } = installed(fixture, () => ({ code: 0, stdout: "RELAY-OK", stderr: "" }));
  const result = await send(delivery, events);
  assert.equal(result.ok, true);
  assert.equal(calls.length, 1);
  assert.deepEqual(events, []);
  assert.equal(result.handle, undefined);
  assert.equal(result.arrival, undefined);
  assert.match(result.detail, /Arrival is not confirmed\.$/);
});

test("a dry run or a refused recipient reserves no receipt", async t => {
  const fixture = claudeProfile(t);
  const events = [];
  const { delivery, calls } = installed(fixture, () => assert.fail("submitted"));
  const dry = await send(delivery, events, { dryRun: true });
  assert.equal(dry.ok, true);
  assert.equal(dry.handle, undefined);
  const missing = await send(delivery, events, { to: "someone-else" });
  assert.equal(missing.ok, false);
  assert.equal(missing.handle, undefined);
  assert.deepEqual(events, []);
  assert.equal(calls.length, 0);
});

test("a delegate failure after reservation keeps the receipt, since the notice may have arrived", async t => {
  const fixture = claudeProfile(t);
  const events = [];
  const { delivery } = installed(fixture, () => ({ code: 1, stdout: "", stderr: "" }));
  const result = await send(delivery, events);
  assert.equal(result.ok, false);
  assert.equal(events.length, 1);
  assert.equal(result.handle, events[0][1]);
  assert.equal(result.arrival, undefined);
});

test("an installed adapter's send uses that adapter's proof reader for its receipt", async t => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "relay-send-receipt-"));
  t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
  const binding = { host: "host-a", adapter: "sample", id: "Sample:Chat/One" };
  const store = [];
  const adapter = { kind: "sample", validId: id => id === binding.id, ready: () => true,
    submit(_binding, text) { store.push(text); return { ok: true }; },
    proof: {
      validateId: id => id === binding.id,
      capture: target => ({ kind: "sample", id: target.id, offset: store.length }),
      verify: (cursor, expected) => store.slice(cursor.offset).some(text => digest(text) === expected) ? "delivered" : "pending",
    } };
  const events = [];
  const delivery = createInstalledDelivery({ profile, receiptWaitMs: 0, adapters: [adapter], checkProofBinding: () => true,
    resolve: async () => ({ ok: true, target: binding }) });
  const result = await delivery.sendLocal({ to: binding.id, message: "Synthetic notice.", onHandle: h => events.push(h) }, "host-a");
  assert.equal(result.ok, true);
  assert.equal(store.length, 1);
  assert.deepEqual(events, [result.handle]);
  assert.equal(result.arrival, "delivered");
  const status = await delivery.status(result.handle);
  assert.equal(status.state, "delivered");
  assert.deepEqual(status.binding, binding);
  // A reader without capture leaves the send without a receipt, never unsent.
  const blind = createInstalledDelivery({ profile, receiptWaitMs: 0, checkProofBinding: () => true,
    adapters: [{ ...adapter, proof: { validateId: () => true, verify: () => "delivered" } }],
    resolve: async () => ({ ok: true, target: binding }) });
  const unproved = await blind.sendLocal({ to: binding.id, message: "Synthetic notice." }, "host-a");
  assert.equal(unproved.ok, true);
  assert.equal(unproved.handle, undefined);
  assert.equal(store.length, 2);
});

test("every addressed local send route passes the receipt hook to the local sender", async () => {
  const seen = [];
  const local = async options => { seen.push(typeof options.onHandle); return { ok: true }; };
  const onHandle = () => {};
  const peers = () => ({ local: "desk-a", peers: [{ host: "desk-b" }] });
  const directory = () => ({ local: "desk-a", hosts: [{ host: "desk-a" }] });
  await sendAddressed({ to: "notes", message: "m" }, { local, onHandle, peers, directory });
  await sendAddressed({ to: "desk-a:notes", message: "m" }, { local, onHandle, peers, directory });
  await sendAddressed({ to: "desk-a:" + ID, message: "m" }, { local, onHandle, peers: () => null, directory });
  assert.deepEqual(seen, ["function", "function", "function"]);
  let peerOptions;
  await sendAddressed({ to: "desk-b:notes", message: "m" }, { local, onHandle, peers, directory,
    viaPeer: async (_config, action, _target, options) => { peerOptions = { action, options }; return { ok: true }; } });
  assert.equal(peerOptions.action, "send");
  assert.equal(peerOptions.options.onHandle, onHandle);
});

test("an unreadable transcript after submission is reported as not checkable just now, with the receipt kept", async t => {
  const fixture = claudeProfile(t);
  const delivery = createInstalledDelivery({ profile: fixture.profile, receiptWaitMs: 0,
    resolve: async () => ({ ok: true, target: { host: null, adapter: "claude", id: ID } }),
    sendLegacy: async options => {
      await options.onReceipt({ kind: "claude", id: ID, cwd: path.join(fixture.profile, "work") }, "queued text");
      fs.writeFileSync(fixture.file, "[]\n");
      return { ok: true, detail: "queued into " + ID + " as m-1" };
    } });
  const result = await delivery.sendLocal({ to: ID, message: "Synthetic notice." });
  assert.equal(result.arrival, "proof_unavailable");
  assert.match(result.handle, /^local-proof\./);
  assert.equal(result.detail, "queued into " + ID + " as m-1. Arrival could not be checked just now.");
});

test("a send's pending receipt warns about an interrupted command once, without urging a resend", async () => {
  const peers = () => ({ local: "desk-a", peers: [{ host: "desk-b" }] });
  const check = detail => sendStatus("desk-b:local-proof.sealed", { peers,
    viaPeer: async () => ({ ok: false, state: detail.state, handle: "local-proof.sealed", detail: detail.text, ...detail.extra }) });
  const pending = await check({ state: "pending", text: "Transcript proof: pending", extra: { kind: "send" } });
  assert.equal(pending.detail, "Transcript proof: pending. " + SEND_PENDING);
  assert.match(pending.detail, /queued or held message stays pending|held for the recipient's approval, stays pending/);
  assert.doesNotMatch(pending.detail, /send it again/);
  // A peer running this revision has already said it; it is not repeated.
  assert.equal((await check({ state: "pending", text: pending.detail, extra: { kind: "send" } })).detail, pending.detail);
  assert.equal((await check({ state: "delivered", text: "Transcript proof: delivered", extra: { kind: "send" } })).detail,
    "Transcript proof: delivered");
  // A probe's receipt, or a peer that does not say what made it, gets no send advice.
  assert.equal((await check({ state: "pending", text: "Transcript proof: pending" })).detail, "Transcript proof: pending");
  assert.equal((await check({ state: "pending", text: "Transcript proof: pending", extra: { kind: "probe" } })).detail,
    "Transcript proof: pending");
});

test("an exact-ID send to a Claude session names the route that works", async () => {
  const send = createBoundDelivery({ resolve: async () => ({ ok: true, target: { host: null, adapter: "claude", id: ID } }) });
  const result = await send({ id: ID }, { message: "Synthetic notice." });
  assert.equal(result.cause, "unsupported_route");
  assert.equal(result.dispatch, "not_submitted");
  assert.match(result.detail, /Address the session by its name instead: relay send NAME --via-delegate, with HOST:NAME for a session on another machine, or relay_send with to\. A session without a name cannot take relay messages\.$/);
});

test("a local send's pending receipt carries the warning and a probe's does not", t => {
  // The installed default reads its profile when it loads, so this runs in a
  // child whose home is the fixture profile.
  const fixture = claudeProfile(t);
  const target = { kind: "claude", id: ID, cwd: path.join(fixture.profile, "work") };
  const script = `
    import { receiptReserver, sendProvedNotice } from "./local-ping.mjs";
    import { sendStatus } from "./addressed-send.mjs";
    const receipt = receiptReserver();
    await receipt.reserve(${JSON.stringify(target)}, "never sent");
    let probe;
    await sendProvedNotice(${JSON.stringify(ID)}, "Synthetic probe.", { deferProof: true, onHandle: handle => { probe = handle; },
      send: async options => { await options.beforeSubmit(${JSON.stringify(target)}, "never sent either"); return { ok: true, dispatch: "accepted" }; } });
    console.log(JSON.stringify([await sendStatus(receipt.handle, { peers: () => null }), await sendStatus(probe, { peers: () => null })]));`;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], { cwd: path.dirname(fileURLToPath(import.meta.url)),
    env: { ...process.env, HOME: fixture.profile, USERPROFILE: fixture.profile }, encoding: "utf8", timeout: 30000 });
  assert.equal(child.status, 0, child.stderr);
  const [sent, probed] = JSON.parse(child.stdout);
  assert.equal(sent.state, "pending");
  assert.equal(sent.kind, "send");
  assert.equal(sent.detail, "Transcript proof: pending. " + SEND_PENDING);
  assert.equal(probed.state, "pending");
  assert.equal(probed.kind, undefined);
  assert.equal(probed.detail, "Transcript proof: pending");
});

// Claude Code's notice for a message it holds, in the form it writes on 2.1.354:
// the start of the text on one line, without quotes or braces.
const heldNotice = text => JSON.stringify({ type: "system", subtype: "informational", isSidechain: false, isMeta: false, sessionId: ID,
  content: "Held peer message — from uds:endpoint (peer claims name: work-1f); preview: «" +
    text.replace(/["{}]/g, "").replace(/\s+/g, " ").slice(0, 120) + "» …[12 lines, 2204 chars total — expand to review before approving]" +
    " — not delivered to Claude (1 held)." }) + "\n";

for (const [name, sent] of [["as sent", text => text],
  ["with the delimiter lines kept", text => {
    const nonce = /RELAY-([0-9a-f-]{36})-BODY-BEGIN/.exec(text)[1];
    return `RELAY-${nonce}-DELIVER-BEGIN\n${text}\nRELAY-${nonce}-DELIVER-END`;
  }]]) {
  test(`a message the recipient's window holds fails the send at once, ${name}`, async t => {
    const fixture = claudeProfile(t);
    let received;
    const { delivery } = installed(fixture, invocation => {
      received = sent(invocation.delivered);
      fs.appendFileSync(fixture.file, heldNotice(received));
      return { code: 0, stdout: "RELAY-OK", stderr: "" };
    }, { receiptWaitMs: 60000 });
    const result = await send(delivery, []);
    assert.equal(result.ok, false);
    assert.equal(result.cause, "held_by_recipient");
    assert.equal(result.held, true);
    assert.equal(result.arrival, "pending");
    assert.match(result.detail, /^Held, not delivered/);
    const waiting = await delivery.status(result.handle);
    assert.equal(waiting.state, "pending");
    assert.equal(waiting.held, true);
    // A person approves it, so the same receipt now proves arrival.
    fs.appendFileSync(fixture.file, peerRecord(received));
    const arrived = await delivery.status(result.handle);
    assert.equal(arrived.state, "delivered");
    assert.equal(arrived.held, undefined);
  });
}

test("a held message with a long conversation ID is still recognized", async t => {
  const fixture = claudeProfile(t);
  const { delivery } = installed(fixture, invocation => {
    fs.appendFileSync(fixture.file, heldNotice(invocation.delivered));
    return { code: 0, stdout: "RELAY-OK", stderr: "" };
  });
  const result = await send(delivery, [], { conversation: "c-12345678@" + "a".repeat(64) });
  assert.equal(result.cause, "held_by_recipient");
});

test("another message's hold, or text quoting a hold, doesn't mark this one held", async t => {
  const fixture = claudeProfile(t);
  const { delivery } = installed(fixture, invocation => {
    const other = invocation.delivered.replace(/m-[0-9a-f]{8}/, "m-00000000");
    fs.appendFileSync(fixture.file, heldNotice(other));
    const quoted = JSON.parse(heldNotice(invocation.delivered));
    fs.appendFileSync(fixture.file, JSON.stringify({ ...quoted, type: "assistant", message: { role: "assistant", content: quoted.content } }) + "\n");
    fs.appendFileSync(fixture.file, JSON.stringify({ ...quoted, sessionId: "00000000-0000-4000-8000-0000000000b2" }) + "\n");
    return { code: 0, stdout: "RELAY-OK", stderr: "" };
  });
  const result = await send(delivery, []);
  assert.equal(result.ok, true);
  assert.equal(result.arrival, "pending");
  assert.equal(result.held, undefined);
});
