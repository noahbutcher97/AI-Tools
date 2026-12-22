// Held outbound messages for peers that cannot connect back (SSH-peer mode),
// and pull-based collection from peers over SSH. Uses an owner-private store
// under ~/.cross-agent-relay/held/ backed by receipts.mjs so retries with the
// same request ID never store or deliver a message twice.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { preparePrivateFile, writeNewPrivateFile } from "./private-file.mjs";
import { digest, matches, newRequestId, UUID } from "./delivery-protocol.mjs";
import { initializeReceipts, openReceipts } from "./receipts.mjs";

const HOST_LABEL = /^[A-Za-z0-9][A-Za-z0-9-]{0,62}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const MAX_MESSAGE_BYTES = 128 * 1024;
const MAX_COLLECT_ITEMS = 64;
const MAX_COLLECT_BYTES = 512 * 1024;
const PENDING_FILE = /^[0-9]+-[0-9a-f-]{36}\.json$/;
const HELD_HANDLE = /^peer-held\.([A-Za-z0-9][A-Za-z0-9-]{0,62})\.([0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/;

function resolveProfile(profile) {
  return typeof profile === "function" ? profile() : (profile || os.homedir());
}

function heldBase(profile) {
  return path.join(profile, ".cross-agent-relay", "held");
}

function userReceiptsPath(profile) {
  return path.join(heldBase(profile), "receipts.sqlite");
}

function outboundHostDir(profile, destHost) {
  return path.join(heldBase(profile), "outbound", destHost);
}

function safeExistingDirs(root, segments) {
  let current = root;
  for (const seg of segments) {
    current = path.join(current, seg);
    let st;
    try {
      st = fs.lstatSync(current);
    } catch (err) {
      if (err.code === "ENOENT") return true;
      return false;
    }
    if (!st.isDirectory() || st.isSymbolicLink()) return false;
    try {
      if (path.relative(current, fs.realpathSync.native(current)) !== "") return false;
    } catch {
      return false;
    }
  }
  return true;
}

async function ensurePrivateDir(dir) {
  const sentinel = path.join(dir, `.init-${newRequestId()}`);
  await preparePrivateFile(sentinel);
  try { fs.unlinkSync(sentinel); } catch {}
}

async function openUserReceipts(profile, { create = false } = {}) {
  const file = userReceiptsPath(profile);
  if (!safeExistingDirs(profile, [".cross-agent-relay", "held"])) {
    throw new Error("unsafe held directory");
  }
  const exists = fs.existsSync(file);
  if (!exists) {
    if (!create) return null;
    await ensurePrivateDir(heldBase(profile));
    try {
      await initializeReceipts(file);
    } catch (err) {
      if (err?.code !== "EEXIST") throw err;
    }
  }
  return openReceipts(file);
}

export function isPeerHeldHandle(handle) {
  return typeof handle === "string" && HELD_HANDLE.test(handle);
}

export function parsePeerHeldHandle(handle) {
  if (typeof handle !== "string") return null;
  const m = HELD_HANDLE.exec(handle);
  if (!m) return null;
  return { destHost: m[1], requestId: m[2] };
}

export function formatPeerHeldHandle(destHost, requestId) {
  return `peer-held.${destHost}.${requestId}`;
}

export function outboundPayloadDigest({ destHost, to, message, kind = "notice", from = null, conversation = null, inReplyTo = null, re = null }) {
  return digest(JSON.stringify(["peer-held-v1", destHost, to, message, kind, from ?? null, conversation ?? null, inReplyTo ?? null, re ?? null]));
}

export async function holdOutbound(options, { profile = () => os.homedir(), now = Date.now } = {}) {
  const { destHost, to, message, kind = "notice", from = null, conversation = null, inReplyTo = null, re = null, dryRun = false } = options ?? {};
  if (typeof destHost !== "string" || !HOST_LABEL.test(destHost)) {
    return { ok: false, cause: "invalid_host", detail: "Destination host label is invalid." };
  }
  if (typeof to !== "string" || !to.trim() || to.length > 256 || /[\r\n\0]/.test(to)) {
    return { ok: false, cause: "invalid_address", detail: "Recipient address is invalid." };
  }
  if (!dryRun && (typeof message !== "string" || !message.length || Buffer.byteLength(message, "utf8") > MAX_MESSAGE_BYTES)) {
    return { ok: false, cause: "invalid_message", detail: "Message must be non-empty and at most 128 KiB." };
  }
  const requestId = options.requestId ?? newRequestId();
  if (!matches(UUID, requestId) || requestId[14] !== "7") {
    return { ok: false, cause: "invalid_request_id", detail: "request_id must be a UUIDv7." };
  }
  const p = resolveProfile(profile);
  if (!safeExistingDirs(p, [".cross-agent-relay", "held", "outbound", destHost, "pending"]) ||
      !safeExistingDirs(p, [".cross-agent-relay", "held", "outbound", destHost, "staging"])) {
    return { ok: false, cause: "store_unavailable", detail: "Held outbound directory is not safe." };
  }
  if (dryRun) {
    return {
      ok: true,
      to: `${destHost}:${to}`,
      state: "eligible",
      detail: `Target ${destHost}:${to} will be held locally for collection by ${destHost}.`,
    };
  }
  const hash = outboundPayloadDigest({ destHost, to, message, kind, from, conversation, inReplyTo, re });
  const handle = formatPeerHeldHandle(destHost, requestId);
  const store = await openUserReceipts(p, { create: true });
  try {
    const reserved = store.reserve(destHost, requestId, hash, now(), to);
    if (reserved === "request_conflict" || reserved === "request_expired" || reserved === "receipts_full" || reserved === "unavailable") {
      return { ok: false, cause: reserved, handle, detail: reserved.replaceAll("_", " ") };
    }
    if (reserved === "held" || reserved === "delivered") {
      return {
        ok: true,
        to: `${destHost}:${to}`,
        state: reserved,
        handle,
        requestId,
        duplicate: true,
        detail: `Receipt already ${reserved}. Receipt ${handle}`,
      };
    }
    if (reserved !== "reserved") {
      return { ok: false, cause: "unknown", handle, detail: `Unexpected receipt state: ${reserved}` };
    }
    const base = outboundHostDir(p, destHost);
    const pendingDir = path.join(base, "pending");
    const stagingDir = path.join(base, "staging");
    await ensurePrivateDir(stagingDir);
    await ensurePrivateDir(pendingDir);
    const stamp = String(now()).padStart(15, "0");
    const stagingFile = path.join(stagingDir, `${stamp}-${requestId}.tmp`);
    const pendingFile = path.join(pendingDir, `${stamp}-${requestId}.json`);
    const payload = JSON.stringify({
      v: 1,
      requestId,
      digest: hash,
      destHost,
      to,
      message,
      kind,
      from,
      conversation,
      inReplyTo,
      re,
      createdAt: now(),
    });
    await writeNewPrivateFile(stagingFile, payload);
    fs.renameSync(stagingFile, pendingFile);
    store.finish(destHost, requestId, hash, "held");
    return {
      ok: true,
      to: `${destHost}:${to}`,
      state: "held",
      handle,
      requestId,
      detail: `Message held for collection by ${destHost}. Receipt ${handle}`,
    };
  } finally {
    store.close();
  }
}

export async function heldOutboundStatus(handle, { profile = () => os.homedir() } = {}) {
  const parsed = parsePeerHeldHandle(handle);
  if (!parsed) return { ok: false, cause: "invalid_handle", detail: "Not a peer-held receipt." };
  const p = resolveProfile(profile);
  const store = await openUserReceipts(p, { create: false });
  if (!store) {
    return { ok: false, state: "missing", handle, detail: "Receipt: missing" };
  }
  try {
    const state = store.status(parsed.destHost, parsed.requestId);
    return {
      ok: state === "held" || state === "delivered",
      handle,
      state,
      delivery: state === "delivered" ? "delivered" : "not_proven",
      detail: `Receipt: ${state}`,
    };
  } finally {
    store.close();
  }
}

function readSinglePending(filePath, maxBytes) {
  const { O_RDONLY, O_NOFOLLOW = 0 } = fs.constants;
  const fd = fs.openSync(filePath, O_RDONLY | O_NOFOLLOW);
  try {
    const st = fs.fstatSync(fd, { bigint: true });
    if (!st.isFile() || st.nlink !== 1n) return { skip: "unsafe" };
    const size = Number(st.size);
    if (size > maxBytes) return { skip: "oversize" };
    const buf = Buffer.alloc(size);
    let read = 0;
    while (read < size) {
      const n = fs.readSync(fd, buf, read, size - read, read);
      if (n <= 0) break;
      read += n;
    }
    return { ok: true, size, raw: buf.subarray(0, read).toString("utf8") };
  } finally {
    fs.closeSync(fd);
  }
}

export async function listOutboundHeld(destHost, { profile = () => os.homedir(), maxItems = MAX_COLLECT_ITEMS, maxBytes = MAX_COLLECT_BYTES } = {}) {
  if (typeof destHost !== "string" || !HOST_LABEL.test(destHost)) {
    return { ok: false, cause: "invalid_host", messages: [] };
  }
  const p = resolveProfile(profile);
  if (!safeExistingDirs(p, [".cross-agent-relay", "held", "outbound", destHost, "pending"])) {
    return { ok: false, cause: "store_unavailable", messages: [] };
  }
  const pendingDir = path.join(outboundHostDir(p, destHost), "pending");
  let entries;
  try {
    entries = fs.readdirSync(pendingDir).filter(name => PENDING_FILE.test(name)).sort();
  } catch (err) {
    if (err.code === "ENOENT") return { ok: true, destHost, messages: [] };
    return { ok: false, cause: "store_unavailable", messages: [] };
  }
  const messages = [];
  let bytes = 0;
  for (const name of entries) {
    if (messages.length >= maxItems) break;
    const filePath = path.join(pendingDir, name);
    let read;
    try {
      read = readSinglePending(filePath, maxBytes - bytes);
    } catch {
      continue;
    }
    if (!read.ok) continue;
    let record;
    try { record = JSON.parse(read.raw); } catch { continue; }
    if (record?.v !== 1 || record.destHost !== destHost || !matches(UUID, record.requestId) ||
        !HEX64.test(record.digest) || typeof record.to !== "string" || typeof record.message !== "string") {
      continue;
    }
    const expected = outboundPayloadDigest(record);
    if (expected !== record.digest) continue;
    bytes += read.size;
    messages.push({
      requestId: record.requestId,
      digest: record.digest,
      to: record.to,
      message: record.message,
      kind: record.kind ?? "notice",
      from: record.from ?? null,
      conversation: record.conversation ?? null,
      inReplyTo: record.inReplyTo ?? null,
      re: record.re ?? null,
      createdAt: record.createdAt ?? null,
    });
  }
  return { ok: true, destHost, messages };
}

export async function ackOutboundHeld(destHost, requestId, expectedDigest, { profile = () => os.homedir() } = {}) {
  if (typeof destHost !== "string" || !HOST_LABEL.test(destHost) ||
      !matches(UUID, requestId) || !HEX64.test(expectedDigest)) {
    return { ok: false, cause: "invalid_ack" };
  }
  const p = resolveProfile(profile);
  const store = await openUserReceipts(p, { create: false });
  if (!store) return { ok: false, cause: "missing" };
  try {
    const state = store.markDelivered(destHost, requestId, expectedDigest);
    if (state !== "delivered") return { ok: false, cause: state };
  } finally {
    store.close();
  }
  const pendingDir = path.join(outboundHostDir(p, destHost), "pending");
  try {
    for (const name of fs.readdirSync(pendingDir)) {
      if (PENDING_FILE.test(name) && name.endsWith(`-${requestId}.json`)) {
        try { fs.unlinkSync(path.join(pendingDir, name)); } catch {}
      }
    }
  } catch {}
  return { ok: true, state: "delivered", destHost, requestId };
}

// Pull held replies addressed to config.local from one SSH peer and deliver
// them locally through the ordinary route. At-most-once delivery is enforced
// locally via ~/.cross-agent-relay/held/receipts.sqlite before acknowledging
// the peer, so a crash between local delivery and remote ack never delivers twice.
export async function collectFromPeer(config, peer, {
  callPeer,
  deliver,
  profile = () => os.homedir(),
  now = Date.now,
} = {}) {
  if (!peer || peer.collectOnly) {
    return { host: peer?.host ?? null, ok: true, collected: 0, delivered: 0, skipped: 0, failed: 0 };
  }
  const listed = await callPeer(peer, ["collect", "--serve-for", config.local, "--json"]);
  if (!listed?.ok || !Array.isArray(listed.messages)) {
    return {
      host: peer.host,
      ok: false,
      cause: listed?.cause ?? "peer_unavailable",
      detail: listed?.detail,
      collected: 0,
      delivered: 0,
      skipped: 0,
      failed: 0,
    };
  }
  const p = resolveProfile(profile);
  let delivered = 0;
  let skipped = 0;
  let failed = 0;
  let held = 0;
  const collected = listed.messages.length;
  if (!collected) {
    return { host: peer.host, ok: true, collected: 0, delivered: 0, skipped: 0, failed: 0 };
  }
  const store = await openUserReceipts(p, { create: true });
  try {
    const scopeKey = `collected:${peer.host}`;
    for (const msg of listed.messages) {
      if (!msg || !matches(UUID, msg.requestId) || !HEX64.test(msg.digest) ||
          typeof msg.to !== "string" || typeof msg.message !== "string") {
        skipped++;
        continue;
      }
      const expected = outboundPayloadDigest({ ...msg, destHost: config.local });
      if (expected !== msg.digest) {
        skipped++;
        continue;
      }
      const prior = store.record(scopeKey, msg.requestId);
      if (prior) {
        if (prior.digest === msg.digest && prior.state === "delivered") {
          // Previously delivered locally before a crash; finish remote ack without redelivering.
          await callPeer(peer, ["collect", "--ack", msg.requestId, "--for", config.local, "--digest", msg.digest, "--json"]);
          skipped++;
        } else {
          skipped++;
        }
        continue;
      }
      // Deliver locally first; if local send wasn't submitted (e.g. target absent
      // or busy right now), leave it unacked on the peer for the next collection pass.
      const res = await deliver({
        to: msg.to,
        message: msg.message,
        kind: msg.kind ?? "notice",
        origin: msg.from ?? `peer:${peer.host}`,
        conversation: msg.conversation ?? undefined,
        inReplyTo: msg.inReplyTo ?? undefined,
        re: msg.re ?? undefined,
        allowDelegate: true,
      });
      // A message held in the recipient's window was submitted once and can still
      // be approved there, so submitting it again could deliver it twice.
      if (res?.ok || res?.held) {
        if (res.held) held++;
        const reserved = store.reserve(scopeKey, msg.requestId, msg.digest, now(), msg.to);
        if (reserved === "reserved") {
          store.finish(scopeKey, msg.requestId, msg.digest, "delivered");
        }
        const acked = await callPeer(peer, ["collect", "--ack", msg.requestId, "--for", config.local, "--digest", msg.digest, "--json"]);
        if (acked?.ok) delivered++;
        else delivered++; // Delivered locally; remote ack will converge on the next pass.
      } else if (res?.dispatch === "not_submitted") {
        failed++;
      } else {
        // Uncertain outcome: record unknown locally so a retry never double-delivers.
        store.reserve(scopeKey, msg.requestId, msg.digest, now(), msg.to);
        failed++;
      }
    }
  } finally {
    store.close();
  }
  return { host: peer.host, ok: failed === 0 && held === 0, collected, delivered: delivered - held, skipped, failed, ...(held && { held }) };
}

export async function collectAllPeers(config, { host, callPeer, deliver, profile = () => os.homedir(), now = Date.now } = {}) {
  const candidates = config.peers.filter(p => !p.collectOnly && (!host || p.host === host));
  if (host && !candidates.length) {
    return { ok: false, cause: "unknown_host", peers: [], collected: 0, delivered: 0, skipped: 0, failed: 0 };
  }
  const peers = await Promise.all(candidates.map(peer => collectFromPeer(config, peer, { callPeer, deliver, profile, now })));
  const sum = key => peers.reduce((acc, row) => acc + (row[key] ?? 0), 0);
  return {
    ok: peers.every(row => row.ok),
    collected: sum("collected"),
    delivered: sum("delivered"),
    skipped: sum("skipped"),
    failed: sum("failed"),
    ...(sum("held") && { held: sum("held") }),
    peers,
  };
}
