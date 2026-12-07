export function parseAllowedGuildIds(value) {
  return new Set(String(value || "").split(",").map((s) => s.trim()).filter(Boolean));
}

export function parseAllowedMentionsInput(allowMentions, value) {
  if (allowMentions !== true || !value) return undefined;
  try {
    return JSON.parse(value);
  } catch (e) {
    throw new Error(`allowedMentionsJson must be valid JSON: ${e.message}`);
  }
}

export function parseJsonInput(value, label) {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch (e) {
    throw new Error(`${label} must be valid JSON: ${e.message}`);
  }
}

export function encodeEmoji(value) {
  const raw = String(value ?? "").trim();
  if (!raw || /[\r\n\u0000-\u001F\u007F]/.test(raw)) {
    throw new Error("Invalid Discord emoji.");
  }
  const customMatch = raw.match(/^<a?:([A-Za-z0-9_]+:\d+)>$/);
  const normalized = customMatch ? customMatch[1] : raw;
  if (normalized.includes("/") || normalized.includes("\\") || normalized.includes("..")) {
    throw new Error(`Invalid Discord emoji: ${raw}`);
  }
  return encodeURIComponent(normalized);
}

const DEFAULT_FETCH = (...args) => globalThis.fetch(...args);
const DEFAULT_SLEEP = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function readJsonSafe(resp) {
  try {
    return await resp.json();
  } catch {
    return null;
  }
}

async function readTextSafe(resp) {
  try {
    return await resp.text();
  } catch {
    return "";
  }
}

function clampLimit(value, min, max, fallback) {
  const n = Number.isFinite(value) ? value : fallback;
  return Math.max(min, Math.min(max, n));
}

function encodeResourceId(value, label) {
  const id = String(value ?? "").trim();
  if (!id || /[\\/?#\u0000-\u001F\u007F]/.test(id) || id === "." || id === "..") {
    throw new Error(`Invalid Discord ${label} ID: ${id || "(empty)"}`);
  }
  return encodeURIComponent(id);
}

function assertExclusiveMessageCursor({ before, after, around } = {}) {
  const provided = [before, after, around].filter((value) => value !== undefined && value !== null && value !== "");
  if (provided.length > 1) {
    throw new Error("Only one of before, after, or around may be supplied.");
  }
}

function buildApiUrl(baseUrl, path, queryParams = {}) {
  const rawPath = String(path ?? "").trim();
  if (!rawPath || !rawPath.startsWith("/") || rawPath.startsWith("//") || /[\\\u0000-\u001F\u007F]/.test(rawPath)) {
    throw new Error(`Invalid Discord API path: ${rawPath || "(empty)"}`);
  }
  const url = new URL(rawPath.replace(/^\/+/, ""), `${baseUrl}/`);
  const base = new URL(`${baseUrl}/`);
  if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) {
    throw new Error(`Discord API path escapes base URL: ${rawPath}`);
  }
  for (const [key, value] of Object.entries(queryParams || {})) {
    if (value !== undefined && value !== null && value !== "") {
      url.searchParams.set(key, String(value));
    }
  }
  return url;
}

export class DiscordClient {
  constructor({ token, allowedGuildIds = "", fetchImpl = DEFAULT_FETCH, sleepImpl = DEFAULT_SLEEP }) {
    this.baseUrl = "https://discord.com/api/v10";
    this.token = token;
    this.fetch = fetchImpl === globalThis.fetch ? DEFAULT_FETCH : fetchImpl;
    this.sleep = sleepImpl;
    this.allowedGuildIds = parseAllowedGuildIds(allowedGuildIds);
  }

  async request(path, params = {}, method = "GET", body = null, retry = true, opts = {}) {
    const normalizedMethod = String(method || "GET").toUpperCase();
    const url = buildApiUrl(
      this.baseUrl,
      path,
      normalizedMethod === "GET" || opts.allowQueryOnWrite ? params : {},
    );

    const fetchOpts = {
      method: normalizedMethod,
      headers: {
        Authorization: `Bot ${this.token}`,
        Accept: "application/json",
      },
    };

    if (opts.auditLogReason) {
      fetchOpts.headers["X-Audit-Log-Reason"] = encodeURIComponent(String(opts.auditLogReason));
    }

    if (body !== null && body !== undefined && normalizedMethod !== "GET") {
      fetchOpts.headers["Content-Type"] = "application/json";
      fetchOpts.body = JSON.stringify(body);
    }

    const doFetch = this.fetch;
    const resp = await doFetch(url.toString(), fetchOpts);
    if (resp.status === 429 && retry) {
      const json = await readJsonSafe(resp);
      const retryAfter = Number(json?.retry_after ?? resp.headers?.get?.("Retry-After") ?? 1);
      await this.sleep(Math.max(0, retryAfter) * 1000);
      return this.request(path, params, normalizedMethod, body, false, opts);
    }

    if (!resp.ok) {
      const text = await readTextSafe(resp);
      throw new Error(`Discord API ${resp.status}: ${text}`);
    }

    if (resp.status === 204) return null;
    return await readJsonSafe(resp);
  }

