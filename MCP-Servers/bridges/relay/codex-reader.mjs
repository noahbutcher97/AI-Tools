import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { exactKeys, matches, UUID, digest } from "./delivery-protocol.mjs";
import { isHeld, isThreadId, MAX_INPUT, MAX_ITEMS, pinnedFile, stripExtendedPrefix } from "./relay-leaf.mjs";

export function defaultCodexHome() {
  return path.join(os.homedir(), ".codex");
}

// ── Sessions registered by a person ──
//
// Codex leaves thread_source null on some sessions that a person opened, and no
// supported call sets it afterwards. This private file on the session's own
// machine lets the person vouch for exact thread IDs: {"threads":["<id>"]}.
// It fills in a missing classification and never overrides one Codex gave.
export function defaultRegisteredThreadsFile() {
  return path.join(os.homedir(), ".cross-agent-relay", "codex-threads.json");
}

function readRegisteredThreads(file, warnings) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (err) {
    if (err.code !== "ENOENT") warnings.push(`codex-threads.json could not be read (${err.code}), so no session is registered`);
    return { ids: new Set(), unusable: err.code !== "ENOENT" };
  }
  try {
    // PowerShell 5.1 can put a byte order mark in front of UTF-8 text.
    const config = JSON.parse(text.replace(/^\uFEFF/, ""));
    if (exactKeys(config, ["threads"]) && Array.isArray(config.threads) &&
        config.threads.every(id => matches(UUID, id))) return { ids: new Set(config.threads), unusable: false };
  } catch { /* Reported below, without echoing the file. */ }
  warnings.push('codex-threads.json is invalid, so no session is registered; expected {"threads":["<full thread ID>"]}');
  return { ids: new Set(), unusable: true };
}

// Codex 0.179.0 stores its own subagents with a "subagent" source, so one
// registered by mistake is still refused. A thread that an agent forked with a
// tool looks the same as a person's session here: only the person can tell them
// apart. Unreadable means no.
async function isCliThread(codexHome, id, openDb) {
  try {
    const db = await openDb(path.join(codexHome, "state_5.sqlite"));
    try {
      return db.prepare("select source from threads where id = ?").get(id)?.source === "cli";
    } finally {
      db.close?.();
    }
  } catch {
    return false;
  }
}

// ── Codex targets ──
//
// Assembled from three places because no single one carries enough:
//   thread-writer-locks/  which threads are live
//   thread_history_1.sqlite  how many turns, and what the last one is doing
//   state_5.sqlite  indexed cwd, rollout path and session provenance
//
// The lock directory also holds `.coordination.lock`, which is not a thread, so
// the filter is thread-id shaped rather than *.lock.

function readLockedThreadIds(codexHome, warnings, { platform = process.platform, isLockHeld = isHeld }) {
  const dir = path.join(codexHome, "thread-writer-locks");
  let entries;
  try {
    entries = fs.readdirSync(dir);
  } catch (err) {
    warnings.push(`codex lock directory unreadable at ${dir}: ${err.message}`);
    return [];
  }
  return entries
    .filter((e) => e.endsWith(".lock"))
    .map((e) => e.slice(0, -".lock".length))
    .filter(isThreadId)
    .filter(id => {
      if (platform !== "win32") return true;
      try {
        return isLockHeld(path.join(dir, id + ".lock"));
      } catch (err) {
        warnings.push(`codex writer lock for ${id} could not be tested (${err.code ?? "unknown error"})`);
        return false;
      }
    });
}

// Codex's own thread index: state_5.sqlite `threads` carries rollout_path, cwd
// and thread_source per id, independent of the rollout filename convention.
// id -> { cwd, threadSource, rolloutPath }, or null when the index is absent.
// Older installs without the index still expose locked IDs in all-session scope.
export async function readThreadIndex(codexHome, openDb, warnings) {
  const file = path.join(codexHome, "state_5.sqlite");
  if (!fs.existsSync(file)) return null;
  let db;
  try {
    db = await openDb(file);
  } catch (err) {
    warnings.push(`codex thread index unreadable (${err.message})`);
    return null;
  }
  try {
    const index = new Map();
    for (const row of db.prepare("select id, rollout_path, cwd, thread_source from threads").all()) {
      index.set(String(row.id).toLowerCase(), {
        cwd: stripExtendedPrefix(row.cwd) || null,
        threadSource: row.thread_source || null,
        rolloutPath: row.rollout_path || null,
      });
    }
    return index;
  } catch (err) {
    warnings.push(`codex thread index query failed (${err.message})`);
    return null;
  } finally {
    db.close?.();
  }
}

