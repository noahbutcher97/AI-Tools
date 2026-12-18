// Antigravity delivery adapter: held-message queue with atomic staging/pickup
// and append-only arrival proof. Open Antigravity windows do not observe turns
// written out-of-band, so messages for live conversations are held per
// conversation ID and drained by `relay pickup` (from a hook or scheduled check).
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { createAntigravityReader, isHeld, ROOTS } from "./antigravity-reader.mjs";
import { appendPrivateFile, preparePrivateFile, writeNewPrivateFile } from "./private-file.mjs";
import { digest, matches, UUID } from "./delivery-protocol.mjs";

const MAX_PROOF_INPUT = 2 * 1024 * 1024;
const MAX_PROOF_ITEMS = 256;
const MAX_MESSAGE_BYTES = 128 * 1024;
const DEFAULT_PICKUP_MAX_ITEMS = 20;
const DEFAULT_PICKUP_MAX_BYTES = 256 * 1024;
const PENDING_FILE = /^[0-9]+-[0-9a-f-]{36}\.json$/;

function resolveProfile(profile) {
  return typeof profile === "function" ? profile() : (profile || os.homedir());
}

function validConversationId(id) {
  return typeof id === "string" && matches(UUID, id);
}

function heldRoot(profile) {
  return path.join(profile, ".cross-agent-relay", "held", "antigravity");
}

function conversationDir(profile, id) {
  return path.join(heldRoot(profile), id);
}

