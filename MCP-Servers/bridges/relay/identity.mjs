import { CODEX_META_KEY } from "./codex-adapter.mjs";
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

// The namespace key is ALLOW-LISTED even though the fields inside it are not.
// A host inventing a different key gets no trust and yields no origin, which is
// the safe default and what makes the deny-list inside acceptable (spec 4.4b).
export { CODEX_META_KEY };

export function detectRequestOrigin(extra) {
  if (!isObject(extra) || !isObject(extra._meta)) return null;
  const meta = extra._meta;
  const turn = isObject(meta[CODEX_META_KEY]) ? meta[CODEX_META_KEY] : null;

  // The namespaced field is authoritative; the top-level one is a fallback.
  // Both carried the same value when measured 2026-08-26.
  const id =
    (turn && typeof turn.thread_id === "string" && turn.thread_id) ||
    (typeof meta.threadId === "string" && meta.threadId) ||
    null;
  if (!id) return null;

  return { id, provider: "codex", channel: "request-metadata", host: turn || {} };
}

// An explicit allow-list, never a prefix scan: CLAUDE_CODE_MESSAGING_TOKEN sits
// in this same namespace and is pipe-secret material (safety discipline 4).
const IDENTITY_VARS = [
  ["CODEX_THREAD_ID", "codex"],
  ["CODEX_SESSION_ID", "codex"],
  ["CLAUDE_CODE_SESSION_ID", "claude"],
  ["ANTIGRAVITY_CONVERSATION_ID", "antigravity"],
];

function fromEnvironment(env) {
  for (const [name, provider] of IDENTITY_VARS) {
    const value = env ? env[name] : undefined;
    if (value) return { id: value, provider, channel: "environment", host: {} };
  }
  return null;
}

// Returns null rather than a null-filled object, matching the optional-chaining
// idiom at both call sites.
export function resolveCallerIdentity({ env = process.env, extra = null } = {}) {
  const fromRequest = detectRequestOrigin(extra);
  const fromEnv = fromEnvironment(env);

  // The two are not expected to co-occur: a Codex-spawned server has no
  // identity in its environment, a Claude-spawned one receives no Codex turn
  // metadata. Agreement reports the per-call channel, being the one that cannot
  // go stale. DISAGREEMENT claims nothing at all: two channels that should
  // never both speak, contradicting each other, is a condition this design did
  // not anticipate, and an unanticipated condition is the worst moment to stamp
  // VERIFIED on whichever value a tiebreak happens to select (spec 4.4a).
  if (fromRequest && fromEnv && fromRequest.id !== fromEnv.id) return null;
  return fromRequest || fromEnv;
}

// A watch activates an issued grant. Require the provider-specific evidence
// for this entry point, and agreement across all populated identity fields.
export function resolveWatchCaller(channel, { env = process.env, extra } = {}) {
  const identity = channel === "cli" ? fromEnvironment(env) : detectRequestOrigin(extra);
  if (!identity) return null;
  if (channel === "mcp") {
    const meta = extra?._meta;
    if (meta?.[CODEX_META_KEY]?.thread_id !== identity.id ||
        (meta.threadId !== undefined && meta.threadId !== identity.id)) return null;
  } else if (channel !== "cli") return null;
  for (const [name, provider] of IDENTITY_VARS) {
    const id = env?.[name];
    if (id && (id !== identity.id || provider !== identity.provider)) return null;
  }
  return identity;
}
