import { getStaticBearerSecretsForTier, isValidTier } from "./config.mjs";

export const TIER_KEY_PREFIXES = Object.freeze({
  "read-post": "hub_rp_",
  "write-deploy": "hub_wd_",
});

export const TIER_SCOPES = Object.freeze({
  "read-post": "hub:read-post",
  "write-deploy": "hub:write-deploy",
});

const encoder = new TextEncoder();

async function sha256(value) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(String(value)));
  return new Uint8Array(digest);
}

/**
 * Constant-time comparison of two secret strings via SHA-256 digests.
 * Uses crypto.subtle.timingSafeEqual on Cloudflare Workers and a constant-time
 * bytewise XOR loop on runtimes without SubtleCrypto.timingSafeEqual.
 */
export async function timingSafeEqualSecrets(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const [da, db] = await Promise.all([sha256(a), sha256(b)]);
  if (typeof crypto.subtle.timingSafeEqual === "function") {
    return crypto.subtle.timingSafeEqual(da, db);
  }
  if (da.length !== db.length) return false;
  let diff = 0;
  for (let i = 0; i < da.length; i += 1) {
    diff |= da[i] ^ db[i];
  }
  return diff === 0;
}

export function extractBearerToken(request) {
  const header = request.headers.get("Authorization") || "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

export function detectStaticHubKeyTier(token) {
  if (typeof token !== "string") return null;
  if (token.startsWith(TIER_KEY_PREFIXES["read-post"])) return "read-post";
  if (token.startsWith(TIER_KEY_PREFIXES["write-deploy"])) return "write-deploy";
  return null;
}

/**
 * Verify a static hub Bearer token strictly against the requested connector tier.
 * Cross-tier keys (e.g. a read-post key sent to write-deploy) are rejected with 403.
 */
export async function verifyStaticBearerForTier(token, requestedTier, env) {
  if (!isValidTier(requestedTier)) {
    return { ok: false, status: 404, error: "unknown_tier" };
  }
  const keyTier = detectStaticHubKeyTier(token);
  if (!keyTier) {
    return { ok: false, status: 401, error: "not_static_key" };
  }
  if (keyTier !== requestedTier) {
    return { ok: false, status: 403, error: "insufficient_scope" };
  }
  const configuredSecrets = getStaticBearerSecretsForTier(env, requestedTier);
  if (configuredSecrets.length === 0) {
    return { ok: false, status: 401, error: "static_bearer_disabled" };
  }
  let matched = false;
  for (const secret of configuredSecrets) {
    if (await timingSafeEqualSecrets(token, secret)) {
      matched = true;
    }
  }
  if (!matched) {
    return { ok: false, status: 401, error: "invalid_token" };
  }
  return { ok: true, tier: requestedTier, authMode: "static-bearer" };
}

export function buildProtectedResourceMetadata(origin, tier) {
  const resource = `${origin}/${tier}/mcp`;
  return {
    resource,
    authorization_servers: [origin],
    scopes_supported: [TIER_SCOPES[tier], "offline_access"],
    bearer_methods_supported: ["header"],
  };
}

export function buildUnauthorizedResponse(origin, tier, message = "Authentication required") {
  const metadataUrl = `${origin}/.well-known/oauth-protected-resource/${tier}/mcp`;
  return new Response(
    JSON.stringify({ error: "unauthorized", message }),
    {
      status: 401,
      headers: {
        "Content-Type": "application/json",
        "WWW-Authenticate": `Bearer resource_metadata="${metadataUrl}"`,
        "Cache-Control": "no-store",
      },
    },
  );
}

export function buildForbiddenResponse(error, message) {
  return new Response(
    JSON.stringify({ error, message }),
    {
      status: 403,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      },
    },
  );
}

/**
 * Parse connector tier from request pathname:
 *   /read-post/mcp  -> "read-post"
 *   /write-deploy/mcp -> "write-deploy"
 */
export function parseTierFromMcpPath(pathname) {
  const match = String(pathname || "").match(/^\/(read-post|write-deploy)\/mcp\/?$/);
  return match ? match[1] : null;
}

/**
 * Check whether an OAuth grant's granted scope list permits the requested tier.
 */
export function oauthScopeAllowsTier(scopeValue, requestedTier) {
  if (!isValidTier(requestedTier)) return false;
  const required = TIER_SCOPES[requestedTier];
  const scopes = Array.isArray(scopeValue)
    ? scopeValue
    : String(scopeValue || "").split(/\s+/).filter(Boolean);
  return scopes.includes(required);
}