  async assertChannelAllowedIfScoped(channelId) {
    if (this.allowedGuildIds.size === 0) return null;
    return await this.assertChannelAllowed(channelId);
  }

  // ── Identity & Guilds ──

  async getCurrentUser() {
    return await this.request("/users/@me");
  }

  async listGuilds(limit = 100) {
    return await this.request("/users/@me/guilds", { limit: clampLimit(limit, 1, 200, 100) });
  }

  async getGuild(guildId, { withCounts = true } = {}) {
    this.assertGuildAllowed(guildId);
    return await this.request(`/guilds/${encodeResourceId(guildId, "guild")}`, {
      with_counts: withCounts ? "true" : "false",
    });
  }

  async getGuildChannels(guildId) {
    this.assertGuildAllowed(guildId);
    return await this.request(`/guilds/${encodeResourceId(guildId, "guild")}/channels`);
  }

  async getGuildAuditLog(guildId, { userId, actionType, before, after, limit = 50 } = {}) {
    this.assertGuildAllowed(guildId);
    return await this.request(`/guilds/${encodeResourceId(guildId, "guild")}/audit-logs`, {
      user_id: userId,
      action_type: actionType,
      before,
      after,
      limit: clampLimit(limit, 1, 100, 50),
    });
  }

  async listGuildScheduledEvents(guildId, { withUserCount = true } = {}) {
    this.assertGuildAllowed(guildId);
    return await this.request(`/guilds/${encodeResourceId(guildId, "guild")}/scheduled-events`, {
      with_user_count: withUserCount ? "true" : "false",
    });
  }

  // ── Channels & Permissions ──

  async getChannel(channelId) {
    const channel = await this.request(`/channels/${encodeResourceId(channelId, "channel")}`);
    if (channel?.guild_id) this.assertGuildAllowed(channel.guild_id);
    return channel;
  }

  async assertChannelAllowed(channelId) {
    const channel = await this.request(`/channels/${encodeResourceId(channelId, "channel")}`);
    if (channel?.guild_id) this.assertGuildAllowed(channel.guild_id);
    return channel;
  }

  async createGuildChannel(guildId, body, { auditLogReason } = {}) {
    this.assertGuildAllowed(guildId);
    return await this.request(
      `/guilds/${encodeResourceId(guildId, "guild")}/channels`,
      {},
      "POST",
      body,
      true,
      { auditLogReason },
    );
  }

  async modifyChannel(channelId, body, { auditLogReason } = {}) {
    await this.assertChannelAllowedIfScoped(channelId);
    return await this.request(
      `/channels/${encodeResourceId(channelId, "channel")}`,
      {},
      "PATCH",
      body,
      true,
      { auditLogReason },
    );
  }

  async deleteChannel(channelId, { auditLogReason } = {}) {
    await this.assertChannelAllowedIfScoped(channelId);
    return await this.request(
      `/channels/${encodeResourceId(channelId, "channel")}`,
      {},
      "DELETE",
      null,
      true,
      { auditLogReason },
    );
  }

  async editChannelPermission(channelId, overwriteId, body, { auditLogReason } = {}) {
    await this.assertChannelAllowedIfScoped(channelId);
    return await this.request(
      `/channels/${encodeResourceId(channelId, "channel")}/permissions/${encodeResourceId(overwriteId, "overwrite")}`,
      {},
      "PUT",
      body,
      true,
      { auditLogReason },
    );
  }

  async deleteChannelPermission(channelId, overwriteId, { auditLogReason } = {}) {
    await this.assertChannelAllowedIfScoped(channelId);
    return await this.request(
      `/channels/${encodeResourceId(channelId, "channel")}/permissions/${encodeResourceId(overwriteId, "overwrite")}`,
      {},
      "DELETE",
      null,
      true,
      { auditLogReason },
    );
  }

  // ── Messages, Pins & Reactions ──

