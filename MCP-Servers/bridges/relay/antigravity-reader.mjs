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

import { isHeld } from "./relay-leaf.mjs";

export const ROOTS = Object.freeze(["antigravity-cli", "antigravity"]); // CLI and desktop app
const CONVERSATION = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.lock$/;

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

// Presence of one conversation across the CLI and the desktop app. The lock
// file stays behind after a window closes, so only a held lock counts.
export function readAntigravityPresence(id, { geminiHome = path.join(os.homedir(), ".gemini"), platform = process.platform, isLockHeld = isHeld } = {}) {
  if (platform !== "win32") return "unknown";
  try {
    // No folder means this version records presence elsewhere, not that it is closed.
    if (!fs.existsSync(path.join(geminiHome, ROOTS[0], "presence"))) return "unknown";
    return ROOTS.some(root => isLockHeld(path.join(geminiHome, root, "presence", id + ".lock"))) ? "open" : "closed";
  } catch { return "unknown"; }
}

// Only the CLI's own conversations can be continued from a command line.
export async function locateAntigravityConversation(id, { geminiHome = path.join(os.homedir(), ".gemini"), openDb = defaultOpenDb } = {}) {
  const dir = path.join(geminiHome, ROOTS[0]);
  if (!fs.existsSync(path.join(dir, "conversation_summaries.db"))) return null;
  const row = (await describe(dir, [id], openDb)).get(id);
  if (!row) return null;
  return { cwd: workspaceOf(row.workspace_uris), ...(row.parent_conversation_id && { refused: "This conversation is a subagent's, not a session to send to." }) };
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
