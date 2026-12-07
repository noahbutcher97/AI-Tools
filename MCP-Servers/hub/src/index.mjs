import {
  OAuthAuthorizationServer,
  OAuthError,
  OAuthResourceServer,
  authorizationErrorRedirect,
} from "@cloudflare/workers-oauth-provider";

import { logAuditEvent } from "./audit.mjs";
import {
  detectStaticHubKeyTier,
  oauthScopeAllowsTier,
  TIER_SCOPES,
  verifyStaticBearerForTier,
} from "./auth.mjs";
import {
  handleAuthorizeGet,
  handleAuthorizePost,
  handleGitHubCallback,
} from "./oauth-handler.mjs";
import { handleMcpHttpRequest, withCorsHeaders } from "./server-factory.mjs";

const ACCESS_TOKEN_TTL_SECONDS = 3600; // 1 hour
const REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 3600; // 30 days
const REFRESH_TOKEN_IDLE_TTL_SECONDS = 30 * 24 * 3600; // 30-day rolling idle window for always-on agents (Duet, Dots)

// Cache immutable OAuth server definitions keyed by canonical origin string.
// Contains no per-request mutable state.
const originCache = new Map();

function resolveOrigin(request, env) {
  const configured = String(env?.HUB_ORIGIN || "").trim().replace(/\/+$/, "");
  if (configured) return configured;
  return new URL(request.url).origin;
}

