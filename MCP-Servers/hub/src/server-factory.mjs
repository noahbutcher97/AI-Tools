import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod/v3";

import { toolJsonResult } from "../../lib/tool-result.mjs";
import { registerDiscordTools } from "../../bridges/discord/tools.mjs";
import {
  getDiscordConfig,
  getHubFeatureFlags,
  getModelConfig,
  getSearchConfig,
  isValidTier,
} from "./config.mjs";
import { registerModelTools } from "./tools/models.mjs";
import { registerSearchTools } from "./tools/search.mjs";

const CORS_HEADERS = Object.freeze({
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, Accept, Mcp-Session-Id, Mcp-Protocol-Version",
  "Access-Control-Expose-Headers": "Mcp-Session-Id",
  "Access-Control-Max-Age": "86400",
});

export function withCorsHeaders(response) {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(CORS_HEADERS)) {
    if (!headers.has(k)) {
      headers.set(k, v);
    }
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/**
 * Create a fresh, stateless McpServer scoped strictly to one connector tier.
 * - read-post: everyday connector (Discord full perms + Search/Reader + Ask-another-model)
 * - write-deploy: isolated connector reserved for destructive/spending cloud/infra tools (Phase 3)
 */
export function createHubServer(tier, env = {}, options = {}) {
  if (!isValidTier(tier)) {
    throw new Error(`Unknown connector tier: ${tier}`);
  }

  const enabledBridges = [];
  let searchStatus = { search: [], read: [], research: [] };
  let modelProviders = {};

  const server = new McpServer({
    name: `ai-tools-hub-${tier}`,
    version: "1.1.0",
    description: tier === "read-post"
      ? "Personal remote MCP hub (read-post connector: Discord, web search/reader, and cross-model queries)."
      : "Personal remote MCP hub (write-deploy connector for privileged/spending operations).",
  });

  if (tier === "read-post") {
    const discordConfig = getDiscordConfig(env);
    if (!discordConfig && !options.discordClient) {
      throw new Error("DISCORD_BOT_TOKEN is not configured on the hub.");
    }
    registerDiscordTools(server, discordConfig || {}, {
      z,
      credentialSource: "hub",
      client: options.discordClient,
      fetchImpl: options.fetchImpl,
      sleepImpl: options.sleepImpl,
    });
    enabledBridges.push("discord");

    const flags = getHubFeatureFlags(env);
    if (flags.enableSearch) {
      const searchReg = registerSearchTools(server, getSearchConfig(env), {
        z,
        fetchImpl: options.fetchImpl,
      });
      searchStatus = {
        search: searchReg.searchProviders,
        read: searchReg.readProviders,
        research: searchReg.researchProviders,
      };
      if (searchReg.registered.length > 0) {
        enabledBridges.push("search");
      }
    }

    if (flags.enableModels) {
      const modelCfg = getModelConfig(env);
      const modelReg = registerModelTools(server, modelCfg.keys, {
        z,
        defaults: modelCfg.defaults,
        fetchImpl: options.fetchImpl,
      });
      modelProviders = modelReg.modelProviders;
      if (modelReg.registered.length > 0) {
        enabledBridges.push("models");
      }
    }
  }

  server.tool(
    "hub_status",
    "Show connector tier, enabled bridges, search providers, and model providers on this remote MCP hub (never returns secrets).",
    {},
    async () => toolJsonResult({
      tier,
      enabledBridges,
      searchProviders: searchStatus,
      modelProviders,
      authMode: options.authMode || "unknown",
    }),
  );

  return { server, enabledBridges, searchStatus, modelProviders };
}

/**
 * Handle one authenticated Streamable HTTP MCP request in stateless JSON mode.
 * Stateless JSON responses avoid long-lived SSE streams across Cloudflare Workers
 * isolate boundaries while staying compliant with the MCP Streamable HTTP spec.
 */
export async function handleMcpHttpRequest(request, tier, env = {}, options = {}) {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  let server;
  let transport;
  try {
    ({ server } = createHubServer(tier, env, options));
    transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await server.connect(transport);
    const response = await transport.handleRequest(request);
    return withCorsHeaders(response);
  } finally {
    await Promise.allSettled([
      transport?.close?.(),
      server?.close?.(),
    ]);
  }
}
