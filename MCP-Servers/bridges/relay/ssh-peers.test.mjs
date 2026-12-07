import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { formatPeerListing, listPeers, loadPeers, sshEnvironment } from "./ssh-peers.mjs";

const config = {
  local: "desk",
  peers: [{ host: "tower", ssh: "tower-tailnet", cli: "D:/tools/relay/cli.mjs" }],
};

function file(t, value) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-peers-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const target = path.join(dir, "peers.json");
  if (value !== undefined) fs.writeFileSync(target, typeof value === "string" ? value : JSON.stringify(value));
  return target;
}

const local = async () => ({ targets: [{ id: "a", kind: "claude", name: "here", status: "idle", idleFor: null, cwd: "D:\\x" }], warnings: [], complete: true, unread: [] });
const peerReply = (extra = {}) => JSON.stringify({
  targets: [{ id: "b", kind: "codex", name: null, status: "busy", idleFor: null, cwd: "D:\\y" }],
  warnings: [], complete: true, unread: [], ...extra,
});

test("no peers file means this way of listing is not set up", (t) => {
  assert.equal(loadPeers(file(t)), null);
});

test("a peers file that could change the remote command is refused", (t) => {
  for (const bad of [
    "{",
    { local: "desk", peers: [{ host: "tower", ssh: "-oProxyCommand=calc", cli: "D:/cli.mjs" }] },
    { local: "desk", peers: [{ host: "tower", ssh: "tower", cli: "D:/cli.mjs\" & del x" }] },
    { local: "desk", peers: [] },
  ]) assert.throws(() => loadPeers(file(t, bad)), /peers\.json/);
});

test("both machines are listed, the peer through its own relay over ssh", async (t) => {
  const calls = [];
  const result = await listPeers(loadPeers(file(t, config)), {
    localList: local,
    run: async (command, args) => { calls.push(args); return { code: 0, stdout: peerReply() }; },
  });
  assert.deepEqual(result.hosts.map(h => [h.host, h.status, h.targets.map(row => row.id)]),
    [["desk", "ready", ["a"]], ["tower", "ready", ["b"]]]);
  assert.equal(result.complete, true);
  assert.deepEqual(calls[0].slice(-2), ["tower-tailnet", "node \"D:/tools/relay/cli.mjs\" list --scope all --json"]);
  assert.ok(calls[0].includes("BatchMode=yes"));
});

test("an unreachable peer is named and the listing is incomplete", async () => {
  const result = await listPeers(config, { localList: local, run: async () => ({ code: 255, stdout: "", timedOut: false }) });
  assert.equal(result.hosts[1].status, "unreachable");
  assert.equal(result.complete, false);
});

test("a peer whose relay does not check for unread clients cannot be called complete", async () => {
  const old = JSON.stringify({ targets: [], warnings: [], complete: true });
  const result = await listPeers(config, { localList: local, run: async () => ({ code: 0, stdout: old }) });
  assert.equal(result.complete, false);
  assert.match(result.hosts[1].warnings.join("\n"), /older relay/);
  assert.match(formatPeerListing(result), /older relay/);
});

test("terminal control characters from a peer are dropped before printing", async () => {
  const hostile = peerReply({ targets: [{ id: "b", kind: "codex", name: "\u001b[2Jx", status: "idle", idleFor: null, cwd: "D:\\y", title: "ok" }] });
  const result = await listPeers(config, { localList: local, run: async () => ({ code: 0, stdout: hostile }) });
  assert.doesNotMatch(formatPeerListing(result), /\u001b/);
});

test("the printed listing groups sessions under each machine", async () => {
  const result = await listPeers(config, { localList: local, run: async () => ({ code: 0, stdout: peerReply() }) });
  assert.match(formatPeerListing(result), /^desk\n {2}here {2}\[claude\][\s\S]*\ntower\n {2}b {2}\[codex\] {2}busy/);
});

// MCP clients pass a short environment list, and Windows ssh.exe exits 255 without ProgramData.
test("ssh gets ProgramData even when the host client did not pass it on", () => {
  assert.equal(sshEnvironment({ SystemDrive: "C:" }, "win32").ProgramData, "C:\\ProgramData");
  assert.deepEqual(sshEnvironment({ PROGRAMDATA: "E:\\Data" }, "win32"), { PROGRAMDATA: "E:\\Data" });
  assert.deepEqual(sshEnvironment({ HOME: "/home/a" }, "linux"), { HOME: "/home/a" });
});

test("a failed peer says what ssh said", async () => {
  const result = await listPeers(config, {
    localList: local,
    run: async () => ({ code: 255, stdout: "", stderr: "banner\r\nssh: Could not resolve hostname tower\u001b[2J\r\n" }),
  });
  assert.equal(result.hosts[1].detail, "ssh: Could not resolve hostname tower[2J");
  assert.match(formatPeerListing(result), /^tower {2}unreachable: ssh: Could not resolve/m);
});
