// Listing across your own machines over the SSH access you already have: ask
// each peer's relay for its local list. This is for machines you alone
// administer. The enrolled directory (fleet.mjs) takes precedence when present.
//
// A peer marked "sync" gets this relay's runtime files copied to the folder of
// its "cli" path whenever its copy differs, so a machine you do not keep a
// checkout on (a shared build box) never runs a stale relay.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { formatTargets } from "./client.mjs";
import { installationRoot } from "./fleet.mjs";

const MAX_REPLY = 4 * 1024 * 1024;
const LABEL = /^[A-Za-z0-9][A-Za-z0-9-]{0,62}$/;
const ALIAS = /^[A-Za-z0-9_][A-Za-z0-9._@-]{0,254}$/;
const CLI_PATH = /^[A-Za-z0-9 _.:\\/-]+\.mjs$/;
const KEY_PATH = /^[A-Za-z0-9 _.:\\/-]+$/;
const RUNTIME = /^[A-Za-z0-9._-]+\.(mjs|ps1|cs|json)$/;

export const peersFile = () => path.join(os.homedir(), ".cross-agent-relay", "peers.json");

export function loadPeers(file = peersFile()) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw new Error(`peers.json unreadable at ${file}`);
  }
  try {
    const config = JSON.parse(text.replace(/^\uFEFF/, ""));
    if (LABEL.test(config.local) && Array.isArray(config.peers) && config.peers.length &&
        config.peers.every(p => LABEL.test(p.host) && p.host !== config.local && (
          p.collectOnly === true || (
            ALIAS.test(p.ssh) && CLI_PATH.test(p.cli) &&
            (p.identity === undefined || KEY_PATH.test(p.identity)) &&
            (p.sync === undefined || typeof p.sync === "boolean") &&
            (p.collect === undefined || typeof p.collect === "boolean")
          )
        ))) {
      return config;
    }
  } catch {}
  throw new Error(`peers.json at ${file} needs {"local", "peers": [{"host", "ssh", "cli", "identity"?, "sync"?}]}, and no peer may use the local name`);
}

// null when this machine is enrolled or has no peers file.
export function activePeers() {
  if (fs.existsSync(path.join(installationRoot(), "machine.json"))) return null;
  return loadPeers();
}

export function sshEnvironment(env = process.env, platform = process.platform) {
  const names = Object.keys(env).map(name => name.toUpperCase());
  if (platform !== "win32" || names.includes("PROGRAMDATA")) return { ...env };
  const drive = Object.entries(env).find(([name]) => name.toUpperCase() === "SYSTEMDRIVE")?.[1] ?? "C:";
  return { ...env, ProgramData: path.win32.join(`${drive}\\`, "ProgramData") };
}

// The files a peer needs to run the relay CLI and its readers, keyed by name,
// with a version that changes whenever any of them does. No npm packages: only
// the MCP server (not copied to use) needs them.
export function relayBundle(dir = path.dirname(fileURLToPath(import.meta.url))) {
  const hash = createHash("sha256");
  const files = {};
  for (const name of fs.readdirSync(dir).filter(n => RUNTIME.test(n) && !n.endsWith(".test.mjs")).sort()) {
    const bytes = fs.readFileSync(path.join(dir, name));
    hash.update(name).update("\0").update(bytes).update("\0");
    files[name] = bytes.toString("base64");
  }
  return { version: hash.digest("hex").slice(0, 16), files };
}