  async getChannelMessages(channelId, opts = {}) {
    assertExclusiveMessageCursor(opts);
    await this.assertChannelAllowed(channelId);
    return await this.request(`/channels/${encodeResourceId(channelId, "channel")}/messages`, {
      limit: clampLimit(opts.limit, 1, 100, 50),
      before: opts.before,
      after: opts.after,
      around: opts.around,
    });
  }

  async getMessage(channelId, messageId) {
    await this.assertChannelAllowedIfScoped(channelId);
    return await this.request(
      `/channels/${encodeResourceId(channelId, "channel")}/messages/${encodeResourceId(messageId, "message")}`,
    );
  }

  async sendMessage(channelId, content, opts = {}) {
    const replyToMessageId = opts.replyToMessageId
      ? encodeResourceId(opts.replyToMessageId, "message")
      : null;
    await this.assertChannelAllowed(channelId);
    const body = {
      allowed_mentions: opts.allowMentions === true && opts.allowedMentions
        ? opts.allowedMentions
        : { parse: [] },
    };
    if (content !== undefined && content !== null && content !== "") {
      body.content = content;
    }
    if (Array.isArray(opts.embeds) && opts.embeds.length > 0) {
      body.embeds = opts.embeds;
    }
    if (opts.tts === true) {
      body.tts = true;
    }
    if (opts.flags !== undefined) {
      body.flags = opts.flags;
    }
    if (replyToMessageId) {
      body.message_reference = { message_id: replyToMessageId };
    }
    return await this.request(`/channels/${encodeResourceId(channelId, "channel")}/messages`, {}, "POST", body);
  }

  async editMessage(channelId, messageId, body = {}) {
    await this.assertChannelAllowedIfScoped(channelId);
    return await this.request(
      `/channels/${encodeResourceId(channelId, "channel")}/messages/${encodeResourceId(messageId, "message")}`,
      {},
      "PATCH",
      body,
    );
  }

  async deleteMessage(channelId, messageId, { auditLogReason } = {}) {
    await this.assertChannelAllowedIfScoped(channelId);
    return await this.request(
      `/channels/${encodeResourceId(channelId, "channel")}/messages/${encodeResourceId(messageId, "message")}`,
      {},
      "DELETE",
      null,
      true,
      { auditLogReason },
    );
  }

  async bulkDeleteMessages(channelId, messageIds, { auditLogReason } = {}) {
    if (!Array.isArray(messageIds) || messageIds.length < 2 || messageIds.length > 100) {
      throw new Error("bulkDeleteMessages requires between 2 and 100 message IDs.");
    }
    await this.assertChannelAllowedIfScoped(channelId);
    const sanitized = messageIds.map((id) => decodeURIComponent(encodeResourceId(id, "message")));
    return await this.request(
      `/channels/${encodeResourceId(channelId, "channel")}/messages/bulk-delete`,
      {},
      "POST",
      { messages: sanitized },
      true,
      { auditLogReason },
    );
  }

  async getPinnedMessages(channelId) {
    await this.assertChannelAllowedIfScoped(channelId);
    return await this.request(`/channels/${encodeResourceId(channelId, "channel")}/pins`);
  }

  async pinMessage(channelId, messageId, { auditLogReason } = {}) {
    await this.assertChannelAllowedIfScoped(channelId);
    return await this.request(
      `/channels/${encodeResourceId(channelId, "channel")}/pins/${encodeResourceId(messageId, "message")}`,
      {},
      "PUT",
      null,
      true,
      { auditLogReason },
    );
  }

  async unpinMessage(channelId, messageId, { auditLogReason } = {}) {
    await this.assertChannelAllowedIfScoped(channelId);
    return await this.request(
      `/channels/${encodeResourceId(channelId, "channel")}/pins/${encodeResourceId(messageId, "message")}`,
      {},
      "DELETE",
      null,
      true,
      { auditLogReason },
    );
  }

  async addReaction(channelId, messageId, emoji) {
    await this.assertChannelAllowedIfScoped(channelId);
    return await this.request(
      `/channels/${encodeResourceId(channelId, "channel")}/messages/${encodeResourceId(messageId, "message")}/reactions/${encodeEmoji(emoji)}/@me`,
      {},
      "PUT",
    );
  }

  async removeReaction(channelId, messageId, emoji, userId = "@me") {
    await this.assertChannelAllowedIfScoped(channelId);
    const target = userId === "@me" ? "@me" : encodeResourceId(userId, "user");
    return await this.request(
      `/channels/${encodeResourceId(channelId, "channel")}/messages/${encodeResourceId(messageId, "message")}/reactions/${encodeEmoji(emoji)}/${target}`,
      {},
      "DELETE",
    );
  }

