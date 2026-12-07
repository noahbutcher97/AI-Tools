import assert from "node:assert/strict";
import { test } from "node:test";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { DISCORD_TOOL_NAMES } from "./tools.mjs";

const bridgeDir = dirname(fileURLToPath(import.meta.url));

test("Discord MCP server registers the expected tool surface", async () => {
  const client = new Client({ name: "discord-server-test", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["server.mjs"],
    cwd: bridgeDir,
    env: {
      ...process.env,
      DISCORD_BOT_TOKEN: "test-token",
      DISCORD_ALLOWED_GUILD_IDS: "123456789012345678",
    },
    stderr: "pipe",
  });

  await client.connect(transport);
  try {
    const result = await client.listTools();
    assert.deepEqual(
      result.tools.map((tool) => tool.name).sort(),
      [...DISCORD_TOOL_NAMES].sort(),
    );
  } finally {
    await client.close();
  }
});