// Runs on the peer under its own node. Shipped as base64 so no shell between
// here and there can reinterpret it. The relay's stderr passes straight through,
// so a receipt it prints early still arrives if the call is cut short.
function bootstrap(args) {
  const code = `const A=${JSON.stringify(args)};
const fs=require("fs"),path=require("path"),cp=require("child_process");
const vf=path.join(A.dir,"relay-version.txt");
if(A.mode==="run"){if(A.version&&(()=>{try{return fs.readFileSync(vf,"utf8").trim()}catch{return ""}})()!==A.version){process.stdout.write(JSON.stringify({needsSync:true}));process.exit(0);}
let s="";process.stdin.setEncoding("utf8");process.stdin.on("data",d=>s+=d);
process.stdin.on("end",()=>{const p=JSON.parse(s);if(!Array.isArray(p.argv)||!p.argv.every(a=>typeof a==="string"))throw new Error("bad argv");
let out;try{out=cp.execFileSync(process.execPath,[path.join(A.dir,"cli.mjs"),...p.argv],{input:p.input,encoding:"utf8",maxBuffer:4194304,stdio:["pipe","pipe","inherit"]});}catch(e){out=e.stdout||"";}process.stdout.write(out);});}
else if(A.mode==="install"){let s="";process.stdin.setEncoding("utf8");process.stdin.on("data",d=>s+=d);
process.stdin.on("end",()=>{const p=JSON.parse(s);fs.mkdirSync(A.dir,{recursive:true});
for(const[n,b]of Object.entries(p.files)){if(!/^[A-Za-z0-9._-]+$/.test(n))throw new Error("bad name");fs.writeFileSync(path.join(A.dir,n),Buffer.from(b,"base64"));}
fs.writeFileSync(vf,A.version);process.stdout.write(JSON.stringify({installed:A.version}));});}
else{let v="";try{v=fs.readFileSync(vf,"utf8").trim()}catch{}
const old=v!==A.version;
if(old&&!(v&&A.readOnly)){process.stdout.write(JSON.stringify({needsSync:true,found:v||null}));}
else{let out;try{out=cp.execFileSync(process.execPath,[path.join(A.dir,"cli.mjs"),"list","--scope","all","--json"],{encoding:"utf8",maxBuffer:4194304});}catch(e){out=e.stdout||"";}
process.stdout.write(old?JSON.stringify({outdated:v,reply:out}):out);}}`;
  return `node -e "eval(Buffer.from('${Buffer.from(code).toString("base64")}','base64').toString())"`;
}

function runSsh(command, args, input, timeoutMs = 25000, onStderr = () => {}) {
  return new Promise((resolve) => {
    // Windows OpenSSH uses overlapped I/O (see requestHost in fleet.mjs).
    const channel = process.platform === "win32" ? "overlapped" : "pipe";
    const child = spawn(command, args, { shell: false, windowsHide: true, env: sshEnvironment(),
      stdio: [input === undefined ? "ignore" : channel, channel, channel] });
    if (input !== undefined) { child.stdin.on("error", () => {}); child.stdin.end(input); }
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      const text = chunk.toString("utf8");
      stderr = (stderr + text).slice(-4096);
      onStderr(text);
    });
    const chunks = [];
    let size = 0;
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, timeoutMs);
    child.stdout.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_REPLY) child.kill();
      else chunks.push(chunk);
    });
    child.on("error", () => {});
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, timedOut, stderr, stdout: Buffer.concat(chunks).toString("utf8") });
    });
  });
}

// A peer's strings end up in a terminal and in an agent's context.
// The line a peer's relay prints for a probe's receipt, exactly.
const receiptLine = line => line.replace(/\r$/, "").match(/^relay receipt (local-proof\.[A-Za-z0-9_-]{1,8192})$/)?.[1];
const clean = value => typeof value === "string" ? value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "").slice(0, 1024) : null;

function row(target) {
  return {
    id: clean(target?.id), kind: clean(target?.kind), name: clean(target?.name), status: clean(target?.status) ?? "unknown",
    idleFor: Number.isFinite(target?.idleFor) ? target.idleFor : null,
    turns: Number.isFinite(target?.turns) ? target.turns : null,
    cwd: clean(target?.cwd), ...(clean(target?.title) && { title: clean(target.title) }),
    addressable: target?.addressable ?? null, reason: clean(target?.reason),
  };
}

function hostResult(host, reply) {
  const warnings = (Array.isArray(reply.warnings) ? reply.warnings : []).map(clean).filter(Boolean);
  const checked = Array.isArray(reply.unread);
  if (!checked && reply.unread !== null) {
    warnings.push("this machine runs an older relay: it does not report agents it cannot list");
  }
  return { host, status: "ready", targets: reply.targets.map(row), warnings, complete: reply.complete === true && checked,
    // Broken reader settings list no reader at all, and then nothing on that machine can be resolved. A machine without
    // one provider, or with an agent that relay cannot see, is only incomplete.
    ...(Array.isArray(reply.inventory) && !reply.inventory.length && { settingsBroken: true }) };
}