  async getReactions(channelId, messageId, emoji, { after, limit = 25 } = {}) {
    await this.assertChannelAllowedIfScoped(channelId);
    return await this.request(
      `/channels/${encodeResourceId(channelId, "channel")}/messages/${encodeResourceId(messageId, "message")}/reactions/${encodeEmoji(emoji)}`,
      { after, limit: clampLimit(limit, 1, 100, 25) },
    );
  }

  // ── Threads & Forums ──

  async createThreadFromMessage(channelId, messageId, body, { auditLogReason } = {}) {
    await this.assertChannelAllowedIfScoped(channelId);
    return await this.request(
      `/channels/${encodeResourceId(channelId, "channel")}/messages/${encodeResourceId(messageId, "message")}/threads`,
      {},
      "POST",
      body,
      true,
      { auditLogReason },
    );
  }

  async createThread(channelId, body, { auditLogReason } = {}) {
    await this.assertChannelAllowedIfScoped(channelId);
    return await this.request(
      `/channels/${encodeResourceId(channelId, "channel")}/threads`,
      {},
      "POST",
      body,
      true,
      { auditLogReason },
    );
  }

  async listActiveGuildThreads(guildId) {
    this.assertGuildAllowed(guildId);
    return await this.request(`/guilds/${encodeResourceId(guildId, "guild")}/threads/active`);
  }

  async listArchivedThreads(channelId, type = "public", { before, limit = 50 } = {}) {
    const scope = type === "private" ? "private" : "public";
    await this.assertChannelAllowedIfScoped(channelId);
    return await this.request(
      `/channels/${encodeResourceId(channelId, "channel")}/threads/archived/${scope}`,
      { before, limit: clampLimit(limit, 1, 100, 50) },
    );
  }

  async joinThread(channelId) {
    await this.assertChannelAllowedIfScoped(channelId);
    return await this.request(
      `/channels/${encodeResourceId(channelId, "channel")}/thread-members/@me`,
      {},
      "PUT",
    );
  }

  async leaveThread(channelId) {
    await this.assertChannelAllowedIfScoped(channelId);
    return await this.request(
      `/channels/${encodeResourceId(channelId, "channel")}/thread-members/@me`,
      {},
      "DELETE",
    );
  }

  async addThreadMember(channelId, userId) {
    await this.assertChannelAllowedIfScoped(channelId);
    return await this.request(
      `/channels/${encodeResourceId(channelId, "channel")}/thread-members/${encodeResourceId(userId, "user")}`,
      {},
      "PUT",
    );
  }

  async removeThreadMember(channelId, userId) {
    await this.assertChannelAllowedIfScoped(channelId);
    return await this.request(
      `/channels/${encodeResourceId(channelId, "channel")}/thread-members/${encodeResourceId(userId, "user")}`,
      {},
      "DELETE",
    );
  }

  // ── Webhooks ──

  async listChannelWebhooks(channelId) {
    await this.assertChannelAllowedIfScoped(channelId);
    return await this.request(`/channels/${encodeResourceId(channelId, "channel")}/webhooks`);
  }

  async createChannelWebhook(channelId, body, { auditLogReason } = {}) {
    await this.assertChannelAllowedIfScoped(channelId);
    return await this.request(
      `/channels/${encodeResourceId(channelId, "channel")}/webhooks`,
      {},
      "POST",
      body,
      true,
      { auditLogReason },
    );
  }

  async deleteWebhook(webhookId, { auditLogReason } = {}) {
    return await this.request(
      `/webhooks/${encodeResourceId(webhookId, "webhook")}`,
      {},
      "DELETE",
      null,
      true,
      { auditLogReason },
    );
  }

  // ── Roles & Members ──

  async listGuildRoles(guildId) {
    this.assertGuildAllowed(guildId);
    return await this.request(`/guilds/${encodeResourceId(guildId, "guild")}/roles`);
  }

  async createGuildRole(guildId, body, { auditLogReason } = {}) {
    this.assertGuildAllowed(guildId);
    return await this.request(
      `/guilds/${encodeResourceId(guildId, "guild")}/roles`,
      {},
      "POST",
      body,
      true,
      { auditLogReason },
    );
  }

  async modifyGuildRole(guildId, roleId, body, { auditLogReason } = {}) {
    this.assertGuildAllowed(guildId);
    return await this.request(
      `/guilds/${encodeResourceId(guildId, "guild")}/roles/${encodeResourceId(roleId, "role")}`,
      {},
      "PATCH",
      body,
      true,
      { auditLogReason },
    );
  }

