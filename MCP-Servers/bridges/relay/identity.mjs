import { builtinAdapters } from "./builtin-adapters.mjs";
import { isObject } from "./host-meta.mjs";
export * from "./host-meta.mjs";

// Resolving who is calling relay, from whichever channel the host offers.
//
// Spec 4.4a. Two channels exist and neither is universal: Claude publishes a
// session id into the environment of servers it spawns, Codex publishes a
// thread id in the metadata of every request. Both are written by the host and
// not by the calling agent, which is what makes either usable as identity.
//
// The limit that survives all of this: relay cannot authenticate its own MCP
// client. Whoever spawns a server controls both its environment and the
// metadata on its requests, so an agent able to start a process can run its own
// relay and hand it any identity. What relay guarantees is that it did not take
// the identity from the caller's arguments, not that no adversary could have
// produced it (spec 4.4a, and the risk register in section 7).

function requestOrigin(extra, adapters, watch = false) {
  if (!isObject(extra) || !isObject(extra._meta)) return null;
  let origin = null;
  for (const adapter of adapters) {
    const match = adapter.requestOrigin?.(extra._meta, watch);
    if (!match) continue;
    if (origin) return { conflict: true };
    origin = { ...match, provider: adapter.kind, channel: "request-metadata" };
  }
  return origin;
}

export function detectRequestOrigin(extra, { adapters = builtinAdapters } = {}) {
  const origin = requestOrigin(extra, adapters);
  return origin?.conflict ? null : origin;
}

// Read only explicitly recognized identity fields. A shared server's launch
// environment cannot identify an individual request.
function resolve({ env = process.env, extra, adapters = builtinAdapters }, channel) {
  if (!env || env.RELAY_SHARED_GATEWAY === "1") env = {};
  let identity = null;
  for (const adapter of adapters) {
    const match = adapter.identify?.(env);
    if (match?.conflict) return null;
    if (!match?.id) continue;
    if (identity) return null;
    identity = { id: match.id, provider: adapter.kind, channel: "environment", host: {} };
  }
  if (channel === "cli") return identity;
  const origin = requestOrigin(extra, adapters, channel === "mcp");
  if (origin?.conflict || (origin && identity &&
      (origin.id !== identity.id || origin.provider !== identity.provider))) return null;
  return channel === "mcp" ? origin : origin ?? identity;
}

export function resolveCallerIdentity(options = {}) {
  return resolve(options);
}

export function resolveWatchCaller(channel, options = {}) {
  return channel === "cli" || channel === "mcp" ? resolve(options, channel) : null;
}
