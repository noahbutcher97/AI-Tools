import assert from "node:assert/strict";
import { test } from "node:test";

import {
  escapeHtml,
  handleAuthorizeGet,
  handleAuthorizePost,
  handleGitHubCallback,
  resolveScopesForAuthRequest,
} from "../src/oauth-handler.mjs";

const baseEnv = {
  GITHUB_CLIENT_ID: "gh-client-1",
  GITHUB_CLIENT_SECRET: "gh-secret-1",
  ALLOWED_GITHUB_USER_ID: "987654321",
};

test("resolveScopesForAuthRequest maps resource and guarantees offline_access", () => {
  assert.deepEqual(
    resolveScopesForAuthRequest({ resource: "https://hub.example/read-post/mcp", scope: [] }),
    ["hub:read-post", "offline_access"],
  );
  assert.deepEqual(
    resolveScopesForAuthRequest({ resource: "https://hub.example/write-deploy/mcp", scope: ["hub:write-deploy", "evil:scope"] }),
    ["hub:write-deploy", "offline_access"],
  );
});

test("handleAuthorizeGet escapes untrusted client metadata and sets strict CSP", async () => {
  const oauthApi = {
    async parseAuthRequest() {
      return {
        clientId: "client-1",
        redirectUri: "http://127.0.0.1:4321/cb",
        resource: "https://hub.example/write-deploy/mcp",
        scope: ["hub:write-deploy"],
        state: "st-1",
      };
    },
    async describeConsent() {
      return {
        clientId: "client-1",
        clientName: '<script>alert("xss")</script>',
        redirectHost: "127.0.0.1:4321",
        redirectIsLoopback: true,
        scope: ["hub:write-deploy"],
      };
    },
    async beginConsent() {
      return {
        handle: "consent-handle-1",
        headers: new Headers({ "Set-Cookie": "__Host-oauth-consent=abc; Path=/; Secure" }),
      };
    },
  };

  const resp = await handleAuthorizeGet(new Request("https://hub.example/authorize"), baseEnv, oauthApi);
  assert.equal(resp.status, 200);
  const html = await resp.text();
  assert.ok(!html.includes("<script>alert"), "must escape untrusted client name");
  assert.ok(html.includes(escapeHtml('<script>alert("xss")</script>')));
  assert.ok(html.includes("Privileged connector requested"));
  assert.ok(html.includes("loopback"));
  assert.match(resp.headers.get("Content-Security-Policy") || "", /frame-ancestors 'none'/);
  assert.doesNotMatch(resp.headers.get("Content-Security-Policy") || "", /form-action/);
});

test("handleAuthorizePost returns 400 instead of crashing on expired or replayed consent", async () => {
  const oauthApi = {
    async approveConsent() {
      const err = new Error("expired");
      err.code = "invalid_request";
      err.description = "This authorization expired or was already used; start again";
      throw err;
    },
  };
  const form = new FormData();
  form.set("handle", "used-handle");
  form.set("decision", "approve");
  const resp = await handleAuthorizePost(
    new Request("https://hub.example/authorize", { method: "POST", body: form }),
    baseEnv,
    oauthApi,
    "https://hub.example",
  );
  assert.equal(resp.status, 400);
  assert.match(await resp.text(), /expired or already used/i);
});

