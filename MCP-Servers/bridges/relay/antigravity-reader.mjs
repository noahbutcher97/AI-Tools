// Antigravity inventory reader (paired with antigravity-adapter.mjs for held-queue delivery).
//
// Each conversation gets <root>/presence/<conversationId>.lock. The files stay
// behind after the process exits, so existence says nothing: a conversation is
// live while a process still holds its lock open.
// The desktop app holds the lock only while a conversation is open in it.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOTS = Object.freeze(["antigravity-cli", "antigravity"]); // CLI and desktop app
const CONVERSATION = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.lock$/;
// libuv's UV_FS_O_EXLOCK: open with no sharing. It fails while anyone else has
// the file open and writes nothing.
const NO_SHARING = 0x10000000;

export function isHeld(file) {
  try {
    fs.closeSync(fs.openSync(file, fs.constants.O_RDONLY | NO_SHARING));
    return false;
  } catch (err) {
    if (err.code === "EBUSY") return true;
    if (err.code === "ENOENT") return false;
    throw err;
  }
}

async function defaultOpenDb(file) {
  const { DatabaseSync } = await import("node:sqlite");
  return new DatabaseSync(file, { readOnly: true });
}

function workspaceOf(uris) {
  try {
    return fileURLToPath(JSON.parse(uris)[0]);
  } catch {
    return null;
  }
}

function statusOf(row) {
  if (row.not_fully_idle || /RUNNING$/.test(row.status)) return "busy";
  return /IDLE$/.test(row.status) ? "idle" : "unknown";
}

async function describe(dir, ids, openDb) {
  const db = await openDb(path.join(dir, "conversation_summaries.db"));
  try {
    const find = db.prepare("select title, status, not_fully_idle, workspace_uris, parent_conversation_id from conversation_summaries where conversation_id = ?");
    return new Map(ids.map(id => [id, find.get(id)]));
  } finally {
    db.close?.();
  }
}

export function createAntigravityReader({
  geminiHome = path.join(os.homedir(), ".gemini"), platform = process.platform, openDb = defaultOpenDb,
} = {}) {
  return {
    kind: "antigravity",
    async enumerate() {
      const targets = [];
      const warnings = [];
      let complete = true;
      for (const root of ROOTS) {
        const dir = path.join(geminiHome, root);
        let entries;
        try {
          entries = fs.readdirSync(path.join(dir, "presence"));
        } catch (err) {
          if (err.code === "ENOENT") continue;
          warnings.push(`${root} presence directory unreadable (${err.code})`);
          complete = false;
          continue;
        }
        const locks = entries.filter(entry => CONVERSATION.test(entry));
        if (!locks.length) continue;
        if (platform !== "win32") {
          warnings.push(`${root} liveness can only be tested on Windows`);
          complete = false;
          continue;
        }
        const live = [];
        for (const entry of locks) {
          try {
            if (isHeld(path.join(dir, "presence", entry))) live.push(CONVERSATION.exec(entry)[1]);
          } catch (err) {
            warnings.push(`${root} lock could not be tested (${err.code})`);
            complete = false;
          }
        }
        if (!live.length) continue;
        let summaries = new Map();
        try {
          summaries = await describe(dir, live, openDb);
        } catch {
          warnings.push(`${root} conversation summaries unreadable; workspace and activity unknown`);
        }
        for (const id of live) {
          const row = summaries.get(id);
          if (row?.parent_conversation_id) continue; // a subagent, not a peer
          targets.push({
            id,
            cwd: row ? workspaceOf(row.workspace_uris) : null,
            status: row ? statusOf(row) : "unknown",
            title: row?.title || null,
          });
        }
      }
      return { targets, warnings, complete };
    },
  };
}
