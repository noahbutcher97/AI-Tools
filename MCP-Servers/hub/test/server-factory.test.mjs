import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { DISCORD_TOOL_NAMES } from "../../bridges/discord/tools.mjs";
import { createHubServer, handleMcpHttpRequest } from "../src/server-factory.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const srcDir = resolve(__dirname, "../src");

function jsonRpcRequest(url, body) {
  return new Request(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify(body),
  });
}

test("createHubServer fails closed on read-post when DISCORD_BOT_TOKEN is missing", () => {
  assert.throws(
    () => createHubServer("read-post", {}),
    /DISCORD_BOT_TOKEN is not configured/,
  );
});

test("handleMcpHttpRequest serves stateless Streamable HTTP JSON responses for read-post and isolates write-deploy", async () => {
  const env = { DISCORD_BOT_TOKEN: "super-secret-discord-token" };
  const mockFetch = async (url) => {
    if (String(url).endsWith("/users/@me")) {
      return new Response(
        JSON.stringify({ id: "1576959745233916024", username: "NoahsClaude", global_name: "Noah's Claude" }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response(JSON.stringify([]), { status: 200, headers: { "Content-Type": "application/json" } });
  };

  // CORS preflight
  const preflight = await handleMcpHttpRequest(
    new Request("https://hub.example/read-post/mcp", { method: "OPTIONS" }),
    "read-post",
    env,
  );
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), "*");

  // tools/list on read-post exposes full Discord surface + hub_status
  const listResp = await handleMcpHttpRequest(
    jsonRpcRequest("https://hub.example/read-post/mcp", {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: {},
    }),
    "read-post",
    env,
    { fetchImpl: mockFetch, authMode: "oauth" },
  );
  assert.equal(listResp.status, 200);
  const listBody = await listResp.json();
  const readPostTools = listBody.result.tools.map((t) => t.name).sort();
  assert.deepEqual(readPostTools, [...DISCORD_TOOL_NAMES, "hub_status"].sort());

  // tools/call connection_info executes cleanly and never leaks bot token
  const callResp = await handleMcpHttpRequest(
    jsonRpcRequest("https://hub.example/read-post/mcp", {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "connection_info", arguments: {} },
    }),
    "read-post",
    env,
    { fetchImpl: mockFetch, authMode: "oauth" },
  );
  assert.equal(callResp.status, 200);
  const callText = await callResp.text();
  assert.ok(!callText.includes("super-secret-discord-token"), "must never leak bot token");
  const parsed = JSON.parse(callText);
  const inner = JSON.parse(parsed.result.content[0].text);
  assert.equal(inner.bot.id, "1576959745233916024");
  assert.equal(inner.credentialSource, "hub");

  // tools/list on write-deploy must NOT expose read-post Discord tools
  const wdListResp = await handleMcpHttpRequest(
    jsonRpcRequest("https://hub.example/write-deploy/mcp", {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/list",
      params: {},
    }),
    "write-deploy",
    env,
    { authMode: "static-bearer" },
  );
  assert.equal(wdListResp.status, 200);
  const wdBody = await wdListResp.json();
  assert.deepEqual(
    wdBody.result.tools.map((t) => t.name),
    ["hub_status"],
  );
});

test("read-post keeps search and model tools disabled unless HUB_ENABLE_* flags are true", async () => {
  const envWithSecretsOnly = {
    DISCORD_BOT_TOKEN: "secret-discord",
    BRAVE_API_KEY: "secret-brave",
    OPENAI_API_KEY: "secret-openai",
  };
  const offResp = await handleMcpHttpRequest(
    jsonRpcRequest("https://hub.example/read-post/mcp", {
      jsonrpc: "2.0",
      id: 9,
      method: "tools/list",
      params: {},
    }),
    "read-post",
    envWithSecretsOnly,
  );
  const offNames = (await offResp.json()).result.tools.map((t) => t.name);
  assert.ok(!offNames.includes("web_search"), "web_search must stay off when HUB_ENABLE_SEARCH is unset/false");
  assert.ok(!offNames.includes("ask_model"), "ask_model must stay off when HUB_ENABLE_MODELS is unset/false");
});

test("read-post registers search and model tools when Phase 2 flags and secrets are enabled and hub_status hides secrets", async () => {
  const env = {
    DISCORD_BOT_TOKEN: "secret-discord",
    HUB_ENABLE_SEARCH: "true",
    HUB_ENABLE_MODELS: "true",
    BRAVE_API_KEY: "secret-brave",
    JINA_API_KEY: "secret-jina",
    PERPLEXITY_API_KEY: "secret-pplx",
    OPENAI_API_KEY: "secret-openai",
    GEMINI_API_KEY: "secret-gemini",
  };

  const listResp = await handleMcpHttpRequest(
    jsonRpcRequest("https://hub.example/read-post/mcp", {
      jsonrpc: "2.0",
      id: 10,
      method: "tools/list",
      params: {},
    }),
    "read-post",
    env,
  );
  assert.equal(listResp.status, 200);
  const names = (await listResp.json()).result.tools.map((t) => t.name);
  for (const expected of ["web_search", "web_read", "web_research", "ask_model", "ask_models_compare", "list_provider_models"]) {
    assert.ok(names.includes(expected), `expected tool ${expected} to be registered`);
  }

  const statusResp = await handleMcpHttpRequest(
    jsonRpcRequest("https://hub.example/read-post/mcp", {
      jsonrpc: "2.0",
      id: 11,
      method: "tools/call",
      params: { name: "hub_status", arguments: {} },
    }),
    "read-post",
    env,
  );
  const statusText = await statusResp.text();
  for (const secret of Object.values(env)) {
    assert.ok(!statusText.includes(secret), "hub_status must never leak secret values");
  }
  const parsed = JSON.parse(JSON.parse(statusText).result.content[0].text);
  assert.deepEqual(parsed.enabledBridges, ["discord", "search", "models"]);
  assert.deepEqual(parsed.searchProviders.search, ["brave", "jina"]);
  assert.deepEqual(Object.keys(parsed.modelProviders).sort(), ["gemini", "openai", "perplexity"]);
});

test("hub source code never imports relay or perforce bridges", () => {
  const files = readdirSync(srcDir).filter((f) => f.endsWith(".mjs"));
  assert.ok(files.length > 0);
  for (const file of files) {
    const content = readFileSync(resolve(srcDir, file), "utf-8");
    assert.ok(!/bridges\/(relay|perforce)/.test(content), `${file} must never import relay or perforce`);
  }
});
