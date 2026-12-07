/**
 * fs-free environment config adapters for the Cloudflare Worker hub.
 * All secrets come from Worker bindings (wrangler secret put), never files.
 */

export const CONNECTOR_TIERS = Object.freeze(["read-post", "write-deploy"]);

export function isValidTier(tier) {
  return CONNECTOR_TIERS.includes(tier);
}

export function getDiscordConfig(env = {}) {
  const token = String(env.DISCORD_BOT_TOKEN || "").trim();
  if (!token) {
    return null;
  }
  return {
    token,
    allowedGuildIds: String(env.DISCORD_ALLOWED_GUILD_IDS || "").trim(),
  };
}

export function getGitHubOAuthConfig(env = {}) {
  const clientId = String(env.GITHUB_CLIENT_ID || "").trim();
  const clientSecret = String(env.GITHUB_CLIENT_SECRET || "").trim();
  const allowedUserId = String(env.ALLOWED_GITHUB_USER_ID || "").trim();
  const cookieEncryptionKey = String(env.COOKIE_ENCRYPTION_KEY || "").trim();
  return {
    clientId,
    clientSecret,
    allowedUserId,
    cookieEncryptionKey,
    configured: Boolean(clientId && clientSecret && allowedUserId),
  };
}

export function getStaticBearerSecretsForTier(env = {}, tier) {
  if (tier === "read-post") {
    return [env.HUB_BEARER_READ_POST, env.HUB_BEARER_READ_POST_PREVIOUS]
      .map((v) => String(v || "").trim())
      .filter(Boolean);
  }
  if (tier === "write-deploy") {
    return [env.HUB_BEARER_WRITE_DEPLOY, env.HUB_BEARER_WRITE_DEPLOY_PREVIOUS]
      .map((v) => String(v || "").trim())
      .filter(Boolean);
  }
  return [];
}
