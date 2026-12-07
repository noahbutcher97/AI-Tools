import { logAuditEvent } from "./audit.mjs";
import { timingSafeEqualSecrets, TIER_SCOPES } from "./auth.mjs";
import { getGitHubOAuthConfig } from "./config.mjs";

const GITHUB_AUTHORIZE_URL = "https://github.com/login/oauth/authorize";
const GITHUB_TOKEN_URL = "https://github.com/login/oauth/access_token";
const GITHUB_USER_URL = "https://api.github.com/user";

export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function defaultErrorRedirect(authRequest, code, description) {
  const redirect = new URL(authRequest.redirectUri);
  redirect.searchParams.set("error", code);
  if (description) redirect.searchParams.set("error_description", description);
  if (authRequest.state) redirect.searchParams.set("state", authRequest.state);
  if (authRequest.issuer) redirect.searchParams.set("iss", authRequest.issuer);
  return redirect.href;
}

export function resolveScopesForAuthRequest(authRequest) {
  const requested = Array.isArray(authRequest?.scope) ? authRequest.scope : [];
  const valid = new Set([TIER_SCOPES["read-post"], TIER_SCOPES["write-deploy"], "offline_access"]);
  const filtered = requested.filter((s) => valid.has(s));

  const resource = String(authRequest?.resource || "");
  if (resource.endsWith("/write-deploy/mcp") && !filtered.includes(TIER_SCOPES["write-deploy"])) {
    filtered.push(TIER_SCOPES["write-deploy"]);
  } else if (resource.endsWith("/read-post/mcp") && !filtered.includes(TIER_SCOPES["read-post"])) {
    filtered.push(TIER_SCOPES["read-post"]);
  } else if (filtered.length === 0) {
    filtered.push(TIER_SCOPES["read-post"]);
  }

  if (!filtered.includes("offline_access")) {
    filtered.push("offline_access");
  }
  return filtered;
}

