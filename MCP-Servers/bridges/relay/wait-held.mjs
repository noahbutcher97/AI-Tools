import fs from "node:fs";
import os from "node:os";
import { setTimeout as delay } from "node:timers/promises";

import { continuing, markWait, waitFile } from "./closed-session.mjs";
import { allInstalledAdapters, pickupHeldMessages } from "./installed-readers.mjs";

// For a session that no outside message can wake: run as its background command,
// this ends when a message is held for it, and the end gives the session a turn.
// It takes nothing out of the queue. It also ends once the session's window has
// closed, so that no waiting process is left behind. One look isn't proof: the
// second follows right away, before a quickly reopened window can hide that the first one is gone.
// Its record keeps relay from continuing the session meanwhile. A session that
// relay is continuing can't wait: its run would never end. Each side writes its
// own mark before it looks for the other's.
export async function waitForHeldMessages({ id, adapter, adapters = allInstalledAdapters, look = pickupHeldMessages,
  pauseMs = 2000, presenceEvery = 8, pause = delay, profile = os.homedir(), ...options }) {
  const presence = adapters.find(row => row.kind === adapter)?.closed?.presence;
  const no = (cause, detail) => ({ ok: false, cause, detail });
  if (!presence) return no("unsupported_adapter", `Relay can't tell when a session of adapter "${adapter}" closes, so it doesn't wait for one.`);
  // Relay writes a new value here when it opens another window for this session.
  const window = () => { try { return fs.readFileSync(waitFile(profile, adapter, id), "utf8"); } catch { return null; } };
  let touch;
  const lost = () => no("storage_unavailable", "Relay can't keep the record that this session is waiting, so it doesn't wait.");
  try { touch = await markWait(profile, adapter, id); } catch { return lost(); }
  if (continuing(profile, adapter, id)) return no("continuation_running", "Relay is running this session without a window, and a wait would keep that run from ending. Finish the work and end.");
  try { return await watch(); } finally { try { touch(); } catch { /* the last one still counts */ } }

  async function watch() {
    const own = window();
    for (let round = 0, replaced = false, closed = 0, unknown = 0, failed = 0, untouched = 0; ; round++) {
      try { touch(); untouched = 0; } catch { if (++untouched > 30) return lost(); }
      // This machine slept, say, and relay took the session for closed. Ending now would wake a second copy of it,
      // and so would a message found later, which is for the window or run that replaced this one.
      if (continuing(profile, adapter, id)) { replaced = true; await pause(pauseMs); continue; }
      const found = await look({ ...options, profile, id, adapter, peek: true });
      // Read after the queue: the new value is written before that window's message is stored.
      const now = window();
      if (now !== null && now !== own) replaced = true;
      if (!replaced && found.ok && (found.messages.length || found.remaining)) return found;
      failed = found.ok ? 0 : failed + 1;
      if (failed && (found.cause !== "storage_unavailable" || failed > 30)) return found;
      if (closed || round % presenceEvery === 0) {
        const now = presence(id);
        unknown = now === "unknown" ? unknown + 1 : 0;
        if (unknown && (!round || unknown > 30)) return no("presence_unknown", "Relay can't tell whether this session's window is open, so it doesn't wait.");
        closed = now === "closed" ? closed + 1 : 0;
        if (closed > 1) return no("session_closed", "The session's window has closed.");
      }
      await pause(pauseMs);
    }
  }
}
