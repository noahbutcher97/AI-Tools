import assert from "node:assert/strict";
import { test } from "node:test";

import { pingTarget, sendAddressed, sendStatus } from "./addressed-send.mjs";

const peers = () => ({ local: "desk", peers: [{ host: "tower", ssh: "tower", cli: "D:/r/cli.mjs" }] });
const noDirectory = () => { throw new Error("not enrolled"); };

test("host:name addresses a session on an SSH peer, spaces and all", async () => {
  const seen = [];
  const result = await sendAddressed({ to: "tower:Nightly build notes", message: "hi" }, {
    peers, directory: noDirectory, viaPeer: async (config, action, selector) => { seen.push(selector); return { ok: true, state: "queued" }; },
  });
  assert.deepEqual(seen, [{ host: "tower", to: "Nightly build notes" }]);
  assert.equal(result.state, "queued");
});

test("this machine's own name sends locally", async () => {
  const seen = [];
  await sendAddressed({ to: "desk:here", message: "hi" }, {
    peers, directory: noDirectory, local: async (options) => { seen.push(options.to); return { ok: true }; },
    viaPeer: async () => assert.fail(),
  });
  assert.deepEqual(seen, ["here"]);
});

test("a name without a known machine before its colon is an ordinary address", async () => {
  const result = await sendAddressed({ to: "elsewhere:x", message: "hi" }, {
    peers, directory: noDirectory, viaPeer: async () => assert.fail(),
  });
  assert.equal(result.cause, "directory_unavailable");
});

// A Claude Code session on a peer is reached through the peer's own legacy
// ping, which proves arrival in that peer's transcript. Its receipt is only
// readable on the peer, so it comes back qualified with the peer's name.
test("host:id pings a session on an SSH peer through the peer's own relay", async () => {
  const seen = [];
  const result = await pingTarget("tower:00000000-0000-4000-8000-000000000001", {
    peers, directory: noDirectory, allowDelegate: true,
    viaPeer: async (config, action, selector, options) => {
      seen.push({ action, selector, allowDelegate: options.allowDelegate });
      return { ok: false, state: "pending", handle: "local-proof.sealed", detail: "Transcript proof: pending" };
    },
  });
  assert.deepEqual(seen, [{ action: "ping", selector: { host: "tower", to: "00000000-0000-4000-8000-000000000001" }, allowDelegate: true }]);
  assert.equal(result.state, "pending");
  assert.equal(result.handle, "tower:local-proof.sealed");
});

test("a peer-qualified receipt is checked on that peer, without another wake", async () => {
  const seen = [];
  const result = await sendStatus("tower:local-proof.sealed", {
    peers, directory: noDirectory,
    viaPeer: async (config, action, selector, options) => {
      seen.push({ action, selector, handle: options.handle });
      return { ok: true, state: "delivered", handle: "local-proof.sealed", detail: "Transcript proof: delivered" };
    },
  });
  assert.deepEqual(seen, [{ action: "status", selector: { host: "tower" }, handle: "local-proof.sealed" }]);
  assert.equal(result.state, "delivered");
  assert.equal(result.handle, "tower:local-proof.sealed");
});

test("this machine's own name pings locally", async () => {
  const seen = [];
  await pingTarget("desk:00000000-0000-4000-8000-000000000001", {
    peers, directory: noDirectory, local: async (id) => { seen.push(id); return { ok: true }; },
    viaPeer: async () => assert.fail(),
  });
  assert.deepEqual(seen, ["00000000-0000-4000-8000-000000000001"]);
});

test("a peer ping takes only a raw session ID, never a second host or a name", async () => {
  for (const to of ["tower:other:00000000-0000-4000-8000-000000000001", "tower:review-notes"]) {
    const result = await pingTarget(to, { peers, directory: noDirectory, viaPeer: async () => assert.fail() });
    assert.equal(result.cause, "invalid_address");
  }
});

test("the qualified receipt from a lost peer ping is checked on that peer", async () => {
  const result = await pingTarget("tower:00000000-0000-4000-8000-000000000001", {
    peers, directory: noDirectory,
    viaPeer: async () => ({ ok: false, state: "unknown", handle: "local-proof.sealed", detail: "Outcome unknown on tower." }),
  });
  assert.equal(result.handle, "tower:local-proof.sealed");
});

test("a peer ping hands the caller's receipt printer to the peer route", async () => {
  const onHandle = () => {};
  let seen;
  await pingTarget("tower:00000000-0000-4000-8000-000000000001", {
    peers, directory: noDirectory, onHandle,
    viaPeer: async (config, action, selector, options) => { seen = options; return { ok: true, state: "delivered" }; },
  });
  assert.equal(seen.onHandle, onHandle);
});
