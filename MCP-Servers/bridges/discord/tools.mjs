import { z as defaultZ } from "zod/v3";

import { toolErrorResult, toolJsonResult } from "../../lib/tool-result.mjs";
import { DiscordClient, parseAllowedMentionsInput, parseJsonInput } from "./client.mjs";

export const DISCORD_TOOL_NAMES = Object.freeze([
  "connection_info",
  "discord_list_guilds",
  "discord_get_guild",
  "discord_get_guild_channels",
  "discord_get_channel",
  "discord_manage_channel",
  "discord_get_channel_messages",
  "discord_get_message",
  "discord_send_message",
  "discord_edit_message",
  "discord_delete_message",
  "discord_manage_pins",
  "discord_manage_reactions",
  "discord_manage_threads",
  "discord_manage_webhooks",
  "discord_manage_roles",
  "discord_manage_members",
  "discord_manage_invites",
  "discord_request",
]);

function runJson(fn) {
  return async (args) => {
    try {
      const result = await fn(args || {});
      return toolJsonResult(result === null ? { ok: true } : result);
    } catch (e) {
      return toolErrorResult(e?.message || String(e));
    }
  };
}

function messageContentWarning(messages) {
  if (!Array.isArray(messages)) return null;
  const hasEmptyContent = messages.some((m) =>
    m && m.content === "" &&
    (!Array.isArray(m.embeds) || m.embeds.length === 0) &&
    (!Array.isArray(m.attachments) || m.attachments.length === 0)
  );
  return hasEmptyContent
    ? "One or more messages had empty content. Discord may omit message content unless the bot has the MESSAGE_CONTENT privileged intent and channel permissions."
    : null;
}

/**
 * Register Discord MCP tools onto an existing McpServer instance.
 * Pure Web/ESM (no fs, path, or process.env access) so local stdio and remote
 * Cloudflare Workers / Node HTTP hosts share one implementation.
 */