export async function defaultOpenDb(file) {
  const { DatabaseSync } = await import("node:sqlite");
  // The provider may be writing to the store. Always open it read-only.
  return new DatabaseSync(file, { readOnly: true });
}

// Turn counts and timing for every live thread, or null if the store cannot be
// opened. Indexed sessions still expose their identity when timing is unknown.
async function readTurnStats(codexHome, ids, openDb, warnings) {
  const file = path.join(codexHome, "thread_history_1.sqlite");
  let db;
  try {
    if (!fs.existsSync(file)) throw new Error(`thread store not found at ${file}`);
    db = await openDb(file);
  } catch (err) {
    warnings.push(
      `codex turn counts unavailable (${err.message}); addressability inferred from rollout presence`,
    );
    return null;
  }

  const stats = new Map();
  try {
    const count = db.prepare("select count(*) as n from thread_turns where thread_id = ?");
    const latest = db.prepare(
      "select status, started_at, completed_at from thread_turns where thread_id = ? order by rollout_ordinal desc limit 1",
    );
    for (const id of ids) {
      // count(*) always returns a row. Defaulting to 0 here would turn a query
      // failure into "thread has taken 0 turns; not yet addressable", which is
      // a false verdict — let it throw into the catch and degrade honestly.
      stats.set(id, { turns: count.get(id).n, latest: latest.get(id) ?? null });
    }
  } catch (err) {
    warnings.push(`codex thread store query failed (${err.message}); timing is unknown`);
    return null;
  } finally {
    db.close?.();
  }
  return stats;
}

export async function readCodexTargets(codexHome, now, openDb, registeredThreadsFile = defaultRegisteredThreadsFile(), options = {}) {
  const warnings = [];
  const ids = readLockedThreadIds(codexHome, warnings, options);
  const complete = warnings.length === 0;
  // Avoid opening the store when no thread is live.
  if (!ids.length) return { targets: [], warnings, complete };

  // Only compare the host's uptime with a clock close to real time.
  const wallTime = Date.now();
  const { bootTimeMs = Math.abs(now - wallTime) <= 60_000 ? wallTime - os.uptime() * 1000 : null } = options;
  const threadIndex = await readThreadIndex(codexHome, openDb, warnings);
  const stats = await readTurnStats(codexHome, ids, openDb, warnings);
  const registered = readRegisteredThreads(registeredThreadsFile, warnings);

  const targets = [];
  for (const id of ids) {
    const indexed = threadIndex ? threadIndex.get(id.toLowerCase()) || null : null;
    const cwd = indexed?.cwd || null;
    const threadSource = indexed?.threadSource || null;
    const rollout = indexed?.rolloutPath || null;
    const vouched = !threadSource && registered.ids.has(id) && await isCliThread(codexHome, id, openDb);
    if (vouched) warnings.push(`codex thread ${id} is eligible because codex-threads.json registers it; Codex has no classification for it`);
    else if (!threadSource) warnings.push(`codex thread ${id} has unknown index provenance`);

    // Keep user chats separate from internal agent threads. A thread
    // whose kind could not be determined is kept and reported unaddressable
    // rather than silently dropped.
    if (threadSource && threadSource !== "user") continue;

    const entry = stats ? stats.get(id) : null;
    const turns = stats ? entry?.turns ?? 0 : null;
    const latest = entry?.latest ?? null;
    let status = latest?.status === "inProgress" ? "busy" : "idle";
    if (status === "busy" && Number.isFinite(bootTimeMs) && Number.isFinite(latest.started_at) &&
        latest.started_at * 1000 < bootTimeMs) {
      status = "unknown";
      warnings.push(`codex thread ${id}: the inProgress turn predates host boot, so activity is unknown`);
    }

    // thread_turns timestamps are unix SECONDS; the Claude registry is
    // milliseconds. Everything this module emits is milliseconds.
    const lastActivityMs =
      latest && (latest.completed_at ?? latest.started_at)
        ? (latest.completed_at ?? latest.started_at) * 1000
        : null;

    let addressable;
    let reason = null;
    if (!threadSource && !vouched) {
      addressable = false;
      reason = registered.unusable
        ? "Codex has no thread_source classification for this thread, and ~/.cross-agent-relay/codex-threads.json on this machine can't be used. Run list --scope all --json there to see why."
        : registered.ids.has(id)
        ? "This thread is registered in codex-threads.json, but Codex's index doesn't show it as a CLI session, so the registration is ignored."
        : "Codex has no thread_source classification for this thread. Relay requires the current thread to be classified as user before it can receive messages. In Codex CLI 0.179.0, a session forked with the CLI's own fork command carries that classification. The person who opened this CLI session can register its ID in ~/.cross-agent-relay/codex-threads.json on this machine.";
    } else if (!rollout) {
      // Spec 3.5: `codex queue` rejects exactly this case with "no rollout
      // found for thread id".
      addressable = false;
      reason = "no rollout file yet; codex queue rejects a thread until it has taken a turn";
    } else if (turns === null) {
      // Rollout-only mode. The rollout exists, which by the queue error above
      // implies at least one turn. That is an inference from the error text,
      // not a direct measurement — turn counts are simply unknown here.
      addressable = true;
    } else if (turns === 0) {
      addressable = false;
      reason = "thread has taken 0 turns; not yet addressable";
    } else {
      addressable = true;
    }

    targets.push({
      // Always the thread's own id. For a forked or subagent thread
      // session_meta.session_id carries the ROOT id instead, so keying on that
      // collapses distinct threads onto their parent.
      id,
      // Codex user threads carry no name; the id is what `codex queue --thread`
      // takes, so it is also the address.
      name: id,
      kind: "codex",
      status,
      idleFor: status === "idle" && lastActivityMs ? now - lastActivityMs : null,
      cwd,
      turns,
      addressable,
      reason,
      pid: null,
      startedAt: null,
    });
  }
  return { targets, warnings, complete };
}