function ackLogPath(profile, id) {
  return path.join(heldRoot(profile), `${id}.acks.jsonl`);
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

function isConversationLive(id, { geminiHome, platform = process.platform }) {
  if (!validConversationId(id) || platform !== "win32") return false;
  for (const root of ROOTS) {
    const lockFile = path.join(geminiHome, root, "presence", `${id}.lock`);
    try {
      if (isHeld(lockFile)) return true;
    } catch {
      // Check remaining roots before concluding unavailable.
    }
  }
  return false;
}

function pinnedFile(root, relative) {
  const file = path.join(root, relative);
  if (!path.isAbsolute(root) || path.relative(file, fs.realpathSync.native(file)) !== "") {
    throw new Error("unexpected file");
  }
  const st = fs.lstatSync(file, { bigint: true });
  if (!st.isFile() || st.isSymbolicLink()) throw new Error("unexpected file type");
  return { file, instance: digest([st.dev, st.ino, st.birthtimeNs].join("/")), size: Number(st.size) };
}

function readSingleMessageFile(filePath, maxBytes) {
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

function captureAckCursor(binding, { profile = os.homedir() } = {}) {
  if (!validConversationId(binding?.id)) throw new Error("invalid target");
  const root = heldRoot(profile);
  const rel = `${binding.id}.acks.jsonl`;
  const target = path.join(root, rel);
  const lstat = fs.lstatSync(target, { throwIfNoEntry: false });
  if (!lstat) {
    return {
      kind: "antigravity",
      id: binding.id,
      host: binding.host ?? null,
      adapter: "antigravity",
      instance: null,
      offset: 0,
      anchor: null,
    };
  }
  if (!lstat.isFile() || lstat.isSymbolicLink()) throw new Error("unexpected ack log");
  const file = pinnedFile(root, rel);
  const fd = fs.openSync(file.file, "r");
  try {
    const offset = file.size;
    const anchor = Buffer.alloc(Math.min(offset, 128));
    if (anchor.length && (fs.readSync(fd, anchor, 0, anchor.length, offset - anchor.length) !== anchor.length || anchor.at(-1) !== 10)) {
      throw new Error("incomplete cursor");
    }
    return {
      kind: "antigravity",
      id: binding.id,
      host: binding.host ?? null,
      adapter: "antigravity",
      instance: file.instance,
      offset,
      anchor: offset ? digest(anchor) : null,
    };
  } finally {
    fs.closeSync(fd);
  }
}

function verifyAckProof(cursor, expected, { profile = os.homedir() } = {}) {
  if (!cursor || cursor.kind !== "antigravity" || !validConversationId(cursor.id) ||
      !/^[0-9a-f]{64}$/.test(expected) || !Number.isSafeInteger(cursor.offset) || cursor.offset < 0) {
    return "proof_unavailable";
  }
  const root = heldRoot(profile);
  const rel = `${cursor.id}.acks.jsonl`;
  const target = path.join(root, rel);
  const lstat = fs.lstatSync(target, { throwIfNoEntry: false });
  if (!lstat) {
    return cursor.offset === 0 ? "pending" : "proof_unavailable";
  }
  if (!lstat.isFile() || lstat.isSymbolicLink()) return "proof_unavailable";
  let file;
  try {
    file = pinnedFile(root, rel);
  } catch {
    return "proof_unavailable";
  }
  if (file.size < cursor.offset || file.size - cursor.offset > MAX_PROOF_INPUT) return "proof_unavailable";
  const fd = fs.openSync(file.file, "r");
  try {
    if (cursor.offset > 0) {
      if (cursor.instance !== file.instance) return "proof_unavailable";
      const anchorLen = Math.min(cursor.offset, 128);
      const anchor = Buffer.alloc(anchorLen);
      if (fs.readSync(fd, anchor, 0, anchorLen, cursor.offset - anchorLen) !== anchorLen ||
          anchor.at(-1) !== 10 || digest(anchor) !== cursor.anchor) {
        return "proof_unavailable";
      }
    }
    if (file.size === cursor.offset) return "pending";
    const data = Buffer.alloc(file.size - cursor.offset);
    if (fs.readSync(fd, data, 0, data.length, cursor.offset) !== data.length) return "proof_unavailable";
    const lines = data.toString("utf8").split("\n");
    lines.pop(); // A partial trailing write may complete on the next check.
    let count = 0;
    for (const line of lines) {
      if (!line.trim()) continue;
      if (++count > MAX_PROOF_ITEMS) return "proof_unavailable";
      let record;
      try { record = JSON.parse(line); } catch { return "proof_unavailable"; }
      if (record?.v === 1 && record.conversationId === cursor.id && record.sha256 === expected) {
        return "delivered";
      }
    }
    return "pending";
  } catch {
    return "proof_unavailable";
  } finally {
    fs.closeSync(fd);
  }
}

export function createAntigravityAdapter({
  profile = () => os.homedir(),
  geminiHome,
  platform = process.platform,
  openDb,
  now = Date.now,
} = {}) {
  const getProfile = () => resolveProfile(profile);
  const getGeminiHome = () => (typeof geminiHome === "function" ? geminiHome() : geminiHome) || path.join(getProfile(), ".gemini");

  return {
    kind: "antigravity",
    capabilities: {
      processSignatures: { executables: ["agy"], label: "Antigravity CLI" },
      defaultCliPickup: true,
      proofDetail: "Pickup proof",
    },
    identify(env) {
      return { id: env.ANTIGRAVITY_CONVERSATION_ID };
    },
    async enumerate() {
      const reader = createAntigravityReader({ geminiHome: getGeminiHome(), platform, ...(openDb && { openDb }) });
      return reader.enumerate();
    },
    validId: validConversationId,
    async ready(binding) {
      if (!validConversationId(binding?.id)) return false;
      const p = getProfile();
      if (!isConversationLive(binding.id, { geminiHome: getGeminiHome(), platform })) return false;
      if (!safeExistingDirs(p, [".cross-agent-relay", "held", "antigravity", binding.id, "pending"]) ||
          !safeExistingDirs(p, [".cross-agent-relay", "held", "antigravity", binding.id, "staging"])) return false;
      return true;
    },
    async submit(binding, text) {
      if (!validConversationId(binding?.id) || typeof text !== "string" || !text.length) {
        return { ok: false };
      }
      if (Buffer.byteLength(text, "utf8") > MAX_MESSAGE_BYTES) return { ok: false };
      const p = getProfile();
      const base = conversationDir(p, binding.id);
      const stamp = String(now()).padStart(15, "0");
      const msgId = randomUUID();
      const stagingFile = path.join(base, "staging", `${stamp}-${msgId}.tmp`);
      const pendingDir = path.join(base, "pending");
      const pendingFile = path.join(pendingDir, `${stamp}-${msgId}.json`);
      const payload = JSON.stringify({
        v: 1,
        id: msgId,
        sha256: digest(text),
        createdAt: new Date(now()).toISOString(),
        text,
      }) + "\n";
      // Write completely into staging/ first, then atomically publish into pending/
      // so a concurrent pickup never observes a 0-byte or partial pending file.
      await writeNewPrivateFile(stagingFile, payload);
      if (!fs.existsSync(pendingDir)) await ensurePrivateDir(pendingDir);
      fs.renameSync(stagingFile, pendingFile);
      return { ok: true };
    },
    proof: {
      validateId: validConversationId,
      capture: (binding, opts = {}) => captureAckCursor(binding, { profile: opts.profile ?? getProfile() }),
      verify: (cursor, expected, opts = {}) => verifyAckProof(cursor, expected, { profile: opts.profile ?? getProfile() }),
    },
  };
}

function listJsonFiles(dir) {
  try {
    return fs.readdirSync(dir).filter(name => PENDING_FILE.test(name)).sort();
  } catch (err) {
    if (err.code === "ENOENT") return [];
    throw err;
  }
}

export async function pickupHeldMessages({
  id,
  adapter = "antigravity",
  peek = false,
  profile = os.homedir(),
  now = Date.now,
  maxItems = DEFAULT_PICKUP_MAX_ITEMS,
  maxBytes = DEFAULT_PICKUP_MAX_BYTES,
} = {}) {
  if (adapter !== "antigravity") {
    return { ok: false, cause: "unsupported_adapter", detail: `No held-message pickup for adapter "${adapter}".` };
  }
  if (!validConversationId(id)) {
    return { ok: false, cause: "invalid_target", detail: "Antigravity pickup requires a lowercase conversation UUID." };
  }
  const baseProfile = resolveProfile(profile);
  if (!safeExistingDirs(baseProfile, [".cross-agent-relay", "held", "antigravity", id, "pending"]) ||
      !safeExistingDirs(baseProfile, [".cross-agent-relay", "held", "antigravity", id, "claimed"])) {
    return { ok: false, cause: "storage_unsafe", detail: "Held-message storage path failed safety checks." };
  }
  const dir = conversationDir(baseProfile, id);
  const pendingDir = path.join(dir, "pending");
  const claimedDir = path.join(dir, "claimed");

  let recoveredEntries;
  let pendingEntries;
  try {
    // Recover any files stranded in claimed/ from an interrupted prior pickup first.
    recoveredEntries = listJsonFiles(claimedDir).map(name => ({ name, alreadyClaimed: true }));
    pendingEntries = listJsonFiles(pendingDir).map(name => ({ name, alreadyClaimed: false }));
  } catch {
    return { ok: false, cause: "storage_unavailable", detail: "Could not read held-message directory." };
  }
  const queue = [...recoveredEntries, ...pendingEntries];
  if (!queue.length) return { ok: true, id, adapter, peek, messages: [], remaining: 0 };

  if (!peek && pendingEntries.length && !fs.existsSync(claimedDir)) {
    try { await ensurePrivateDir(claimedDir); } catch {
      return { ok: false, cause: "storage_unavailable", detail: "Could not prepare private pickup directory." };
    }
  }

  const batch = [];
  let bytes = 0;
  let consumed = 0;
  const hardLimit = Math.min(MAX_MESSAGE_BYTES + 4096, maxBytes);

  for (const item of queue) {
    if (batch.length >= maxItems) break;
    const pendingFile = path.join(pendingDir, item.name);
    const claimedFile = path.join(claimedDir, item.name);
    let readPath = item.alreadyClaimed ? claimedFile : pendingFile;

    if (!peek && !item.alreadyClaimed) {
      try {
        fs.renameSync(pendingFile, claimedFile);
      } catch (err) {
        if (err.code === "ENOENT") { consumed++; continue; }
        // Stop claiming more on transient lock/permission error; still commit items already claimed.
        if (batch.length > 0) break;
        return { ok: false, cause: "storage_unavailable", detail: "Could not claim held message." };
      }
      readPath = claimedFile;
    }

    let readResult;
    try {
      readResult = readSingleMessageFile(readPath, hardLimit);
    } catch {
      if (batch.length > 0) break;
      continue;
    }
    if (!readResult.ok) {
      if (readResult.skip === "oversize" && !peek && !item.alreadyClaimed) {
        try { fs.unlinkSync(readPath); } catch {}
      }
      consumed++;
      continue;
    }
    if (batch.length > 0 && bytes + readResult.size > maxBytes) {
      if (!peek && !item.alreadyClaimed) {
        try { fs.renameSync(claimedFile, pendingFile); } catch {}
      }
      break;
    }
    bytes += readResult.size;

    let rec;
    try { rec = JSON.parse(readResult.raw); } catch { rec = null; }
    const computedSha = rec && typeof rec.text === "string" ? digest(rec.text) : null;
    if (!rec || rec.v !== 1 || typeof rec.text !== "string" || rec.sha256 !== computedSha) {
      if (!peek) try { fs.unlinkSync(readPath); } catch {}
      consumed++;
      continue;
    }

    batch.push({
      claimedFile: readPath,
      ackLine: JSON.stringify({
        v: 1,
        conversationId: id,
        messageId: rec.id ?? null,
        sha256: computedSha,
        pickedUpAt: new Date(now()).toISOString(),
      }) + "\n",
      message: { id: rec.id ?? null, createdAt: rec.createdAt ?? null, sha256: computedSha, text: rec.text },
    });
    consumed++;
  }

  if (!peek && batch.length > 0) {
    // One batched owner-only append per pickup; never unlink claimed files unless
    // the ack write is confirmed "saved" (leaving them recoverable in claimed/).
    let ackState;
    try {
      ackState = await appendPrivateFile(ackLogPath(baseProfile, id), batch.map(b => b.ackLine).join(""));
    } catch {
      return { ok: false, cause: "storage_unavailable", detail: "Could not record pickup acknowledgement; messages remain recoverable." };
    }
    if (ackState !== "saved") {
      return { ok: false, cause: "storage_unavailable", detail: "Pickup acknowledgement write was uncertain; messages remain recoverable." };
    }
    for (const item of batch) {
      try { fs.unlinkSync(item.claimedFile); } catch {}
    }
  }

  return {
    ok: true,
    id,
    adapter,
    peek,
    messages: batch.map(b => b.message),
    remaining: Math.max(0, queue.length - consumed),
  };
}
