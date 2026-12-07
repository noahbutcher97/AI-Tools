import assert from "node:assert/strict";
import { test } from "node:test";

import { sendAddressed } from "./addressed-send.mjs";

const peers = () => ({ local: "desk", peers: [{ host: "tower", ssh: "tower", cli: "D:/r/cli.mjs" }] });
const noDirectory = () => { throw new Error("not enrolled"); };

test("host:name addresses a session on an SSH peer, spaces and all", async () => {
  const seen = [];
  const result = await sendAddressed({ to: "tower:OnSight Steam upload tool", message: "hi" }, {
    peers, directory: noDirectory, viaPeer: async (config, action, selector) => { seen.push(selector); return { ok: true, state: "queued" }; },
  });
  assert.deepEqual(seen, [{ host: "tower", to: "OnSight Steam upload tool" }]);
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