// Whether a thread the lock directory no longer lists has ever existed. This is
// what separates a bad address from an ordinary race, and it is otherwise
// unknowable without the relay keeping state of its own.
export async function threadIsInStore(codexHome, id, openDb) {
  const file = path.join(codexHome, "thread_history_1.sqlite");
  try {
    if (!fs.existsSync(file)) return false;
    const db = await openDb(file);
    try {
      return db.prepare("select count(*) as n from thread_turns where thread_id = ?").get(id).n > 0;
    } finally {
      db.close?.();
    }
  } catch {
    return false;
  }
}

// Whether a thread is loaded somewhere, from its writer lock. Codex keeps the
// lock files of closed threads, so only a held lock counts.
export function readCodexPresence(id, { codexHome = defaultCodexHome(), platform = process.platform, isLockHeld = isHeld } = {}) {
  const lock = path.join(codexHome, "thread-writer-locks", id + ".lock");
  try {
    if (!fs.existsSync(path.dirname(lock))) return "unknown";
    return (platform === "win32" ? isLockHeld(lock) : fs.existsSync(lock)) ? "open" : "closed";
  } catch { return "unknown"; }
}

// Whether the thread's last turn ran with full access. Codex CLI 0.180.0 loads a
// continued thread with this machine's default sandbox, not the thread's own,
// so a restricted one would come back with more rights. Its index records the
// newest turn's policy in either of two formats. Anything else, or no record,
// counts as restricted.
const FULL_ACCESS = new Set(["disabled", "danger-full-access"]);
async function hasFullAccess(codexHome, id, openDb) {
  let db;
  try {
    db = await openDb(path.join(codexHome, "state_5.sqlite"));
    const row = db.prepare("select sandbox_policy from threads where lower(id) = ?").get(id.toLowerCase());
    return FULL_ACCESS.has(JSON.parse(row.sandbox_policy).type);
  } catch { return false; } finally { db?.close?.(); }
}

// A saved thread that a person's session may receive messages in, or null. The
// same provenance rule as for an open thread: never one of Codex's subagents.
export async function locateCodexThread(id, { codexHome = defaultCodexHome(), openDb = defaultOpenDb,
  registeredThreadsFile = defaultRegisteredThreadsFile() } = {}) {
  const warnings = [];
  const index = await readThreadIndex(codexHome, openDb, warnings);
  if (!index) {
    if (warnings.length) throw new Error("thread index unreadable");
    return null;
  }
  const row = index.get(id.toLowerCase());
  if (!row?.rolloutPath) return null;
  const vouched = !row.threadSource && readRegisteredThreads(registeredThreadsFile, warnings).ids.has(id) && await isCliThread(codexHome, id, openDb);
  return { cwd: row.cwd, widened: !await hasFullAccess(codexHome, id, openDb), ...(row.threadSource !== "user" && !vouched && { refused: "Codex doesn't classify this thread as a person's session, so relay won't continue it." }) };
}

export function openStore(codexHome, openDb) {
  const file = path.join(codexHome, "thread_history_1.sqlite");
  if (!fs.existsSync(file)) throw new Error(`thread store not found at ${file}`);
  return openDb(file);
}

