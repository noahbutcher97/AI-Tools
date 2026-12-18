// Host request-metadata filtering and schema-drift detection (spec 4.4b, 4.4c).
// Pure leaf module: zero local provider imports and zero provider literals.

export function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Names are unconstrained; shape and size are not (spec 4.4b). Passing unknown
// names through keeps new scalar fields from decaying while refusing nested
// objects and arrays where a key-name deny-list could miss a credential.
export const HOST_META_DENY = [
  "token", "secret", "password", "passwd", "apikey", "key", "auth",
  "credential", "bearer", "cookie", "session", "jwt", "signature", "sig", "private",
];

// Bounded per-send header budget (measured metadata is ~300 bytes).
export const HOST_META_MAX_BYTES = 2048;

export function isDenied(name) {
  const flat = String(name).toLowerCase().replace(/[^a-z0-9]/g, "");
  return HOST_META_DENY.some((needle) => flat.includes(needle));
}

export function buildHostMetadata(raw) {
  const kept = {};
  const dropped = [];
  if (!isObject(raw)) return { kept, dropped, overflow: false };

  for (const [name, value] of Object.entries(raw)) {
    const scalar = typeof value === "string" || typeof value === "number" || typeof value === "boolean";
    if (!scalar || isDenied(name)) {
      dropped.push(name);
      continue;
    }
    kept[name] = value;
  }
  dropped.sort();

  // Applied after filtering so a dropped secret cannot push legitimate scalar
  // fields over the byte limit.
  if (Buffer.byteLength(JSON.stringify(kept), "utf8") > HOST_META_MAX_BYTES) {
    return { kept: {}, dropped, overflow: true };
  }
  return { kept, dropped, overflow: false };
}

// Baseline scalar keys observed in host turn metadata (spec 4.4b, 4.4c).
export const KNOWN_HOST_KEYS = new Set([
  "thread_id", "turn_id", "turn_started_at_unix_ms", "thread_source",
  "model", "reasoning_effort", "sandbox", "sandbox_mode",
  "node_repl_disabled", "auto_review_enabled", "node_repl_auto_review_required",
]);

const reported = new Set();

export function newHostKeys(kept) {
  const fresh = [];
  for (const name of Object.keys(kept || {})) {
    if (KNOWN_HOST_KEYS.has(name) || reported.has(name)) continue;
    reported.add(name);
    fresh.push(name);
  }
  return fresh.sort();
}