const failed = (host, status, stderr = "") => {
  const detail = clean(String(stderr).trim().split("\n").at(-1).trim());
  return { host, status, ...(detail && { detail }), targets: [], warnings: [], complete: false };
};

const sshCommand = () => process.platform === "win32"
  ? path.join(process.env.SystemRoot, "System32", "OpenSSH", "ssh.exe") : "ssh";
const sshArgs = (peer, stdin) => [...(stdin ? [] : ["-n"]), "-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=5",
  ...(peer.identity ? ["-i", peer.identity, "-o", "IdentitiesOnly=yes"] : []), peer.ssh];
const peerDir = peer => path.posix.dirname(peer.cli.replaceAll("\\", "/"));
const parse = text => { try { return JSON.parse(text); } catch { return undefined; } };

// Copies the relay to a synced peer. True once the peer reports this version.
async function install(run, peer, bundle) {
  const reply = await run(sshCommand(), [...sshArgs(peer, true), bootstrap({ dir: peerDir(peer), version: bundle.version, mode: "install" })],
    JSON.stringify({ files: bundle.files }));
  return reply.code === 0 && parse(reply.stdout)?.installed === bundle.version ? null : reply;
}

// Sends or pings a session on a peer through that peer's own relay. Returns
// null for a host that is not a peer. A send is attempted at most once: after
// a lost connection the outcome is unknown and nothing is retried.
export async function peerEffect(config, action, selector, options = {}, { run = runSsh, bundle } = {}) {
  const peer = config.peers.find(item => item.host === selector.host);
  if (!peer) return null;
  if (peer.sync) bundle ??= relayBundle();
  // A transcript receipt from the peer's own ping is readable only there.
  // Checking it runs the peer's status command, which never wakes anyone.
  if (action === "status") {
    const handle = options.handle;
    if (typeof handle !== "string" || !(
      /^local-proof\.[A-Za-z0-9_-]{1,8192}$/.test(handle) ||
      /^peer-held\.[A-Za-z0-9][A-Za-z0-9-]{0,62}\.[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(handle)
    )) {
      return { ok: false, cause: "invalid_handle", target: { host: peer.host }, detail: "Not a receipt from that machine." };
    }
    selector = { host: peer.host };
  }
  const { id, adapter, to } = selector;
  if (to !== undefined && (typeof to !== "string" || !to || to.startsWith("-") || to.includes("/") || clean(to) !== to)) {
    return { ok: false, cause: "invalid_address", dispatch: "not_submitted", target: { host: peer.host, to },
      detail: "Use the session's name or ID as relay list shows it." };
  }
  const argv = action === "status" ? ["ping", "--status", options.handle, "--json"]
    : to !== undefined ? [action, to, "--json"]
    : [action, `--id=${id}`, ...(adapter === undefined ? [] : [`--adapter=${adapter}`]), "--json"];
  // Claude sessions take relay messages only through a short-lived Claude
  // delegate on their own machine; pass on the caller's permission to start it.
  if (options.allowDelegate && action !== "status") argv.push("--via-delegate");
  if (action === "send") {
    if (options.dryRun) argv.push("--dry-run");
    if (options.kind && options.kind !== "notice") argv.push("--kind", options.kind);
    if (options.conversation) argv.push("--conversation", options.conversation);
    if (options.inReplyTo) argv.push("--in-reply-to", options.inReplyTo);
    if (options.re) argv.push("--re", options.re);
    const from = options.identity?.id ?? options.origin;
    if (from) argv.push("--from", from);
  }
  const payload = JSON.stringify({ argv, input: action === "send" ? options.message : "" });
  const target = to !== undefined ? { host: peer.host, to } : { host: peer.host, adapter, id };
  // A peer's Claude delegate may take up to 35 s, then its proof poll 2 s; allow
  // for SSH and relay startup on top. Other effects keep the listing deadline.
  const timeoutMs = action === "send" || action === "ping" ? 60000 : undefined;
  // A probe's or send's receipt is shown as soon as the peer prints it, as a
  // local one is, so an operator who interrupts the call can still check it.
  // Only a whole line that is exactly a receipt counts, and only the first one;
  // the same receipt, and no other, is the handle if the outcome is then lost.
  let partial = "", seen = null;
  const early = action === "ping" || action === "send" ? (text) => {
    const lines = (partial + text).split("\n");
    partial = lines.pop().slice(-8300);
    for (const line of lines) {
      const receipt = receiptLine(line);
      if (receipt && !seen) {
        seen = receipt;
        if (typeof options.onHandle === "function") options.onHandle(`${peer.host}:${receipt}`);
      }
    }
  } : undefined;
  const call = () => {
    partial = "";
    return run(sshCommand(), [...sshArgs(peer, true),
      bootstrap({ dir: peerDir(peer), version: peer.sync ? bundle.version : null, mode: "run" })], payload, timeoutMs, early);
  };
  let reply = await call();
  if (parse(reply.stdout)?.needsSync) {
    const failure = await install(run, peer, bundle);
    if (failure) {
      return { ok: false, state: "sync_failed", cause: "sync_failed", target, dispatch: "not_submitted",
        detail: `Could not update the relay on ${peer.host}; nothing was sent. ${clean(String(failure.stderr ?? "").trim().split("\n").at(-1)) ?? ""}`.trim() };
    }
    reply = await call();
  }
  const result = parse(reply.stdout);
  if (!result || typeof result !== "object" || reply.timedOut) {
    // The peer prints its transcript receipt before it submits a probe or a
    // send. When the outcome is lost, that receipt checks it without another wake.
    const receipt = (action === "ping" || action === "send") && seen;
    // A send cut off here may never have been submitted, and then its receipt
    // stays pending, so the operator is not told it is safe to wait forever.
    if (receipt) return { ok: false, state: "unknown", cause: "unknown", target, handle: `${peer.host}:${receipt}`,
      detail: `Outcome unknown on ${peer.host}. Check without another wake: relay ping --status ${peer.host}:${receipt}` +
        (action === "send" ? ". The command was cut off, so it may have sent nothing; a queued or held message also stays pending." +
          " Check the recipient's session for a queued or held message before sending again." : "") };
    const said = clean(String(reply.stderr ?? "").trim().split("\n").at(-1).trim());
    return { ok: false, state: "unknown", cause: "unknown", target,
      detail: `Outcome unknown on ${peer.host}${said ? ` (${said})` : ""}. Check with relay list --all-hosts before sending again.` };
  }
  // A peer's strings reach this terminal, as its listing rows do. Its own
  // transcript receipt is readable only there, so it carries the peer's name
  // on every route; any other handle is dropped rather than misdirected.
  // Every string the peer returned is cleaned, at any depth, not only the
  // fields this side reads; a receipt's kind is kept only when it is "send".
  const scrub = value => typeof value === "string" ? clean(value)
    : Array.isArray(value) ? value.map(scrub)
    : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, item]) => [clean(key), scrub(item)]))
    : value;
  // The handle and arrival are validated exactly as the peer sent them.
  const { handle: _handle, arrival: _arrival, kind: _kind, ...rest } = scrub(result);
  const { handle: peerHandle, arrival } = result;
  const text = result.kind === "send" ? { kind: "send" } : {};
  const handle = typeof peerHandle === "string" && /^local-proof\.[A-Za-z0-9_-]{1,8192}$/.test(peerHandle)
    ? { handle: `${peer.host}:${peerHandle}` } : {};
  const proved = ["delivered", "pending", "proof_unavailable"].includes(arrival) && handle.handle ? { arrival } : {};
  return { ...rest, ...text, ...handle, ...proved, ok: result.ok === true,
    target: to !== undefined ? target : { ...target, adapter: clean(result.target?.adapter) || adapter } };
}

