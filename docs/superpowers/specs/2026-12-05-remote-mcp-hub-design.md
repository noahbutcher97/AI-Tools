# Remote MCP Hub for Project Endpoints

Proposed on 2026-12-05 for owner review. Do not implement or deploy until approved.

## 1. Goal & Scope

Provide frictionless, account-level access to the owner's project endpoints from every major AI client (Claude, OpenAI/Codex, Gemini, Grok, Cursor) — including mobile apps and cloud agent sessions — without copying raw API keys or bot tokens into each cloud environment.

### Non-goals & Hard Exclusions

- **Local-machine bridges stay local:** `MCP-Servers/bridges/perforce` requires a local Perforce workspace, and `MCP-Servers/bridges/relay` executes local session delivery (including a Claude delegate path using `--permission-mode bypassPermissions`). **Neither may ever be exposed on the remote hub.**
- **High-sensitivity secrets never enter any hosted endpoint:** government ID logins, disk encryption passwords, SSH credentials, GCP service-account JSON keys, and deprecated keys are permanently excluded (Tier 3).
- **Client-owned credentials require explicit clearance:** no third-party client credentials (e.g., client-scoped Atlassian, Miro, DigitalOcean, or Discord workspaces) are routed through the hub without explicit per-workspace approval.
- **No silent breakage of existing local stdio bridges:** all existing local stdio entrypoints (`MCP-Servers/bridges/*/server.mjs`), `.mcp.json` / `.mcp.local.json` resolution, and `node:test` suites remain intact and passing.

---

## 2. Client Remote MCP Support Research (Step 1)

All claims below reflect official vendor documentation as of December 2026. Per `MCP-Servers/README.md`, **documentation claims are not live qualification**: Phase 1 includes a real-client verification checklist before any client is marked qualified.

### 2.1 Client Capability Matrix

