import assert from "node:assert/strict";
import { test } from "node:test";

import {
  buildProtectedResourceMetadata,
  buildUnauthorizedResponse,
  detectStaticHubKeyTier,
  extractBearerToken,
  oauthScopeAllowsTier,
  parseTierFromMcpPath,
  timingSafeEqualSecrets,
  verifyStaticBearerForTier,
} from "../src/auth.mjs";

test("timingSafeEqualSecrets matches identical secrets and rejects mismatches", async () => {
  assert.equal(await timingSafeEqualSecrets("hub_rp_secret123", "hub_rp_secret123"), true);
  assert.equal(await timingSafeEqualSecrets("hub_rp_secret123", "hub_rp_secret124"), false);
  assert.equal(await timingSafeEqualSecrets("short", "much-longer-secret"), false);
});

test("extractBearerToken parses Authorization Bearer headers case-insensitively", () => {
  const req = new Request("https://hub.example/read-post/mcp", {
    headers: { Authorization: "bearer hub_rp_abc123" },
  });
  assert.equal(extractBearerToken(req), "hub_rp_abc123");
  assert.equal(extractBearerToken(new Request("https://hub.example/read-post/mcp")), null);
});

test("verifyStaticBearerForTier enforces strict tier isolation and rotation", async () => {
  const env = {
    HUB_BEARER_READ_POST: "hub_rp_current",
    HUB_BEARER_READ_POST_PREVIOUS: "hub_rp_previous",
    HUB_BEARER_WRITE_DEPLOY: "hub_wd_current",
  };

  const okCurrent = await verifyStaticBearerForTier("hub_rp_current", "read-post", env);
  assert.equal(okCurrent.ok, true);
  assert.equal(okCurrent.authMode, "static-bearer");

  const okPrev = await verifyStaticBearerForTier("hub_rp_previous", "read-post", env);
  assert.equal(okPrev.ok, true);

  // Cross-tier keys must fail with 403 insufficient_scope
  const crossRpToWd = await verifyStaticBearerForTier("hub_rp_current", "write-deploy", env);
  assert.equal(crossRpToWd.ok, false);
  assert.equal(crossRpToWd.status, 403);
  assert.equal(crossRpToWd.error, "insufficient_scope");

  const crossWdToRp = await verifyStaticBearerForTier("hub_wd_current", "read-post", env);
  assert.equal(crossWdToRp.ok, false);
  assert.equal(crossWdToRp.status, 403);

  // Wrong secret on right prefix fails with 401
  const wrongSecret = await verifyStaticBearerForTier("hub_rp_wrong", "read-post", env);
  assert.equal(wrongSecret.ok, false);
  assert.equal(wrongSecret.status, 401);

  // Disabled static bearer fails with 401
  const disabled = await verifyStaticBearerForTier("hub_rp_current", "read-post", {});
  assert.equal(disabled.ok, false);
  assert.equal(disabled.status, 401);
  assert.equal(disabled.error, "static_bearer_disabled");
});

test("detectStaticHubKeyTier ignores non-hub tokens so OAuth tokens pass through", () => {
  assert.equal(detectStaticHubKeyTier("hub_rp_123"), "read-post");
  assert.equal(detectStaticHubKeyTier("hub_wd_123"), "write-deploy");
  assert.equal(detectStaticHubKeyTier("github-123:grant-1:opaque-oauth-token"), null);
});

test("oauthScopeAllowsTier enforces per-tier scopes", () => {
  assert.equal(oauthScopeAllowsTier(["hub:read-post", "offline_access"], "read-post"), true);
  assert.equal(oauthScopeAllowsTier(["hub:read-post", "offline_access"], "write-deploy"), false);
  assert.equal(oauthScopeAllowsTier("hub:write-deploy offline_access", "write-deploy"), true);
  assert.equal(oauthScopeAllowsTier("hub:write-deploy", "read-post"), false);
});

test("RFC 9728 metadata and 401 challenge point to tier-specific resource", async () => {
  const meta = buildProtectedResourceMetadata("https://hub.example", "read-post");
  assert.equal(meta.resource, "https://hub.example/read-post/mcp");
  assert.deepEqual(meta.authorization_servers, ["https://hub.example"]);
  assert.deepEqual(meta.scopes_supported, ["hub:read-post", "offline_access"]);

  const resp = buildUnauthorizedResponse("https://hub.example", "write-deploy");
  assert.equal(resp.status, 401);
  assert.match(
    resp.headers.get("WWW-Authenticate") || "",
    /resource_metadata="https:\/\/hub\.example\/\.well-known\/oauth-protected-resource\/write-deploy\/mcp"/,
  );
  assert.equal(parseTierFromMcpPath("/read-post/mcp"), "read-post");
  assert.equal(parseTierFromMcpPath("/write-deploy/mcp/"), "write-deploy");
  assert.equal(parseTierFromMcpPath("/other/mcp"), null);
});