test("handleAuthorizePost redirects to GitHub on approve and denies cleanly on deny", async () => {
  const oauthApi = {
    async denyConsent() {
      return {
        request: { clientId: "client-1" },
        headers: new Headers({ Location: "https://client.example/cb?error=access_denied" }),
      };
    },
    async approveConsent() {
      return {
        request: {
          clientId: "client-1",
          redirectUri: "https://client.example/cb",
          resource: "https://hub.example/read-post/mcp",
          scope: ["hub:read-post"],
          state: "st-1",
        },
        headers: new Headers({ "Set-Cookie": "__Host-oauth-consent=; Max-Age=0" }),
      };
    },
    async beginUpstream(_req, opts) {
      const headers = new Headers(opts.headers);
      headers.append("Set-Cookie", "__Host-oauth-upstream=xyz; Path=/; Secure");
      return { state: "upstream-state-1", headers };
    },
  };

  const denyForm = new FormData();
  denyForm.set("handle", "h1");
  denyForm.set("decision", "deny");
  const denyResp = await handleAuthorizePost(
    new Request("https://hub.example/authorize", { method: "POST", body: denyForm }),
    baseEnv,
    oauthApi,
    "https://hub.example",
  );
  assert.equal(denyResp.status, 302);
  assert.match(denyResp.headers.get("Location") || "", /error=access_denied/);

  const approveForm = new FormData();
  approveForm.set("handle", "h2");
  approveForm.set("decision", "approve");
  const approveResp = await handleAuthorizePost(
    new Request("https://hub.example/authorize", { method: "POST", body: approveForm }),
    baseEnv,
    oauthApi,
    "https://hub.example",
  );
  assert.equal(approveResp.status, 302);
  const ghLoc = new URL(approveResp.headers.get("Location"));
  assert.equal(ghLoc.origin, "https://github.com");
  assert.equal(ghLoc.searchParams.get("state"), "upstream-state-1");
  assert.equal(ghLoc.searchParams.get("redirect_uri"), "https://hub.example/oauth/github/callback");
});

test("handleGitHubCallback rejects non-owner GitHub accounts with 403 and issues grant for owner", async () => {
  let completedCalls = [];
  const oauthApi = {
    async finishUpstream() {
      return {
        request: {
          clientId: "client-1",
          redirectUri: "https://client.example/cb",
          resource: "https://hub.example/read-post/mcp",
          scope: ["hub:read-post"],
          state: "st-1",
        },
        data: { grantedScopes: ["hub:read-post", "offline_access"] },
        headers: new Headers(),
      };
    },
    async completeAuthorization(opts) {
      completedCalls.push(opts);
      return { redirectTo: "https://client.example/cb?code=authcode-1&state=st-1" };
    },
  };

  // Non-owner user ID must be rejected with 403 and never issue a grant
  const nonOwnerFetch = async (url) => {
    if (String(url).includes("access_token")) {
      return new Response(JSON.stringify({ access_token: "gho_123" }), { status: 200 });
    }
    return new Response(JSON.stringify({ id: 111111111, login: "intruder" }), { status: 200 });
  };
  const deniedResp = await handleGitHubCallback(
    new Request("https://hub.example/oauth/github/callback?code=c1&state=s1"),
    baseEnv,
    oauthApi,
    "https://hub.example",
    { fetchImpl: nonOwnerFetch },
  );
  assert.equal(deniedResp.status, 403);
  assert.equal(completedCalls.length, 0);

  // Matching owner user ID succeeds with colon-free userId and offline_access scope
  const ownerFetch = async (url) => {
    if (String(url).includes("access_token")) {
      return new Response(JSON.stringify({ access_token: "gho_owner" }), { status: 200 });
    }
    return new Response(JSON.stringify({ id: 987654321, login: "noahbutcher97" }), { status: 200 });
  };
  const okResp = await handleGitHubCallback(
    new Request("https://hub.example/oauth/github/callback?code=c2&state=s2"),
    baseEnv,
    oauthApi,
    "https://hub.example",
    { fetchImpl: ownerFetch },
  );
  assert.equal(okResp.status, 302);
  assert.equal(okResp.headers.get("Location"), "https://client.example/cb?code=authcode-1&state=st-1");
  assert.equal(completedCalls.length, 1);
  assert.equal(completedCalls[0].userId, "github-987654321");
  assert.ok(!completedCalls[0].userId.includes(":"), "userId must never contain ':' for workers-oauth-provider");
  assert.deepEqual(completedCalls[0].scope, ["hub:read-post", "offline_access"]);
});