| Ecosystem | Surface | Account-level remote MCP? | Transport | Auth supported | Carries to mobile? | Official doc / basis |
|---|---|---|---|---|---|---|
| **Claude** | `claude.ai` (Web) | Yes (Customize → Connectors → Add custom connector) | Streamable HTTP (HTTPS 443, public) | OAuth 2.1 (PKCE, RFC 9728 discovery, DCR/CIMD); static Request Headers / Bearer token in connector setup | Yes (syncs to Claude iOS/Android) | Claude Help Center — Custom Connectors (`support.claude.com`) |
| **Claude** | Claude iOS / Android | Inherited from `claude.ai` account | Streamable HTTP (via Anthropic cloud) | Inherited from `claude.ai` OAuth / headers | Native mobile surface | Claude Help Center — Custom Connectors |
| **Claude** | Claude Code (CLI) | Inherits `claude.ai` connectors when signed in + local `claude mcp add` | Streamable HTTP, SSE, stdio | OAuth 2.1 + static headers (`--header "Authorization: Bearer ..."`) | N/A (terminal) | Claude Code MCP docs (`code.claude.com`) |
| **Claude** | Claude Code on the web (Cloud) | Inherits `claude.ai` account connectors; Remote Control accesses active local MCPs | Streamable HTTP (public HTTPS) | Inherited OAuth 2.1 / headers | Yes (via `claude.ai/code` & mobile) | Claude Code on the web docs (`code.claude.com`) |
| **Claude** | **Claude Duet** (Web + standalone iOS/Android app) | Yes — inherits `claude.ai` account connectors & settings on its cloud VM | Streamable HTTP (public HTTPS) | Inherited `claude.ai` OAuth 2.1 (requires refresh tokens for always-on background runs) / API key | Native mobile app + web | Anthropic Claude Duet docs (`claude.com`) |
| **OpenAI / Codex** | ChatGPT Web + iOS / Android (Developer Mode) | Yes (Settings → Developer Mode → Apps/Connectors → Add custom MCP) | Streamable HTTP / SSE (public HTTPS) | **OAuth 2.1 (PKCE, RFC 9728, DCR/CIMD, `offline_access` refresh tokens) or No Auth only** — no native static Bearer header field in UI | Yes (synced custom connectors appear in ChatGPT iOS/Android) | OpenAI MCP / Developer Mode docs (`developers.openai.com`, `help.openai.com`) |
| **OpenAI / Codex** | **OpenAI Dots** (always-on ChatGPT cloud agent; delegates coding to Codex) | Yes — uses ChatGPT account custom MCP connectors on its persistent cloud VM | Streamable HTTP / SSE (public HTTPS) | Inherited ChatGPT OAuth 2.1 (**`offline_access` refresh tokens critical** so background runs don't drop after access-token expiry) | Yes (via ChatGPT web/mobile + proactive notifications) | OpenAI Dots & MCP Connector docs (`openai.com`) |
| **OpenAI / Codex** | Codex CLI | Local config (`~/.codex/config.toml` or `.codex/config.toml`), not account-synced | Streamable HTTP (`codex mcp add --url`), stdio | OAuth (`codex mcp login`) + Bearer env var (`--bearer-token-env-var`) | N/A (terminal) | OpenAI Codex MCP docs (`developers.openai.com`) |
| **OpenAI / Codex** | Codex Cloud | Per-environment config (`.codex/config.toml` + Cloud Environment secrets) | Streamable HTTP (subject to cloud environment network allowlist) | `bearer_token_env_var` via Cloud Environment secret (OAuth interactive flow not native inside headless container) | Tasks controllable from ChatGPT mobile; MCP bound to cloud env | OpenAI Codex Cloud Environments docs (`developers.openai.com`) |
| **Gemini** | Gemini App (Web + iOS/Android) | Yes on personal Google accounts (18+, History on) via `gemini.google.com` → Settings → Connected Apps; admin-managed on Gemini Enterprise | **Streamable HTTP** (Enterprise explicitly rejects legacy SSE) | OAuth 2.0 / 2.1 (DCR or manual Client ID/Secret) | Yes (Connected Apps configured on web sync to Gemini iOS/Android) | Google Gemini Connected Apps & Gemini Enterprise MCP docs (`support.google.com`, `cloud.google.com`) |
| **Gemini** | Gemini CLI | Local config (`~/.gemini/settings.json`), not account-synced | Streamable HTTP (`httpUrl`), SSE, stdio | OAuth 2.0/2.1 (`gemini mcp auth`) + static `headers` with `${ENV_VAR}` expansion | N/A (terminal) | Gemini CLI MCP docs (`geminicli.com`, `github.com/google-gemini/gemini-cli`) |
| **Grok** | Grok Web + iOS / Android | Yes (`grok.com/connectors` → New Connector → Custom; Business via `console.x.ai`) | Streamable HTTP / SSE (public HTTPS) | OAuth 2.1 (PKCE) + Bearer token prompt | Yes (account connectors sync to Grok iOS/Android) | xAI Grok Connectors docs (`docs.x.ai`, `grok.com/connectors`) |
| **Grok** | xAI Grok API | Per-request programmatic tool (`type: "mcp"`) | Streamable HTTP / SSE | **Static `authorization` (Bearer) + `headers` / `extra_headers` only** (no interactive OAuth) | N/A (API) | xAI Remote MCP Tools docs (`docs.x.ai`) |
| **Cursor** | Cursor Desktop IDE | Local (`~/.cursor/mcp.json`) or repo (`.cursor/mcp.json`) | Streamable HTTP, SSE, stdio | OAuth 2.1 (PKCE, localhost callback) + static `headers` (`${env:VAR}`) | N/A (desktop) | Cursor MCP docs (`cursor.com/docs`) |
| **Cursor** | Cursor Cloud Agents (formerly Background Agents) & Web/Mobile (`cursor.com/agents`) | Yes — **account/team dashboard only** (does **not** read local/repo `mcp.json`) | Streamable HTTP / SSE (managed from Cursor backend) | OAuth 2.1 (cloud callback `https://www.cursor.com/agents/mcp/oauth/callback`) + static headers (encrypted at rest in dashboard; no `${env:}` expansion) | Yes (`cursor.com/agents` web/PWA/mobile & Slack) | Cursor Cloud Agents MCP docs (`cursor.com/docs`) |

### 2.2 Key Protocol & Auth Takeaways

1. **Streamable HTTP is mandatory.** Gemini Enterprise rejects legacy SSE, and Claude, OpenAI/Codex, Gemini CLI, Grok, and Cursor all support Streamable HTTP over public HTTPS (port 443).
2. **OAuth 2.1 with `offline_access` refresh tokens is non-negotiable for mobile and always-on cloud agents.** ChatGPT (Developer Mode + mobile + **OpenAI Dots**) and Gemini Connected Apps require OAuth 2.1 with RFC 9728 Protected Resource Metadata + PKCE (S256) + Dynamic Client Registration (DCR) / Client ID Metadata Documents (CIMD). Always-on background agents (**Claude Duet** and **OpenAI Dots**) specifically require long-lived revocable refresh tokens (`offline_access`) so background jobs do not lose access when short-lived access tokens expire.
3. **Static Bearer keys are still needed for headless/programmatic callers.** xAI Grok API (`authorization` field) and Codex Cloud (`bearer_token_env_var` in headless containers) cannot complete an interactive browser OAuth flow, and CLIs/Cursor benefit from an optional static key path.
4. **Therefore, the hub must support Dual Auth** (OAuth 2.1 + connector-scoped static Bearer tokens) on the same Streamable HTTP endpoints.

---

## 3. Hosting Comparison (Step 2)

Four options were evaluated against the owner's goals (always-on mobile/cloud access, low ops, strong secret custody, bridge code reuse, OAuth 2.1 support):

| Criterion | (A) Home workstation + `cloudflared` | (B) DigitalOcean Droplet (Node) | (C) Cloudflare Worker **(Recommended)** | (D) Arcade (`arcade.dev`) |
|---|---|---|---|---|
| **Always-on availability** | **Poor** — down when PC sleeps, reboots, updates Windows, or loses residential internet | **Good** — 99.99% SLA single VPS | **Best** — globally distributed edge, zero single-VM downtime | **Good** — managed SaaS |
| **Monthly cost** | **$0/mo** (`cloudflared` free on Cloudflare Free DNS) | **$4–$6/mo** (512 MiB–1 GiB Basic Droplet; $6/mo recommended) | **$0/mo** Workers Free (100k req/day, 10 ms CPU/req, KV free tier) or **$5/mo** Workers Paid (10M req/mo, 30M CPU ms, $0 egress) | Free tier (capped) → **~$25/user/mo** Pro/Team + call volume |
| **OAuth 2.1 (PKCE + DCR + RFC 9728)** | Must build & maintain custom Node OAuth 2.1 server + token store | Must build & maintain custom Node OAuth 2.1 server + SQLite/Redis store | **First-party `@cloudflare/workers-oauth-provider`** handles PKCE, DCR, RFC 9728/8414 metadata, KV token storage out of the box | Built-in managed OAuth gateway |
| **Secret custody** | Owner's local disk (highest physical control) | Owner-controlled VPS disk (must harden SSH, permissions, backups) | Encrypted **Cloudflare Workers Secrets** (write-only via `wrangler secret put`; never readable back) | **Third-party SaaS custody** of raw API keys & bot tokens |
| **Reuse of `MCP-Servers/bridges/*`** | Direct Node ESM reuse | Direct Node ESM reuse | Direct reuse of `client.mjs` + `tool-result.mjs` + refactored `registerTools()` (verified: `discord/client.mjs` and `tool-result.mjs` already use pure Web `fetch`/`URL` with zero `fs` imports) | **No direct reuse** — custom tools require Arcade's Python `arcade-mcp` framework |
| **Ops & maintenance** | Low, but Windows reboots/tunnel drops break mobile sessions | Medium (Ubuntu security patches, TLS/Caddy or `cloudflared`, systemd, monitoring) | **Minimal** (no OS, no TLS certs, no daemon supervision) | Minimal (managed), but vendor lock-in |
| **Runtime constraints** | None (full Node + local filesystem) | None (full Node + local filesystem/binaries) | Stateless Web-standard runtime; no local `fs`/binaries; 10 ms CPU/req on Free (I/O `fetch` wait does not count toward CPU; upgrade to $5 Paid if needed) | Managed Python runtime; third-party policies |
| **Portability / Lock-in** | High portability | High portability | High portability **if** bridge logic stays in framework-agnostic `registerTools(server, config)` modules | High lock-in (Arcade SDK + vault) |

### Recommendation

1. **Primary host: Option (C) Cloudflare Worker** running stateless Streamable HTTP (`createMcpHandler` from `agents/mcp` or Web-standard `StreamableHTTPServerTransport` from `@modelcontextprotocol/sdk`) wrapped by `@cloudflare/workers-oauth-provider` and Workers KV.
   - Directly solves the hardest part of multi-client remote MCP — **spec-compliant OAuth 2.1 + PKCE + DCR + RFC 9728 metadata** — without hand-rolling an OAuth authorization server.
   - Always on for phone and cloud sessions at **$0/mo** (Free tier) or **$5/mo** (Paid tier) with zero OS maintenance.
   - Reuses the repository's existing ESM bridge clients directly once `registerTools(server, config)` is extracted from `server.mjs`.
2. **Escape hatch: Option (B) DigitalOcean Droplet ($6/mo behind `cloudflared`)** only if a future Tier 2 tool genuinely needs local binaries, large streaming uploads, or >30 s synchronous execution that cannot be structured as async submit/poll. Keeping `registerTools(server, config)` runtime-agnostic ensures zero rewrite if a Node HTTP adapter is ever added alongside the Worker.
3. **Why not (A) Home PC:** fails the core mobile/cloud availability goal whenever the desktop sleeps or reboots.
4. **Why not (D) Arcade:** requires handing raw personal/project tokens to a third-party SaaS vault, forces rewriting tested Node ESM bridges in Python (`arcade-mcp`), and costs ~$25/mo for single-owner use. Arcade can still remain connected separately if the owner uses its built-in OAuth SaaS catalog, without putting personal bot/infra keys inside it.

### Wrangler Authentication Constraint

The workstation's existing `wrangler` login only has Pages scopes. Deploying Workers requires Workers script write permission, **without** requesting `billing:write`:
- **Never run bare `wrangler login`** (default OAuth scopes include `billing:write`).
- Use either a least-privilege Cloudflare API token scoped strictly to `Account: Workers Scripts: Edit`, `Account: Workers KV Storage: Edit`, and (if using a custom domain route) `Zone: Workers Routes: Edit` — or `wrangler login --scopes` excluding billing scopes.

---

## 4. Three-Tier Service Assignment

### Tier 1 — Official Remote MCP Servers (OAuth, Added Directly per Provider Account)

Do **not** proxy these through the personal hub when an official remote MCP server exists and meets the workflow:

| Service | Official Remote MCP Endpoint | Auth | Notes |
|---|---|---|---|
| **GitHub** | `https://api.githubcopilot.com/mcp/` | OAuth / fine-grained PAT | Official GitHub remote MCP |
| **Atlassian (Jira + Confluence)** | `https://mcp.atlassian.com/v2/mcp` | OAuth 2.1 | Official Rovo MCP; user signs into specific authorized site only — **do not authorize uncleared client workspaces without approval** |
| **ClickUp** | `https://mcp.clickup.com/mcp` | OAuth 2.1 (PKCE) | Official ClickUp remote MCP |
| **Supabase** | `https://mcp.supabase.com/mcp` | OAuth 2.1 | Supports per-project scoping |
| **Cloudflare** | `https://mcp.cloudflare.com/mcp` | OAuth 2.1 / API token | Official Cloudflare remote MCP |
| **Hugging Face** | `https://huggingface.co/mcp` | OAuth / Bearer | Official HF remote MCP |
| **Context7** | `https://mcp.context7.com/mcp` | Keyless / API key | Official Upstash Context7 remote MCP |
| **Firecrawl** | `https://mcp.firecrawl.dev/v2/mcp-oauth` | OAuth | Official Firecrawl remote MCP |
| **Miro** | `https://mcp.miro.com/` | OAuth 2.1 | Same client-workspace clearance caveat as Atlassian |
| **Otter.ai** | `https://mcp.otter.ai/mcp` | OAuth (DCR) | Already noted in `MCP-Servers/README.md` |

*(Local stdio bridges in `MCP-Servers/bridges/{atlassian,miro,otter}` stay available for local workspace/API-key workflows where OAuth or official tools fall short, e.g., raw Confluence storage-format inspection or Jira reference validation.)*

### Tier 2 — Personal Remote MCP Hub (Services Without a Good Official Remote MCP)

Split across **two connectors** by blast radius:

| Service | `read-post` connector (added everywhere) | `write-deploy` connector (added only where needed) | Rollout phase |
|---|---|---|---|
| **Discord** (authorized bot `1576959745233916024`) | **Full bot capabilities** (per owner direction: "as many perms as possible"): messages (read, send w/ embeds/replies/mentions, edit, delete, pin, reactions), threads/forums, channels/categories/overwrites, roles/members/invites/webhooks/audit log, plus generic `discord_request` passthrough for any Discord REST API v10 endpoint the bot's Discord role permits. `DISCORD_ALLOWED_GUILD_IDS` optional (unset = all guilds the bot is in). | *(Same Discord tools also available if connected only to `write-deploy`, or admin/destructive subsets can be separated later if desired)* | **Phase 1 (first end-to-end slice)** |
| **Search** (Kagi / Brave / Tavily / Jina) | Search & page-fetch tools | None | Phase 2 |
| **Ask-another-model** (OpenAI / Gemini / Grok / DeepSeek / Perplexity / etc.) | Stateless prompt/query tools (bounded max tokens, rate-limited) | None | Phase 2 |
| **Object Storage** (Cloudflare R2, DigitalOcean Spaces — personal only) | List buckets/objects, head metadata, read small text/JSON objects | Put/overwrite/delete objects, presigned write URLs | Phase 3 |
| **Compute / Creative** (RunPod, ComfyUI, CivitAI) | List pods/jobs/models, check status, read outputs | Start/stop/create pods, submit paid/GPU generation jobs | Phase 3 |

### Tier 3 — Permanently Excluded

- Government ID logins, disk encryption passwords, SSH keys/passwords, GCP service-account JSON keys, deprecated keys.
- `MCP-Servers/bridges/perforce` (requires local workspace) and `MCP-Servers/bridges/relay` (local session injection risk).
- Any client-owned credential not explicitly cleared by the owner.

---

## 5. Hub Architecture & Repository Layout

### 5.1 Directory Structure

Follows `AGENTS.md` and `MCP-Servers/README.md` conventions:

```text
MCP-Servers/
  lib/
    resolve-config.mjs          # Existing local fs-based 3-tier resolver (unchanged)
    bridge-base.mjs             # Existing local stdio loader (unchanged)
    tool-result.mjs             # Existing Web-safe result helpers (reused by hub)
  bridges/
    discord/
      client.mjs                # Existing Web-safe DiscordClient (unchanged)
      tools.mjs                 # NEW: registerDiscordTools(server, config, opts)
      tools.test.mjs            # NEW: unit tests for tool registration & tier filtering
      server.mjs                # Refactored thin stdio wrapper calling registerDiscordTools()
      manifest.json             # Existing manifest (unchanged)
  hub/
    package.json                # Hub dependencies (@modelcontextprotocol/sdk, agents, @cloudflare/workers-oauth-provider, zod)
    package-lock.json
    wrangler.jsonc              # Worker config, KV binding, compatibility_date, no secrets
    README.md                   # Narrow permissions, setup, deploy, rotation, qualification docs
    src/
      index.mjs                 # Cloudflare Worker fetch entrypoint (OAuth + static Bearer + routing)
      auth.mjs                  # Dual-auth router, constant-time Bearer verification, scope checks
      oauth-handler.mjs         # GitHub OAuth upstream handler pinned to single owner GitHub user ID
      server-factory.mjs        # Builds stateless McpServer per connector tier ("read-post" | "write-deploy")
      config.mjs                # fs-free env-to-bridge config adapter (Workers env bindings -> plain objects)
      audit.mjs                 # Structured request/tool audit logger (metadata only; never logs tokens or message bodies)
    test/
      auth.test.mjs             # Bearer/OAuth enforcement, cross-tier rejection, WWW-Authenticate
      server-factory.test.mjs   # Tier isolation (read-post never registers write-deploy tools)
      config.test.mjs           # fs-free config validation & missing-secret fail-closed behavior
```

### 5.2 Bridge Refactor Contract

Verified against `MCP-Servers/bridges/{discord,atlassian,miro,otter}/server.mjs`:
- Currently, each `server.mjs` reads `manifest.json` via `fs.readFileSync`, calls `loadBridgeConfigOrExit`, creates `McpServer`, registers tools inline, and binds `StdioServerTransport` at module top level.
- **Refactor pattern (Discord first; apply to other bridges only if added to hub):**
  1. Extract `registerDiscordTools(server, config, options)` into `MCP-Servers/bridges/discord/tools.mjs`:
     - Pure ESM, **zero `fs` / `path` / `process.env` reads**.
     - `config` is a plain object (`{ token, allowedGuildIds }`) constructed by `server.mjs` (from env/files) or by `hub/src/config.mjs` (from Worker `env` secrets).
     - `options` accepts `{ tier = "all", credentialSource = "env", client = null }`, allowing unit tests to inject a mock `DiscordClient` and allowing the hub to register only tools belonging to `"read-post"` or `"write-deploy"`.
     - Standardize Zod import across refactored tool modules on `"zod/v3"` (matching `discord`, `atlassian`, `otter`, and `@modelcontextprotocol/sdk` compatibility; note `miro` currently uses `"zod"` and would need alignment if ever refactored).
     - **Security rule for `connection_info`:** never include token prefixes or raw credentials in `connection_info` responses (note `miro/server.mjs` currently returns `tokenPrefix`; strip that if Miro is ever refactored for hub use).
  2. `MCP-Servers/bridges/discord/server.mjs` shrinks to ~25 lines: load manifest + config via `loadBridgeConfigOrExit`, create `McpServer`, call `registerDiscordTools(server, config, { tier: "all", credentialSource })`, connect `StdioServerTransport`.
  3. Existing stdio behavior, tool names, schemas, and tests remain 100% identical.

### 5.3 Read/Post vs. Write/Deploy Connector Split

The hub exposes **two isolated MCP endpoints** on one Worker (e.g., `https://mcp.<owner-domain>/read-post/mcp` and `https://mcp.<owner-domain>/write-deploy/mcp`):

| Property | `read-post` connector | `write-deploy` connector |
|---|---|---|
| **Endpoint** | `/read-post/mcp` | `/write-deploy/mcp` |
| **Where added** | Every client (Claude web/mobile/Code, ChatGPT/Codex, Gemini, Grok, Cursor) | Only trusted coding/ops environments where deploy/mutation is explicitly needed |
| **OAuth scope / audience** | `hub:read-post` (RFC 9728 resource `.../read-post/mcp`) | `hub:write-deploy` (RFC 9728 resource `.../write-deploy/mcp`) |
| **Static Bearer secret** | `HUB_BEARER_READ_POST` (hashed/compared independently) | `HUB_BEARER_WRITE_DEPLOY` (separate secret; never shares key material) |
| **Server instance** | `createHubServer("read-post", env)` — registers **only** `read-post` tools | `createHubServer("write-deploy", env)` — registers `write-deploy` tools (and optionally read helpers needed to inspect before acting) |
| **Cross-tier guarantee** | A `read-post` OAuth token or Bearer key receives `403 Insufficient Scope` on `/write-deploy/mcp`, and `write-deploy` tools do not even exist in the `read-post` `McpServer` registry | Separate consent screen & token; easily disabled or revoked without breaking everyday mobile/web `read-post` access |

**Discord bot scope on Phase 1 (per owner direction: maximum permissions):**
- `DISCORD_ALLOWED_GUILD_IDS` remains supported as an **optional** filter (unset = full access to every guild the bot belongs to), with no forced channel allowlist.
- Expose full Discord REST v10 capabilities via typed tools (messages, edits/deletes, pins, reactions, threads, channels/permissions, roles/members, webhooks, invites, audit log) **plus** a generic `discord_request` passthrough (mirroring `jira_request` and `miro_request` in the existing bridges) so the bot can exercise any permission granted to it in Discord without waiting for new tool wrappers.
- Note on Discord-side permissions: actual server capabilities depend on the permissions granted to bot `1576959745233916024` in each Discord server (e.g., `Administrator` or specific manage/mod permissions) and enabled Privileged Intents (`MESSAGE_CONTENT`, `GUILD_MEMBERS`) in the Discord Developer Portal.

---

## 6. Authentication & Authorization Design

### 6.1 Dual Auth Flow

Every request to `/<tier>/mcp` passes through `hub/src/auth.mjs`:

1. **Extract `Authorization: Bearer <token>` header.**
   - If missing: return `401 Unauthorized` with `WWW-Authenticate: Bearer resource_metadata="https://<host>/.well-known/oauth-protected-resource/<tier>/mcp"` (RFC 9728). OAuth-capable clients automatically follow this to discover the authorization server and start PKCE + DCR.
2. **Check prefix to dispatch cleanly (no oracle, constant-time checks):**
   - **Static Hub Bearer Key** (prefix `hub_rp_...` or `hub_wd_...`, for Grok API / Codex Cloud / headless scripts):
     - Hash presented token with SHA-256 and compare via `crypto.subtle.timingSafeEqual` against the stored hash (or Worker Secret) bound **strictly to the requested `<tier>`**.
     - A valid `read-post` key sent to `/write-deploy/mcp` fails with `403 Forbidden` (never accepted across tiers).
     - Optional kill switch: leaving `HUB_BEARER_<TIER>` unset disables static Bearer auth for that tier entirely.
   - **OAuth 2.1 Access Token** (all other Bearer tokens):
     - Validated by `@cloudflare/workers-oauth-provider` against KV-backed grants issued for that exact resource (`https://<host>/<tier>/mcp`) and scope (`hub:<tier>`).
     - Invalid/expired tokens return `401 Unauthorized` with RFC 9728 `WWW-Authenticate` header (triggering automatic refresh-token flow in clients).

### 6.2 Owner Identity Proof During OAuth Consent

When an OAuth 2.1 client opens `/authorize`:
- **Recommended Upstream IdP: GitHub OAuth App pinned to the owner's single numeric GitHub user ID** (`ALLOWED_GITHUB_USER_ID` Worker var/secret).
  - Why: owner is already logged into GitHub with 2FA/passkey on desktop and phone; zero custom password database to build or secure; matches Cloudflare's official `@cloudflare/workers-oauth-provider` reference architecture.
  - Approval page explicitly displays: requesting client name, redirect URI, and connector tier (`read-post` vs `write-deploy` with red warning banner for `write-deploy`) before issuing an authorization code.
  - Any GitHub account whose numeric `id !== ALLOWED_GITHUB_USER_ID` is immediately rejected with `403` and logged.
- **Alternative Upstream IdP:** Cloudflare Access (Zero Trust OIDC) if the owner prefers authenticating through Cloudflare Access instead of a GitHub OAuth App.

### 6.3 Token Lifecycle & Revocation

- OAuth access tokens: short-lived (1 hour), refresh tokens stored in Workers KV (revocable individually or all-at-once by deleting KV keys).
- Static Bearer keys: rotatable in-place via `wrangler secret put HUB_BEARER_READ_POST` (or dual-slot `CURRENT` + `PREVIOUS` secret during zero-downtime rotation).
- Downstream service tokens (e.g., `DISCORD_BOT_TOKEN`) **never leave the Worker**, never appear in tool results, logs, or OAuth tokens, and are never visible to any AI model or client.

---

## 7. Secret Storage per Host

| Host | Secret storage mechanism | Rotation path | Notes |
|---|---|---|---|
| **Cloudflare Worker (Primary)** | `wrangler secret put <NAME>` (encrypted at rest by Cloudflare; write-only, not readable via CLI/UI; never in `wrangler.jsonc`) | `wrangler secret put <NAME>` takes effect immediately on next request; revoke OAuth sessions via KV flush | Keep public non-secret config (`DISCORD_ALLOWED_GUILD_IDS`, `ALLOWED_GITHUB_USER_ID`) in `wrangler.jsonc` `vars` or secrets if preferred |
| **DigitalOcean Droplet (Fallback)** | Root/service-user-only `0600` env file loaded by `systemd` `EnvironmentFile=` (outside git repo) | Edit env file + `systemctl reload/restart mcp-hub` | Combine with `cloudflared` so zero inbound ports are exposed on the droplet firewall |
| **Local stdio (Existing)** | `.mcp.local.json` (gitignored) or process env | Edit `.mcp.local.json` or local env source | Unchanged |

---

## 8. Threat Model & Mitigations

| Threat | Impact | Mitigation |
|---|---|---|
| **Prompt injection in a web/mobile session** | Model attempts destructive cloud/infra action or unintended mass Discord mentions | `read-post` vs `write-deploy` split keeps cloud/spending/infra mutations out of the everyday connector; Discord keeps optional `DISCORD_ALLOWED_GUILD_IDS`, default mention suppression (`parse: []` unless explicitly overridden), and per-minute rate limits; always-on agents (Claude Duet) also enforce human-in-the-loop approval for external sends |
| **Leaked static Bearer key (e.g., from a cloud env)** | Unauthorized calls to that tier | Separate keys per tier; static Bearer disabled if unused; constant-time verification; single-command rotation; zero exposure of upstream tokens (`DISCORD_BOT_TOKEN` never returned) |
| **Unauthorized user finds public hub URL** | Attempts to authorize or invoke tools | OAuth consent hard-pinned to single numeric GitHub user ID; unauthenticated MCP requests rejected with `401`; DCR client registrations rate-limited/bounded |
| **Secret leakage via logs or tool errors** | Upstream token exposed to model or log stream | Tool error handler sanitizes upstream errors (never echoes `Authorization` headers); `audit.mjs` logs only timestamp, tier, auth mode, tool name, status, latency — never args, message bodies, or tokens |
| **Accidental exposure of `relay` or `perforce`** | Remote code/prompt injection into local desktop agents | Architectural exclusion: `hub` only imports explicitly allowlisted Tier 2 `tools.mjs` modules; CI test asserts neither `relay` nor `perforce` is imported by `MCP-Servers/hub/` |

---

## 9. Test & Qualification Plan

### 9.1 Automated Unit & Contract Tests (Before Any Deploy)

Run via `node --test` (matching `AGENTS.md`):
1. **Discord bridge regression & refactor tests (`MCP-Servers/bridges/discord/`):**
   - Existing `client.test.mjs` passes unchanged.
   - New `tools.test.mjs`: `registerDiscordTools` registers expected tools, respects `tier` filtering, enforces `allowedGuildIds`, suppresses mentions by default, does not touch `fs` or `process.env`, and returns no token material in `connection_info`.
   - Stdio smoke check: `server.mjs` still starts and responds to MCP `initialize` + `tools/list` using mocked env.
2. **Hub tests (`MCP-Servers/hub/test/`):**
   - `auth.test.mjs`: missing token → `401` + valid RFC 9728 `WWW-Authenticate`; valid `read-post` Bearer accepted on `/read-post/mcp` and rejected (`403`) on `/write-deploy/mcp`; wrong GitHub user ID rejected (`403`) in OAuth callback.
   - `server-factory.test.mjs`: `read-post` server exposes zero `write-deploy` tools (for Tier 2 infra/spending services); missing required `DISCORD_BOT_TOKEN` fails closed on hub startup/request.
   - `config.test.mjs`: `fs`-free config loader works purely from plain `env` object.
3. **Repo checks (`AGENTS.md`):**
   - `git ls-files "MCP-Servers/**/*.mjs" | % { node --check $_ }`
   - `npm ci --dry-run` in `MCP-Servers/bridges/discord` and `MCP-Servers/hub`

### 9.2 Phase 1 End-to-End Qualification (Discord Only, Before Adding More Services)

Following the owner's workflow rule (test from the user's actual starting point):
1. Deploy `MCP-Servers/hub` with **Discord only** (`read-post` connector, full Discord toolset + `discord_request` passthrough).
2. Connect from **at least one mobile client on Noah's phone** (e.g., Claude / Claude Duet iOS/Android via `claude.ai` custom connector, or ChatGPT / Dots mobile via Developer Mode):
   - Verify OAuth 2.1 discovery (`/.well-known/oauth-protected-resource`), GitHub sign-in on phone, and refresh-token issuance (`offline_access`).
   - Verify tool discovery shows the full Discord toolset (and zero `write-deploy` infra tools).
   - Run `connection_info` → confirms bot `1576959745233916024`, with zero secret values.
   - Run `discord_list_guilds`, `discord_get_channel_messages`, and a write/management test (e.g., `discord_send_message` + edit/react/delete or thread action in a test channel) → confirm end-to-end execution.
3. Verify a headless static Bearer client (e.g., Codex CLI / Grok API test call) against `/read-post/mcp` and confirm `403` against `/write-deploy/mcp`.
4. Record live pass/fail per client in `MCP-Servers/hub/README.md` before claiming support for that client, and **only then** proceed to Phase 2 (Search / Ask-another-model) and Phase 3 (`write-deploy` services).

---

## 10. Open Decisions for Owner Approval

Before writing any code or deploying:

1. **Hosting & URL:** Approve **Cloudflare Workers** as the primary host, and pick either a free `*.workers.dev` URL (fastest, zero DNS setup) or a custom subdomain you own on Cloudflare (e.g., `mcp.<your-domain>`).
2. **OAuth login gate:** Approve **GitHub OAuth App pinned to your single GitHub user ID** as the login screen when you connect a new client/phone (recommended), or **Cloudflare Access OIDC**.
3. **Phase 1 sign-off:** Confirm Phase 1 = **Discord (bot `1576959745233916024`) with full permissions + `discord_request` passthrough** end-to-end from your phone (and Claude Duet / OpenAI Dots if you have access), leaving other client credentials untouched until cleared.
