import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import { spawnSync } from "node:child_process";
import path from "node:path";

import { formatPeerListing, listPeers, loadPeers, peerEffect, relayBundle, sshEnvironment } from "./ssh-peers.mjs";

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
    { local: "desk", peers: [{ host: "desk", ssh: "tower", cli: "D:/cli.mjs" }] },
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

test("a peer whose reader settings are broken is marked, one without a provider or with an agent relay cannot see is not", async () => {
  const listed = async extra => (await listPeers(config, { localList: local,
    run: async () => ({ code: 0, stdout: JSON.stringify({ ...JSON.parse(peerReply()), complete: false, ...extra }) }) })).hosts[1];
  assert.equal((await listed({ inventory: [] })).settingsBroken, true);
  assert.equal((await listed({ inventory: [{ kind: "claude", complete: true }, { kind: "codex", complete: false }] })).settingsBroken, undefined);
  assert.equal((await listed({ inventory: [{ kind: "claude", complete: true }], unread: ["Codex"] })).settingsBroken, undefined);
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

const boxConfig = {
  local: "desk",
  peers: [{ host: "box", ssh: "me@192.0.2.9", identity: "C:/keys/to_box", cli: "C:/Users/me/.cross-agent-relay/relay/cli.mjs", sync: true }],
};

test("a peer may name its own key, so ssh needs no config entry for it", async (t) => {
  const config = loadPeers(file(t, boxConfig));
  const calls = [];
  await listPeers(config, { localList: local, run: async (command, args) => { calls.push(args); return { code: 0, stdout: peerReply() }; } });
  const args = calls[0];
  assert.equal(args[args.indexOf("-i") + 1], "C:/keys/to_box");
  assert.ok(args.includes("IdentitiesOnly=yes"));
});

test("a synced peer with the current relay is listed in one call", async () => {
  const calls = [];
  const result = await listPeers(boxConfig, {
    localList: local, bundle: { version: "v1", files: { "cli.mjs": "eA==" } },
    run: async (command, args, input) => { calls.push({ args, input }); return { code: 0, stdout: peerReply() }; },
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].input, undefined);
  assert.equal(result.hosts[1].status, "ready");
  assert.equal(result.hosts[1].synced, undefined);
});

test("a synced peer with an old or missing relay gets a fresh copy and is listed", async () => {
  const calls = [];
  const replies = [JSON.stringify({ needsSync: true, found: null }), JSON.stringify({ installed: "v2" }), peerReply()];
  const result = await listPeers(boxConfig, {
    localList: local, bundle: { version: "v2", files: { "cli.mjs": "eA==" } },
    run: async (command, args, input) => { calls.push({ args, input }); return { code: 0, stdout: replies.shift() }; },
  });
  assert.equal(calls.length, 3);
  assert.deepEqual(JSON.parse(calls[1].input), { files: { "cli.mjs": "eA==" } });
  assert.equal(result.hosts[1].status, "ready");
  assert.equal(result.hosts[1].synced, "v2");
});

test("a copy that does not install is reported instead of listing a stale relay", async () => {
  const replies = [JSON.stringify({ needsSync: true, found: "v1" }), ""];
  const result = await listPeers(boxConfig, {
    localList: local, bundle: { version: "v2", files: {} },
    run: async () => ({ code: replies.length === 1 ? 1 : 0, stdout: replies.shift() ?? "" }),
  });
  assert.equal(result.hosts[1].status, "sync_failed");
  assert.equal(result.complete, false);
});

// Runs the command this side would send, on this machine, against a peer folder made for the test.
function peerFolder(t, version) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-copy-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  if (version) {
    fs.writeFileSync(path.join(dir, "relay-version.txt"), version);
    fs.writeFileSync(path.join(dir, "cli.mjs"), `process.stdout.write(${JSON.stringify(peerReply())})`);
  }
  const config = { local: "desk", peers: [{ host: "box", ssh: "box", cli: `${dir.replaceAll("\\", "/")}/cli.mjs`, sync: true }] };
  const run = async (_command, args, input) => {
    const code = /'([A-Za-z0-9+/=]+)'/.exec(args.at(-1))[1];
    const r = spawnSync(process.execPath, ["-e", Buffer.from(code, "base64").toString()], { input: input ?? "", encoding: "utf8" });
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  const list = readOnly => listPeers(config, { localList: local, run, readOnly, bundle: { version: "v2", files: { "cli.mjs": Buffer.from("new").toString("base64") } } });
  return { dir, list };
}

test("a read-only listing uses an older copy as it is and says so, changing nothing on the peer", async (t) => {
  const { dir, list } = peerFolder(t, "v1");
  const before = fs.readdirSync(dir).map(name => [name, fs.readFileSync(path.join(dir, name), "utf8")]);
  const result = await list(true);
  assert.equal(result.hosts[1].status, "ready");
  assert.deepEqual(result.hosts[1].targets.map(row => row.id), ["b"]);
  assert.match(result.hosts[1].warnings.join(), /out of date/);
  assert.equal(result.hosts[1].outdated, true);
  assert.equal(result.complete, false);
  assert.deepEqual(fs.readdirSync(dir).map(name => [name, fs.readFileSync(path.join(dir, name), "utf8")]), before);
  await list(false);
  assert.equal(fs.readFileSync(path.join(dir, "relay-version.txt"), "utf8"), "v2", "an ordinary listing still updates it");
});

test("a read-only listing names a peer with no relay instead of installing one", async (t) => {
  const { dir, list } = peerFolder(t);
  assert.equal((await list(true)).hosts[1].status, "relay_not_installed");
  assert.deepEqual(fs.readdirSync(dir), []);
});

test("the copied relay is the runtime files only, versioned by their content", () => {
  const first = relayBundle();
  assert.ok(first.files["cli.mjs"] && first.files["antigravity-reader.mjs"] && first.files["private-spool.ps1"]);
  assert.ok(Object.keys(first.files).every(name => !name.endsWith(".test.mjs") && !name.includes("/")));
  assert.equal(relayBundle().version, first.version);
  assert.match(first.version, /^[0-9a-f]{16}$/);
});

test("a peers file with an unsafe key path is refused", (t) => {
  assert.throws(() => loadPeers(file(t, { ...boxConfig, peers: [{ ...boxConfig.peers[0], identity: "C:/k\" -oProxyCommand=x" }] })), /peers\.json/);
});

const sent = JSON.stringify({ ok: true, state: "queued", detail: "queued", target: { adapter: "claude", id: "b" } });

test("a send to a peer runs that peer's own relay with the message on stdin, never on its command line", async () => {
  const calls = [];
  const message = "line one\n\"quoted\" & del x %PATH% `whoami`";
  const result = await peerEffect(config, "send", { host: "tower", id: "b", adapter: "claude" },
    { message, kind: "request", conversation: "c-1", inReplyTo: "m-1", re: "excerpt", origin: "desk-session" },
    { run: async (command, args, input) => { calls.push({ args, input }); return { code: 0, stdout: sent }; } });
  assert.equal(calls.length, 1);
  assert.doesNotMatch(calls[0].args.join(" "), /quoted|del x|whoami|desk-session/);
  const payload = JSON.parse(calls[0].input);
  assert.equal(payload.input, message);
  assert.deepEqual(payload.argv, ["send", "--id=b", "--adapter=claude", "--json", "--kind", "request",
    "--conversation", "c-1", "--in-reply-to", "m-1", "--re", "excerpt", "--from", "desk-session"]);
  assert.equal(result.ok, true);
  assert.equal(result.state, "queued");
  assert.deepEqual(result.target, { host: "tower", adapter: "claude", id: "b" });
});

test("a verified local caller is passed on as a claim, since the peer cannot check it", async () => {
  let payload;
  await peerEffect(config, "send", { host: "tower", id: "b" }, { message: "hi", identity: { id: "me-1" }, origin: "ignored" },
    { run: async (c, a, input) => { payload = JSON.parse(input); return { code: 0, stdout: sent }; } });
  assert.deepEqual(payload.argv.slice(-2), ["--from", "me-1"]);
});

test("a dry run and a ping reach the peer's relay the same way", async () => {
  const seen = [];
  const run = async (c, a, input) => { seen.push(JSON.parse(input).argv); return { code: 0, stdout: JSON.stringify({ ok: true, state: "eligible" }) }; };
  await peerEffect(config, "send", { host: "tower", id: "b" }, { message: "hi", dryRun: true }, { run });
  await peerEffect(config, "ping", { host: "tower", id: "b" }, {}, { run });
  assert.deepEqual(seen, [["send", "--id=b", "--json", "--dry-run"], ["ping", "--id=b", "--json"]]);
});

test("a peer that refuses keeps its own reason, and the exit code does not hide it", async () => {
  const refused = JSON.stringify({ ok: false, cause: "missing", detail: "No exact local match." });
  const result = await peerEffect(config, "send", { host: "tower", id: "zz" }, { message: "hi" },
    { run: async () => ({ code: 1, stdout: refused }) });
  assert.equal(result.ok, false);
  assert.equal(result.cause, "missing");
  assert.equal(result.target.host, "tower");
});

test("a lost connection after sending is reported as unknown, never retried", async () => {
  let calls = 0;
  const result = await peerEffect(config, "send", { host: "tower", id: "b" }, { message: "hi" },
    { run: async () => { calls++; return { code: 255, stdout: "", timedOut: true }; } });
  assert.equal(calls, 1);
  assert.equal(result.ok, false);
  assert.equal(result.state, "unknown");
});

test("a failed connection reports what ssh said and leaves the outcome unknown", async () => {
  const result = await peerEffect(config, "send", { host: "tower", id: "b" }, { message: "hi" },
    { run: async () => ({ code: 255, stdout: "", stderr: "ssh: connect to host tower port 22: Connection timed out" }) });
  assert.equal(result.state, "unknown");
  assert.match(result.detail, /Connection timed out/);
});

test("a synced peer with an old relay is updated before the message is sent once", async () => {
  const calls = [];
  const replies = [JSON.stringify({ needsSync: true }), JSON.stringify({ installed: "v3" }), sent];
  const result = await peerEffect(boxConfig, "send", { host: "box", id: "b" }, { message: "hi" },
    { bundle: { version: "v3", files: {} }, run: async (c, a, input) => { calls.push(input); return { code: 0, stdout: replies.shift() }; } });
  assert.equal(calls.length, 3);
  assert.equal(JSON.parse(calls[0]).input, "hi");
  assert.equal(JSON.parse(calls[2]).input, "hi");
  assert.equal(result.state, "queued");
});

test("a host that is not a peer is left to the other routes", async () => {
  assert.equal(await peerEffect(config, "send", { host: "elsewhere", id: "b" }, { message: "hi" }, { run: async () => assert.fail() }), null);
});

test("a send by session name reaches the peer as its own name send", async () => {
  let payload;
  const result = await peerEffect(config, "send", { host: "tower", to: "Nightly build notes" }, { message: "hi" },
    { run: async (c, a, input) => { payload = JSON.parse(input); return { code: 0, stdout: sent }; } });
  assert.deepEqual(payload.argv, ["send", "Nightly build notes", "--json"]);
  assert.equal(result.target.host, "tower");
});

test("a name that the peer's command line would read as an option is refused here", async () => {
  const result = await peerEffect(config, "send", { host: "tower", to: "--all-hosts" }, { message: "hi" }, { run: async () => assert.fail() });
  assert.equal(result.cause, "invalid_address");
});

test("permission to use the Claude delegate is passed on to the peer, and only when given", async () => {
  const seen = [];
  const run = async (c, a, input) => { seen.push(JSON.parse(input).argv); return { code: 0, stdout: sent }; };
  await peerEffect(config, "send", { host: "tower", to: "here" }, { message: "hi", allowDelegate: true }, { run });
  await peerEffect(config, "ping", { host: "tower", id: "b" }, { allowDelegate: true }, { run });
  await peerEffect(config, "send", { host: "tower", to: "here" }, { message: "hi" }, { run });
  assert.deepEqual(seen, [["send", "here", "--json", "--via-delegate"], ["ping", "--id=b", "--json", "--via-delegate"], ["send", "here", "--json"]]);
});

test("a receipt check runs the peer's own status command and sends no message", async () => {
  let payload;
  const result = await peerEffect(config, "status", { host: "tower" }, { handle: "local-proof.sealed" },
    { run: async (c, a, input) => { payload = JSON.parse(input); return { code: 0, stdout: JSON.stringify({ ok: true, state: "delivered" }) }; } });
  assert.deepEqual(payload, { argv: ["ping", "--status", "local-proof.sealed", "--json"], input: "" });
  assert.equal(result.state, "delivered");
  for (const handle of ["", "-x", "a b", "local-proof.\n"]) {
    const refused = await peerEffect(config, "status", { host: "tower" }, { handle }, { run: async () => assert.fail() });
    assert.equal(refused.cause, "invalid_handle");
  }
});

test("a peer ping whose outcome is lost still returns the peer's receipt", async () => {
  let timeout;
  const result = await peerEffect(config, "ping", { host: "tower", to: "00000000-0000-4000-8000-000000000001" }, { allowDelegate: true },
    { run: async (c, a, input, ms, onStderr) => {
      timeout = ms;
      onStderr("relay receipt local-proof.abc_DEF-1\n");
      return { code: null, timedOut: true, stdout: "", stderr: "relay receipt local-proof.abc_DEF-1\n" };
    } });
  assert.ok(timeout >= 45000);
  assert.equal(result.state, "unknown");
  assert.equal(result.handle, "tower:local-proof.abc_DEF-1");
  assert.match(result.detail, /relay ping --status tower:local-proof\.abc_DEF-1/);
});

test("text a peer returns is stripped of terminal control characters", async () => {
  const result = await peerEffect(config, "ping", { host: "tower", to: "00000000-0000-4000-8000-000000000001" }, {},
    { run: async () => ({ code: 0, stdout: JSON.stringify({ ok: true, state: "delivered", detail: "proof\u001b]0;title\u0007 \u202edone" }) }) });
  assert.equal(result.detail, "proof]0;title done");
  assert.equal(result.state, "delivered");
});

test("every peer result names the peer in its receipt, keeps ok strict and cleans printed text", async () => {
  const reply = { ok: "no", state: "pending", handle: "local-proof.sealed", spooled: "copy\u001b[2J here" };
  const result = await peerEffect(config, "ping", { host: "tower", id: "00000000-0000-4000-8000-000000000001" }, {},
    { run: async () => ({ code: 0, stdout: JSON.stringify(reply) }) });
  assert.equal(result.handle, "tower:local-proof.sealed");
  assert.equal(result.ok, false);
  assert.equal(result.spooled, "copy[2J here");
  const odd = await peerEffect(config, "ping", { host: "tower", id: "00000000-0000-4000-8000-000000000001" }, {},
    { run: async () => ({ code: 0, stdout: JSON.stringify({ ok: true, handle: "local-proof.x\u001b]0;t\u0007" }) }) });
  assert.equal(odd.handle, undefined);
  // A send's arrival is kept only as a known value beside a valid receipt.
  const arrived = async reply => peerEffect(config, "send", { host: "tower", to: "notes" }, { message: "hi" },
    { run: async () => ({ code: 0, stdout: JSON.stringify(reply) }) });
  assert.equal((await arrived({ ok: true, handle: "local-proof.s", arrival: "delivered" })).arrival, "delivered");
  assert.equal((await arrived({ ok: true, handle: "local-proof.s", arrival: "delivered[2J" })).arrival, undefined);
  assert.equal((await arrived({ ok: true, arrival: "pending" })).arrival, undefined);
  const lost = await peerEffect(config, "ping", { host: "tower", id: "00000000-0000-4000-8000-000000000001" }, {},
    { run: async (c, a, input, ms, onStderr) => {
      onStderr("relay receipt local-proof.lost\n");
      return { code: null, timedOut: true, stdout: "", stderr: "relay receipt local-proof.lost\n" };
    } });
  assert.equal(lost.handle, "tower:local-proof.lost");
});

test("a peer status result is cleaned at every depth and keeps only a send's kind", async () => {
  const status = reply => peerEffect(config, "status", { host: "tower" }, { handle: "local-proof.x" },
    { run: async () => ({ code: 0, stdout: JSON.stringify(reply) }) });
  const odd = await status({ ok: true, state: "delivered", handle: "local-proof.x", kind: "send\u009b31m‮",
    checkedAt: "\u001b[2J2026", binding: { host: "desk‮b", id: "a\u009bb" }, target: { adapter: "co\u0007dex" } });
  assert.equal(odd.kind, undefined);
  assert.equal(odd.checkedAt, "[2J2026");
  assert.deepEqual(odd.binding, { host: "deskb", id: "ab" });
  assert.equal(odd.target.adapter, "codex");
  // An adapter that cleans to nothing falls back to the one requested.
  const blank = await peerEffect(config, "ping", { host: "tower", id: "00000000-0000-4000-8000-000000000001", adapter: "codex" }, {},
    { run: async () => ({ code: 0, stdout: JSON.stringify({ ok: true, target: { adapter: "" } }) }) });
  assert.equal(blank.target.adapter, "codex");
  assert.equal(odd.handle, "tower:local-proof.x");
  assert.equal((await status({ ok: false, state: "pending", handle: "local-proof.x", kind: "send" })).kind, "send");
  assert.equal((await status({ ok: false, state: "pending", handle: "local-proof.x", kind: "probe" })).kind, undefined);
});

test("the peer's early receipt reaches this side while its relay is still running", async (t) => {
  // Capture the command peerEffect would run over SSH, then run that generated
  // code locally against a relay that prints its receipt and keeps working.
  // The stall is short because on POSIX killing the bootstrap leaves the relay.
  let command;
  await peerEffect(config, "ping", { host: "tower", to: "00000000-0000-4000-8000-000000000001" }, {},
    { run: async (c, args) => { command = args.at(-1); return { code: 0, stdout: "{}" }; } });
  const code = Buffer.from(command.match(/Buffer\.from\('([A-Za-z0-9+/=]+)','base64'\)/)[1], "base64").toString("utf8");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-bootstrap-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "cli.mjs"),
    'process.stderr.write("relay receipt local-proof.early\\n"); setTimeout(() => {}, 4000);\n');
  const local = code.replace(/^const A=.*?;\n/, `const A=${JSON.stringify({ dir, version: null, mode: "run" })};\n`);
  assert.notEqual(local, code);
  const { spawn } = await import("node:child_process");
  const child = spawn(process.execPath, ["-e", local], { stdio: ["pipe", "pipe", "pipe"] });
  t.after(() => child.kill());
  child.stdin.end(JSON.stringify({ argv: ["ping", "x", "--json"] }));
  const seen = await new Promise((resolve) => {
    let stderr = "";
    const timer = setTimeout(() => resolve(stderr), 3000);
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
      if (stderr.includes("local-proof.early")) { clearTimeout(timer); resolve(stderr); }
    });
  });
  assert.equal(child.exitCode, null, "the relay was still running");
  assert.match(seen, /relay receipt local-proof\.early/);
});

