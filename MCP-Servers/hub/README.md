# Remote MCP Hub (`MCP-Servers/hub`)

Cloudflare Worker hosting a personal remote Model Context Protocol (MCP) hub over **Streamable HTTP** with **Dual Auth** (OAuth 2.1 + optional static Bearer keys) and isolated connector tiers (`/read-post/mcp` and `/write-deploy/mcp`).

Design spec: [docs/superpowers/specs/2026-12-05-remote-mcp-hub-design.md](../../docs/superpowers/specs/2026-12-05-remote-mcp-hub-design.md).

## Connectors

| Endpoint | Purpose | Enabled tools |
|---|---|---|
| `https://<hub-host>/read-post/mcp` | Everyday connector added across web, mobile, Duet, Dots, CLIs, and IDEs | Full Discord bot toolset (19 tools incl. `discord_request`), Search & Web Reader (`web_search`, `web_read`, `web_research`), Ask-Another-Model (`ask_model`, `ask_models_compare`, `list_provider_models`), and `hub_status` |
| `https://<hub-host>/write-deploy/mcp` | Privileged connector reserved for future destructive/spending cloud/infra services | `hub_status` (Phase 3 will add RunPod / R2 / Spaces / ComfyUI write tools) |

`perforce` and `relay` are permanently excluded from this hub.

## Authentication

1. **OAuth 2.1 (PKCE S256 + RFC 9728 + RFC 8414 + DCR + CIMD + `offline_access` refresh tokens):**
   - Consent flow delegates login to a GitHub OAuth App and pins access strictly to `ALLOWED_GITHUB_USER_ID`.
   - Rolling 30-day refresh token idle TTL keeps always-on background agents (Claude Duet, OpenAI Dots) authenticated.
2. **Static connector-scoped Bearer keys (optional, for headless callers like Grok API / Codex Cloud):**
   - `HUB_BEARER_READ_POST` (must start with `hub_rp_`) — valid **only** on `/read-post/mcp`.
   - `HUB_BEARER_WRITE_DEPLOY` (must start with `hub_wd_`) — valid **only** on `/write-deploy/mcp`.
   - Optional `*_PREVIOUS` secrets support zero-downtime key rotation. Leave unset to disable static Bearer auth.

## Deployment Setup

> **Wrangler scope rule:** Never run bare `wrangler login` (default scopes include `billing:write`). Create a least-privilege Cloudflare API Token with **only** `Account → Workers Scripts: Edit` and `Account → Workers KV Storage: Edit`, and export `CLOUDFLARE_API_TOKEN` in your shell before deploying.

1. **Create the KV namespace for OAuth grants/clients:**
   ```powershell
   cd MCP-Servers\hub
   npx wrangler kv namespace create OAUTH_KV
   ```
   Copy the returned `id` into `wrangler.jsonc` under `kv_namespaces[0].id`.

2. **Create a GitHub OAuth App** (`https://github.com/settings/developers` → OAuth Apps → New OAuth App):
   - Homepage URL: `https://ai-tools-mcp-hub.<your-subdomain>.workers.dev`
   - Authorization callback URL: `https://ai-tools-mcp-hub.<your-subdomain>.workers.dev/oauth/github/callback`
   - Copy the Client ID and generate a Client Secret.

3. **Set public vars in `wrangler.jsonc`** (or keep `ALLOWED_GITHUB_USER_ID` as a secret):
   - `HUB_ORIGIN`: `https://ai-tools-mcp-hub.<your-subdomain>.workers.dev`
   - `ALLOWED_GITHUB_USER_ID`: your numeric GitHub user ID (find via `https://api.github.com/users/<username>`)
   - `DISCORD_ALLOWED_GUILD_IDS`: leave empty `""` for all guilds the bot is in, or set comma-separated guild IDs.

4. **Upload Worker secrets (write-only, never committed):**
   ```powershell
   npx wrangler secret put DISCORD_BOT_TOKEN
   npx wrangler secret put GITHUB_CLIENT_ID
   npx wrangler secret put GITHUB_CLIENT_SECRET
   # Optional static bearer key for headless callers (must start with hub_rp_):
   npx wrangler secret put HUB_BEARER_READ_POST
   ```

5. **Dry-run and deploy:**
   ```powershell
   npm run deploy:dry-run
   npm run deploy
   ```

## Local Verification

```powershell
cd MCP-Servers\hub
npm test
npm run deploy:dry-run
```

## Live Client Qualification Matrix

Update each row only after testing from the real client:

| Client | Endpoint | Auth Tested | Status |
|---|---|---|---|
| Claude Desktop / `claude.ai` / Claude Code (+ mobile & Claude Duet) | `/read-post/mcp` | OAuth 2.1 (CIMD + GitHub owner pin) | **Qualified live (2026-12-07)** — end-to-end `connection_info`, `discord_list_guilds`, `discord_get_guild_channels`, `discord_get_channel_messages` verified |
| ChatGPT (+ mobile & OpenAI Dots) | `/read-post/mcp` | OAuth 2.1 (CIMD + GitHub owner pin) | Connected (`initialize` + `tools/list` 200 OK, 2026-12-07); awaiting live Discord tool-call check |
| Gemini Connected Apps (+ mobile) | `/read-post/mcp` | OAuth 2.1 (DCR + GitHub owner pin) | Connected (`initialize` + `tools/list` 200 OK, 2026-12-07); awaiting live Discord tool-call check |
| Grok Connectors (+ mobile) | `/read-post/mcp` | OAuth 2.1 (DCR + GitHub owner pin) | Connected (`initialize` + `tools/list` 200 OK, 2026-12-07); awaiting live Discord tool-call check |
| Codex CLI / Codex Cloud | `/read-post/mcp` | OAuth 2.1 / Static Bearer | Pending live test |
| Gemini CLI | `/read-post/mcp` | OAuth 2.1 / Static Bearer | Pending live test |
| Cursor Desktop / Cloud Agents | `/read-post/mcp` | OAuth 2.1 / Static Bearer | Pending live test |
