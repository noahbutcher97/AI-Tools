/**
 * fs-free environment config adapters for the Cloudflare Worker hub.
 * All secrets come from Worker bindings (wrangler secret put), never files.
 */

export const CONNECTOR_TIERS = Object.freeze(["read-post", "write-deploy"]);

export function isValidTier(tier) {
  return CONNECTOR_TIERS.includes(tier);
}

export function isFlagEnabled(value) {
  return /^(1|true|yes|on)$/i.test(String(value ?? "").trim());
}

export function getHubFeatureFlags(env = {}) {
  return {
    enableSearch: isFlagEnabled(env.HUB_ENABLE_SEARCH),
    enableModels: isFlagEnabled(env.HUB_ENABLE_MODELS),
  };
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

export function getSearchConfig(env = {}) {
  return {
    kagi: String(env.KAGI_API_KEY || "").trim(),
    brave: String(env.BRAVE_API_KEY || "").trim(),
    tavily: String(env.TAVILY_API_KEY || "").trim(),
    jina: String(env.JINA_API_KEY || "").trim(),
    perplexity: String(env.PERPLEXITY_API_KEY || "").trim(),
  };
}

export function getModelConfig(env = {}) {
  return {
    keys: {
      openai: String(env.OPENAI_API_KEY || "").trim(),
      gemini: String(env.GEMINI_API_KEY || "").trim(),
      grok: String(env.GROK_API_KEY || "").trim(),
      deepseek: String(env.DEEPSEEK_API_KEY || "").trim(),
      kimi: String(env.KIMI_API_KEY || "").trim(),
      perplexity: String(env.PERPLEXITY_API_KEY || "").trim(),
      anthropic: String(env.ANTHROPIC_API_KEY || "").trim(),
    },
    defaults: {
      openai: String(env.MODEL_DEFAULT_OPENAI || "").trim(),
      gemini: String(env.MODEL_DEFAULT_GEMINI || "").trim(),
      grok: String(env.MODEL_DEFAULT_GROK || "").trim(),
      deepseek: String(env.MODEL_DEFAULT_DEEPSEEK || "").trim(),
      kimi: String(env.MODEL_DEFAULT_KIMI || "").trim(),
      perplexity: String(env.MODEL_DEFAULT_PERPLEXITY || "").trim(),
      anthropic: String(env.MODEL_DEFAULT_ANTHROPIC || "").trim(),
    },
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