  async deleteGuildRole(guildId, roleId, { auditLogReason } = {}) {
    this.assertGuildAllowed(guildId);
    return await this.request(
      `/guilds/${encodeResourceId(guildId, "guild")}/roles/${encodeResourceId(roleId, "role")}`,
      {},
      "DELETE",
      null,
      true,
      { auditLogReason },
    );
  }

  async listGuildMembers(guildId, { limit = 100, after } = {}) {
    this.assertGuildAllowed(guildId);
    return await this.request(`/guilds/${encodeResourceId(guildId, "guild")}/members`, {
      limit: clampLimit(limit, 1, 1000, 100),
      after,
    });
  }

  async searchGuildMembers(guildId, query, { limit = 50 } = {}) {
    this.assertGuildAllowed(guildId);
    return await this.request(`/guilds/${encodeResourceId(guildId, "guild")}/members/search`, {
      query,
      limit: clampLimit(limit, 1, 1000, 50),
    });
  }

  async getGuildMember(guildId, userId) {
    this.assertGuildAllowed(guildId);
    return await this.request(
      `/guilds/${encodeResourceId(guildId, "guild")}/members/${encodeResourceId(userId, "user")}`,
    );
  }

  async modifyGuildMember(guildId, userId, body, { auditLogReason } = {}) {
    this.assertGuildAllowed(guildId);
    return await this.request(
      `/guilds/${encodeResourceId(guildId, "guild")}/members/${encodeResourceId(userId, "user")}`,
      {},
      "PATCH",
      body,
      true,
      { auditLogReason },
    );
  }

  async addGuildMemberRole(guildId, userId, roleId, { auditLogReason } = {}) {
    this.assertGuildAllowed(guildId);
    return await this.request(
      `/guilds/${encodeResourceId(guildId, "guild")}/members/${encodeResourceId(userId, "user")}/roles/${encodeResourceId(roleId, "role")}`,
      {},
      "PUT",
      null,
      true,
      { auditLogReason },
    );
  }

  async removeGuildMemberRole(guildId, userId, roleId, { auditLogReason } = {}) {
    this.assertGuildAllowed(guildId);
    return await this.request(
      `/guilds/${encodeResourceId(guildId, "guild")}/members/${encodeResourceId(userId, "user")}/roles/${encodeResourceId(roleId, "role")}`,
      {},
      "DELETE",
      null,
      true,
      { auditLogReason },
    );
  }

  // ── Invites ──

  async listChannelInvites(channelId) {
    await this.assertChannelAllowedIfScoped(channelId);
    return await this.request(`/channels/${encodeResourceId(channelId, "channel")}/invites`);
  }

  async createChannelInvite(channelId, body = {}, { auditLogReason } = {}) {
    await this.assertChannelAllowedIfScoped(channelId);
    return await this.request(
      `/channels/${encodeResourceId(channelId, "channel")}/invites`,
      {},
      "POST",
      body,
      true,
      { auditLogReason },
    );
  }

  async listGuildInvites(guildId) {
    this.assertGuildAllowed(guildId);
    return await this.request(`/guilds/${encodeResourceId(guildId, "guild")}/invites`);
  }

  async deleteInvite(code, { auditLogReason } = {}) {
    return await this.request(
      `/invites/${encodeResourceId(code, "invite code")}`,
      {},
      "DELETE",
      null,
      true,
      { auditLogReason },
    );
  }

  // ── Generic REST API v10 Passthrough ──

  async rawRequest(path, { method = "GET", queryParams = {}, body = null, auditLogReason } = {}) {
    const url = buildApiUrl(this.baseUrl, path, queryParams);
    if (this.allowedGuildIds.size > 0) {
      const guildMatch = url.pathname.match(/^\/api\/v10\/guilds\/([^/]+)/);
      if (guildMatch) {
        this.assertGuildAllowed(decodeURIComponent(guildMatch[1]));
      }
      const channelMatch = url.pathname.match(/^\/api\/v10\/channels\/([^/]+)/);
      if (channelMatch) {
        await this.assertChannelAllowed(decodeURIComponent(channelMatch[1]));
      }
    }
    return await this.request(path, queryParams, method, body, true, {
      auditLogReason,
      allowQueryOnWrite: true,
    });
  }

  assertGuildAllowed(guildId) {
    if (this.allowedGuildIds.size === 0) return;
    if (!this.allowedGuildIds.has(String(guildId))) {
      throw new Error(`Discord guild '${guildId}' is not in DISCORD_ALLOWED_GUILD_IDS`);
    }
  }
}
