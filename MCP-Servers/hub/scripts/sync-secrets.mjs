#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const hubDir = resolve(__dirname, "..");

export const ALLOWED_WORKER_SECRETS = Object.freeze([
  // Phase 1: Auth & Discord
  "DISCORD_BOT_TOKEN",
  "GITHUB_CLIENT_ID",
  "GITHUB_CLIENT_SECRET",
  "HUB_BEARER_READ_POST",
  "HUB_BEARER_READ_POST_PREVIOUS",
  "HUB_BEARER_WRITE_DEPLOY",
  "HUB_BEARER_WRITE_DEPLOY_PREVIOUS",
  // Phase 2: Search & Web Reader
  "KAGI_API_KEY",
  "BRAVE_API_KEY",
  "TAVILY_API_KEY",
  "JINA_API_KEY",
  // Phase 2: Ask-Another-Model
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
  "GROK_API_KEY",
  "DEEPSEEK_API_KEY",
  "KIMI_API_KEY",
  "PERPLEXITY_API_KEY",
  "ANTHROPIC_API_KEY",
]);

export const INBOX_TEMPLATE = `# Local secret inbox (gitignored — NEVER commit).
# Paste values after '=' and run: node scripts/sync-secrets.mjs --deploy
# CLOUDFLARE_API_TOKEN is used only to authenticate Wrangler and is NOT uploaded to the Worker.

CLOUDFLARE_API_TOKEN=
DISCORD_BOT_TOKEN=
GITHUB_CLIENT_ID=
GITHUB_CLIENT_SECRET=
# Optional static bearer key for Codex Cloud / Grok API (must start with hub_rp_):
HUB_BEARER_READ_POST=
`;

export function parseEnvText(text) {
  const result = {};
  for (const rawLine of String(text || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const cleaned = line.startsWith("export ") ? line.slice(7).trim() : line;
    const eq = cleaned.indexOf("=");
    if (eq <= 0) continue;
    const key = cleaned.slice(0, eq).trim();
    let value = cleaned.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2)
      || (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    if (key && value) {
      result[key] = value;
    }
  }
  return result;
}

export function extractSyncPlan(parsedEnv, processEnv = process.env) {
  const cloudflareToken = parsedEnv.CLOUDFLARE_API_TOKEN || processEnv.CLOUDFLARE_API_TOKEN || "";
  const workerSecrets = {};
  const skippedKeys = [];

  for (const [key, value] of Object.entries(parsedEnv)) {
    if (key === "CLOUDFLARE_API_TOKEN") continue;
    if (ALLOWED_WORKER_SECRETS.includes(key)) {
      workerSecrets[key] = value;
    } else {
      skippedKeys.push(key);
    }
  }

  return {
    hasCloudflareToken: Boolean(cloudflareToken),
    cloudflareToken,
    workerSecrets,
    secretNames: Object.keys(workerSecrets).sort(),
    skippedKeys: skippedKeys.sort(),
  };
}

function runWrangler(args, { cloudflareToken, stdinText = null }) {
  const npxCmd = process.platform === "win32" ? "npx.cmd" : "npx";
  const env = { ...process.env };
  if (cloudflareToken) {
    env.CLOUDFLARE_API_TOKEN = cloudflareToken;
  }
  const res = spawnSync(npxCmd, ["wrangler", ...args], {
    cwd: hubDir,
    env,
    input: stdinText ?? undefined,
    stdio: [stdinText !== null ? "pipe" : "inherit", "inherit", "inherit"],
    shell: process.platform === "win32",
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`wrangler ${args.join(" ")} exited with code ${res.status}`);
  }
}

/**
 * Extract a single secret value from a raw single-key text file.
 * Supports:
 *   - KEY=value ("OPENAI_API_KEY=sk-...")
 *   - Explicit key label ("Key: ...", "API Key : ...", "APIKey: ...", "Token: ...")
 *     while ignoring metadata labels like "Name:", "Key Name:", "Project:", "API:".
 *   - Raw token on a single non-comment line ("sk-...")
 */
export function extractSingleSecretFromText(text) {
  const lines = String(text || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
  if (lines.length === 0) return "";

  // 1. Prefer explicit KEY=value (.env style)
  for (const line of lines) {
    const eq = line.indexOf("=");
    if (eq > 0 && /^[A-Za-z0-9_]+$/.test(line.slice(0, eq).trim())) {
      let val = line.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1).trim();
      }
      if (val) return val;
    }
  }

  // 2. Prefer explicit Key/APIKey/Token/Secret label (ignores Name:, Key Name:, Project:, API:)
  let labeledMatch = "";
  for (const line of lines) {
    const m = line.match(/^(?:api[\s_-]*key|key|token|secret)\s*:\s*["']?([^\s"']+)["']?$/i);
    if (m && m[1]) {
      labeledMatch = m[1];
    }
  }
  if (labeledMatch) return labeledMatch;

  // 3. Fallback: single raw token line
  for (const line of lines) {
    if (!/\s/.test(line) && !line.includes(":") && line.length >= 16) {
      return line;
    }
  }
  return "";
}

