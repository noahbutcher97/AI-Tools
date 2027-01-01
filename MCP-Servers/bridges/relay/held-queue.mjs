import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { inventoryText, normalizeCapabilities } from "./relay-leaf.mjs";
import { appendPrivateFile, preparePrivateFile, writeNewPrivateFile } from "./private-file.mjs";
import { digest, HOST, matches, UUID } from "./delivery-protocol.mjs";

const MAX_PROOF_INPUT = 2 * 1024 * 1024;
const MAX_PROOF_ITEMS = 4096;
const MAX_MESSAGE_BYTES = 128 * 1024;
const DEFAULT_PICKUP_MAX_ITEMS = 20;
const DEFAULT_PICKUP_MAX_BYTES = 256 * 1024;
const PENDING_FILE = /^[0-9]+-([0-9a-f-]{36})\.json$/;

export const MAX_ACK_BATCH = 256;
const ACK_TAIL_BYTES = 512 * 1024;
const MAILBOX_TTL = 7 * 24 * 60 * 60 * 1000;
const MAX_MAILBOXES = 64;
const MAX_MESSAGES = 64;
const MAX_MAILBOX_BYTES = 1024 * 1024;
const HASH = /^[0-9a-f]{64}$/;

function mailbox(adapter, id, profile) {
  const { kind } = adapter;
  const { legacyHeldSubdir: legacy, identify, unverifiedMcpPull } = normalizeCapabilities(adapter);
  const limited = !identify && unverifiedMcpPull;
  if (!matches(HOST, kind) || !inventoryText(id, 256) || /[\p{Cs}]/u.test(id) ||
      adapter.validId(id) !== true || (legacy !== null &&
      (!matches(HOST, legacy) || legacy === "queues" || !matches(UUID, id) || limited))) return null;
  const segments = [".cross-agent-relay", "held", ...(legacy ? [legacy] : ["queues", kind])];
  const root = path.join(profile, ...segments);
  const key = legacy ? id : digest(id);
  const dir = path.join(root, key);
  const safe = () => ["pending", "claimed", "staging"].every(name =>
    safeExistingDirs(profile, [...segments, key, name]));
  return { id, kind, limited, root, dir, key, safe,
    log: legacy ? path.join(root, id + ".acks.jsonl") : path.join(dir, ".acks.jsonl") };
}

// Read-only containment check: existing ancestors up to the held subtree must be
// real directories (never symlinks or reparse points). Missing directories are
// allowed so dry-run checks create nothing on disk.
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

// Ensure an owner-only directory exists using the relay's qualified private-file
// helper (protected DACL on Windows, mode 0700 on POSIX) without leaving a sentinel behind.
async function ensurePrivateDir(dir) {
  const sentinel = path.join(dir, `.init-${randomUUID()}`);
  await preparePrivateFile(sentinel);
  try { fs.unlinkSync(sentinel); } catch {}
}

// Serialize quota checks, orphan recovery and ack retries across local processes.
// Publish a nonempty directory by rename. Only the unique owner token can
// release it, including when a later caller recovers a dead owner's lock.
export async function withWriter(root, work, { waitMs = 15000 } = {}) {
  if (!fs.existsSync(root)) await ensurePrivateDir(root);
  const lock = path.join(root, ".writer");
  const token = process.pid + "-" + randomUUID();
  const candidate = path.join(root, "." + token);
  fs.mkdirSync(candidate, { mode: 0o700 });
  let owned = candidate;
  let created = false;
  try {
    const fd = fs.openSync(path.join(candidate, token), "wx", 0o600);
    created = true;
    fs.closeSync(fd);
    const deadline = performance.now() + waitMs;
    for (;;) {
      try {
        fs.renameSync(candidate, lock);
        owned = lock;
        break;
      } catch (err) {
        if (!["EEXIST", "ENOTEMPTY", "EPERM", "EACCES"].includes(err.code) ||
            performance.now() >= deadline || !safeExistingDirs(root, [".writer"])) throw err;
        try {
          const [owner] = fs.readdirSync(lock);
          if (/^\d+-[0-9a-f-]{36}$/.test(owner)) {
            try { process.kill(Number(owner.split("-")[0]), 0); }
            catch (error) {
              if (error.code === "ESRCH") fs.unlinkSync(path.join(lock, owner));
            }
          }
          fs.rmdirSync(lock); // Only succeeds for an empty lock.
        } catch (error) {
          if (!["ENOENT", "ENOTEMPTY", "EEXIST", "EPERM", "EACCES", "EBUSY"].includes(error.code)) throw error;
        }
        await delay(25);
      }
    }
    return await work();
  } finally {
    if (created) fs.unlinkSync(path.join(owned, token));
    try { fs.rmdirSync(owned); } catch {}
  }
}

