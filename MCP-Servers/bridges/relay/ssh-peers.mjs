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
        config.peers.every(p => LABEL.test(p.host) && ALIAS.test(p.ssh) && CLI_PATH.test(p.cli) &&
          (p.identity === undefined || KEY_PATH.test(p.identity)) && (p.sync === undefined || typeof p.sync === "boolean"))) {
      return config;
    }
  } catch {}
  throw new Error(`peers.json at ${file} needs {"local", "peers": [{"host", "ssh", "cli", "identity"?, "sync"?}]}`);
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
// here and there can reinterpret it.
function bootstrap(args) {
  const code = `const A=${JSON.stringify(args)};
const fs=require("fs"),path=require("path"),cp=require("child_process");
const vf=path.join(A.dir,"relay-version.txt");
if(A.mode==="install"){let s="";process.stdin.setEncoding("utf8");process.stdin.on("data",d=>s+=d);
process.stdin.on("end",()=>{const p=JSON.parse(s);fs.mkdirSync(A.dir,{recursive:true});
for(const[n,b]of Object.entries(p.files)){if(!/^[A-Za-z0-9._-]+$/.test(n))throw new Error("bad name");fs.writeFileSync(path.join(A.dir,n),Buffer.from(b,"base64"));}
fs.writeFileSync(vf,A.version);process.stdout.write(JSON.stringify({installed:A.version}));});}
else{let v="";try{v=fs.readFileSync(vf,"utf8").trim()}catch{}
if(v!==A.version){process.stdout.write(JSON.stringify({needsSync:true,found:v||null}));}
else{let out;try{out=cp.execFileSync(process.execPath,[path.join(A.dir,"cli.mjs"),"list","--scope","all","--json"],{encoding:"utf8",maxBuffer:4194304});}catch(e){out=e.stdout||"";}process.stdout.write(out);}}`;
  return `node -e "eval(Buffer.from('${Buffer.from(code).toString("base64")}','base64').toString())"`;
}

function runSsh(command, args, input, timeoutMs = 25000) {
  return new Promise((resolve) => {
    // Windows OpenSSH uses overlapped I/O (see requestHost in fleet.mjs).
    const channel = process.platform === "win32" ? "overlapped" : "pipe";
    const child = spawn(command, args, { shell: false, windowsHide: true, env: sshEnvironment(),
      stdio: [input === undefined ? "ignore" : channel, channel, channel] });
    if (input !== undefined) { child.stdin.on("error", () => {}); child.stdin.end(input); }
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr = (stderr + chunk.toString("utf8")).slice(-4096); });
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
  return { host, status: "ready", targets: reply.targets.map(row), warnings, complete: reply.complete === true && checked };
}

const failed = (host, status, stderr = "") => {
  const detail = clean(String(stderr).trim().split("\n").at(-1).trim());
  return { host, status, ...(detail && { detail }), targets: [], warnings: [], complete: false };
};

export async function listPeers(config, { localList, run = runSsh, bundle } = {}) {
  const command = process.platform === "win32"
    ? path.join(process.env.SystemRoot, "System32", "OpenSSH", "ssh.exe") : "ssh";
  const local = async () => {
    try {
      return hostResult(config.local, await localList());
    } catch {
      return failed(config.local, "unavailable");
    }
  };
  if (config.peers.some(peer => peer.sync)) bundle ??= relayBundle();
  const sshArgs = (peer, stdin) => [...(stdin ? [] : ["-n"]), "-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=5",
    ...(peer.identity ? ["-i", peer.identity, "-o", "IdentitiesOnly=yes"] : []), peer.ssh];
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
    if (!peer.sync) return listReply(peer, await run(command, [...sshArgs(peer), `node "${peer.cli}" list --scope all --json`]));
    const args = { dir: path.posix.dirname(peer.cli.replaceAll("\\", "/")), version: bundle.version };
    const first = await run(command, [...sshArgs(peer), bootstrap({ ...args, mode: "list" })]);
    let state;
    try { state = JSON.parse(first.stdout); } catch {}
    if (!state?.needsSync) return listReply(peer, first);
    const install = await run(command, [...sshArgs(peer, true), bootstrap({ ...args, mode: "install" })],
      JSON.stringify({ files: bundle.files }));
    let installed;
    try { installed = JSON.parse(install.stdout); } catch {}
    if (install.code !== 0 || installed?.installed !== bundle.version) return failed(peer.host, "sync_failed", install.stderr);
    const result = listReply(peer, await run(command, [...sshArgs(peer), bootstrap({ ...args, mode: "list" })]));
    return result.status === "ready" ? { ...result, synced: bundle.version } : result;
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