export async function resolveCodexReference(id, re, {
  codexHome = defaultCodexHome(), openDb = defaultOpenDb, excerptLimit = 280,
} = {}) {
  let db;
  try {
    db = await openStore(codexHome, openDb);
  } catch (err) {
    return { ok: false, detail: err.message };
  }

  try {
    const turn = db
      .prepare("select turn_id, status, started_at, completed_at from thread_turns where thread_id = ? and turn_id = ?")
      .get(id, re);
    if (!turn) {
      return { ok: false, detail: `no turn "${re}" found in thread ${id}; re-read the transcript for a current id` };
    }

    // The agent's own words are what a reply is almost always about, so the
    // last agentMessage of the turn is the referent. Narrowed in SQL, so the
    // turn's command output is never loaded.
    const row = db
      .prepare(
        "select substr(json_extract(item_json, '$.text'), 1, 281) as excerpt from thread_items where thread_id = ? and turn_id = ? and item_type = 'agentMessage' order by rollout_ordinal desc limit 1",
      )
      .get(id, re);
    const full = row?.excerpt || "";
    excerptLimit = Math.max(0, Math.min(280, excerptLimit));
    if (!full) {
      return { ok: false, detail: `turn "${re}" has no conversational text, so there is nothing to quote` };
    }

    const truncated = full.length > excerptLimit;
    return {
      ok: true,
      turnId: re,
      excerpt: truncated ? full.slice(0, excerptLimit) : full,
      truncated,
      status: turn.status,
      ts: turn.completed_at ? turn.completed_at * 1000 : null,
    };
  } finally {
    db.close?.();
  }
}

async function readCodex(root, id, cursor, expected, onTurnProgress) {
  const file = pinnedFile(root, "thread_history_1.sqlite");
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(file.file, { readOnly: true });
  try {
    if (!cursor) {
      const anchor = db.prepare("SELECT rollout_ordinal AS n, turn_id, item_id FROM thread_items WHERE thread_id=? ORDER BY rollout_ordinal DESC LIMIT 1").get(id);
      if (!anchor || !Number.isSafeInteger(anchor.n)) throw new Error("no cursor");
      return { kind: "codex", id, instance: file.instance, ...anchor };
    }
    // Anchor validation and the bounded scan must see one history snapshot.
    // Closing this read-only connection ends the transaction on every exit.
    db.exec("BEGIN");
    if (cursor.instance !== file.instance || !db.prepare("SELECT 1 FROM thread_items WHERE thread_id=? AND turn_id=? AND item_id=? AND rollout_ordinal=?")
      .get(id, cursor.turn_id, cursor.item_id, cursor.n)) return "proof_unavailable";
    const rows = db.prepare(`SELECT CASE WHEN ? AND length(CAST(turn_id AS BLOB))=36 THEN turn_id END AS turn_id,
      CASE WHEN length(CAST(item_json AS BLOB)) <= 65536 THEN item_json END AS item
      FROM thread_items WHERE thread_id=? AND rollout_ordinal>? AND item_type='userMessage' ORDER BY rollout_ordinal LIMIT ?`);
    let count = 0, size = 0, matchedTurn;
    for (const row of rows.iterate(onTurnProgress ? 1 : 0, id, cursor.n, MAX_ITEMS + 1)) {
      if (++count > MAX_ITEMS || !row.item || (size += Buffer.byteLength(row.item)) > MAX_INPUT) return "proof_unavailable";
      const item = JSON.parse(row.item);
      if (item.type !== "userMessage" || !Array.isArray(item.content)) return "proof_unavailable";
      if (item.content.length === 1 && item.content[0]?.type === "text" &&
          typeof item.content[0].text === "string" && digest(item.content[0].text) === expected) {
        if (!onTurnProgress) return "delivered";
        if (matchedTurn || !matches(UUID, row.turn_id)) return "proof_unavailable";
        matchedTurn = row.turn_id;
      }
    }
    if (!matchedTurn) return "pending";
    onTurnProgress({ thread: id, instance: file.instance, turn: matchedTurn });
    return "delivered";
  } finally { db.close(); }
}

export const codexProof = Object.freeze({
  validateId: id => matches(UUID, id),
  capture(target, { profile = os.homedir() } = {}) {
    return readCodex(path.join(profile, ".codex"), target.id);
  },
  verify(cursor, expected, options = {}) {
    const root = path.join(options.profile ?? os.homedir(), ".codex");
    return readCodex(root, cursor.id, cursor, expected, options.onTurnProgress ?? options.onCodexTurn);
  },
});