function getOAuthServersForOrigin(origin) {
  const existing = originCache.get(origin);
  if (existing) return existing;

  const readPostResource = `${origin}/read-post/mcp`;
  const writeDeployResource = `${origin}/write-deploy/mcp`;

  const authorizationServer = new OAuthAuthorizationServer({
    issuer: origin,
    authorizeEndpoint: "/authorize",
    tokenEndpoint: "/oauth/token",
    clientRegistrationEndpoint: "/oauth/register",
    resources: [readPostResource, writeDeployResource],
    defaultResource: readPostResource,
    scopesSupported: [
      TIER_SCOPES["read-post"],
      TIER_SCOPES["write-deploy"],
      "offline_access",
    ],
    accessTokenTTL: ACCESS_TOKEN_TTL_SECONDS,
    refreshTokenTTL: REFRESH_TOKEN_TTL_SECONDS,
    refreshTokenIdleTTL: REFRESH_TOKEN_IDLE_TTL_SECONDS,
    allowPrivateUseRedirectUris: true,
    clientIdMetadataDocumentEnabled: true,
    onError(error) {
      logAuditEvent({
        event: "oauth_provider_error",
        code: error.code,
        status: error.status,
        category: error.internal?.category,
        reason: error.internal?.reason,
      });
    },
  });

  function createResourceServer(tier, resourceUrl, resourceName) {
    const requiredScope = TIER_SCOPES[tier];
    return new OAuthResourceServer({
      resourceMetadata: {
        resource: resourceUrl,
        authorization_servers: [origin],
        bearer_methods_supported: ["header"],
        resource_name: resourceName,
      },
      requiredScopes: [requiredScope],
      validateToken(env) {
        return async (resource, token) => {
          // Path 1: Static connector-scoped Bearer key (Grok API, Codex Cloud, scripts)
          if (detectStaticHubKeyTier(token)) {
            const check = await verifyStaticBearerForTier(token, tier, env);
            if (check.ok) {
              return {
                props: { authMode: "static-bearer", tier },
                audience: resource,
                scope: [requiredScope],
                userId: `static-${tier}`,
                clientId: `static-${tier}`,
              };
            }
            if (check.status === 403) {
              throw new OAuthError("insufficient_scope", {
                description: `Bearer key is not permitted on ${tier}`,
                statusCode: 403,
                requiredScopes: [requiredScope],
              });
            }
            return null;
          }

          // Path 2: OAuth 2.1 access token issued by our Authorization Server
          const validated = await authorizationServer.validateToken(resource, token, env);
          if (!validated) return null;
          if (!oauthScopeAllowsTier(validated.scope, tier)) {
            throw new OAuthError("insufficient_scope", {
              description: `OAuth token lacks required scope ${requiredScope}`,
              statusCode: 403,
              requiredScopes: [requiredScope],
            });
          }
          return validated;
        };
      },
      handler: {
        async fetch(request, env, ctx) {
          const startedAt = Date.now();
          const authMode = ctx.props?.authMode || "oauth";
          try {
            const response = await handleMcpHttpRequest(request, tier, env, { authMode });
            logAuditEvent({
              event: "mcp_request",
              tier,
              authMode,
              method: request.method,
              status: response.status,
              durationMs: Date.now() - startedAt,
            });
            return response;
          } catch (err) {
            logAuditEvent({
              event: "mcp_request_error",
              tier,
              authMode,
              method: request.method,
              durationMs: Date.now() - startedAt,
              error: err?.message || "internal_error",
            });
            return withCorsHeaders(new Response(
              JSON.stringify({ error: "internal_error", message: "MCP request failed." }),
              { status: 500, headers: { "Content-Type": "application/json" } },
            ));
          }
        },
      },
    });
  }

  const bundle = {
    authorizationServer,
    readPostServer: createResourceServer("read-post", readPostResource, "Personal MCP Hub (read-post)"),
    writeDeployServer: createResourceServer("write-deploy", writeDeployResource, "Personal MCP Hub (write-deploy)"),
  };
  originCache.set(origin, bundle);
  return bundle;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const pathname = url.pathname;
    const origin = resolveOrigin(request, env);

    // Health check (public, zero secrets)
    if (pathname === "/" || pathname === "/health") {
      return new Response(
        JSON.stringify({
          status: "ok",
          service: "ai-tools-remote-mcp-hub",
          connectors: {
            "read-post": `${origin}/read-post/mcp`,
            "write-deploy": `${origin}/write-deploy/mcp`,
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } },
      );
    }

    const { authorizationServer, readPostServer, writeDeployServer } = getOAuthServersForOrigin(origin);

    // Interactive OAuth consent & GitHub owner-pinned callback
    if (pathname === "/authorize") {
      const oauthApi = authorizationServer.getOAuthApi(env);
      if (request.method === "GET") return handleAuthorizeGet(request, env, oauthApi);
      if (request.method === "POST") return handleAuthorizePost(request, env, oauthApi, origin);
      return new Response("Method Not Allowed", { status: 405, headers: { Allow: "GET, POST" } });
    }

    if (pathname === "/oauth/github/callback" && request.method === "GET") {
      const oauthApi = authorizationServer.getOAuthApi(env);
      return handleGitHubCallback(request, env, oauthApi, origin, {
        authorizationErrorRedirect,
      });
    }

    // Protected Resource Metadata & MCP endpoints per connector tier
    if (
      pathname === "/read-post/mcp"
      || pathname.startsWith("/read-post/mcp/")
      || pathname === "/.well-known/oauth-protected-resource/read-post/mcp"
    ) {
      if (request.method === "OPTIONS") {
        return handleMcpHttpRequest(request, "read-post", env);
      }
      return readPostServer.fetch(request, env, ctx);
    }

    if (
      pathname === "/write-deploy/mcp"
      || pathname.startsWith("/write-deploy/mcp/")
      || pathname === "/.well-known/oauth-protected-resource/write-deploy/mcp"
    ) {
      if (request.method === "OPTIONS") {
        return handleMcpHttpRequest(request, "write-deploy", env);
      }
      return writeDeployServer.fetch(request, env, ctx);
    }

    // OAuth 2.1 Authorization Server endpoints:
    // /.well-known/oauth-authorization-server, /oauth/token, /oauth/register
    if (
      pathname === "/.well-known/oauth-authorization-server"
      || pathname === "/.well-known/openid-configuration"
      || pathname === "/oauth/token"
      || pathname === "/oauth/register"
    ) {
      return authorizationServer.fetch(request, env, ctx);
    }

    return new Response("Not Found", { status: 404 });
  },

  async scheduled(_controller, env) {
    const origin = String(env?.HUB_ORIGIN || "").trim().replace(/\/+$/, "");
    if (!origin) return;
    const { authorizationServer } = getOAuthServersForOrigin(origin);
    const result = await authorizationServer.purgeExpiredData(env);
    logAuditEvent({ event: "oauth_kv_purge", ...result });
  },
};
