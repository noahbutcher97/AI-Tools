# Discord MCP Bridge

Discord MCP bridge for guild, channel, message, thread, role, member, webhook, invite, and REST API v10 operations using a Discord bot token.

The tool definitions live in `tools.mjs` (`registerDiscordTools(server, config, options)`) with zero filesystem dependencies so both the local stdio server (`server.mjs`) and the remote hub (`MCP-Servers/hub/`) share one implementation.

## Requirements

- Node.js 18 or newer.
- A Discord application with a bot user.
- The bot installed into each target server with the permissions needed for your workflow.

## Discord Setup

1. Open the Discord Developer Portal: https://discord.com/developers/applications
2. Create or open an application.
3. Open the Bot page and copy the bot token.
4. Store the token through the AI-Tools installer (`.mcp.local.json`) or Worker secrets. Do not commit it.
5. Open Installation or OAuth2 settings and install the bot into target servers with the permissions you want it to exercise.
6. Optionally set `DISCORD_ALLOWED_GUILD_IDS` to a comma-separated list of server IDs to restrict guild-scoped operations. Leave unset to allow all guilds the bot belongs to.

## Message Content & Privileged Intents

Discord can omit message content or guild member lists unless the bot has the matching Privileged Gateway Intents (`MESSAGE_CONTENT`, `GUILD_MEMBERS`) enabled in the Discord Developer Portal and channel permissions. `discord_get_channel_messages` adds a warning when messages return with empty content and no embeds or attachments.

## Tools

- `connection_info`: show authenticated bot identity and configured guild allowlist.
- `discord_list_guilds`: list guilds the bot belongs to and mark allowlist status.
- `discord_get_guild`: inspect guild details, scheduled events, or audit logs.
- `discord_get_guild_channels`: list channels in one guild.
- `discord_get_channel`: get one channel by ID.
- `discord_manage_channel`: create, edit, or delete channels/categories and permission overwrites.
- `discord_get_channel_messages`: read recent channel messages.
- `discord_get_message`: get a single message by ID.
- `discord_send_message`: send a message (text, embeds, replies, optional mentions).
- `discord_edit_message`: edit an existing bot message.
- `discord_delete_message`: delete one message or bulk-delete 2–100 recent messages.
- `discord_manage_pins`: list, pin, or unpin channel messages.
- `discord_manage_reactions`: add, remove, or list reactions on a message.
- `discord_manage_threads`: create threads/forum posts, list active/archived threads, join/leave, and manage thread members.
- `discord_manage_webhooks`: list, create, or delete channel webhooks.
- `discord_manage_roles`: list, create, edit, or delete guild roles and assign/remove roles on members.
- `discord_manage_members`: list, search, get, or modify guild members (nickname, roles, timeout, mute, deaf).
- `discord_manage_invites`: list, create, or delete channel/guild invites.
- `discord_request`: generic Discord REST API v10 passthrough for any endpoint the bot's Discord permissions allow.

`discord_send_message` and `discord_edit_message` suppress mentions by default (`allowed_mentions: { "parse": [] }`). Set `allowMentions: true` and pass `allowedMentionsJson` when mention parsing is intentional.

## Installer Fields

- `DISCORD_BOT_TOKEN`: required secret. Stored in `.mcp.local.json`.
- `DISCORD_ALLOWED_GUILD_IDS`: optional public allowlist. Stored in `.mcp.json`.

## Verification

Run local tests:

```powershell
cd MCP-Servers/bridges/discord
npm test
npm audit --omit=dev --audit-level=moderate
```

## References

- Discord OAuth2 and permissions: https://docs.discord.com/developers/platform/oauth2-and-permissions
- Discord bot setup: https://docs.discord.com/developers/quick-start/getting-started
- Discord rate limits: https://docs.discord.com/developers/topics/rate-limits