test("a peer probe's receipt is shown as it arrives, once, and only from a whole receipt line", async () => {
  const shown = [];
  const result = await peerEffect(config, "ping", { host: "tower", to: "00000000-0000-4000-8000-000000000001" },
    { onHandle: handle => shown.push(handle) },
    { run: async (c, a, input, ms, onStderr) => {
      for (const text of ["xrelay receipt local-proof.bad\nrelay receipt local-proof.esc\u001b\nrelay rec",
        "eipt local-proof.ab_C-1\r\nrelay receipt local-proof.second\n"]) onStderr(text);
      return { code: null, timedOut: true, stdout: "", stderr: "" };
    } });
  assert.deepEqual(shown, ["tower:local-proof.ab_C-1"]);
  assert.equal(result.state, "unknown");
  // A send's receipt is shown the same way, and a lost send keeps it.
  const sent = [];
  const lost = await peerEffect(config, "send", { host: "tower", to: "notes" }, { message: "hi", onHandle: h => sent.push(h) },
    { run: async (c, a, input, ms, onStderr) => {
      onStderr("xrelay receipt local-proof.bad\nrelay receipt local-proof.SEND\nrelay receipt local-proof.second\n");
      return { code: null, timedOut: true, stdout: "", stderr: "" };
    } });
  assert.deepEqual(sent, ["tower:local-proof.SEND"]);
  assert.equal(lost.handle, "tower:local-proof.SEND");
  assert.match(lost.detail, /relay ping --status tower:local-proof\.SEND/);
  assert.match(lost.detail, /may have sent nothing; a queued or held message also stays pending\. Check the recipient's session for a queued or held message before sending again\.$/);
  // A status check submits nothing, so it shows no receipt.
  await peerEffect(config, "status", { host: "tower" }, { handle: "local-proof.x", onHandle: h => sent.push(h) },
    { run: async (c, a, input, ms, onStderr) => { assert.equal(onStderr, undefined); return { code: 0, stdout: "{}" }; } });
  assert.equal(sent.length, 1);
});

test("a lost peer ping names the same receipt it showed early, even after more output", async () => {
  const shown = [];
  const result = await peerEffect(config, "ping", { host: "tower", to: "00000000-0000-4000-8000-000000000001" },
    { onHandle: handle => shown.push(handle) },
    { run: async (c, a, input, ms, onStderr) => {
      onStderr("xrelay receipt local-proof.BAD\nrelay receipt local-proof.GOOD\n" + "noise\n".repeat(1000));
      return { code: null, timedOut: true, stdout: "", stderr: "noise\n".repeat(700) };
    } });
  assert.deepEqual(shown, ["tower:local-proof.GOOD"]);
  assert.equal(result.handle, "tower:local-proof.GOOD");
  const prefixed = await peerEffect(config, "ping", { host: "tower", to: "00000000-0000-4000-8000-000000000001" }, {},
    { run: async (c, a, input, ms, onStderr) => {
      onStderr("xrelay receipt local-proof.BAD\n");
      return { code: null, timedOut: true, stdout: "", stderr: "xrelay receipt local-proof.BAD\n" };
    } });
  assert.equal(prefixed.handle, undefined);
  // Only the receipt the line rule saw counts, never text left in the window.
  const windowOnly = await peerEffect(config, "ping", { host: "tower", to: "00000000-0000-4000-8000-000000000001" }, {},
    { run: async (c, a, input, ms, onStderr) => {
      onStderr("xxxxrelay receipt local-proof.CUT\nrelay receipt local-proof.TRAIL");
      return { code: null, timedOut: true, stdout: "", stderr: "relay receipt local-proof.CUT\nrelay receipt local-proof.TRAIL" };
    } });
  assert.equal(windowOnly.handle, undefined);
});

test("a peer ping retried after a sync does not join the earlier call's partial line", async () => {
  const shown = [];
  let calls = 0;
  await peerEffect({ ...config, peers: [{ ...config.peers[0], sync: true }] }, "ping",
    { host: "tower", to: "00000000-0000-4000-8000-000000000001" }, { onHandle: handle => shown.push(handle) },
    { bundle: { version: "v1", files: [] }, run: async (c, a, input, ms, onStderr) => {
      calls += 1;
      if (calls === 1) { onStderr("relay receipt local-pr"); return { code: 0, stdout: JSON.stringify({ needsSync: true }) }; }
      if (calls === 2) return { code: 0, stdout: JSON.stringify({ installed: "v1" }) };
      onStderr("oof.JOINED\n");
      return { code: 0, stdout: JSON.stringify({ ok: true, state: "delivered" }) };
    } });
  assert.deepEqual(shown, []);
});
