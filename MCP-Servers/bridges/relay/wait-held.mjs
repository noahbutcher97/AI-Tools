import { setTimeout as delay } from "node:timers/promises";

import { allInstalledAdapters, pickupHeldMessages } from "./installed-readers.mjs";

// For a session that no outside message can wake: run as its background command,
// this ends when a message is held for it, and the end gives the session a turn.
// It takes nothing out of the queue. It also ends once the session's window has
// closed, so that no waiting process is left behind. One look isn't proof: the second follows right away,
// before a quickly reopened window can hide that the first one is gone.
export async function waitForHeldMessages({ id, adapter, adapters = allInstalledAdapters, look = pickupHeldMessages,
  pauseMs = 2000, presenceEvery = 8, pause = delay, ...options }) {
  const presence = adapters.find(row => row.kind === adapter)?.closed?.presence;
  const no = (cause, detail) => ({ ok: false, cause, detail });
  if (!presence) return no("unsupported_adapter", `Relay can't tell when a session of adapter "${adapter}" closes, so it doesn't wait for one.`);
  for (let round = 0, closed = 0, unknown = 0, failed = 0; ; round++) {
    const found = await look({ ...options, id, adapter, peek: true });
    if (found.ok && (found.messages.length || found.remaining)) return found;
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