function pinnedFile(file) {
  if (!path.isAbsolute(file) || path.relative(file, fs.realpathSync.native(file)) !== "") {
    throw new Error("unexpected file");
  }
  const st = fs.lstatSync(file, { bigint: true });
  if (!st.isFile() || st.nlink !== 1n || st.isSymbolicLink()) throw new Error("unexpected file type");
  return { file, instance: digest([st.dev, st.ino, st.birthtimeNs].join("/")), size: Number(st.size) };
}

export function readSingleMessageFile(filePath, maxBytes) {
  pinnedFile(filePath);
  const { O_RDONLY, O_NOFOLLOW = 0 } = fs.constants;
  const fd = fs.openSync(filePath, O_RDONLY | O_NOFOLLOW);
  try {
    const st = fs.fstatSync(fd, { bigint: true });
    if (!st.isFile() || st.nlink !== 1n) return { skip: "unsafe" };
    const size = Number(st.size);
    if (size > maxBytes) return { skip: "oversize", size };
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

function readLog(box, read) {
  if (!box?.safe()) throw new Error("unsafe mailbox");
  if (!fs.lstatSync(box.log, { throwIfNoEntry: false })) return read(null, 0, null);
  const { file, size, instance } = pinnedFile(box.log);
  const fd = fs.openSync(file, "r");
  try {
    return read(fd, size, instance);
  } finally {
    fs.closeSync(fd);
  }
}

export function captureAckCursor(binding, { adapter, profile = os.homedir() }) {
  const box = mailbox(adapter, binding.id, profile);
  if (!box || (binding.adapter !== undefined && binding.adapter !== box.kind)) throw new Error("invalid target");
  return readLog(box, (fd, offset, instance) => {
    const anchor = Buffer.alloc(Math.min(offset, 128));
    if (offset && (fs.readSync(fd, anchor, 0, anchor.length, offset - anchor.length) !== anchor.length ||
        anchor.at(-1) !== 10)) throw new Error("incomplete cursor");
    return { kind: box.kind, id: box.id, host: binding.host ?? null, adapter: box.kind,
      instance, offset, anchor: offset ? digest(anchor) : null };
  });
}

export function verifyAckProof(cursor, expected, { adapter, profile = os.homedir() }) {
  try {
    if (!cursor || cursor.kind !== adapter.kind || cursor.adapter !== adapter.kind || !matches(HASH, expected) ||
        !Number.isSafeInteger(cursor.offset) || cursor.offset < 0) return "proof_unavailable";
    const box = mailbox(adapter, cursor.id, profile);
    return readLog(box, (fd, size, instance) => {
      if (size < cursor.offset || size - cursor.offset > MAX_PROOF_INPUT) return "proof_unavailable";
      if (cursor.offset > 0) {
        if (cursor.instance !== instance) return "proof_unavailable";
        const anchorLen = Math.min(cursor.offset, 128);
        const anchor = Buffer.alloc(anchorLen);
        if (fs.readSync(fd, anchor, 0, anchorLen, cursor.offset - anchorLen) !== anchorLen ||
            anchor.at(-1) !== 10 || digest(anchor) !== cursor.anchor) {
          return "proof_unavailable";
        }
      }
      if (size === cursor.offset) return "pending";
      const data = Buffer.alloc(size - cursor.offset);
      if (fs.readSync(fd, data, 0, data.length, cursor.offset) !== data.length) return "proof_unavailable";
      let start = 0, count = 0, found = false;
      for (;;) {
        const end = data.indexOf(10, start);
        if (end < 0) break; // An in-progress append may complete on the next check.
        if (++count > MAX_PROOF_ITEMS) return "proof_unavailable";
        const line = data.toString("utf8", start, end);
        start = end + 1;
        if (!line.trim()) continue;
        const record = JSON.parse(line);
        if (record?.v === 1 && record.conversationId === box.id && record.sha256 === expected) found = true;
      }
      return found ? "delivered" : "pending";
    });
  } catch {
    return "proof_unavailable";
  }
}

function recentAcks(box) {
  return readLog(box, (fd, size) => {
    const ids = new Set();
    if (!size) return ids;
    const data = Buffer.alloc(Math.min(size, ACK_TAIL_BYTES));
    if (fs.readSync(fd, data, 0, data.length, size - data.length) !== data.length ||
        data.at(-1) !== 10) throw new Error("incomplete acknowledgement log");
    let end = data.length - 1;
    for (let i = 0; i < MAX_PROOF_ITEMS && end >= 0; i++) {
      const before = end ? data.lastIndexOf(10, end - 1) : -1;
      if (before < 0 && size > data.length) break; // The oldest line may be clipped.
      const line = data.toString("utf8", before + 1, end);
      end = before;
      if (!line.trim()) continue;
      const rec = JSON.parse(line);
      if (rec?.v === 1 && rec.conversationId === box.id) ids.add(rec.messageId);
    }
    return ids;
  });
}

function listJsonFiles(dir) {
  try {
    return fs.readdirSync(dir).filter(name => PENDING_FILE.test(name)).sort();
  } catch (err) {
    if (err.code === "ENOENT") return [];
    throw err;
  }
}

function entries(box) {
  return ["claimed", "pending"].flatMap(folder => {
    const dir = path.join(box.dir, folder);
    return listJsonFiles(dir).map(name => ({ name, folder, file: path.join(dir, name) }));
  });
}

function expired(dir, now) {
  const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
  return stat && now - stat.mtimeMs > MAILBOX_TTL;
}

// Only remove queue-owned files. Never recursively follow an unexpected entry.
function evict(root, key) {
  const dir = path.join(root, key);
  for (const folder of ["pending", "claimed", "staging"]) {
    if (!safeExistingDirs(root, [key, folder])) throw new Error("unsafe mailbox");
    const child = path.join(dir, folder);
    if (!fs.existsSync(child)) continue;
    for (const name of fs.readdirSync(child)) {
      if (!(folder === "staging" ? /^[0-9]+-[0-9a-f-]{36}\.tmp$/ : PENDING_FILE).test(name)) continue;
      fs.unlinkSync(pinnedFile(path.join(child, name)).file);
    }
    fs.rmdirSync(child);
  }
  const log = path.join(dir, ".acks.jsonl");
  if (fs.existsSync(log)) fs.unlinkSync(pinnedFile(log).file);
  fs.rmdirSync(dir);
}

function admission(box, bytes, now) {
  let count = 0;
  for (const key of fs.readdirSync(box.root).filter(name => HASH.test(name))) {
    if (!safeExistingDirs(box.root, [key])) throw new Error("unsafe mailbox");
    if (expired(path.join(box.root, key), now)) evict(box.root, key);
    else count++;
  }
  if (count >= MAX_MAILBOXES && !fs.existsSync(box.dir)) return "mailbox_limit";
  const files = entries(box);
  if (files.length >= MAX_MESSAGES ||
      files.reduce((sum, item) => sum + pinnedFile(item.file).size, bytes) > MAX_MAILBOX_BYTES) return "mailbox_full";
  return null;
}

function touch(box, time) {
  if (box.limited) fs.utimesSync(box.dir, new Date(time), new Date(time));
}

// The queue of a provider that has none of its own, keyed by exact session ID.
export const heldDescriptor = kind => ({ kind, validId: id => matches(UUID, id), capabilities: { identify: true, pull: true } });

export function createHeldQueue(adapter, { profile = os.homedir, now = Date.now } = {}) {
  const home = () => typeof profile === "function" ? profile() : profile;
  return {
    validId: adapter.validId,
    ready: binding => mailbox(adapter, binding?.id, home())?.safe() ?? false,
    async submit(binding, text) {
      const box = mailbox(adapter, binding?.id, home());
      if (!box?.safe() || !text || typeof text !== "string" || Buffer.byteLength(text) > MAX_MESSAGE_BYTES) {
        return { ok: false };
      }
      const publish = async () => {
        const time = now();
        const id = randomUUID();
        const stem = String(time).padStart(15, "0") + "-" + id;
        const payload = JSON.stringify({ v: 1, id, sha256: digest(text), createdAt: new Date(time).toISOString(), text }) + "\n";
        if (Buffer.byteLength(payload) > MAX_MESSAGE_BYTES + 4096) return { ok: false };
        if (box.limited) {
          const cause = admission(box, Buffer.byteLength(payload), time);
          if (cause) return { ok: false, cause };
        }
        const stage = path.join(box.dir, "staging", stem + ".tmp");
        const pending = path.join(box.dir, "pending");
        await writeNewPrivateFile(stage, payload);
        if (!fs.existsSync(pending)) await ensurePrivateDir(pending);
        touch(box, time);
        fs.renameSync(stage, path.join(pending, stem + ".json"));
        return { ok: true };
      };
      return box.limited ? withWriter(box.root, publish) : publish();
    },
    proof: {
      validateId: adapter.validId,
      selfDeclared: adapter.capabilities?.unverifiedMcpPull === true,
      capture: (binding, opts) => captureAckCursor(binding, { adapter, profile: opts?.profile ?? home() }),
      verify: (cursor, expected, opts) => verifyAckProof(cursor, expected, { adapter, profile: opts?.profile ?? home() }),
    },
  };
}

function readMessage(item) {
  const read = readSingleMessageFile(item.file, MAX_MESSAGE_BYTES + 4096);
  if (!read.ok) return null;
  let rec;
  try { rec = JSON.parse(read.raw); } catch { return null; }
  if (!rec || rec.v !== 1 || typeof rec.text !== "string" || rec.sha256 !== digest(rec.text)) return null;
  const message = { id: rec.id ?? null, createdAt: rec.createdAt ?? null, sha256: rec.sha256, text: rec.text };
  return { ...item, size: read.size, message };
}

async function commitBatch(box, batch, now, previous = new Set()) {
  if (!batch.length) return;
  const claimed = path.join(box.dir, "claimed");
  if (!fs.existsSync(claimed)) await ensurePrivateDir(claimed);
  const lines = [];
  for (const item of batch) {
    if (item.folder === "pending") {
      const target = path.join(claimed, item.name);
      if (fs.lstatSync(target, { throwIfNoEntry: false })) throw new Error("duplicate claim");
      fs.renameSync(item.file, target);
      item.file = target;
    }
    const { id, sha256 } = item.message;
    if (!previous.has(id)) {
      lines.push(JSON.stringify({ v: 1, conversationId: box.id, messageId: id, sha256,
        pickedUpAt: new Date(now).toISOString() }) + "\n");
    }
  }
  // Even an uncertain append leaves the whole batch recoverable in claimed/.
  if (lines.length && await appendPrivateFile(box.log, lines.join("")) !== "saved") {
    throw new Error("uncertain acknowledgement");
  }
  touch(box, now);
  for (const item of batch) fs.unlinkSync(item.file);
}

async function access({ adapter, id, profile = os.homedir(), now = Date.now }, peek, empty, work) {
  try {
    const box = mailbox(adapter, id, typeof profile === "function" ? profile() : profile);
    if (!box) return { ok: false, cause: "invalid_target" };
    if (!box.safe()) return { ok: false, cause: "storage_unsafe" };
    // A first submission could publish between this check and an unlocked scan.
    if (!fs.existsSync(box.dir)) return empty(box);
    const run = () => work(box, now());
    if (peek) return await run();
    return await withWriter(box.limited ? box.root : box.dir, run);
  } catch {
    return { ok: false, cause: "storage_unavailable", detail: "Could not access held messages. Retry with the same IDs." };
  }
}

export function pickupHeldMessages({ peek = false, maxItems = DEFAULT_PICKUP_MAX_ITEMS,
  maxBytes = DEFAULT_PICKUP_MAX_BYTES, ...options }) {
  const result = (box, messages = [], remaining = 0) => ({ ok: true, id: box.id, adapter: box.kind, peek, messages, remaining });
  return access(options, peek, result, async (box, now) => {
    const queue = box.limited && expired(box.dir, now) ? [] : entries(box);
    const batch = [];
    let bytes = 0, consumed = 0;
    for (const item of queue) {
      if (batch.length >= maxItems) break;
      const entry = readMessage(item);
      if (entry && bytes + entry.size > maxBytes) break;
      consumed++;
      if (!entry) {
        if (!peek) fs.unlinkSync(item.file);
        continue;
      }
      bytes += entry.size;
      batch.push(entry);
    }
    if (!peek) await commitBatch(box, batch, now);
    return result(box, batch.map(b => b.message), queue.length - consumed);
  });
}

export async function ackByIds({ ids, ...options }) {
  if (!Array.isArray(ids) || !ids.length || ids.length > MAX_ACK_BATCH || !ids.every(id => matches(UUID, id))) {
    return { ok: false, cause: "invalid_ack_batch" };
  }
  const unknown = () => ({ ok: false, cause: "unknown_message", detail: "Check relay_inbox and acknowledge only listed message IDs." });
  return access(options, false, unknown, async (box, now) => {
    const stale = box.limited && expired(box.dir, now);
    const previous = stale ? new Set() : recentAcks(box);
    const requested = new Set(ids);
    const batch = new Map();
    for (const item of stale ? [] : entries(box)) {
      const [, id] = PENDING_FILE.exec(item.name);
      if (!requested.has(id)) continue;
      const entry = readMessage(item);
      if (entry?.message.id !== id || batch.has(id)) return { ok: false, cause: "invalid_message" };
      batch.set(id, entry);
    }
    if ([...requested].some(id => !previous.has(id) && !batch.has(id))) {
      return unknown();
    }
    await commitBatch(box, [...batch.values()], now, previous);
    return { ok: true, id: box.id, adapter: box.kind, acknowledged: [...requested] };
  });
}