export async function peerCollectCall(peer, argv, { run = runSsh, bundle } = {}) {
  if (!peer || peer.collectOnly) return { ok: false, cause: "collect_only" };
  if (peer.sync) bundle ??= relayBundle();
  const payload = JSON.stringify({ argv, input: "" });
  const call = () => run(sshCommand(), [...sshArgs(peer, true),
    bootstrap({ dir: peerDir(peer), version: peer.sync ? bundle.version : null, mode: "run" })], payload, 25000);
  let reply = await call();
  if (parse(reply.stdout)?.needsSync) {
    const failure = await install(run, peer, bundle);
    if (failure) {
      return { ok: false, cause: "sync_failed", detail: clean(String(failure.stderr ?? "").trim().split("\n").at(-1)) ?? "" };
    }
    reply = await call();
  }
  const result = parse(reply.stdout);
  if (!result || typeof result !== "object" || reply.timedOut) {
    const said = clean(String(reply.stderr ?? "").trim().split("\n").at(-1).trim());
    return { ok: false, cause: reply.timedOut ? "timeout" : "peer_unavailable", ...(said && { detail: said }) };
  }
  return result;
}

// readOnly never copies the relay: a synced peer with an older copy is listed through that copy and marked, and one
// with no copy is named. For callers that promise to change nothing, such as the MCP tools.
export async function listPeers(config, { localList, run = runSsh, bundle, onCollect, readOnly = false } = {}) {
  const command = sshCommand();
  const local = async () => {
    try {
      return hostResult(config.local, await localList());
    } catch {
      return failed(config.local, "unavailable");
    }
  };
  if (config.peers.some(peer => peer.sync && !peer.collectOnly)) bundle ??= relayBundle();
  const listReply = (peer, reply) => {
    if (reply.timedOut) return failed(peer.host, "timeout");
    if (reply.code !== 0) return failed(peer.host, reply.code === 255 ? "unreachable" : "relay_failed", reply.stderr);
    try {
      const parsed = JSON.parse(reply.stdout);
      if (!Array.isArray(parsed.targets)) throw new Error();
      return hostResult(peer.host, parsed);
    } catch {
      return failed(peer.host, "invalid_response");
    }
  };
  const remote = async (peer) => {
    if (peer.collectOnly) {
      return { host: peer.host, status: "collect_only", targets: [], warnings: ["replies to this host are held locally for collection"], complete: true };
    }
    let out;
    if (!peer.sync) out = listReply(peer, await run(command, [...sshArgs(peer), `node "${peer.cli}" list --scope all --json`]));
    else {
      const args = { dir: peerDir(peer), version: bundle.version, ...(readOnly && { readOnly }) };
      const first = await run(command, [...sshArgs(peer), bootstrap({ ...args, mode: "list" })]);
      let state;
      try { state = JSON.parse(first.stdout); } catch {}
      if (typeof state?.outdated === "string") {
        out = listReply(peer, { ...first, stdout: String(state.reply ?? "") });
        out.warnings.push("this machine's relay copy is out of date; relay list --all-hosts in a terminal updates it");
        out.complete = false;
        out.outdated = true;
      } else if (state?.needsSync && readOnly) {
        out = failed(peer.host, "relay_not_installed", "run relay list --all-hosts in a terminal to copy the relay there");
      } else if (!state?.needsSync) out = listReply(peer, first);
      else {
        const failure = await install(run, peer, bundle);
        if (failure) out = failed(peer.host, "sync_failed", failure.stderr);
        else {
          const result = listReply(peer, await run(command, [...sshArgs(peer), bootstrap({ ...args, mode: "list" })]));
          out = result.status === "ready" ? { ...result, synced: bundle.version } : result;
        }
      }
    }
    if (peer.collect && typeof onCollect === "function" && out.status === "ready") {
      try { await onCollect(peer); } catch {}
    }
    return out;
  };
  const hosts = await Promise.all([local(), ...config.peers.map(remote)]);
  return { hosts, complete: hosts.every(host => host.complete) };
}

export function formatPeerListing({ hosts }) {
  return hosts.map((host) => {
    if (host.status !== "ready") return `${host.host}  ${host.status}${host.detail ? `: ${host.detail}` : ""}`;
    const body = formatTargets({ targets: host.targets, warnings: host.warnings });
    return `${host.host}\n${body.split("\n").map(line => `  ${line}`).join("\n")}`;
  }).join("\n");
}
