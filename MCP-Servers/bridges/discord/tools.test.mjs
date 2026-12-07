import assert from "node:assert/strict";
import { test } from "node:test";

import { DISCORD_TOOL_NAMES, registerDiscordTools } from "./tools.mjs";

function createFakeServer() {
  const tools = new Map();
  return {
    tools,
    tool(name, description, schema, handler) {
      tools.set(name, { name, description, schema, handler });
    },
  };
}

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    async json() { return body; },
    async text() { return JSON.stringify(body); },
  };
}

test("registerDiscordTools requires a token or injected client", () => {
  const server = createFakeServer();
  assert.throws(() => registerDiscordTools(server, {}), /requires config\.token/);
});

test("registerDiscordTools registers all expected tools without touching process.env or fs", async () => {
  const server = createFakeServer();
  const calls = [];
  registerDiscordTools(
    server,
    { token: "secret-bot-token", allowedGuildIds: "" },
    {
      credentialSource: "hub",
      fetchImpl: async (url, opts) => {
        calls.push({ url, opts });
        if (url.endsWith("/users/@me")) {
          return jsonResponse(200, { id: "1576959745233916024", username: "NoahsClaude", global_name: "Noah's Claude" });
        }
        if (url.endsWith("/channels/ch-1")) {
          return jsonResponse(200, { id: "ch-1", guild_id: "g-1" });
        }
        return jsonResponse(200, { id: "ok-1", ok: true });
      },
    },
  );

  assert.deepEqual([...server.tools.keys()].sort(), [...DISCORD_TOOL_NAMES].sort());

  const infoResult = await server.tools.get("connection_info").handler({});
  const infoText = infoResult.content[0].text;
  assert.ok(!infoText.includes("secret-bot-token"), "connection_info must never leak the bot token");
  const info = JSON.parse(infoText);
  assert.equal(info.bot.id, "1576959745233916024");
  assert.equal(info.credentialSource, "hub");
  assert.deepEqual(info.allowedGuildIds, []);

  // Embed-only send_message works
  const sendRes = await server.tools.get("discord_send_message").handler({
    channelId: "ch-1",
    embedsJson: JSON.stringify([{ title: "Hello" }]),
    allowMentions: false,
  });
  assert.equal(sendRes.isError, undefined);

  // Generic passthrough works
  const rawRes = await server.tools.get("discord_request").handler({
    path: "/guilds/g-1/emojis",
    method: "GET",
  });
  assert.equal(rawRes.isError, undefined);
  assert.ok(calls.some((c) => c.url === "https://discord.com/api/v10/guilds/g-1/emojis"));
});
