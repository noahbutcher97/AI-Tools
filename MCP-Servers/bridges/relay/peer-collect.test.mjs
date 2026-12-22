import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { newRequestId } from "./delivery-protocol.mjs";
import { parseArgs } from "./client.mjs";
import { sendAddressed, sendStatus } from "./addressed-send.mjs";
import { listPeers, loadPeers } from "./ssh-peers.mjs";
import {
  ackOutboundHeld,
  collectAllPeers,
  collectFromPeer,
  heldOutboundStatus,
  holdOutbound,
  listOutboundHeld,
} from "./peer-collect.mjs";

function makeProfile(t) {
  const base = process.platform === "win32" ? os.homedir() : os.tmpdir();
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(base, "relay-collect-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  return dir;
}

test("holdOutbound stores a held message, deduplicates retries, rejects conflicts, and transitions to delivered on ack", async t => {
  const peerProfile = makeProfile(t);
  const requestId = newRequestId();

  const dry = await holdOutbound({ destHost: "desk-a", to: "lead", message: "build green", requestId, dryRun: true }, { profile: peerProfile });
  assert.equal(dry.ok, true);
  assert.equal(dry.state, "eligible");

  const first = await holdOutbound({ destHost: "desk-a", to: "lead", message: "build green", requestId, from: "box-worker" }, { profile: peerProfile });
  assert.equal(first.ok, true);
  assert.equal(first.state, "held");
  assert.equal(first.handle, `peer-held.desk-a.${requestId}`);

  const st1 = await heldOutboundStatus(first.handle, { profile: peerProfile });
  assert.equal(st1.ok, true);
  assert.equal(st1.state, "held");
  assert.equal(st1.delivery, "not_proven");

  // Retry with the same requestId and payload returns the existing held state without duplicating.
  const retry = await holdOutbound({ destHost: "desk-a", to: "lead", message: "build green", requestId, from: "box-worker" }, { profile: peerProfile });
  assert.equal(retry.ok, true);
  assert.equal(retry.state, "held");
  assert.equal(retry.duplicate, true);

  // Same requestId with different payload is rejected as request_conflict.
  const conflict = await holdOutbound({ destHost: "desk-a", to: "lead", message: "different text", requestId, from: "box-worker" }, { profile: peerProfile });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.cause, "request_conflict");

  const listed = await listOutboundHeld("desk-a", { profile: peerProfile });
  assert.equal(listed.ok, true);
  assert.equal(listed.messages.length, 1);
  assert.equal(listed.messages[0].requestId, requestId);
  assert.equal(listed.messages[0].message, "build green");

  const acked = await ackOutboundHeld("desk-a", requestId, listed.messages[0].digest, { profile: peerProfile });
  assert.equal(acked.ok, true);
  assert.equal(acked.state, "delivered");

  const st2 = await heldOutboundStatus(first.handle, { profile: peerProfile });
  assert.equal(st2.ok, true);
  assert.equal(st2.state, "delivered");
  assert.equal(st2.delivery, "delivered");

  const afterList = await listOutboundHeld("desk-a", { profile: peerProfile });
  assert.equal(afterList.messages.length, 0);

  // Retry after delivery reports delivered and never re-queues.
  const retryAfter = await holdOutbound({ destHost: "desk-a", to: "lead", message: "build green", requestId, from: "box-worker" }, { profile: peerProfile });
  assert.equal(retryAfter.ok, true);
  assert.equal(retryAfter.state, "delivered");
  assert.equal(retryAfter.duplicate, true);
});

test("collectFromPeer pulls replies from a peer with no return key and enforces at-most-once delivery across crashes", async t => {
  const peerProfile = makeProfile(t);
  const ownerProfile = makeProfile(t);
  const requestId = newRequestId();

  // Peer holds a reply addressed to desk-a (zero SSH keys to desk-a on peer).
  const held = await holdOutbound({ destHost: "desk-a", to: "owner-agent", message: "ci passed", requestId, from: "peer-box" }, { profile: peerProfile });
  assert.equal(held.state, "held");

  const deliveries = [];
  let dropNextAck = true;
  const callPeer = async (_peer, argv) => {
    if (argv[0] === "collect" && argv[1] === "--serve-for") {
      return listOutboundHeld(argv[2], { profile: peerProfile });
    }
    if (argv[0] === "collect" && argv[1] === "--ack") {
      if (dropNextAck) {
        dropNextAck = false;
        return { ok: false, cause: "timeout" };
      }
      return ackOutboundHeld(argv[4], argv[2], argv[6], { profile: peerProfile });
    }
    throw new Error("unexpected peer argv: " + JSON.stringify(argv));
  };
  const deliver = async opts => {
    deliveries.push(opts);
    return { ok: true, state: "queued" };
  };

  const config = { local: "desk-a", peers: [{ host: "shared-box", ssh: "shared-box", cli: "/opt/relay/cli.mjs", collect: true }] };

  // Pass 1: delivers locally, then simulated SSH drop prevents remote ack.
  const pass1 = await collectAllPeers(config, { callPeer, deliver, profile: ownerProfile });
  assert.equal(pass1.ok, true);
  assert.equal(pass1.delivered, 1);
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0].to, "owner-agent");
  assert.equal(deliveries[0].message, "ci passed");
  // Peer still shows held because ack was dropped.
  assert.equal((await heldOutboundStatus(held.handle, { profile: peerProfile })).state, "held");

  // Pass 2: sees local delivered receipt, finishes remote ack WITHOUT delivering a second time.
  const pass2 = await collectAllPeers(config, { callPeer, deliver, profile: ownerProfile });
  assert.equal(pass2.ok, true);
  assert.equal(pass2.delivered, 0);
  assert.equal(pass2.skipped, 1);
  assert.equal(deliveries.length, 1, "must never deliver twice after a crash before remote ack");
  assert.equal((await heldOutboundStatus(held.handle, { profile: peerProfile })).state, "delivered");
});

