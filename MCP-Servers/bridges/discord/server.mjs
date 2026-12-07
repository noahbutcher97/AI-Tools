import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { readFileSync } from "fs";
import { dirname, resolve } from "path";
import { fileURLToPath } from "url";

import { loadBridgeConfigOrExit } from "../../lib/bridge-base.mjs";
import { registerDiscordTools } from "./tools.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(readFileSync(resolve(__dirname, "manifest.json"), "utf-8"));
loadBridgeConfigOrExit("discord", manifest.fields);

const server = new McpServer({
  name: "discord-bridge",
  version: "1.1.0",
  description: "Discord bridge for guild, channel, message, thread, role, member, and REST v10 operations using a bot token.",
});

registerDiscordTools(
  server,
  {
    token: process.env.DISCORD_BOT_TOKEN,
    allowedGuildIds: process.env.DISCORD_ALLOWED_GUILD_IDS || "",
  },
  {
    credentialSource: process.env.PROJECT_ROOT ? "PROJECT_ROOT/env" : "env",
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);
console.error("[discord-bridge] MCP server running");