function parseCliArgs(argv) {
  const opts = {
    files: [],
    sshEnvs: [],
    sshKeys: [],
    deploy: false,
    dryRun: false,
    clearAfter: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--deploy") opts.deploy = true;
    else if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--clear-after") opts.clearAfter = true;
    else if (arg === "--file" && argv[i + 1]) {
      opts.files.push(resolve(hubDir, argv[i + 1]));
      i += 1;
    } else if (arg === "--ssh-env" && argv[i + 1]) {
      opts.sshEnvs.push(argv[i + 1]);
      i += 1;
    } else if (arg === "--ssh-key" && argv[i + 1]) {
      opts.sshKeys.push(argv[i + 1]);
      i += 1;
    }
  }
  if (opts.files.length === 0) {
    opts.files.push(resolve(hubDir, ".dev.vars"));
  }
  return opts;
}

function readRemoteSshText(spec) {
  const colonIdx = spec.indexOf(":");
  if (colonIdx <= 0) {
    throw new Error(`Invalid SSH spec (expected host:path): ${spec}`);
  }
  const host = spec.slice(0, colonIdx).trim();
  const remotePath = spec.slice(colonIdx + 1).trim();
  if (!/^[A-Za-z0-9._-]+$/.test(host) || /[&|<>^"`$;]/.test(remotePath)) {
    throw new Error("Refusing unsafe SSH host or path.");
  }
  return execFileSync("ssh", [host, `cmd /c type "${remotePath}"`], {
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function readRemoteSshEnv(spec) {
  return parseEnvText(readRemoteSshText(spec));
}

function readRemoteSshSingleKey(spec) {
  const eqIdx = spec.indexOf("=");
  if (eqIdx <= 0) {
    throw new Error(`Invalid --ssh-key spec (expected ENV_NAME=host:path): ${spec}`);
  }
  const envName = spec.slice(0, eqIdx).trim();
  const sshTarget = spec.slice(eqIdx + 1).trim();
  if (!ALLOWED_WORKER_SECRETS.includes(envName)) {
    throw new Error(`Refusing non-allowlisted secret name in --ssh-key: ${envName}`);
  }
  const value = extractSingleSecretFromText(readRemoteSshText(sshTarget));
  if (!value) {
    throw new Error(`Could not extract a secret value for ${envName} from remote file.`);
  }
  return { [envName]: value };
}

export function deriveDiscordBotUserId(token) {
  const first = String(token || "").split(".")[0];
  if (!first) return null;
  try {
    const decoded = Buffer.from(first, "base64").toString("utf-8").trim();
    return /^\d{15,22}$/.test(decoded) ? decoded : null;
  } catch {
    return null;
  }
}

function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  const merged = {};

  for (const filePath of opts.files) {
    if (!existsSync(filePath)) {
      throw new Error(`Secret inbox file not found: ${filePath}`);
    }
    const parsed = parseEnvText(readFileSync(filePath, "utf-8"));
    Object.assign(merged, parsed);
  }

  for (const sshSpec of opts.sshEnvs) {
    const parsed = readRemoteSshEnv(sshSpec);
    Object.assign(merged, parsed);
  }

  for (const sshKeySpec of opts.sshKeys) {
    const parsed = readRemoteSshSingleKey(sshKeySpec);
    Object.assign(merged, parsed);
  }

  const plan = extractSyncPlan(merged);
  console.log(`Cloudflare API token present: ${plan.hasCloudflareToken ? "yes" : "no (will use existing Wrangler auth)"}`);
  console.log(`Worker secrets found (${plan.secretNames.length}): ${plan.secretNames.join(", ") || "(none)"}`);
  if (plan.workerSecrets.DISCORD_BOT_TOKEN) {
    const botId = deriveDiscordBotUserId(plan.workerSecrets.DISCORD_BOT_TOKEN);
    if (botId) {
      console.log(`Derived Discord bot user ID (public): ${botId}`);
    }
  }
  if (plan.skippedKeys.length > 0) {
    console.log(`Ignored non-allowlisted keys: ${plan.skippedKeys.join(", ")}`);
  }

  if (plan.secretNames.length === 0) {
    throw new Error("No allowlisted Worker secrets have non-empty values in the inbox file.");
  }
  if (opts.dryRun) {
    console.log("Dry run complete (no values uploaded, no secret values printed).");
    return;
  }

  // Pass secrets JSON over stdin so no secret file or CLI argument is exposed.
  runWrangler(["secret", "bulk"], {
    cloudflareToken: plan.cloudflareToken,
    stdinText: JSON.stringify(plan.workerSecrets),
  });

  if (opts.deploy) {
    runWrangler(["deploy"], { cloudflareToken: plan.cloudflareToken });
  }

  if (opts.clearAfter) {
    writeFileSync(opts.files[0], INBOX_TEMPLATE, "utf-8");
    console.log("Cleared inbox file back to blank template.");
  }

  console.log("Done.");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (err) {
    console.error(`[sync-secrets] ${err?.message || String(err)}`);
    process.exit(1);
  }
}