for (const [age, minutes] of [["fresh", 0], ["older than the receipt window", 10]]) {
  test(`collectFromPeer submits a message held in the recipient's window only once, ${age}`, async t => {
    const peerProfile = makeProfile(t);
    const ownerProfile = makeProfile(t);
    await holdOutbound({ destHost: "desk-a", to: "owner-agent", message: "ci passed" }, { profile: peerProfile });
    let sends = 0;
    const deliver = async () => { sends++; return { ok: false, cause: "held_by_recipient", held: true, arrival: "pending" }; };
    const callPeer = async (_peer, argv) => argv[1] === "--serve-for" ? listOutboundHeld(argv[2], { profile: peerProfile })
      : ackOutboundHeld(argv[4], argv[2], argv[6], { profile: peerProfile });
    const pass = () => collectAllPeers({ local: "desk-a", peers: [{ host: "shared-box" }] },
      { callPeer, deliver, profile: ownerProfile, now: () => Date.now() + minutes * 60000 });
    const first = await pass();
    assert.deepEqual([first.ok, first.held, first.delivered, first.failed], [false, 1, 0, 0]);
    assert.equal((await pass()).collected, 0);
    assert.equal(sends, 1);
  });
}

test("collectFromPeer keeps unsubmitted deliveries held on the peer for a later pass", async t => {
  const peerProfile = makeProfile(t);
  const ownerProfile = makeProfile(t);
  const held = await holdOutbound({ destHost: "desk-a", to: "busy-agent", message: "ping back" }, { profile: peerProfile });
  assert.equal(held.state, "held");

  const callPeer = async (_peer, argv) => {
    if (argv[1] === "--serve-for") return listOutboundHeld(argv[2], { profile: peerProfile });
    if (argv[1] === "--ack") return ackOutboundHeld(argv[4], argv[2], argv[6], { profile: peerProfile });
    throw new Error("unexpected argv");
  };
  let ready = false;
  const deliver = async () => ready ? { ok: true, state: "queued" } : { ok: false, dispatch: "not_submitted", cause: "unresolved" };
  const config = { local: "desk-a", peers: [{ host: "shared-box", ssh: "shared-box", cli: "/opt/relay/cli.mjs" }] };

  const first = await collectFromPeer(config, config.peers[0], { callPeer, deliver, profile: ownerProfile });
  assert.equal(first.ok, false);
  assert.equal(first.failed, 1);
  assert.equal((await heldOutboundStatus(held.handle, { profile: peerProfile })).state, "held");

  ready = true;
  const second = await collectFromPeer(config, config.peers[0], { callPeer, deliver, profile: ownerProfile });
  assert.equal(second.ok, true);
  assert.equal(second.delivered, 1);
  assert.equal((await heldOutboundStatus(held.handle, { profile: peerProfile })).state, "delivered");
});

test("peers.json collectOnly routes sendAddressed into holdOutbound and sendStatus reads peer-held handles", async t => {
  const peerProfile = makeProfile(t);
  const peersPath = path.join(peerProfile, "peers.json");
  fs.writeFileSync(peersPath, JSON.stringify({ local: "shared-box", peers: [{ host: "desk-a", collectOnly: true }] }));
  const cfg = loadPeers(peersPath);
  assert.equal(cfg.peers[0].collectOnly, true);

  const sent = await sendAddressed(
    { to: "desk-a:lead", message: "hello from shared box" },
    { peers: () => cfg, hold: opts => holdOutbound(opts, { profile: peerProfile }) },
  );
  assert.equal(sent.ok, true);
  assert.equal(sent.state, "held");

  const st = await sendStatus(sent.handle, { heldStatus: h => heldOutboundStatus(h, { profile: peerProfile }) });
  assert.equal(st.ok, true);
  assert.equal(st.state, "held");

  const listed = await listPeers(cfg, { localList: async () => ({ targets: [], warnings: [], unread: [], complete: true }) });
  assert.equal(listed.complete, true);
  assert.equal(listed.hosts[1].status, "collect_only");

  // CLI argument parser handles collect flags cleanly.
  assert.deepEqual(parseArgs(["collect", "--host", "shared-box", "--watch", "--interval", "30", "--json"]), {
    command: "collect",
    host: "shared-box",
    watch: true,
    interval: 30,
    json: true,
    serveFor: undefined,
    ack: undefined,
    ackFor: undefined,
    digest: undefined,
  });
});