export function renderConsentPage({ description, handle, scopes, resource }) {
  const isWriteDeploy = scopes.includes(TIER_SCOPES["write-deploy"])
    || String(resource || "").endsWith("/write-deploy/mcp");
  const tierLabel = isWriteDeploy ? "write-deploy (Privileged)" : "read-post";
  const badgeColor = isWriteDeploy ? "#b91c1c" : "#0f766e";
  const clientTitle = escapeHtml(description.clientName || description.clientId);
  const clientDomain = description.clientDomain
    ? `<p class="meta"><strong>Verified client domain:</strong> ${escapeHtml(description.clientDomain)}</p>`
    : "";
  const loopbackWarn = description.redirectIsLoopback
    ? `<p class="warn">Warning: Redirects to a local loopback address (${escapeHtml(description.redirectHost)}). Confirm you initiated this sign-in on your own device.</p>`
    : "";
  const writeWarn = isWriteDeploy
    ? `<p class="warn">Privileged connector requested (<code>write-deploy</code>). Approve only for trusted environments.</p>`
    : "";
  const scopeList = scopes.map((s) => `<li><code>${escapeHtml(s)}</code></li>`).join("");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Authorize Remote MCP Hub</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #0b1020; color: #e5e7eb; margin: 0; padding: 24px; display: flex; justify-content: center; }
    .card { max-width: 460px; width: 100%; background: #111827; border: 1px solid #1f2937; border-radius: 14px; padding: 24px; box-shadow: 0 12px 32px rgba(0,0,0,0.4); }
    h1 { font-size: 1.25rem; margin: 0 0 8px; }
    .badge { display: inline-block; padding: 4px 10px; border-radius: 999px; font-size: 0.8rem; font-weight: 600; background: ${badgeColor}; color: #fff; margin-bottom: 14px; }
    .meta { font-size: 0.9rem; color: #cbd5e1; margin: 6px 0; word-break: break-word; }
    .warn { background: #451a03; border: 1px solid #d97706; color: #fde68a; border-radius: 8px; padding: 10px 12px; font-size: 0.85rem; margin: 12px 0; }
    ul { padding-left: 20px; margin: 8px 0 18px; }
    code { background: #1f2937; padding: 2px 6px; border-radius: 4px; font-size: 0.85rem; }
    .actions { display: flex; gap: 10px; margin-top: 20px; }
    button { flex: 1; padding: 12px; border-radius: 8px; border: 0; font-size: 0.95rem; font-weight: 600; cursor: pointer; }
    .approve { background: #2563eb; color: #fff; }
    .deny { background: #374151; color: #e5e7eb; }
  </style>
</head>
<body>
  <main class="card">
    <span class="badge">${escapeHtml(tierLabel)}</span>
    <h1>Authorize ${clientTitle}</h1>
    ${clientDomain}
    <p class="meta"><strong>Redirect target:</strong> ${escapeHtml(description.redirectHost)}</p>
    <p class="meta"><strong>Resource:</strong> <code>${escapeHtml(resource || "")}</code></p>
    ${writeWarn}
    ${loopbackWarn}
    <p class="meta"><strong>Requested scopes:</strong></p>
    <ul>${scopeList}</ul>
    <form method="POST" action="/authorize">
      <input type="hidden" name="handle" value="${escapeHtml(handle)}">
      <div class="actions">
        <button class="deny" type="submit" name="decision" value="deny">Deny</button>
        <button class="approve" type="submit" name="decision" value="approve">Continue with GitHub</button>
      </div>
    </form>
  </main>
</body>
</html>`;
}

export async function handleAuthorizeGet(request, env, oauthApi) {
  const gh = getGitHubOAuthConfig(env);
  if (!gh.configured) {
    return new Response("OAuth login is not configured on this Worker (missing GitHub OAuth secrets).", {
      status: 503,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }

  let authRequest;
  try {
    authRequest = await oauthApi.parseAuthRequest(request);
  } catch (err) {
    if (err?.redirectTo) {
      return Response.redirect(err.redirectTo, 302);
    }
    return new Response(`Invalid authorization request: ${err?.description || err?.message || "bad_request"}`, {
      status: 400,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }

  const [description, consent] = await Promise.all([
    oauthApi.describeConsent(authRequest),
    oauthApi.beginConsent(authRequest),
  ]);
  const scopes = resolveScopesForAuthRequest(authRequest);
  const html = renderConsentPage({
    description,
    handle: consent.handle,
    scopes,
    resource: authRequest.resource,
  });

  const headers = new Headers(consent.headers);
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  // Omit form-action so Chrome permits 302 form redirects to GitHub (approve) and client redirect_uri (deny).
  headers.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
  return new Response(html, { status: 200, headers });
}

export async function handleAuthorizePost(request, env, oauthApi, origin) {
  const gh = getGitHubOAuthConfig(env);
  if (!gh.configured) {
    return new Response("OAuth login is not configured.", { status: 503 });
  }

  const form = await request.formData();
  const handle = String(form.get("handle") || "");
  const decision = String(form.get("decision") || "deny");

  if (!handle) {
    return new Response("Missing consent handle.", { status: 400 });
  }

  try {
    if (decision !== "approve") {
      const denied = await oauthApi.denyConsent(request, handle, {
        description: "Owner declined authorization.",
      });
      logAuditEvent({ event: "oauth_consent_denied", clientId: denied.request.clientId });
      return new Response(null, { status: 302, headers: denied.headers });
    }

    const approved = await oauthApi.approveConsent(request, handle);
    const grantedScopes = resolveScopesForAuthRequest(approved.request);
    const upstream = await oauthApi.beginUpstream(approved.request, {
      data: { grantedScopes },
      headers: approved.headers,
    });

    const ghUrl = new URL(GITHUB_AUTHORIZE_URL);
    ghUrl.searchParams.set("client_id", gh.clientId);
    ghUrl.searchParams.set("redirect_uri", `${origin}/oauth/github/callback`);
    ghUrl.searchParams.set("scope", "read:user");
    ghUrl.searchParams.set("state", upstream.state);

    const headers = new Headers(upstream.headers);
    headers.set("Location", ghUrl.toString());
    headers.set("Cache-Control", "no-store");
    return new Response(null, { status: 302, headers });
  } catch (err) {
    logAuditEvent({ event: "oauth_consent_error", reason: err?.code || "invalid_consent" });
    return new Response(
      `Authorization session expired or already used (${err?.description || "please start again"}). Close this tab and click Connect again.`,
      { status: 400, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } },
    );
  }
}

export async function handleGitHubCallback(request, env, oauthApi, origin, options = {}) {
  const fetchImpl = options.fetchImpl || fetch;
  const errorRedirect = options.authorizationErrorRedirect || defaultErrorRedirect;
  const gh = getGitHubOAuthConfig(env);
  if (!gh.configured) {
    return new Response("OAuth login is not configured.", { status: 503 });
  }

  let resumed;
  try {
    resumed = await oauthApi.finishUpstream(request);
  } catch (err) {
    logAuditEvent({ event: "oauth_upstream_invalid", reason: err?.code || "invalid_state" });
    return new Response("Invalid or expired OAuth state. Please start authorization again.", {
      status: 400,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }

  const url = new URL(request.url);
  const upstreamError = url.searchParams.get("error");
  const code = url.searchParams.get("code");
  if (upstreamError || !code) {
    const redirectTo = errorRedirect(resumed.request, "access_denied", upstreamError || "Missing GitHub code");
    const headers = new Headers(resumed.headers);
    headers.set("Location", redirectTo);
    return new Response(null, { status: 302, headers });
  }

  const tokenResp = await fetchImpl(GITHUB_TOKEN_URL, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": "ai-tools-remote-mcp-hub",
    },
    body: new URLSearchParams({
      client_id: gh.clientId,
      client_secret: gh.clientSecret,
      code,
      redirect_uri: `${origin}/oauth/github/callback`,
    }).toString(),
  });

  if (!tokenResp.ok) {
    logAuditEvent({ event: "oauth_github_token_failed", status: tokenResp.status });
    return new Response("GitHub token exchange failed.", { status: 502 });
  }

  const tokenData = await tokenResp.json();
  if (!tokenData?.access_token) {
    logAuditEvent({ event: "oauth_github_token_missing" });
    return new Response("GitHub did not return an access token.", { status: 502 });
  }

  const userResp = await fetchImpl(GITHUB_USER_URL, {
    headers: {
      Authorization: `Bearer ${tokenData.access_token}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "ai-tools-remote-mcp-hub",
    },
  });

  if (!userResp.ok) {
    logAuditEvent({ event: "oauth_github_user_failed", status: userResp.status });
    return new Response("Failed to verify GitHub identity.", { status: 502 });
  }

  const githubUser = await userResp.json();
  const actualUserId = String(githubUser?.id ?? "");
  const isOwner = actualUserId.length > 0 && await timingSafeEqualSecrets(actualUserId, gh.allowedUserId);

  if (!isOwner) {
    logAuditEvent({
      event: "oauth_owner_mismatch",
      clientId: resumed.request.clientId,
    });
    return new Response("Forbidden: this GitHub account is not authorized for this personal MCP hub.", {
      status: 403,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }

  const grantedScopes = Array.isArray(resumed.data?.grantedScopes)
    ? resumed.data.grantedScopes
    : resolveScopesForAuthRequest(resumed.request);

  // Note: workers-oauth-provider requires userId to never contain ':'.
  const { redirectTo } = await oauthApi.completeAuthorization({
    request: resumed.request,
    userId: `github-${actualUserId}`,
    metadata: {
      login: githubUser.login || "owner",
      resource: resumed.request.resource || null,
    },
    scope: grantedScopes,
    props: {
      githubUserId: actualUserId,
      githubLogin: githubUser.login || "owner",
      authMode: "oauth",
    },
  });

  logAuditEvent({
    event: "oauth_grant_issued",
    clientId: resumed.request.clientId,
    resource: resumed.request.resource || null,
    scopes: grantedScopes,
  });

  const headers = new Headers(resumed.headers);
  headers.set("Location", redirectTo);
  headers.set("Cache-Control", "no-store");
  return new Response(null, { status: 302, headers });
}