export function registerDiscordTools(server, config = {}, options = {}) {
  const z = options.z || defaultZ;
  const credentialSource = options.credentialSource || "env";
  const discord = options.client || new DiscordClient({
    token: config.token,
    allowedGuildIds: config.allowedGuildIds || "",
    fetchImpl: options.fetchImpl,
    sleepImpl: options.sleepImpl,
  });

  if (!options.client && !config.token) {
    throw new Error("registerDiscordTools requires config.token or options.client");
  }

  const allowedGuildIds = [...discord.allowedGuildIds];

  server.tool(
    "connection_info",
    "Show Discord bot identity and configured guild allowlist.",
    {},
    runJson(async () => {
      const bot = await discord.getCurrentUser();
      return {
        bot: {
          id: bot.id,
          username: bot.username,
          globalName: bot.global_name || null,
        },
        allowedGuildIds,
        credentialSource,
      };
    }),
  );

  server.tool(
    "discord_list_guilds",
    "List Discord guilds the bot belongs to. If an allowlist is configured, each guild is marked allowed or blocked.",
    {
      limit: z.number().optional().default(100).describe("Max guilds to return, 1-200."),
    },
    runJson(async ({ limit }) => {
      const guilds = await discord.listGuilds(limit);
      const hasAllowlist = discord.allowedGuildIds.size > 0;
      return {
        scope: hasAllowlist ? "ALLOWED_GUILD_IDS" : "ALL_BOT_GUILDS",
        warning: hasAllowlist ? null : "No DISCORD_ALLOWED_GUILD_IDS configured; guild listing includes every guild the bot can access.",
        guilds: guilds.map((g) => ({
          ...g,
          allowed: !hasAllowlist || discord.allowedGuildIds.has(g.id),
        })),
      };
    }),
  );

  server.tool(
    "discord_get_guild",
    "Get details for a Discord guild, or inspect its scheduled events or audit log.",
    {
      guildId: z.string().describe("Discord guild/server ID."),
      view: z.enum(["info", "audit_log", "scheduled_events"]).optional().default("info")
        .describe("What to fetch: guild info (with member counts), audit_log, or scheduled_events."),
      limit: z.number().optional().default(50).describe("Max entries for audit_log (1-100)."),
      actionType: z.number().optional().describe("Optional Discord audit log action_type integer filter."),
      userId: z.string().optional().describe("Optional user ID filter for audit_log."),
      before: z.string().optional().describe("Optional cursor before entry ID for audit_log."),
    },
    runJson(async ({ guildId, view, limit, actionType, userId, before }) => {
      if (view === "audit_log") {
        return await discord.getGuildAuditLog(guildId, { limit, actionType, userId, before });
      }
      if (view === "scheduled_events") {
        return await discord.listGuildScheduledEvents(guildId);
      }
      return await discord.getGuild(guildId, { withCounts: true });
    }),
  );

  server.tool(
    "discord_get_guild_channels",
    "List channels in a Discord guild. Enforces DISCORD_ALLOWED_GUILD_IDS when configured.",
    {
      guildId: z.string().describe("Discord guild/server ID."),
    },
    runJson(async ({ guildId }) => ({
      guildId,
      channels: await discord.getGuildChannels(guildId),
    })),
  );

  server.tool(
    "discord_get_channel",
    "Get a Discord channel by ID. Guild channels enforce DISCORD_ALLOWED_GUILD_IDS when configured.",
    {
      channelId: z.string().describe("Discord channel ID."),
    },
    runJson(async ({ channelId }) => await discord.getChannel(channelId)),
  );

  server.tool(
    "discord_manage_channel",
    "Create, edit, or delete a Discord channel/category, or set/delete channel permission overwrites.",
    {
      action: z.enum(["create", "edit", "delete", "set_permission", "delete_permission"])
        .describe("Operation to perform on a channel."),
      guildId: z.string().optional().describe("Guild ID (required for action='create')."),
      channelId: z.string().optional().describe("Channel ID (required for edit, delete, set_permission, delete_permission)."),
      overwriteId: z.string().optional().describe("Role or user ID (required for set_permission and delete_permission)."),
      payloadJson: z.string().optional().describe("JSON object matching Discord channel or permission overwrite fields (e.g. name, type, topic, parent_id, position, rate_limit_per_user, nsfw, allow, deny)."),
      auditLogReason: z.string().optional().describe("Optional reason recorded in Discord Audit Log."),
    },
    runJson(async ({ action, guildId, channelId, overwriteId, payloadJson, auditLogReason }) => {
      const body = parseJsonInput(payloadJson, "payloadJson") || {};
      const opts = { auditLogReason };
      if (action === "create") {
        if (!guildId) throw new Error("guildId is required for action='create'");
        return await discord.createGuildChannel(guildId, body, opts);
      }
      if (!channelId) throw new Error(`channelId is required for action='${action}'`);
      if (action === "edit") return await discord.modifyChannel(channelId, body, opts);
      if (action === "delete") return await discord.deleteChannel(channelId, opts);
      if (!overwriteId) throw new Error(`overwriteId is required for action='${action}'`);
      if (action === "set_permission") return await discord.editChannelPermission(channelId, overwriteId, body, opts);
      return await discord.deleteChannelPermission(channelId, overwriteId, opts);
    }),
  );

  server.tool(
    "discord_get_channel_messages",
    "Get recent Discord channel messages. Guild channels enforce DISCORD_ALLOWED_GUILD_IDS when configured.",
    {
      channelId: z.string().describe("Discord channel ID."),
      limit: z.number().optional().default(50).describe("Max messages, 1-100."),
      before: z.string().optional().describe("Return messages before this message ID."),
      after: z.string().optional().describe("Return messages after this message ID."),
      around: z.string().optional().describe("Return messages around this message ID."),
    },
    runJson(async ({ channelId, limit, before, after, around }) => {
      const messages = await discord.getChannelMessages(channelId, { limit, before, after, around });
      const warning = messageContentWarning(messages);
      return {
        channelId,
        count: Array.isArray(messages) ? messages.length : 0,
        warning,
        messages,
      };
    }),
  );

  server.tool(
    "discord_get_message",
    "Get a single Discord message by channel ID and message ID.",
    {
      channelId: z.string().describe("Discord channel ID."),
      messageId: z.string().describe("Discord message ID."),
    },
    runJson(async ({ channelId, messageId }) => await discord.getMessage(channelId, messageId)),
  );

  server.tool(
    "discord_send_message",
    "Send a Discord channel message. Supports embeds, replies, and optional mentions (suppressed by default unless allowMentions is true).",
    {
      channelId: z.string().describe("Discord channel ID."),
      content: z.string().optional().describe("Message text to send (optional if embedsJson is provided)."),
      embedsJson: z.string().optional().describe("Optional JSON array of Discord embed objects."),
      allowMentions: z.boolean().optional().default(false).describe("Set true to allow mention parsing from allowedMentionsJson."),
      allowedMentionsJson: z.string().optional().describe("Optional Discord allowed_mentions JSON, only used when allowMentions is true."),
      replyToMessageId: z.string().optional().describe("Optional message ID to reply to."),
      flags: z.number().optional().describe("Optional Discord message flags bitfield."),
    },
    runJson(async ({ channelId, content, embedsJson, allowMentions, allowedMentionsJson, replyToMessageId, flags }) => {
      const embeds = parseJsonInput(embedsJson, "embedsJson");
      if ((!content || content.length === 0) && (!Array.isArray(embeds) || embeds.length === 0)) {
        throw new Error("Either content or embedsJson must be provided.");
      }
      return await discord.sendMessage(channelId, content, {
        embeds,
        allowMentions,
        allowedMentions: parseAllowedMentionsInput(allowMentions, allowedMentionsJson),
        replyToMessageId,
        flags,
      });
    }),
  );

  server.tool(
    "discord_edit_message",
    "Edit an existing Discord message sent by this bot (content, embeds, flags, or allowed_mentions).",
    {
      channelId: z.string().describe("Discord channel ID."),
      messageId: z.string().describe("Discord message ID."),
      content: z.string().optional().describe("Updated message text."),
      embedsJson: z.string().optional().describe("Optional JSON array of Discord embeds."),
      allowMentions: z.boolean().optional().default(false).describe("Set true to allow mention parsing from allowedMentionsJson."),
      allowedMentionsJson: z.string().optional().describe("Optional Discord allowed_mentions JSON when allowMentions is true."),
      flags: z.number().optional().describe("Optional Discord message flags bitfield."),
    },
    runJson(async ({ channelId, messageId, content, embedsJson, allowMentions, allowedMentionsJson, flags }) => {
      const body = {};
      if (content !== undefined) body.content = content;
      if (embedsJson !== undefined) body.embeds = parseJsonInput(embedsJson, "embedsJson");
      if (flags !== undefined) body.flags = flags;
      body.allowed_mentions = allowMentions === true && allowedMentionsJson
        ? parseAllowedMentionsInput(true, allowedMentionsJson)
        : { parse: [] };
      return await discord.editMessage(channelId, messageId, body);
    }),
  );

  server.tool(
    "discord_delete_message",
    "Delete one Discord message by messageId, or bulk-delete 2-100 recent messages via messageIds.",
    {
      channelId: z.string().describe("Discord channel ID."),
      messageId: z.string().optional().describe("Single message ID to delete."),
      messageIds: z.array(z.string()).optional().describe("2-100 message IDs to bulk-delete (must be newer than 14 days)."),
      auditLogReason: z.string().optional().describe("Optional reason recorded in Discord Audit Log."),
    },
    runJson(async ({ channelId, messageId, messageIds, auditLogReason }) => {
      const opts = { auditLogReason };
      if (Array.isArray(messageIds) && messageIds.length > 0) {
        await discord.bulkDeleteMessages(channelId, messageIds, opts);
        return { deleted: messageIds.length, channelId };
      }
      if (!messageId) throw new Error("Provide either messageId or messageIds.");
      await discord.deleteMessage(channelId, messageId, opts);
      return { deleted: 1, channelId, messageId };
    }),
  );

  server.tool(
    "discord_manage_pins",
    "List, pin, or unpin messages in a Discord channel.",
    {
      action: z.enum(["list", "pin", "unpin"]).describe("Pin operation."),
      channelId: z.string().describe("Discord channel ID."),
      messageId: z.string().optional().describe("Message ID (required for pin and unpin)."),
      auditLogReason: z.string().optional().describe("Optional reason recorded in Discord Audit Log."),
    },
    runJson(async ({ action, channelId, messageId, auditLogReason }) => {
      if (action === "list") return await discord.getPinnedMessages(channelId);
      if (!messageId) throw new Error(`messageId is required for action='${action}'`);
      if (action === "pin") {
        await discord.pinMessage(channelId, messageId, { auditLogReason });
        return { ok: true, action, channelId, messageId };
      }
      await discord.unpinMessage(channelId, messageId, { auditLogReason });
      return { ok: true, action, channelId, messageId };
    }),
  );

  server.tool(
    "discord_manage_reactions",
    "Add, remove, or list reactions on a Discord message.",
    {
      action: z.enum(["add", "remove", "list"]).describe("Reaction operation."),
      channelId: z.string().describe("Discord channel ID."),
      messageId: z.string().describe("Discord message ID."),
      emoji: z.string().describe("Unicode emoji (e.g. '✅') or custom emoji ('name:id' or '<:name:id>')."),
      userId: z.string().optional().default("@me").describe("Target user ID for action='remove' (default '@me')."),
      limit: z.number().optional().default(25).describe("Max users to return for action='list' (1-100)."),
      after: z.string().optional().describe("Optional user ID cursor for action='list'."),
    },
    runJson(async ({ action, channelId, messageId, emoji, userId, limit, after }) => {
      if (action === "add") {
        await discord.addReaction(channelId, messageId, emoji);
        return { ok: true, action, channelId, messageId, emoji };
      }
      if (action === "remove") {
        await discord.removeReaction(channelId, messageId, emoji, userId);
        return { ok: true, action, channelId, messageId, emoji, userId };
      }
      return await discord.getReactions(channelId, messageId, emoji, { limit, after });
    }),
  );

  server.tool(
    "discord_manage_threads",
    "Create threads or forum posts, list active/archived threads, or manage thread membership.",
    {
      action: z.enum([
        "create_from_message",
        "create",
        "list_active_guild",
        "list_archived_public",
        "list_archived_private",
        "join",
        "leave",
        "add_member",
        "remove_member",
      ]).describe("Thread operation."),
      guildId: z.string().optional().describe("Guild ID (required for list_active_guild)."),
      channelId: z.string().optional().describe("Parent channel ID or thread ID."),
      messageId: z.string().optional().describe("Message ID (required for create_from_message)."),
      userId: z.string().optional().describe("User ID (required for add_member and remove_member)."),
      payloadJson: z.string().optional().describe("JSON object for thread creation (e.g. name, auto_archive_duration, type, message for forum posts)."),
      before: z.string().optional().describe("Optional ISO timestamp cursor for archived thread listing."),
      limit: z.number().optional().default(50).describe("Max threads to return for archived listing."),
      auditLogReason: z.string().optional().describe("Optional reason recorded in Discord Audit Log."),
    },
    runJson(async ({ action, guildId, channelId, messageId, userId, payloadJson, before, limit, auditLogReason }) => {
      if (action === "list_active_guild") {
        if (!guildId) throw new Error("guildId is required for action='list_active_guild'");
        return await discord.listActiveGuildThreads(guildId);
      }
      if (!channelId) throw new Error(`channelId is required for action='${action}'`);
      if (action === "create_from_message") {
        if (!messageId) throw new Error("messageId is required for action='create_from_message'");
        const body = parseJsonInput(payloadJson, "payloadJson") || {};
        return await discord.createThreadFromMessage(channelId, messageId, body, { auditLogReason });
      }
      if (action === "create") {
        const body = parseJsonInput(payloadJson, "payloadJson") || {};
        return await discord.createThread(channelId, body, { auditLogReason });
      }
      if (action === "list_archived_public") return await discord.listArchivedThreads(channelId, "public", { before, limit });
      if (action === "list_archived_private") return await discord.listArchivedThreads(channelId, "private", { before, limit });
      if (action === "join") return await discord.joinThread(channelId);
      if (action === "leave") return await discord.leaveThread(channelId);
      if (!userId) throw new Error(`userId is required for action='${action}'`);
      if (action === "add_member") return await discord.addThreadMember(channelId, userId);
      return await discord.removeThreadMember(channelId, userId);
    }),
  );

  server.tool(
    "discord_manage_webhooks",
    "List, create, or delete Discord channel webhooks.",
    {
      action: z.enum(["list", "create", "delete"]).describe("Webhook operation."),
      channelId: z.string().optional().describe("Channel ID (required for list and create)."),
      webhookId: z.string().optional().describe("Webhook ID (required for delete)."),
      name: z.string().optional().describe("Webhook name (required for create)."),
      auditLogReason: z.string().optional().describe("Optional reason recorded in Discord Audit Log."),
    },
    runJson(async ({ action, channelId, webhookId, name, auditLogReason }) => {
      if (action === "delete") {
        if (!webhookId) throw new Error("webhookId is required for action='delete'");
        await discord.deleteWebhook(webhookId, { auditLogReason });
        return { ok: true, deleted: webhookId };
      }
      if (!channelId) throw new Error(`channelId is required for action='${action}'`);
      if (action === "list") return await discord.listChannelWebhooks(channelId);
      if (!name) throw new Error("name is required for action='create'");
      return await discord.createChannelWebhook(channelId, { name }, { auditLogReason });
    }),
  );

  server.tool(
    "discord_manage_roles",
    "List, create, edit, or delete guild roles, or add/remove a role on a guild member.",
    {
      action: z.enum(["list", "create", "edit", "delete", "add_to_member", "remove_from_member"])
        .describe("Role operation."),
      guildId: z.string().describe("Discord guild/server ID."),
      roleId: z.string().optional().describe("Role ID (required for edit, delete, add_to_member, remove_from_member)."),
      userId: z.string().optional().describe("Member user ID (required for add_to_member and remove_from_member)."),
      payloadJson: z.string().optional().describe("JSON object for create/edit role (name, permissions, color, hoist, mentionable)."),
      auditLogReason: z.string().optional().describe("Optional reason recorded in Discord Audit Log."),
    },
    runJson(async ({ action, guildId, roleId, userId, payloadJson, auditLogReason }) => {
      const opts = { auditLogReason };
      if (action === "list") return await discord.listGuildRoles(guildId);
      if (action === "create") {
        const body = parseJsonInput(payloadJson, "payloadJson") || {};
        return await discord.createGuildRole(guildId, body, opts);
      }
      if (!roleId) throw new Error(`roleId is required for action='${action}'`);
      if (action === "edit") {
        const body = parseJsonInput(payloadJson, "payloadJson") || {};
        return await discord.modifyGuildRole(guildId, roleId, body, opts);
      }
      if (action === "delete") {
        await discord.deleteGuildRole(guildId, roleId, opts);
        return { ok: true, deleted: roleId };
      }
      if (!userId) throw new Error(`userId is required for action='${action}'`);
      if (action === "add_to_member") {
        await discord.addGuildMemberRole(guildId, userId, roleId, opts);
        return { ok: true, action, guildId, userId, roleId };
      }
      await discord.removeGuildMemberRole(guildId, userId, roleId, opts);
      return { ok: true, action, guildId, userId, roleId };
    }),
  );

  server.tool(
    "discord_manage_members",
    "List, search, inspect, or modify guild members (nickname, roles, timeout, mute, deaf).",
    {
      action: z.enum(["list", "search", "get", "modify"]).describe("Member operation."),
      guildId: z.string().describe("Discord guild/server ID."),
      userId: z.string().optional().describe("User ID (required for get and modify)."),
      query: z.string().optional().describe("Username/nickname prefix (required for search)."),
      limit: z.number().optional().default(100).describe("Max members to return for list/search (1-1000)."),
      after: z.string().optional().describe("Highest user ID from previous page for list."),
      payloadJson: z.string().optional().describe("JSON object for modify (nick, roles, mute, deaf, channel_id, communication_disabled_until)."),
      auditLogReason: z.string().optional().describe("Optional reason recorded in Discord Audit Log."),
    },
    runJson(async ({ action, guildId, userId, query, limit, after, payloadJson, auditLogReason }) => {
      if (action === "list") return await discord.listGuildMembers(guildId, { limit, after });
      if (action === "search") {
        if (!query) throw new Error("query is required for action='search'");
        return await discord.searchGuildMembers(guildId, query, { limit });
      }
      if (!userId) throw new Error(`userId is required for action='${action}'`);
      if (action === "get") return await discord.getGuildMember(guildId, userId);
      const body = parseJsonInput(payloadJson, "payloadJson") || {};
      return await discord.modifyGuildMember(guildId, userId, body, { auditLogReason });
    }),
  );

  server.tool(
    "discord_manage_invites",
    "List channel or guild invites, create a channel invite, or delete an invite by code.",
    {
      action: z.enum(["list_channel", "list_guild", "create", "delete"]).describe("Invite operation."),
      guildId: z.string().optional().describe("Guild ID (required for list_guild)."),
      channelId: z.string().optional().describe("Channel ID (required for list_channel and create)."),
      code: z.string().optional().describe("Invite code (required for delete)."),
      payloadJson: z.string().optional().describe("JSON object for create (max_age, max_uses, temporary, unique)."),
      auditLogReason: z.string().optional().describe("Optional reason recorded in Discord Audit Log."),
    },
    runJson(async ({ action, guildId, channelId, code, payloadJson, auditLogReason }) => {
      const opts = { auditLogReason };
      if (action === "list_guild") {
        if (!guildId) throw new Error("guildId is required for action='list_guild'");
        return await discord.listGuildInvites(guildId);
      }
      if (action === "delete") {
        if (!code) throw new Error("code is required for action='delete'");
        return await discord.deleteInvite(code, opts);
      }
      if (!channelId) throw new Error(`channelId is required for action='${action}'`);
      if (action === "list_channel") return await discord.listChannelInvites(channelId);
      const body = parseJsonInput(payloadJson, "payloadJson") || {};
      return await discord.createChannelInvite(channelId, body, opts);
    }),
  );

  server.tool(
    "discord_request",
    "Generic Discord REST API v10 request — call any endpoint the bot's Discord permissions allow (bans, kicks, emojis, stickers, automod, polls, stage instances, etc.).",
    {
      path: z.string().describe("Discord API v10 path starting with '/', e.g. '/guilds/{guildId}/emojis' or '/guilds/{guildId}/bans/{userId}'."),
      method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]).optional().default("GET").describe("HTTP method."),
      queryParams: z.record(z.union([z.string(), z.number(), z.boolean()])).optional().describe("Optional query parameters."),
      bodyJson: z.string().optional().describe("Optional JSON request body string for POST/PUT/PATCH."),
      auditLogReason: z.string().optional().describe("Optional X-Audit-Log-Reason header value."),
    },
    runJson(async ({ path, method, queryParams, bodyJson, auditLogReason }) => {
      const body = parseJsonInput(bodyJson, "bodyJson");
      return await discord.rawRequest(path, { method, queryParams, body, auditLogReason });
    }),
  );

  return { discord, toolNames: [...DISCORD_TOOL_NAMES] };
}
