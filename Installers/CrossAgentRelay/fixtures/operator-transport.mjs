// Loaded only by the walkthrough child process. The real CLI parses and renders
// each command. Session discovery, submissions and receipt storage are fixtures.
import fs from "node:fs";
import { mock } from "node:test";
import * as fleet from "../../../MCP-Servers/bridges/relay/fleet.mjs";
import * as addressed from "../../../MCP-Servers/bridges/relay/addressed-send.mjs";
import path from "node:path";
import { encodeProjectDir } from "../../../MCP-Servers/bridges/relay/claude-reader.mjs";
import { sendMessage } from "../../../MCP-Servers/bridges/relay/client.mjs";
import { createInstalledDelivery } from "../../../MCP-Servers/bridges/relay/installed-delivery.mjs";
import { localPing } from "../../../MCP-Servers/bridges/relay/local-ping.mjs";

const bridge = new URL("../../../MCP-Servers/bridges/relay/", import.meta.url);
const file = process.env.RELAY_OPERATOR_FIXTURE;
const state = JSON.parse(fs.readFileSync(file, "utf8"));
const directory = { local: "desk-a", hosts: [{ host: "desk-a" }, { host: "desk-b" }] };
const localInventory = () => ({ partial: false, targets: [] });
const refused = () => ({ ok: false, cause: "unresolved", detail: "No matching local session." });
async function query(entry, frame) {
  const reply = { v: frame.v, ok: true, op: frame.op, peer: directory.local, host: entry.host, requestId: frame.requestId };
  if (frame.op === "inventory") return { reply: { ...reply, partial: false, targets: state.targets } };
  if (frame.op === "probe") return { reply };
  if (frame.op === "resolve") {
    const target = state.targets.find(t => t.id === frame.to);
    return { reply: { ...reply, state: target?.addressable ? "eligible" : "unresolved" } };
  }
  if (frame.op === "status") {
    const matching = state.effects.find(e => e.id === frame.requestId);
    const status = !matching ? "missing" : matching.op === "ping" ? "delivered" : "queued";
    if (status === "delivered") state.proved = matching.to;
    fs.writeFileSync(file, JSON.stringify(state));
    return { reply: { ...reply, state: status } };
  }
  if (!["ping", "send"].includes(frame.op)) throw Error("Unsupported fixture operation");
  state.effects.push({ op: frame.op, to: frame.to, id: frame.requestId });
  fs.writeFileSync(file, JSON.stringify(state));
  // Submission was possible before contact was lost. Only a probe has a
  // consumption receipt. A status lookup cannot prove an ordinary queued send.
  return { error: "timeout" };
}
// The Claude scenario uses the real local route, transcript proof and recovery
// storage. Only the delegate's model call is replaced: it records the submission
// and appends the record a Claude Code session writes for a peer message. The
// record lands when the next command starts, as a busy session's arrival can,
// so a send or probe itself reports pending and a receipt check decides.
if (state.pendingProof) {
  fs.appendFileSync(state.pendingProof.file, state.pendingProof.line);
  delete state.pendingProof;
  fs.writeFileSync(file, JSON.stringify(state));
}
function fixtureDelegate(op, message) {
  return async invocation => {
    // The first stdin line is written by the relay and names the recipient.
    // The sender's text comes later and cannot change it.
    const named = invocation.stdin.split("\n")[0].match(/^Deliver a message to the Claude Code session named "(.*)" by calling$/)?.[1];
    const recipient = [0, 1].map(n => JSON.parse(fs.readFileSync(path.join(process.env.HOME, ".claude", "sessions", n + ".json"), "utf8")))
      .find(session => session.name === named);
    state.effects.push({ op, to: recipient?.sessionId ?? "unknown", body: message });
    fs.writeFileSync(file, JSON.stringify(state));
    if (!recipient) return { code: 1, stdout: "", stderr: "" };
    const folder = path.join(process.env.HOME, ".claude", "projects", encodeProjectDir(recipient.cwd));
    const transcript = path.join(folder, recipient.sessionId + ".jsonl");
    const line = JSON.stringify({
      type: "user", isMeta: true, isSidechain: false, sessionId: recipient.sessionId,
      message: { role: "user", content: invocation.delivered },
      origin: { kind: "peer", verifiedLocal: true, body: invocation.delivered },
    }) + "\n";
    state.pendingProof = { file: transcript, line };
    fs.writeFileSync(file, JSON.stringify(state));
    return { code: 0, stdout: "RELAY-OK", stderr: "" };
  };
}
const claudeDelivery = state.scenario === "claude-target" ? createInstalledDelivery({
  sendLegacy: options => sendMessage({ ...options, runDelegate: fixtureDelegate("send", options.message) }),
  pingLegacy: (id, options) => localPing(id, { ...options, runDelegate: fixtureDelegate("ping", null) }),
}) : null;
// The readiness scenario runs the real doctor and peer listing. Only SSH, the
// provider sign-in check and this computer's session list are replaced.
if (state.scenario === "readiness") {
  const peers = await import(new URL("ssh-peers.mjs", bridge));
  const readiness = await import(new URL("readiness.mjs", bridge));
  const localAddress = await import(new URL("local-address.mjs", bridge));
  const listed = { targets: [], inventory: [{ kind: "codex", complete: true }], unread: [], warnings: [], complete: true };
  const config = { local: "desk-a", peers: [{ host: "desk-b", ssh: "desk-b", cli: "C:/relay/cli.mjs" },
    { host: "desk-c", ssh: "desk-c", cli: "C:/relay/cli.mjs", sync: true }] };
  const run = async (_command, args, input) => {
    let stdout = JSON.stringify(listed);
    if (args.includes("desk-c") && input !== undefined) {
      state.updated = true;
      fs.writeFileSync(file, JSON.stringify(state));
      stdout = JSON.stringify({ installed: "practice" });
    } else if (args.includes("desk-c") && !state.updated) {
      const readOnly = Buffer.from(args.at(-1).match(/Buffer\.from\('([^']+)'/)[1], "base64").toString().includes('"readOnly":true');
      stdout = JSON.stringify(readOnly ? { outdated: "older", reply: stdout } : { needsSync: true, found: "older" });
    }
    return { code: 0, timedOut: false, stderr: "", stdout };
  };
  mock.module(new URL("ssh-peers.mjs", bridge), { namedExports: { ...peers, activePeers: () => config,
    listPeers: (_config, options) => peers.listPeers(config, { ...options, run, bundle: { version: "practice", files: {} } }),
    peerEffect: async (_config, op, selector) => {
      state.effects.push({ op, to: selector.host });
      fs.writeFileSync(file, JSON.stringify(state));
      return { ok: false, cause: "unknown", detail: "Outcome unknown." };
    } } });
  mock.module(new URL("local-address.mjs", bridge), { namedExports: { ...localAddress, listInstalledTargets: async () => listed } });
  mock.module(new URL("readiness.mjs", bridge), { namedExports: { ...readiness,
    checkReadiness: options => readiness.checkReadiness({ ...options,
      check: async () => ({ state: "signed_in", expiresAt: null, expiry: "not_exposed" }) }) } });
}
const adapters = { directory: () => directory, query, local: refused };
mock.module(new URL("fleet.mjs", bridge), { namedExports: { ...fleet,
  queryFleet: op => fleet.queryFleet(op, { directory, query, localInventory }) } });
mock.module(new URL("addressed-send.mjs", bridge), { namedExports: {
  sendAddressed: (options, hooks) => addressed.sendAddressed(options, { ...hooks, ...adapters,
    ...(claudeDelivery && { local: claudeDelivery.sendLocal }) }),
  pingTarget: (target, hooks) => addressed.pingTarget(target, { ...hooks, ...adapters,
    ...(claudeDelivery && { local: claudeDelivery.pingLocal }) }),
  sendStatus: handle => handle.startsWith("local-proof.") ? (claudeDelivery ? claudeDelivery.status(handle) : refused())
    : addressed.sendStatus(handle, adapters),
} });

// Let Node report mock setup warnings before the CLI installs its own
// warning handler. Only the CLI's diagnostics belong on the practice screen.
await new Promise(resolve => setImmediate(resolve));
